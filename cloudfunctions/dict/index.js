// 文件职责：字典云函数（云开发函数 dict）——维护用户自建的 8 类字典项（品牌/颜色/风格/材质/渠道/尺码/季节/场景）。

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

// 路由入口：exports.main 按 event.action 分发：list 查询（可按 category 过滤）、add 新增，默认 list。
// 鉴权方式：以 cloud.getWXContext().OPENID 作为唯一数据边界，查询与写入都强制带 _openid，未取到身份返回 401；
// 按 action 做单实例内存限流（写 60 次/读 240 次每分钟），写入前做内容安全检测。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const COL_DICTS = 'dicts'
const CATEGORIES = ['brand', 'color', 'style', 'material', 'channel', 'size', 'season', 'scenario']
const PAGE = 100
const MAX_LOOP = 10
const VALUE_MAX = 20
const RATE_WINDOW_MS = 60 * 1000
const RATE_WRITE_MAX = 60
const RATE_READ_MAX = 240
const RATE_KEY_MAX = 2000
const rateBuckets = new Map()
// 统一成功响应包装（code=0 + data）
function ok(data) {
  return { code: 0, data: data }
}
/**
 * 统一失败响应包装。
 * @param {number} code 业务错误码（400/401/403/429/500）
 * @param {string} msg 面向用户的提示文案
 * @returns {object} { code, msg }
 */
function fail(code, msg) {
  return { code: code, msg: msg }
}
// 返回当前时间的 ISO 字符串（写入 createdAt）
function nowIso() { return new Date().toISOString() }
/**
 * 清洗用户文本：转字符串 → trim → 按 max 截断，null/undefined 返回空串。
 * @param {*} value 原始输入
 * @param {number} [max] 最大长度，默认 100
 * @returns {string} 清洗后的文本
 */
function cleanText(value, max) {
  if (value === undefined || value === null) return ''
  return String(value).trim().slice(0, max || 100)
}
// 打码 openid 后再写日志，避免日志中泄露用户身份
function maskOpenid(openid) {
  if (!openid) return 'anonymous'
  const text = String(openid)
  return text.length <= 8 ? text.slice(0, 2) + '****' : text.slice(0, 4) + '****' + text.slice(-4)
}
/**
 * 生成可安全写日志的错误摘要：把错误文本中的明文 openid 替换为打码值，并截断到 300 字符。
 * @param {*} err 原始错误
 * @param {string} [openid] 当前用户身份，用于脱敏替换
 * @returns {string} 脱敏后的错误文本
 */
function sanitizeError(err, openid) {
  const text = String((err && (err.errMsg || err.message || err)) || '')
  const masked = openid && text.indexOf(String(openid)) >= 0 ? text.split(String(openid)).join(maskOpenid(openid)) : text
  return masked.slice(0, 300)
}
// 判断错误是否为「集合不存在」，用于返回创建集合的提示而非通用异常
function isMissingCollection(err) {
  const msg = String((err && (err.errMsg || err.message)) || '')
  return msg.indexOf('-502005') >= 0 || msg.indexOf('collection not exists') >= 0 || msg.indexOf('DATABASE_COLLECTION_NOT_EXIST') >= 0
}
/**
 * 单实例内存限流桶：按 action + openid 分桶，60 秒窗口内 add 最多 60 次、其他读操作最多 240 次，超限拒绝。
 * 仅约束当前实例内存（不跨实例共享）；桶数量超上限时先清理过期 key，必要时整体清空。
 * @param {string} openid 微信用户身份
 * @param {string} action 本次操作名（add / list，决定限流阈值）
 * @returns {boolean} true 放行，false 超限拒绝
 */
function allowRate(openid, action) {
  const key = action + ':' + openid
  const max = action === 'add' ? RATE_WRITE_MAX : RATE_READ_MAX
  const now = Date.now()
  const stamps = (rateBuckets.get(key) || []).filter(function (t) { return now - t < RATE_WINDOW_MS })
  if (stamps.length >= max) {
    rateBuckets.set(key, stamps)
    return false
  }
  stamps.push(now)
  rateBuckets.set(key, stamps)
  if (rateBuckets.size > RATE_KEY_MAX) {
    rateBuckets.forEach(function (list, k) {
      const fresh = list.filter(function (t) {
        return now - t < RATE_WINDOW_MS
      })
      if (fresh.length) rateBuckets.set(k, fresh)
      else rateBuckets.delete(k)
    })
    if (rateBuckets.size > RATE_KEY_MAX) rateBuckets.clear()
  }
  return true
}
// 用户自建字典项也要做内容安全检测（与 stocking 的失败开放策略一致）
async function checkContent(openid, text) {
  const content = cleanText(text, 2000)
  if (!content) return ''
  try {
    const res = await cloud.openapi.security.msgSecCheck({ version: 2, scene: 2, openid: openid, content: content })
    const suggest = res && res.result ? res.result.suggest : ''
    if (suggest === 'risky') return '内容包含违规信息，请修改后再提交'
    if (suggest === 'review') return '内容需要人工审核，请调整后再提交'
  } catch (err) {
    const errCode = err && err.errCode !== undefined ? err.errCode : (err && err.code)
    const errMsg = String((err && (err.errMsg || err.message)) || '')
    if (errCode === 87014 || errMsg.indexOf('87014') >= 0 || errMsg.indexOf('risky') >= 0) {
      return '内容包含违规信息，请修改后再提交'
    }
    console.warn('[dict] 内容安全检测不可用（失败开放）：openid=' + maskOpenid(openid) +
      ' err=' + sanitizeError(err, openid))
  }
  return ''
}
// 输出前剥离 _openid，避免用户身份回传前端
function stripPrivate(doc) {
  const out = {}
  Object.keys(doc || {}).forEach(function (key) {
    if (key !== '_openid') out[key] = doc[key]
  })
  return out
}
// 分页读取本人全部字典项（每页 100、最多 10 页，按 sortOrder 升序）
async function fetchAll(openid) {
  const all = []
  let skip = 0
  for (let i = 0; i < MAX_LOOP; i++) {
    const res = await db.collection(COL_DICTS)
      .where({ _openid: openid }).orderBy('sortOrder', 'asc').skip(skip).limit(PAGE).get()
    all.push.apply(all, res.data)
    if (res.data.length < PAGE) break
    skip += PAGE
  }
  return all
}
/**
 * 查询字典：可选按 category 过滤（白名单校验），不传则返回分组 map + 全量 items 供前端使用。
 * @param {object} event 小程序入参，可选 category
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { category, list, total } 或 { map, items, total, categories }
 */
async function list(event, openid) {
  const raw = await fetchAll(openid)
  const items = raw.map(stripPrivate)
  const category = cleanText(event.category, 20)
  if (category) {
    if (CATEGORIES.indexOf(category) < 0) return fail(400, '未知字典分类：' + category)
    const filtered = items.filter(function (item) {
      return item.category === category
    })
    return ok({ category: category, list: filtered, total: filtered.length })
  }
  const map = {}
  CATEGORIES.forEach(function (key) { map[key] = [] })
  items.forEach(function (item) {
    if (!map[item.category]) map[item.category] = []
    map[item.category].push(item.value)
  })
  return ok({ map: map, items: items, total: items.length, categories: CATEGORIES })
}
/**
 * 新增字典项：校验分类与值长度 → 内容安全检测 → 同分类同值去重（重复时直接返回已有项）
 * → 追加到该分类末尾（sortOrder 递增）并写库。
 * @param {object} event 小程序入参，含 category 与 value
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { item, duplicated }；duplicated 表示是否已存在
 */
async function add(event, openid) {
  const category = cleanText(event.category, 20)
  const value = cleanText(event.value, 200)
  if (CATEGORIES.indexOf(category) < 0) return fail(400, '未知字典分类：' + category)
  if (!value) return fail(400, '字典值不能为空')
  if (value.length > VALUE_MAX) return fail(400, '字典值不能超过 ' + VALUE_MAX + ' 个字符')
  const contentMsg = await checkContent(openid, value)
  if (contentMsg) return fail(403, contentMsg)
  const exist = await db.collection(COL_DICTS)
    .where({ _openid: openid, category: category, value: value }).limit(1).get()
  if (exist.data && exist.data.length) return ok({ item: stripPrivate(exist.data[0]), duplicated: true })
  const maxRes = await db.collection(COL_DICTS)
    .where({ _openid: openid, category: category }).orderBy('sortOrder', 'desc').limit(1).get()
  const sortOrder = maxRes.data && maxRes.data.length ? (maxRes.data[0].sortOrder || 0) + 1 : 0
  const doc = { _openid: openid, category: category, value: value, sortOrder: sortOrder, createdAt: nowIso() }
  const addRes = await db.collection(COL_DICTS).add({ data: doc })
  return ok({ item: Object.assign({ _id: addRes._id }, stripPrivate(doc)), duplicated: false })
}
/**
 * 云函数入口：校验微信身份 → 规范化 event → 校验 action（仅 list/add）→ 按 action 限流 → 统一异常兜底。
 * @param {object} event 小程序入参，action 为 list 或 add（默认 list）
 * @returns {Promise<object>} 统一响应 { code, data } 或 { code, msg }
 */
async function __handler(event) {
  const openid = cloud.getWXContext().OPENID
  if (!openid) return fail(401, '未获取到微信用户身份，请在小程序内调用')
  if (!event || typeof event !== 'object') event = {}
  const action = cleanText(event.action, 20) || 'list'
  if (action !== 'list' && action !== 'add') return fail(400, '未知操作')
  if (!allowRate(openid, action)) {
    console.warn('[dict] 触发限流 action=' + action + ' openid=' + maskOpenid(openid))
    return fail(429, '操作过于频繁，请稍后再试')
  }
  try {
    return action === 'list' ? await list(event, openid) : await add(event, openid)
  } catch (err) {
    console.error('[dict] action=' + action + ' 失败 openid=' + maskOpenid(openid) +
      ' err=' + sanitizeError(err, openid))
    if (isMissingCollection(err)) return fail(500, '云数据库集合不存在，请先创建 dicts 集合')
    // 未预期异常记录结构化日志后抛出：云开发「错误次数」才会增长，告警才能触发
    console.error(JSON.stringify({ level: 'error', fn: 'dict', action: action, openid: maskOpenid(openid), err: sanitizeError(err, openid), at: new Date().toISOString() }))
      await reportOpsError('dict', action, openid, err)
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
    console.error("[dict] 未捕获异常", traceId, err && err.message)
    return { code: 500, msg: "服务器开小差了，请稍后再试", traceId: traceId }
  }
}
