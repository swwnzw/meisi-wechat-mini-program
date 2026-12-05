// cloudfunctions/feedback/index.js — 意见反馈云函数：内容筛查 + 提交限流 + 入库
// 设计目标：反馈直接进云端后台（feedbacks 集合），客户端不读；同一用户不能短时间刷屏；
// 内容不合规（广告/链接/刷屏/重复/微信内容安全判定风险）在入库前直接拒绝。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

const COL_FEEDBACK = 'feedbacks'
const CONTENT_MIN = 5
const CONTENT_MAX = 500
const CONTACT_MAX = 60
const PAGE_MAX = 80
const DEVICE_MAX = 120
const VERSION_MAX = 20

// 同一用户两次提交的最小间隔（毫秒）与 24 小时内最多提交次数
const COOLDOWN_MS = 10 * 60 * 1000
const DAILY_MAX = 3
// 24 小时内内容完全相同的重复反馈直接拦截
const DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000

// 广告/招揽/违规内容关键词（不区分大小写）；命中即拒绝
const AD_PATTERNS = [
  /(加|扫|搜|私|进)[\s]*(\u5fae\u4fe1|\u5a01\u4fe1|vx|v\u4fe1|qq|\u7fa4|\u597d\u53cb|\u5ba2\u670d)/i,
  /(\u4ee3\u8d2d|\u5237\u5355|\u8fd4\u5229|\u7801\u5546|\u517c\u804c|\u8d37\u6b3e|\u535a\u5f69|\u8d4c\u535a|\u68cb\u724c|\u88f8\u804a|\u7ea6\u70ae|\u8272\u60c5|\u4e0a\u95e8\u670d\u52a1|\u529e\u8bc1|\u4ee3\u5f00\u53d1\u7968|\u4e8c\u7ef4\u7801|\u626b\u7801\u9886|\u65e5\u8d5a|\u6708\u5165|\u7f51\u8d5a|\u5237\u94bb)/i,
  /(https?:\/\/|www\.|\.cn\/|\.com\/|t\.cn\/)/i
]

/**
 * 统一成功返回：业务码 0 + data 业务数据。
 * @param {object} data 返回给客户端的业务数据
 * @returns {{code:number, data:object}} 统一结构
 */
function ok(data) {
  return { code: 0, data: data || {} }
}
/**
 * 统一失败返回：业务码非 0 + 给用户看的提示文案。
 * @param {number} code 业务码（400 参数/403 内容/429 限流）
 * @param {string} msg 提示文案
 * @param {object} [extra] 额外字段（如剩余秒数）
 * @returns {{code:number, msg:string}} 统一结构
 */
function fail(code, msg, extra) {
  return Object.assign({ code: code, msg: msg }, extra || {})
}
/**
 * 清洗单行文本：去零宽字符与控制字符、去掉 HTML 标签、压缩连续空白。
 * @param {*} value 任意入参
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
 * 拼接设备信息（客户端传入），只保留可打印字符，避免超长或换行污染后台。
 * @param {*} value 客户端传入的设备描述
 * @returns {string} 清洗后的设备描述
 */
function cleanDevice(value) {
  return String(value || '')
    .replace(/[\r\n\t]/g, ' ')
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9 ._·:/-]/g, '')
    .trim()
    .slice(0, DEVICE_MAX)
}
/**
 * 判断集合是否不存在（首次使用时懒创建依赖该判断）。
 * @param {Error} err 云数据库抛出的错误
 * @returns {boolean} true 表示集合不存在
 */
function isMissingCollection(err) {
  const msg = String((err && (err.errMsg || err.message)) || '')
  return msg.indexOf('-502005') >= 0 || msg.indexOf('collection not exists') >= 0
}
/**
 * 内容规则筛查：长度、有效字符、刷屏重复、广告与链接。
 * @param {string} content 清洗后的反馈内容
 * @returns {string} 违规提示文案；空串表示通过
 */
function screenRules(content) {
  const plain = content.replace(/\s/g, '')
  if (plain.length < CONTENT_MIN) return '反馈内容太短，请把情况写清楚一些（至少 ' + CONTENT_MIN + ' 个字）'
  if (plain.length > CONTENT_MAX) return '反馈内容太长了，请精简到 ' + CONTENT_MAX + ' 字以内'
  if (!/[\u4e00-\u9fa5a-zA-Z]/.test(content)) return '反馈内容看不懂，请用文字描述遇到的问题'
  // 同一字符连续重复 10 次以上，或有效字符种类过少，视为刷屏
  if (/(.)\1{9,}/.test(content)) return '请勿提交重复的字符或无意义内容'
  const uniq = new Set(plain.split(''))
  if (plain.length >= 20 && uniq.size / plain.length < 0.12) return '请勿提交重复的字符或无意义内容'
  for (let i = 0; i < AD_PATTERNS.length; i++) {
    if (AD_PATTERNS[i].test(content)) return '内容包含广告、引流或链接，请修改后再提交'
  }
  return ''
}
/**
 * 微信内容安全检测（msgSecCheck v2）：命中违规/需复核直接拒绝；接口不可用时失败开放。
 * @param {string} openid 微信用户身份
 * @param {string} content 待检测文本（内容 + 联系方式 + 设备信息）
 * @returns {Promise<string>} 违规提示文案；空串表示通过
 */
async function checkContentSafe(openid, content) {
  try {
    const res = await cloud.openapi.security.msgSecCheck({ version: 2, scene: 2, openid: openid, content: content.slice(0, 2500) })
    const suggest = res && res.result ? res.result.suggest : ''
    if (suggest === 'risky') return '内容包含不合规信息，请修改后再提交'
    if (suggest === 'review') return '内容需要人工审核，请调整后再提交'
  } catch (err) {
    const errCode = err && err.errCode !== undefined ? err.errCode : (err && err.code)
    const errMsg = String((err && (err.errMsg || err.message)) || '')
    if (errCode === 87014 || errMsg.indexOf('87014') >= 0 || errMsg.indexOf('risky') >= 0) {
      return '内容包含不合规信息，请修改后再提交'
    }
    // 接口不可用（未开通/配额用尽）时不阻断用户反馈
    console.warn('[feedback] 内容安全检测不可用（失败开放）:', errMsg.slice(0, 200))
  }
  return ''
}
/**
 * 读取本人最近的反馈（按创建时间倒序，最多 20 条），用于限流、查重与「最近提交」展示。
 * @param {string} openid 微信用户身份
 * @returns {Promise<object[]>} 最近反馈列表（空集合时返回空数组）
 */
async function recentFeedbacks(openid) {
  try {
    const res = await db.collection(COL_FEEDBACK).where({ _openid: openid })
      .orderBy('createdAt', 'desc').limit(20).get()
    return res.data || []
  } catch (err) {
    if (isMissingCollection(err)) return []
    throw err
  }
}
/**
 * 提交反馈：先校验与限流，再内容筛查（规则 + 微信内容安全），通过后写入 feedbacks 集合。
 * 限流：同一用户 10 分钟内只能提交 1 次，24 小时内最多 3 次，24 小时内内容重复直接拒绝。
 * @param {object} event 小程序入参，含 content/contact/version/device/page
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} 成功返回反馈 id 与提交时间；失败返回业务错误码
 */
async function submit(event, openid) {
  const content = cleanText(event.content, CONTENT_MAX)
  const contact = cleanText(event.contact, CONTACT_MAX)
  const version = cleanText(event.version, VERSION_MAX)
  const device = cleanDevice(event.device)
  const page = cleanText(event.page, PAGE_MAX)

  const ruleMsg = screenRules(content)
  if (ruleMsg) return fail(403, ruleMsg)

  const rows = await recentFeedbacks(openid)
  const now = Date.now()
  const last = rows[0]
  if (last && now - Number(last.createdAt || 0) < COOLDOWN_MS) {
    const wait = Math.ceil((COOLDOWN_MS - (now - Number(last.createdAt))) / 60000)
    return fail(429, '你刚提交过一条反馈，请 ' + wait + ' 分钟后再试', { waitMinutes: wait })
  }
  const dayCount = rows.filter(function (row) { return now - Number(row.createdAt || 0) < DEDUPE_WINDOW_MS }).length
  if (dayCount >= DAILY_MAX) return fail(429, '今天的反馈有点多啦，明天再来吧', { waitMinutes: 0 })
  const same = rows.some(function (row) {
    return row.content === content && now - Number(row.createdAt || 0) < DEDUPE_WINDOW_MS
  })
  if (same) return fail(403, '这条反馈你已经提交过了，不用重复提交')

  const safeMsg = await checkContentSafe(openid, [content, contact, device].join('\n'))
  if (safeMsg) return fail(403, safeMsg)

  const doc = {
    _openid: openid,
    content: content,
    contact: contact,
    version: version,
    device: device,
    page: page,
    status: 'new',
    readAt: '',
    createdAt: now,
    createdAtText: new Date(now).toISOString()
  }
  let res = null
  try {
    res = await db.collection(COL_FEEDBACK).add({ data: doc })
  } catch (err) {
    if (!isMissingCollection(err)) throw err
    // 首次提交时懒创建集合，再写一次
    await db.createCollection(COL_FEEDBACK)
    res = await db.collection(COL_FEEDBACK).add({ data: doc })
  }
  console.log('[feedback] 收到反馈 id=' + res._id + ' 长度=' + content.length + ' 联系方式=' + (contact ? '有' : '无'))
  return ok({ id: res._id, createdAt: now, cooldownMinutes: COOLDOWN_MS / 60000 })
}
/**
 * 查询本人最近一条反馈，用于客户端展示「已提交，等待处理」状态。
 * @param {object} event 小程序入参（未使用）
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} 最近一条反馈的精简字段；没有则返回 null
 */
async function latest(event, openid) {
  const rows = await recentFeedbacks(openid)
  const row = rows[0] || null
  if (!row) return ok({ item: null })
  return ok({
    item: {
      id: row._id,
      content: row.content,
      status: row.status || 'new',
      // 开发者回复（后台处理意见反馈时写入同一条记录），有回复才返回非空
      reply: cleanText(row.reply, 300),
      replyAt: row.readAt || row.updatedAt || '',
      createdAt: row.createdAt,
      createdAtText: row.createdAtText || new Date(Number(row.createdAt || 0)).toISOString()
    }
  })
}
/**
 * 删除本人全部反馈（仅测试清理用，需要 confirm=DELETE-MY-FEEDBACK 二次确认）。
 * @param {object} event 小程序入参，confirm 必须为 DELETE-MY-FEEDBACK
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} 删除条数
 */
async function removeMine(event, openid) {
  if (cleanText(event.confirm, 40) !== 'DELETE-MY-FEEDBACK') return fail(400, '缺少确认参数')
  try {
    const res = await db.collection(COL_FEEDBACK).where({ _openid: openid }).remove()
    return ok({ removed: res && res.stats ? res.stats.removed : 0 })
  } catch (err) {
    if (isMissingCollection(err)) return ok({ removed: 0 })
    throw err
  }
}
// 动作白名单：用 hasOwnProperty 判断，避免原型链上的属性被当成 action
const HANDLERS = { submit: submit, latest: latest, removeMine: removeMine }
/**
 * 云函数入口：取微信身份 → 分发 action → 统一异常兜底。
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
  const action = cleanText(event && event.action, 20) || 'submit'
  if (!Object.prototype.hasOwnProperty.call(HANDLERS, action)) return fail(400, '不支持的操作类型')
  try {
    return await HANDLERS[action](event || {}, openid)
  } catch (err) {
    const errText = String((err && (err.errMsg || err.message)) || err)
    console.error('[feedback] 处理失败 action=' + action + ' err=' + errText)
    // 未预期异常记录结构化日志后抛出：云开发「错误次数」才会增长，告警才能触发
    console.error(JSON.stringify({ level: 'error', fn: 'feedback', action: action, openid: maskOpenid(openid), err: errText.slice(0, 300), at: new Date().toISOString() }))
      await reportOpsError('feedback', action, openid, err)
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
    console.error("[feedback] 未捕获异常", traceId, err && err.message)
    return { code: 500, msg: "服务器开小差了，请稍后再试", traceId: traceId }
  }
}
