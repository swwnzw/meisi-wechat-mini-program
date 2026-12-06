// cloudfunctions/admin/index.js — 开发者后台云函数：反馈管理、数据概览与异常巡检
// 仅开发者本人可用：云函数内维护 openid 白名单（本地 config.local.js 或环境变量 ADMIN_OPENIDS），
// 客户端无法把自己加进白名单；所有动作在服务端二次校验，普通用户即使打开页面也只能看到「无权限」。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const COL_STOCKINGS = 'stockings'
const COL_EVENTS = 'events'
const COL_USERS = 'users'
const COL_FEEDBACK = 'feedbacks'
const COL_DICTS = 'dicts'

const STATUSES = ['new', 'processing', 'done']
const REPLY_MAX = 300
const PAGE_MAX = 50
const DAY_MS = 24 * 60 * 60 * 1000

// 管理员白名单：优先本地 config.local.js（已 gitignore，不进入公开仓库），也支持环境变量 ADMIN_OPENIDS（逗号分隔）
const LOCAL_ADMINS = (function () {
  try {
    const local = require('./config.local')
    return (local && local.openids) || []
  } catch (err) {
    return []
  }
})()
const ENV_ADMINS = String(process.env.ADMIN_OPENIDS || '')
  .split(',')
  .map(function (item) { return item.trim() })
  .filter(function (item) { return item.length > 0 })
const ADMINS = LOCAL_ADMINS.concat(ENV_ADMINS).filter(function (item, index, list) {
  return list.indexOf(item) === index
})

/**
 * 统一成功返回。
 * @param {object} data 业务数据
 * @returns {{code:number, data:object}} 统一结构
 */
function ok(data) {
  return { code: 0, data: data || {} }
}
/**
 * 统一失败返回。
 * @param {number} code 业务码
 * @param {string} msg 提示文案
 * @returns {{code:number, msg:string}} 统一结构
 */
function fail(code, msg) {
  return { code: code, msg: msg }
}
/**
 * 清洗单行文本：去零宽/控制字符、去 HTML、压缩空白并截断。
 * @param {*} value 原始值
 * @param {number} max 最大长度
 * @returns {string} 清洗后的文本
 */
function cleanText(value, max) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}
/**
 * 脱敏 openid：保留前 4 位与后 4 位，中间固定星号。
 * @param {string} openid 微信用户标识
 * @returns {string} 脱敏后的标识
 */
function maskOpenid(openid) {
  const text = String(openid || '')
  if (!text) return ''
  if (text.length <= 8) return text.slice(0, 2) + '****'
  return text.slice(0, 4) + '****' + text.slice(-4)
}
/**
 * 判断集合是否不存在（首次使用时懒创建依赖该判断）。
 * @param {Error} err 云数据库错误
 * @returns {boolean} true 表示集合不存在
 */
function isMissingCollection(err) {
  const msg = String((err && (err.errMsg || err.message)) || '')
  return msg.indexOf('-502005') >= 0 || msg.indexOf('collection not exists') >= 0
}
/**
 * 安全计数：集合不存在时按 0 处理。
 * @param {string} name 集合名
 * @param {object} [where] 查询条件
 * @returns {Promise<number>} 条数
 */
async function safeCount(name, where) {
  try {
    const query = where ? db.collection(name).where(where) : db.collection(name)
    const res = await query.count()
    return Number(res.total || 0)
  } catch (err) {
    if (isMissingCollection(err)) return 0
    throw err
  }
}
/**
 * 安全查询：集合不存在时返回空数组。
 * @param {string} name 集合名
 * @param {object} where 查询条件
 * @param {string} orderField 排序字段
 * @param {number} limit 条数
 * @returns {Promise<object[]>} 数据列表
 */
async function safeQuery(name, where, orderField, limit) {
  try {
    let query = db.collection(name).where(where)
    if (orderField) query = query.orderBy(orderField, 'desc')
    const res = await query.limit(limit).get()
    return res.data || []
  } catch (err) {
    if (isMissingCollection(err)) return []
    throw err
  }
}
/**
 * 校验当前 openid 是否管理员。
 * @param {string} openid 微信用户标识
 * @returns {boolean} true 表示是管理员
 */
function isAdmin(openid) {
  return !!openid && ADMINS.indexOf(openid) >= 0
}
/**
 * 管理员身份自检：返回是否管理员、脱敏标识与白名单是否已配置，供客户端决定是否放行。
 * @param {object} event 未使用
 * @param {string} openid 当前用户
 * @returns {Promise<object>} 身份信息
 */
async function whoami(event, openid) {
  return ok({
    isAdmin: isAdmin(openid),
    maskedOpenid: maskOpenid(openid),
    adminsConfigured: ADMINS.length > 0,
    adminCount: ADMINS.length
  })
}
/**
 * 数据概览：用户数、档案/事件/反馈总量与今日、近 7 天新增。
 * @returns {Promise<object>} 概览数据
 */
async function overview() {
  const now = Date.now()
  const todayStart = new Date(new Date(now).toISOString().slice(0, 10) + 'T00:00:00.000Z')
  const todayIso = todayStart.toISOString()
  const weekIso = new Date(now - 7 * DAY_MS).toISOString()
  const todayNumber = todayStart.getTime()
  const weekNumber = now - 7 * DAY_MS

  const deleted = _.neq(true)
  const results = await Promise.all([
    safeCount(COL_USERS),
    safeCount(COL_STOCKINGS),
    safeCount(COL_STOCKINGS, { deleted: deleted, state: _.neq('RETIRED') }),
    safeCount(COL_STOCKINGS, { deleted: deleted, state: 'RETIRED' }),
    safeCount(COL_STOCKINGS, { deleted: true }),
    safeCount(COL_EVENTS),
    safeCount(COL_USERS, { createdAt: _.gte(todayIso) }),
    safeCount(COL_STOCKINGS, { createdAt: _.gte(todayIso) }),
    safeCount(COL_EVENTS, { createdAt: _.gte(todayIso) }),
    safeCount(COL_USERS, { createdAt: _.gte(weekIso) }),
    safeCount(COL_STOCKINGS, { createdAt: _.gte(weekIso) }),
    safeCount(COL_FEEDBACK, { createdAt: _.gte(todayNumber) }),
    safeCount(COL_FEEDBACK, { createdAt: _.gte(weekNumber) }),
    safeCount(COL_FEEDBACK, { status: 'new' }),
    safeCount(COL_FEEDBACK, { status: 'processing' }),
    safeCount(COL_FEEDBACK, { status: 'done' })
  ])
  const users = results[0]
  const stockings = results[1]
  const active = results[2]
  const retired = results[3]
  const stockRows = await safeQuery(COL_STOCKINGS, {}, '', 500)
  const withImage = stockRows.filter(function (row) { return Array.isArray(row.images) && row.images.length > 0 }).length
  const trash = results[4]
  const events = results[5]
  const fbAll = results[13] + results[14] + results[15]
  return ok({
    users: users,
    stockings: { all: stockings, active: active, retired: retired, trash: trash, withImage: withImage },
    events: events,
    feedbacks: { all: fbAll, new: results[13], processing: results[14], done: results[15] },
    today: { users: results[6], stockings: results[7], events: results[8], feedbacks: results[11] },
    week: { users: results[9], stockings: results[10], feedbacks: results[12] },
    env: String(process.env.TCB_ENV || process.env.SCF_NAMESPACE || '').slice(0, 40),
    checkedAt: now
  })
}
/**
 * 反馈列表：按状态筛选、分页返回，同时返回各状态总数。
 * @param {object} event { status, page, pageSize }
 * @returns {Promise<object>} 列表与统计
 */
async function feedbackList(event) {
  const status = STATUSES.indexOf(event.status) >= 0 ? event.status : ''
  const page = Math.max(1, parseInt(event.page, 10) || 1)
  const pageSize = Math.min(PAGE_MAX, Math.max(1, parseInt(event.pageSize, 10) || 20))
  const where = status ? { status: status } : {}
  const rows = await safeQuery(COL_FEEDBACK, where, 'createdAt', pageSize)
  const counts = await Promise.all([
    safeCount(COL_FEEDBACK),
    safeCount(COL_FEEDBACK, { status: 'new' }),
    safeCount(COL_FEEDBACK, { status: 'processing' }),
    safeCount(COL_FEEDBACK, { status: 'done' })
  ])
  return ok({
    page: page,
    pageSize: pageSize,
    hasMore: rows.length >= pageSize,
    list: rows.map(function (row) {
      return {
        id: row._id,
        content: row.content || '',
        contact: row.contact || '',
        version: row.version || '',
        device: row.device || '',
        page: row.page || '',
        status: row.status || 'new',
        reply: row.reply || '',
        openidMasked: maskOpenid(row._openid),
        createdAt: row.createdAt || 0,
        createdAtText: row.createdAtText || new Date(Number(row.createdAt || 0)).toISOString()
      }
    }),
    counts: { all: counts[0], new: counts[1], processing: counts[2], done: counts[3] }
  })
}
/**
 * 更新反馈状态或回复内容（状态：new/processing/done，回复最多 300 字）。
 * @param {object} event { id, status, reply }
 * @param {string} openid 管理员标识（记录处理人）
 * @returns {Promise<object>} 更新后的反馈
 */
async function feedbackUpdate(event, openid) {
  const id = cleanText(event.id, 64)
  if (!id) return fail(400, '缺少反馈 id')
  const patch = { updatedAt: Date.now(), handledBy: maskOpenid(openid) }
  if (event.status !== undefined) {
    const status = cleanText(event.status, 20)
    if (STATUSES.indexOf(status) < 0) return fail(400, '不支持的状态')
    patch.status = status
    if (status !== 'new') patch.readAt = new Date().toISOString()
  }
  if (event.reply !== undefined) patch.reply = cleanText(event.reply, REPLY_MAX)
  const res = await db.collection(COL_FEEDBACK).where({ _id: id }).update({ data: patch })
  if (!res || !res.stats || !res.stats.updated) return fail(404, '反馈不存在或没有变化')
  return ok({ id: id, updated: res.stats.updated, patch: patch })
}
/**
 * 删除一条反馈（需 confirm=DELETE-FEEDBACK 二次确认）。
 * @param {object} event { id, confirm }
 * @returns {Promise<object>} 删除结果
 */
async function feedbackRemove(event) {
  if (cleanText(event.confirm, 40) !== 'DELETE-FEEDBACK') return fail(400, '缺少确认参数')
  const id = cleanText(event.id, 64)
  if (!id) return fail(400, '缺少反馈 id')
  const res = await db.collection(COL_FEEDBACK).where({ _id: id }).remove()
  return ok({ removed: res && res.stats ? res.stats.removed : 0 })
}
/**
 * 数据巡检：测试档案数量、事件与档案的孤儿关联、图片一致性、反馈积压。
 * @returns {Promise<object>} 巡检结果
 */
async function dataAudit() {
  const deleted = _.neq(true)
  const testBrand = db.RegExp({ regexp: '^T-|CHK|测试', options: 'i' })
  const testCount = await safeCount(COL_STOCKINGS, { brand: testBrand })
  const feedbacksNew = await safeCount(COL_FEEDBACK, { status: 'new' })

  // 孤儿事件：事件里的 stockingId 在档案表中已不存在（抽样最近 200 条事件）
  const events = await safeQuery(COL_EVENTS, {}, 'createdAt', 200)
  const stockRows = await safeQuery(COL_STOCKINGS, {}, 'createdAt', 500)
  const ids = {}
  stockRows.forEach(function (row) { ids[row._id] = true })
  let orphanEvents = 0
  events.forEach(function (row) {
    if (row.stockingId && !ids[row.stockingId]) orphanEvents++
  })
  // 有标识但图片为空的档案（hasImage 与 images 不一致）
  let imageMismatch = 0
  stockRows.forEach(function (row) {
    const images = Array.isArray(row.images) ? row.images.filter(function (item) {
      return item && String(item.fileID || '').indexOf('cloud://') === 0
    }) : []
    if (!!row.hasImage !== images.length > 0) imageMismatch++
  })
  const activeCount = await safeCount(COL_STOCKINGS, { deleted: deleted, state: _.neq('RETIRED') })
  return ok({
    testStockings: testCount,
    eventsScanned: events.length,
    orphanEvents: orphanEvents,
    imageMismatch: imageMismatch,
    feedbacksNew: feedbacksNew,
    activeCount: activeCount,
    auditedAt: Date.now()
  })
}
/**
 * 清理测试数据：删除品牌以 T- 开头或含 CHK/测试 的档案及其事件（需 confirm=CLEAN-TEST），
 * 并顺带清掉自测时新增的字典项（value 以 PROBE/TEST 开头或含「探针」）。
 * @param {object} event { confirm }
 * @returns {Promise<object>} 清理结果
 */
async function cleanupTest(event) {
  if (cleanText(event.confirm, 40) !== 'CLEAN-TEST') return fail(400, '缺少确认参数')
  const testBrand = db.RegExp({ regexp: '^T-|CHK|测试', options: 'i' })
  const rows = await db.collection(COL_STOCKINGS).where({ brand: testBrand }).limit(100).get()
  const list = rows.data || []
  let removedStockings = 0
  let removedEvents = 0
  for (let i = 0; i < list.length; i++) {
    const id = list[i]._id
    const ev = await db.collection(COL_EVENTS).where({ stockingId: id }).remove()
    removedEvents += ev && ev.stats ? ev.stats.removed : 0
    const st = await db.collection(COL_STOCKINGS).where({ _id: id }).remove()
    removedStockings += st && st.stats ? st.stats.removed : 0
  }
  let removedDicts = 0
  try {
    const dictRows = await db.collection(COL_DICTS)
      .where({ value: db.RegExp({ regexp: '^(PROBE|TEST|T-)|探针', options: 'i' }) })
      .limit(100)
      .get()
    const dictList = (dictRows && dictRows.data) || []
    for (let j = 0; j < dictList.length; j++) {
      const d = await db.collection(COL_DICTS).where({ _id: dictList[j]._id }).remove()
      removedDicts += d && d.stats ? d.stats.removed : 0
    }
  } catch (err) {
    // 集合不存在时忽略，不影响档案清理结果
    removedDicts = removedDicts
  }
  return ok({
    removedStockings: removedStockings,
    removedEvents: removedEvents,
    removedDicts: removedDicts,
    scanned: list.length
  })
}
/**
 * 图片合规检测记录（#16 消息推送回调是否生效的自检入口）。
 * @param {object} event { limit }
 * @returns {Promise<object>} { list, counts }
 */
async function mediaChecks(event) {
  const limit = Math.min(50, Math.max(1, Number((event && event.limit) || 20)))
  let rows = []
  try {
    const res = await db.collection('media_checks')
      .orderBy('createdAt', 'desc').limit(limit).get()
    rows = res.data || []
  } catch (err) {
    return ok({ list: [], counts: { pending: 0, pass: 0, risky: 0 }, missing: true })
  }
  const counts = { pending: 0, pass: 0, risky: 0 }
  const list = rows.map((row) => {
    const status = String(row.status || 'pending')
    if (counts[status] !== undefined) counts[status] += 1
    return {
      id: row._id,
      status: status,
      suggest: String(row.suggest || ''),
      label: Number(row.label || 0),
      traceId: String(row.traceId || ''),
      createdAt: String(row.createdAt || ''),
      updatedAt: String(row.updatedAt || ''),
      pushedBack: Boolean(row.updatedAt && row.updatedAt !== row.createdAt)
    }
  })
  return ok({ list: list, counts: counts, missing: false })
}

// 动作白名单：用 hasOwnProperty 判断，避免原型链属性被当成 action
const HANDLERS = {
  whoami: whoami,
  overview: overview,
  feedbackList: feedbackList,
  feedbackUpdate: feedbackUpdate,
  feedbackRemove: feedbackRemove,
  dataAudit: dataAudit,
  cleanupTest: cleanupTest,
  mediaChecks: mediaChecks
}
/**
 * 云函数入口：取微信身份 → 管理员校验 → 分发 action → 统一异常兜底。
 * @param {object} event 小程序入参（必须含 action）
 * @returns {Promise<object>} 统一结构 { code, data } / { code, msg }
 */

// 把未预期异常写入 ops_errors，供 monitor 云函数聚合后推送到企业微信群机器人（写入失败不影响主流程）
async function reportOpsError(fn, action, openid, err) {
  try {
    await db.collection('ops_errors').add({ data: {
      _openid: 'system', fn: fn, action: String(action || '').slice(0, 40),
      msg: String((err && (err.errMsg || err.message)) || err || 'unknown').slice(0, 400),
      at: Date.now(), sent: false
    } })
  } catch (e) {}
}

async function __handler(event) {
  const wxContext = cloud.getWXContext()
  const openid = wxContext && wxContext.OPENID ? wxContext.OPENID : ''
  if (!openid) return fail(401, '未获取到登录身份，请重新进入小程序')
  const action = cleanText(event && event.action, 20) || 'whoami'
  if (!Object.prototype.hasOwnProperty.call(HANDLERS, action)) return fail(400, '不支持的操作类型')
  // whoami 永远可调用（客户端据此决定是否显示后台）；其余动作必须是管理员
  if (action !== 'whoami' && !isAdmin(openid)) {
    return fail(403, ADMINS.length > 0 ? '当前账号没有开发者权限' : '尚未配置开发者白名单（云函数 admin 的 config.local.js 或环境变量 ADMIN_OPENIDS）')
  }
  try {
    return await HANDLERS[action](event || {}, openid)
  } catch (err) {
    const errText = String((err && (err.errMsg || err.message)) || err)
    console.error('[admin] 处理失败 action=' + action + ' err=' + errText)
    // 未预期异常记录结构化日志后抛出：云开发「错误次数」才会增长，告警才能触发
    console.error(JSON.stringify({ level: 'error', fn: 'admin', action: action, openid: maskOpenid(openid), err: errText.slice(0, 300), at: new Date().toISOString() }))
      await reportOpsError('admin', action, openid, err)
    throw err
  }
}

// 统一入口：每个响应都补 traceId（异常也带上），便于对着云函数日志排查
function __traceId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}

exports.main = async function (event) {
  const traceId = __traceId()
  try {
    const result = await __handler(event)
    if (result && typeof result === "object") return Object.assign({}, result, { traceId: result.traceId || traceId })
    return result
  } catch (err) {
    console.error("[admin] 未捕获异常", traceId, err && err.message)
    return { code: 500, msg: "服务器开小差了，请稍后再试", traceId: traceId }
  }
}
