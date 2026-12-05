/**
 * 小程序埋点上报云函数。
 *
 * 设计要点：
 * - 事件名走白名单，避免客户端随便写脏数据；
 * - 每条事件落一条文档到 analytics 集合，方便后台做今日活跃/留存/趋势；
 * - 服务端时间戳为准（不信任客户端时间），仅保留页面与轻量参数；
 * - 同一 openid 每分钟上报次数有上限，超限直接丢弃（不报错，避免影响用户）。
 *
 * 客户端调用：wx.cloud.callFunction({ name: 'analytics', data: { action: 'report', events: [...] } })
 */
const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

const COL = 'analytics'
/** 日聚合表：每天定时把 analytics 的原始事件压成一行，报表不再受单次 1000 条上限影响 */
const COL_DAILY = 'analytics_daily'
/** 允许上报的事件名（新增事件记得在这里登记） */
const EVENTS = [
  'app_open',
  'home_view',
  'bills_view',
  'bills_filter',
  'detail_view',
  'record_submit',
  'stats_view',
  'gallery_view',
  'prefs_view',
  'feedback_submit',
  'login_success'
]
const EVENTS_SET = new Set(EVENTS)
const MAX_BATCH = 20
const RATE_PER_MIN = 120

/** 进程内限流：opid -> 最近一分钟时间戳（云函数实例级，够用） */
const hits = new Map()

function nowMs() {
  return Date.now()
}

function todayKey(ms) {
  // 统一按东八区切日期，避免 UTC 跨天
  const tz = new Date(ms + 8 * 3600 * 1000)
  return tz.toISOString().slice(0, 10)
}

function rateLimited(openid) {
  const now = nowMs()
  const list = (hits.get(openid) || []).filter((t) => now - t < 60 * 1000)
  if (list.length >= RATE_PER_MIN) {
    hits.set(openid, list)
    return true
  }
  list.push(now)
  hits.set(openid, list)
  return false
}

function cleanText(value, max) {
  if (value === null || value === undefined) return ''
  return String(value).slice(0, max)
}

/** 归一化单条事件；非法返回 null */
function normalize(raw, openid, ms, device) {
  if (!raw || typeof raw !== 'object') return null
  const event = cleanText(raw.event, 32)
  if (!EVENTS_SET.has(event)) return null
  const extra = {}
  if (raw.extra && typeof raw.extra === 'object') {
    Object.keys(raw.extra).slice(0, 5).forEach((k) => {
      const v = raw.extra[k]
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        extra[cleanText(k, 20)] = typeof v === 'string' ? v.slice(0, 200) : v
      }
    })
  }
  return {
    _openid: openid,
    event,
    page: cleanText(raw.page, 64),
    extra,
    device: cleanText(device, 40),
    ts: ms,
    date: todayKey(ms)
  }
}

async function report(events, openid, device) {
  if (!openid) throw new Error('缺少 openid')
  if (rateLimited(openid)) return { accepted: 0, dropped: 'RATE_LIMITED' }
  const list = Array.isArray(events) ? events.slice(0, MAX_BATCH) : []
  const ms = nowMs()
  const docs = list.map((item) => normalize(item, openid, ms, device)).filter(Boolean)
  for (let i = 0; i < docs.length; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await db.collection(COL).add({ data: docs[i] })
  }
  return { accepted: docs.length }
}

/**
 * 批量清理（仅本机传确认口令时可用）：用于删掉测试/风暴产生的脏数据。
 * 云端 SDK 的 remove 一次最多删 1000 条，循环到删完。
 */
async function purge(event) {
  if (String(event.confirm || '') !== 'PURGE-ANALYTICS') {
    return { removed: 0, error: '需要 confirm: PURGE-ANALYTICS' }
  }
  let removed = 0
  for (let i = 0; i < 100; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await db.collection(COL).where({ _id: db.command.exists(true) }).remove()
    const n = (res && res.stats && res.stats.removed) || 0
    removed += n
    if (!n) break
  }
  return { removed: removed }
}

/* ---------------- 日聚合 ---------------- */

/** 分页拉某天的全部事件（每页 1000，最多 30 页 = 3 万条，超出记 truncated） */
async function fetchDay(date) {
  const rows = []
  let truncated = false
  for (let page = 0; page < 30; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await db
      .collection(COL)
      .where({ date: date })
      .field({ _openid: true, event: true, page: true })
      .skip(page * 1000)
      .limit(1000)
      .get()
    const list = (res && res.data) || []
    for (let i = 0; i < list.length; i += 1) rows.push(list[i])
    if (list.length < 1000) break
    if (page === 29) truncated = true
  }
  return { rows: rows, truncated: truncated }
}

/** 懒建日聚合集合：集合不存在时 where 会报 -502005，这里失败不抛错（控制台也可手工建） */
async function ensureDailyCollection() {
  try {
    await db.createCollection(COL_DAILY)
    return true
  } catch (err) {
    return false
  }
}

/** 把一天的事件压成一条 analytics_daily（同一天重跑会覆盖） */
async function rollup(event) {
  const target = String((event && event.date) || '').trim()
  const date = /^\d{4}-\d{2}-\d{2}$/.test(target) ? target : todayKey(nowMs() - 24 * 3600 * 1000)
  const { rows, truncated } = await fetchDay(date)
  const users = new Set()
  const byEvent = {}
  const byPage = {}
  rows.forEach((row) => {
    if (row._openid) users.add(row._openid)
    const ev = String(row.event || 'unknown')
    byEvent[ev] = (byEvent[ev] || 0) + 1
    const pg = String(row.page || '')
    if (pg) byPage[pg] = (byPage[pg] || 0) + 1
  })
  const doc = {
    date: date,
    activeUsers: users.size,
    events: rows.length,
    byEvent: byEvent,
    byPage: byPage,
    truncated: truncated,
    updatedAt: nowMs()
  }
  // 集合可能还没建：先尝试查询，报 -502005 就懒建一次再查
  let existed = null
  try {
    existed = await db.collection(COL_DAILY).where({ date: date }).limit(1).get()
  } catch (err) {
    await ensureDailyCollection()
    existed = await db.collection(COL_DAILY).where({ date: date }).limit(1).get()
  }
  if (existed.data.length) {
    await db.collection(COL_DAILY).doc(existed.data[0]._id).update({ data: doc })
  } else {
    await db.collection(COL_DAILY).add({ data: doc })
  }
  return { date: date, activeUsers: doc.activeUsers, events: doc.events, truncated: truncated }
}

/** 读最近 N 天的日聚合（后台看板用） */
async function daily(event) {
  const days = Math.min(60, Math.max(1, Number((event && event.days) || 14)))
  let res = null
  try {
    res = await db.collection(COL_DAILY).orderBy('date', 'desc').limit(days).get()
  } catch (err) {
    // 还没跑过任何一次聚合时集合不存在，返回空表而不是 500
    return { days: days, list: [] }
  }
  return {
    days: days,
    list: ((res && res.data) || []).map((row) => ({
      date: row.date,
      activeUsers: Number(row.activeUsers) || 0,
      events: Number(row.events) || 0,
      truncated: !!row.truncated
    }))
  }
}

// 漏斗步骤：从打开到记一笔的主链路（按顺序算转化率）
const FUNNEL_STEPS = [
  { event: 'app_open', label: '打开小程序' },
  { event: 'home_view', label: '看首页' },
  { event: 'bills_view', label: '进衣橱' },
  { event: 'detail_view', label: '看详情' },
  { event: 'record_submit', label: '记一笔' }
]

/** 最近 days 天的日期键（东八区，旧 → 新） */
function dayKeys(days) {
  const out = []
  const base = nowMs()
  for (let i = days - 1; i >= 0; i -= 1) {
    out.push(todayKey(base - i * 86400000))
  }
  return out
}

/** 拉最近 days 天的原始事件（1000 条/页，最多 30 页） */
async function fetchRecent(days, maxPages) {
  const keys = dayKeys(days)
  const rows = []
  let truncated = false
  for (let page = 0; page < (maxPages || 30); page += 1) {
    let res = null
    try {
      res = await db.collection(COL).where({ date: db.command.in(keys) })
        .orderBy('ts', 'desc').skip(page * 1000).limit(1000).get()
    } catch (err) {
      return { rows: rows, truncated: truncated }
    }
    const list = (res && res.data) || []
    rows.push.apply(rows, list)
    if (list.length < 1000) return { rows: rows, truncated: truncated }
    if (page === 29) truncated = true
  }
  return { rows: rows, truncated: truncated }
}

/** 漏斗：每步独立用户数 + 相对上一步/首步的转化率 */
async function funnel(event) {
  const days = Math.min(30, Math.max(1, Number((event && event.days) || 7)))
  const fetched = await fetchRecent(days)
  const sets = FUNNEL_STEPS.map(() => new Set())
  const counts = FUNNEL_STEPS.map(() => 0)
  const index = {}
  FUNNEL_STEPS.forEach((step, i) => { index[step.event] = i })
  fetched.rows.forEach((row) => {
    const i = index[row.event]
    if (i === undefined) return
    counts[i] += 1
    if (row._openid) sets[i].add(row._openid)
  })
  const first = sets[0].size
  const steps = FUNNEL_STEPS.map((step, i) => {
    const users = sets[i].size
    const prev = i === 0 ? users : sets[i - 1].size
    return {
      event: step.event,
      label: step.label,
      users: users,
      events: counts[i],
      rate: first ? Math.round((users / first) * 1000) / 10 : 0,
      stepRate: i === 0 || !prev ? (i === 0 ? 100 : 0) : Math.round((users / prev) * 1000) / 10
    }
  })
  return { days: days, steps: steps, total: first, truncated: fetched.truncated }
}

/** 设备维度：按机型分组，返回用户数与事件数 TOP 10 */
async function deviceStats(event) {
  const days = Math.min(30, Math.max(1, Number((event && event.days) || 7)))
  const fetched = await fetchRecent(days)
  const map = {}
  fetched.rows.forEach((row) => {
    const key = cleanText(row.device, 40) || '未知机型'
    if (!map[key]) map[key] = { device: key, users: new Set(), events: 0 }
    map[key].events += 1
    if (row._openid) map[key].users.add(row._openid)
  })
  const list = Object.keys(map).map((key) => ({
    device: map[key].device,
    users: map[key].users.size,
    events: map[key].events
  })).sort((a, b) => (b.users - a.users) || (b.events - a.events) || String(a.device).localeCompare(String(b.device)))
  const totalUsers = list.reduce((sum, item) => sum + item.users, 0)
  const top = list.slice(0, 10).map((item) => Object.assign({}, item, {
    share: totalUsers ? Math.round((item.users / totalUsers) * 1000) / 10 : 0
  }))
  return { days: days, list: top, devices: list.length, totalUsers: totalUsers, truncated: fetched.truncated }
}

exports.main = async (event) => {
  const isTimer = !!event && (event.Type === 'Timer' || event.type === 'Timer' || !!event.triggerName)
  const action = String((event && event.action) || (isTimer ? 'rollup' : ''))
  const { OPENID } = cloud.getWXContext()
  const traceId = nowMs().toString(36) + Math.random().toString(36).slice(2, 8)
  try {
    if (action === 'report') {
      const data = await report(event.events, OPENID, event.device)
      return { code: 0, data: data, traceId: traceId }
    }
    if (action === 'purge') {
      const data = await purge(event)
      return { code: 0, data: data, traceId: traceId }
    }
    if (action === 'rollup') {
      const data = await rollup(event)
      return { code: 0, data: data, traceId: traceId }
    }
    if (action === 'funnel') {
      const data = await funnel(event)
      return { code: 0, data: data, traceId: traceId }
    }
    if (action === 'device') {
      const data = await deviceStats(event)
      return { code: 0, data: data, traceId: traceId }
    }
    if (action === 'daily') {
      const data = await daily(event)
      return { code: 0, data: data, traceId: traceId }
    }
    return { code: 400, msg: '未知动作', traceId: traceId }
  } catch (err) {
    console.error('[analytics] 失败', action, traceId, err)
    return { code: 500, msg: (err && err.message) || '上报失败', traceId: traceId }
  }
}