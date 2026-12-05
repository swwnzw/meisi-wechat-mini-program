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
function normalize(raw, openid, ms) {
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
    ts: ms,
    date: todayKey(ms)
  }
}

async function report(events, openid) {
  if (!openid) throw new Error('缺少 openid')
  if (rateLimited(openid)) return { accepted: 0, dropped: 'RATE_LIMITED' }
  const list = Array.isArray(events) ? events.slice(0, MAX_BATCH) : []
  const ms = nowMs()
  const docs = list.map((item) => normalize(item, openid, ms)).filter(Boolean)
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

exports.main = async (event) => {
  const isTimer = !!event && (event.Type === 'Timer' || event.type === 'Timer' || !!event.triggerName)
  const action = String((event && event.action) || (isTimer ? 'rollup' : ''))
  const { OPENID } = cloud.getWXContext()
  const traceId = nowMs().toString(36) + Math.random().toString(36).slice(2, 8)
  try {
    if (action === 'report') {
      const data = await report(event.events, OPENID)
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