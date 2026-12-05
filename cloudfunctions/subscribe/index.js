// 云函数：subscribe —— 订阅消息授权保存 + 定时提醒发送
// 依赖：云开发订阅消息（openapi.subscribeMessage.send），需在小程序后台申请模板并把模板 ID
// 配到 config.local.js（不进仓库）或云函数环境变量 TEMPLATE_WASH / TEMPLATE_IDLE / TEMPLATE_FEEDBACK。
const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const COL_SUBSCRIPTIONS = 'subscriptions'
const COL_QUOTA = 'subscribe_sent'
const COL_QUOTA_POOL = 'subscribe_quota'
const COL_STOCKINGS = 'stockings'

/** 本机配置（可选）：cloudfunctions/subscribe/config.local.js */
let localConfig = {}
try {
  // eslint-disable-next-line global-require
  localConfig = require('./config.local') || {}
} catch (err) {
  localConfig = {}
}

function localTemplate(kind) {
  const map = localConfig.templates || {}
  return map[kind] || ''
}

/** 每种提醒对应的模板 ID：本机配置优先，其次环境变量 */
function templateOf(kind) {
  const local = localTemplate(kind)
  if (local) return local
  const map = {
    wash: process.env.TEMPLATE_WASH || '',
    idle: process.env.TEMPLATE_IDLE || '',
    feedback: process.env.TEMPLATE_FEEDBACK || ''
  }
  return map[kind] || ''
}

function nowIso() {
  return new Date().toISOString()
}

/** 每次调用生成一个短 traceId，便于在云函数日志里定位一次请求 */
function makeTraceId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}

/* ---------------- 推送额度池 ----------------
 * 微信「一次性订阅」的规则：用户每点一次允许，就只能发一条，发完要再让用户点。
 * 所以这里记一个额度池：授权时 +N（N = 这次同意了几条模板），发送成功 -1。
 * 老用户没有池子（null）时按「未知」处理：允许一次发送，发送后落一条 0 余额记录。
 */
async function quotaOf(openid) {
  try {
    const res = await db.collection(COL_QUOTA_POOL).where({ _openid: openid }).limit(1).get()
    return res.data.length ? res.data[0] : null
  } catch (err) {
    // 集合不存在时按无池处理，不阻断授权保存
    return null
  }
}

/** 集合可能还没在控制台建过：懒创建一次，失败就当没建（不影响主流程） */
async function ensureQuotaCollection() {
  try {
    await db.createCollection(COL_QUOTA_POOL)
    return true
  } catch (err) {
    return false
  }
}

/** 授权后加额度：grantedCount 为本次同意的模板条数 */
async function addQuota(openid, grantedCount) {
  const add = Math.max(0, Number(grantedCount) || 0)
  if (!add) return await quotaOf(openid)
  const existed = await quotaOf(openid)
  if (existed) {
    const remaining = Math.max(0, Number(existed.remaining) || 0) + add
    const totalGranted = (Number(existed.totalGranted) || 0) + add
    await db
      .collection(COL_QUOTA_POOL)
      .doc(existed._id)
      .update({ data: { remaining: remaining, totalGranted: totalGranted, updatedAt: nowIso() } })
    return { remaining: remaining, totalGranted: totalGranted, totalUsed: Number(existed.totalUsed) || 0 }
  }
  const doc = {
    _openid: openid,
    remaining: add,
    totalGranted: add,
    totalUsed: 0,
    updatedAt: nowIso()
  }
  try {
    await db.collection(COL_QUOTA_POOL).add({ data: doc })
  } catch (err) {
    // 首次使用：集合不存在就建一次再重试，仍失败则跳过记账（授权本身已保存）
    await ensureQuotaCollection()
    try {
      await db.collection(COL_QUOTA_POOL).add({ data: doc })
    } catch (err2) {
      return { remaining: add, totalGranted: add, totalUsed: 0, persisted: false }
    }
  }
  return { remaining: add, totalGranted: add, totalUsed: 0, persisted: true }
}

/** 发送成功扣一次额度 */
async function useQuota(openid, used) {
  const n = Math.max(1, Number(used) || 1)
  const existed = await quotaOf(openid)
  if (!existed) {
    try {
      await db.collection(COL_QUOTA_POOL).add({
        data: { _openid: openid, remaining: 0, totalGranted: 0, totalUsed: n, updatedAt: nowIso() }
      })
    } catch (err) {
      // 余额记录失败不影响已发出的消息
    }
    return { remaining: 0, totalGranted: 0, totalUsed: n }
  }
  const remaining = Math.max(0, (Number(existed.remaining) || 0) - n)
  const totalUsed = (Number(existed.totalUsed) || 0) + n
  await db
    .collection(COL_QUOTA_POOL)
    .doc(existed._id)
    .update({ data: { remaining: remaining, totalUsed: totalUsed, updatedAt: nowIso() } })
  return { remaining: remaining, totalGranted: Number(existed.totalGranted) || 0, totalUsed: totalUsed }
}

/** 查询自己的剩余可推送次数 */
async function quota(event, openid) {
  const pool = await quotaOf(openid)
  if (!pool) return { hasPool: false, remaining: null, totalGranted: 0, totalUsed: 0 }
  return {
    hasPool: true,
    remaining: Math.max(0, Number(pool.remaining) || 0),
    totalGranted: Number(pool.totalGranted) || 0,
    totalUsed: Number(pool.totalUsed) || 0
  }
}

function todayKey() {
  const now = new Date(Date.now() + 8 * 3600 * 1000)
  return now.toISOString().slice(0, 10)
}

/** 保存用户授权：同一个人只保留一条，授权列表全量覆盖 */
async function save(openid, event) {
  const tmplIds = Array.isArray(event.tmplIds) ? event.tmplIds.filter(Boolean).slice(0, 8) : []
  const granted = event.granted && typeof event.granted === 'object' ? event.granted : {}
  if (!tmplIds.length) throw new Error('缺少模板 ID')
  const doc = {
    _openid: openid,
    tmplIds: tmplIds,
    granted: granted,
    scene: String(event.scene || '').slice(0, 40),
    updatedAt: nowIso()
  }
  const existed = await db.collection(COL_SUBSCRIPTIONS).where({ _openid: openid }).limit(1).get()
  // 本次真正同意的模板条数（granted 里值为 accept 的键）
  // 老客户端可能只传 tmplIds 不带 granted，这种情况才按「全同意」处理；
  // 明确传了 granted 但全是 reject 时，规则上不加额度（一次性订阅必须用户点允许）。
  let grantedCount = 0
  const hasGranted = event.granted && typeof event.granted === 'object' && Object.keys(event.granted).length > 0
  Object.keys(granted).forEach(function (key) {
    if (granted[key] === 'accept') grantedCount += 1
  })
  if (!hasGranted) grantedCount = tmplIds.length
  let quota = null
  if (existed.data.length) {
    await db.collection(COL_SUBSCRIPTIONS).doc(existed.data[0]._id).update({ data: doc })
    quota = await addQuota(openid, grantedCount)
    return { updated: true, grantedCount: grantedCount, quota: quota }
  }
  await db.collection(COL_SUBSCRIPTIONS).add({ data: doc })
  quota = await addQuota(openid, grantedCount)
  return { created: true, grantedCount: grantedCount, quota: quota }
}

/** 当天是否已给该 openid 发过这类提醒（每天最多一条） */
async function sentToday(openid, kind, dateKey) {
  // 只有「真的发送成功」才算当天已发；失败（未订阅/参数错误）不影响当天重试
  const res = await db
    .collection(COL_QUOTA)
    .where({ _openid: openid, kind: kind, date: dateKey, ok: true })
    .limit(1)
    .get()
  return res.data.length > 0
}

async function markSent(openid, kind, dateKey, ok, err) {
  await db.collection(COL_QUOTA).add({
    data: {
      _openid: openid,
      kind: kind,
      date: dateKey,
      ok: !!ok,
      err: String(err || '').slice(0, 120),
      createdAt: nowIso()
    }
  })
}

/** 发一条订阅消息：data 直接透传给微信，按模板字段填好即可 */
async function send(openid, kind, event) {
  const templateId = templateOf(kind)
  if (!templateId) return { skipped: 'template-missing', kind: kind }
  const dateKey = todayKey()
  if (await sentToday(openid, kind, dateKey)) return { skipped: 'already-sent-today', kind: kind }
  // 额度池：明确没余额就直接跳过，避免无谓调用（老用户无池子时放行一次）
  const pool = await quotaOf(openid)
  if (pool && (Number(pool.remaining) || 0) <= 0) {
    await markSent(openid, kind, dateKey, false, 'quota-empty')
    return { skipped: 'quota-empty', kind: kind }
  }
  try {
    await cloud.openapi.subscribeMessage.send({
      touser: openid,
      templateId: templateId,
      page: String(event.page || 'pages/index/index').slice(0, 100),
      miniprogramState: event.miniprogramState || 'formal',
      lang: 'zh_CN',
      data: event.data || {}
    })
    await markSent(openid, kind, dateKey, true)
    const quota = await useQuota(openid, 1)
    return { sent: true, kind: kind, quota: quota }
  } catch (err) {
    const code = String(
      (err && err.errCode ? err.errCode + ':' : '') + ((err && err.errMsg) || err)
    ).slice(0, 160)
    await markSent(openid, kind, dateKey, false, code)
    return { sent: false, kind: kind, error: code }
  }
}

/** 待洗提醒目标：有 NEED_WASH 档案的用户 */
async function washTargets() {
  const res = await db
    .collection(COL_STOCKINGS)
    .where({ deleted: _.neq(true), state: 'NEED_WASH' })
    .field({ _openid: true, brand: true, color: true })
    .limit(1000)
    .get()
  const map = {}
  res.data.forEach(function (row) {
    if (!row._openid) return
    if (!map[row._openid]) map[row._openid] = { count: 0, sample: '' }
    map[row._openid].count += 1
    if (!map[row._openid].sample) map[row._openid].sample = (row.brand || '') + '·' + (row.color || '')
  })
  return map
}

/** 久未穿目标：IN_USE 且 lastWorn 超过 n 天（或从未穿过） */
async function idleTargets(days) {
  const limitIso = new Date(Date.now() - days * 86400000).toISOString()
  const res = await db
    .collection(COL_STOCKINGS)
    .where({ deleted: _.neq(true), state: 'IN_USE' })
    .field({ _openid: true, brand: true, color: true, lastWorn: true })
    .limit(1000)
    .get()
  const map = {}
  res.data.forEach(function (row) {
    if (!row._openid) return
    const last = String(row.lastWorn || '')
    if (last && last > limitIso) return
    if (!map[row._openid]) map[row._openid] = { count: 0, sample: '' }
    map[row._openid].count += 1
    if (!map[row._openid].sample) map[row._openid].sample = (row.brand || '') + '·' + (row.color || '')
  })
  return map
}

/** 用当前真实数据拼一条待洗提醒的 data（字段名需与模板一致，可按后台模板字段改） */
/** 微信 time 类型要求「2026年12月8日 20:00」这种中文格式 */
function cnTime(ms) {
  const t = new Date(ms + 8 * 3600000)
  const y = t.getUTCFullYear()
  const m = t.getUTCMonth() + 1
  const d = t.getUTCDate()
  const hh = String(t.getUTCHours()).padStart(2, '0')
  const mm = String(t.getUTCMinutes()).padStart(2, '0')
  return y + '年' + m + '月' + d + '日 ' + hh + ':' + mm
}

function washData(info) {
  // 模板字段：道具名称 = {{thing1.DATA}}、到期时间 = {{time2.DATA}}、数量 = {{number5.DATA}}
  return {
    thing1: { value: String(info.sample || '衣橱里的丝袜').slice(0, 20) },
    time2: { value: cnTime(Date.now() + 3 * 86400000) },
    number5: { value: Number(info.count) || 1 }
  }
}

function idleData(info, days) {
  return {
    thing1: { value: String(info.sample || '衣橱里的丝袜').slice(0, 20) },
    time2: { value: cnTime(Date.now() + 7 * 86400000) },
    number5: { value: Number(info.count) || 1 }
  }
}

/** 定时任务入口：给每个符合条件的用户发提醒（每人每天每条最多一次） */
async function remind(event) {
  const days = Math.max(7, Math.min(365, Number(event.days) || 60))
  const result = { wash: [], idle: [] }
  const wash = await washTargets()
  for (const openid of Object.keys(wash)) {
    const info = wash[openid]
    result.wash.push(
      await send(openid, 'wash', { page: 'pages/bills/bills?state=NEED_WASH', data: washData(info) })
    )
  }
  const idle = await idleTargets(days)
  for (const openid of Object.keys(idle)) {
    const info = idle[openid]
    result.idle.push(await send(openid, 'idle', { page: 'pages/bills/bills', data: idleData(info, days) }))
  }
  return result
}

/** 调试用：返回当前模板配置与目标数量，不实际发送 */
async function preview(event) {
  const days = Math.max(7, Math.min(365, Number(event.days) || 60))
  const wash = await washTargets()
  const idle = await idleTargets(days)
  const firstWash = Object.keys(wash)[0]
  return {
    templates: { wash: !!templateOf('wash'), idle: !!templateOf('idle'), feedback: !!templateOf('feedback') },
    washTargets: Object.keys(wash).length,
    idleTargets: Object.keys(idle).length,
    sampleWashData: firstWash ? washData(wash[firstWash]) : null
  }
}

const HANDLERS = { save: save, send: send, remind: remind, preview: preview, quota: quota }

exports.main = async function (event) {
  const traceId = makeTraceId()
  const wxContext = cloud.getWXContext()
  const openid = wxContext.OPENID || ''
  // 定时触发器（config.json 的 daily-remind）不会带 action，只带 Type='Timer'
  const isTimer = !!event && (event.Type === 'Timer' || event.type === 'Timer' || !!event.triggerName)
  const action = String((event && event.action) || (isTimer ? 'remind' : ''))
  const handler = Object.prototype.hasOwnProperty.call(HANDLERS, action) ? HANDLERS[action] : null
  if (!handler) return { code: 400, msg: '未知 action：' + action, traceId: traceId }
  try {
    let data
    if (action === 'save') {
      if (!openid) return { code: 401, msg: '缺少用户身份', traceId: traceId }
      data = await save(openid, event)
    } else if (action === 'send') {
      // 只允许给自己发；批量/定时走 remind
      if (!openid) return { code: 401, msg: '缺少用户身份', traceId: traceId }
      data = await send(openid, String(event.kind || ''), event)
    } else if (action === 'preview') {
      data = await preview(event)
    } else if (action === 'quota') {
      if (!openid) return { code: 401, msg: '缺少用户身份', traceId: traceId }
      data = await quota(event, openid)
    } else {
      data = await remind(event)
    }
    return { code: 0, data: data, traceId: traceId }
  } catch (err) {
    return { code: 500, msg: String((err && err.message) || err), traceId: traceId }
  }
}
