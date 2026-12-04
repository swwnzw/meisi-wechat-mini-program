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

exports.main = async (event) => {
  const action = (event && event.action) || ''
  const { OPENID } = cloud.getWXContext()
  try {
    if (action === 'report') {
      const data = await report(event.events, OPENID)
      return { code: 0, data }
    }
    if (action === 'purge') {
      const data = await purge(event)
      return { code: 0, data }
    }
    return { code: 400, msg: '未知动作' }
  } catch (err) {
    console.error('[analytics] 失败', action, err)
    return { code: 500, msg: (err && err.message) || '上报失败' }
  }
}
