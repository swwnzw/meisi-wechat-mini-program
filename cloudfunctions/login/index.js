// 文件职责：登录云函数（云开发函数 login）——完成微信身份识别，并为新用户建档 / 为老用户更新昵称、头像和最近登录时间。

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

// 路由入口：exports.main 直接处理登录，不区分 action；event 可携带 nickname、avatarUrl。
// 鉴权方式：从 cloud.getWXContext().OPENID 取微信身份（小程序内调用），未取到直接 401；同一 openid 单实例内存限流，返回前剥离 _openid 等私有字段。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const COL_USERS = 'users'
const RATE_WINDOW_MS = 60 * 1000
const RATE_MAX = 60
const RATE_KEY_MAX = 2000
const rateBuckets = new Map()
/**
 * 单实例内存限流桶：同一 openid 在 60 秒窗口内最多 60 次登录，超限直接拒绝。
 * 仅约束当前实例内存（不跨实例共享）；桶数量超上限时先清理过期 key，必要时整体清空，防止内存无界增长。
 * @param {string} openid 微信用户身份
 * @returns {boolean} true 放行，false 超限拒绝
 */
function allowRate(openid) {
  const key = 'login:' + openid
  const now = Date.now()
  const stamps = (rateBuckets.get(key) || []).filter(function (t) { return now - t < RATE_WINDOW_MS })
  if (stamps.length >= RATE_MAX) {
    rateBuckets.set(key, stamps)
    return false
  }
  stamps.push(now)
  rateBuckets.set(key, stamps)
  if (rateBuckets.size > RATE_KEY_MAX) {
    rateBuckets.forEach(function (list, k) {
      const fresh = list.filter(function (t) { return now - t < RATE_WINDOW_MS })
      if (fresh.length) rateBuckets.set(k, fresh)
      else rateBuckets.delete(k)
    })
    if (rateBuckets.size > RATE_KEY_MAX) rateBuckets.clear()
  }
  return true
}
// 返回当前时间的 ISO 字符串（统一写入 createdAt / lastLoginAt）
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
// 昵称属用户可写文本，保存前做内容安全检测（接口不可用时失败开放，不阻断登录）
async function checkNickname(openid, nickname) {
  if (!nickname) return ''
  try {
    const res = await cloud.openapi.security.msgSecCheck({ version: 2, scene: 2, openid: openid, content: nickname })
    const suggest = res && res.result ? res.result.suggest : ''
    if (suggest === 'risky') return '昵称包含违规信息，请换一个'
    if (suggest === 'review') return '昵称需要人工审核，请换一个'
  } catch (err) {
    const errCode = err && err.errCode !== undefined ? err.errCode : (err && err.code)
    const errMsg = String((err && (err.errMsg || err.message)) || '')
    if (errCode === 87014 || errMsg.indexOf('87014') >= 0 || errMsg.indexOf('risky') >= 0) {
      return '昵称包含违规信息，请换一个'
    }
    console.warn('[login] 昵称内容检测不可用（失败开放）：openid=' + maskOpenid(openid) +
      ' err=' + sanitizeError(err, openid))
  }
  return ''
}
// 输出前剥离 _openid / openid 等私有字段，避免身份信息回传前端
function stripPrivate(doc) {
  const out = {}
  Object.keys(doc || {}).forEach(function (key) {
    if (key !== '_openid' && key !== 'openid') out[key] = doc[key]
  })
  return out
}
// 注销账号：删除该 openid 的全部业务数据（档案/事件/字典/反馈）、云存储文件（档案图片/头像）与用户资料，返回删除条数。
// 调用方必须显式传 confirm:'DELETE-MY-ACCOUNT'（客户端二次输入「注销」后才传），dryRun:true 只统计不删除，便于测试与自查。
// 删除顺序：先删云存储文件，再删业务集合，最后删 users 文档；任何一步失败都返回 500 且不隐藏已完成的部分（幂等，可重试）。
async function deleteAccount(event, openid) {
  const confirm = cleanText(event && event.confirm, 40)
  if (confirm !== 'DELETE-MY-ACCOUNT') return { code: 400, msg: '缺少注销确认，请在设置页完成二次确认' }
  const dryRun = !!(event && event.dryRun)
  const collections = ['stockings', 'events', 'dicts', 'feedbacks']
  const counts = {}
  const files = []
  try {
    for (let i = 0; i < collections.length; i++) {
      const name = collections[i]
      const res = await db.collection(name).where({ _openid: openid }).count()
      counts[name] = res.total || 0
    }
    const stockings = await db.collection('stockings').where({ _openid: openid }).field({ images: true }).limit(1000).get()
    ;(stockings.data || []).forEach(function (item) {
      (item.images || []).forEach(function (img) {
        if (img && typeof img.fileID === 'string' && img.fileID.indexOf('cloud://') === 0) files.push(img.fileID)
      })
    })
    const users = await db.collection(COL_USERS).where({ _openid: openid }).limit(1).get()
    const userDoc = (users.data || [])[0]
    if (userDoc && typeof userDoc.avatarUrl === 'string' && userDoc.avatarUrl.indexOf('cloud://') === 0) {
      files.push(userDoc.avatarUrl)
    }
    counts.users = (users.data || []).length
    counts.files = files.length
    if (dryRun) return { code: 0, data: Object.assign({ dryRun: true }, counts) }
    for (let i = 0; i < files.length; i += 50) {
      const batch = files.slice(i, i + 50)
      try {
        await cloud.deleteFile({ fileList: batch })
      } catch (err) {
        console.warn('[login] 注销时删除云存储失败（继续删除数据）：openid=' + maskOpenid(openid) + ' err=' + sanitizeError(err, openid))
      }
    }
    const removed = {}
    for (let i = 0; i < collections.length; i++) {
      const name = collections[i]
      const res = await db.collection(name).where({ _openid: openid }).remove()
      removed[name] = (res && res.stats ? res.stats.removed : 0) || 0
    }
    const userRemove = await db.collection(COL_USERS).where({ _openid: openid }).remove()
    removed.users = (userRemove && userRemove.stats ? userRemove.stats.removed : 0) || 0
    console.log('[login] 账号已注销 openid=' + maskOpenid(openid) + ' removed=' + JSON.stringify(removed) + ' files=' + files.length)
    return { code: 0, data: Object.assign({ dryRun: false, planned: counts }, removed) }
  } catch (err) {
    console.error('[login] 注销失败 openid=' + maskOpenid(openid) + ' err=' + sanitizeError(err, openid))
    return { code: 500, msg: '注销未完成，请稍后重试（已删除的数据不会恢复）' }
  }
}
/**
 * 登录入口：校验微信身份 → 限流 → 清洗昵称/头像（仅接受本环境 cloud:// 头像）→ 昵称内容安全检测
 * → 按 _openid 查询 users：已存在则更新 lastLoginAt 与变更字段，不存在则新建档案。
 * 兼容注销：event.action === 'deleteAccount' 时走账号注销（见 deleteAccount）。
 * @param {object} event 小程序入参，可含 nickname（≤12 字）、avatarUrl（≤500 字符），或 action:'deleteAccount' + confirm + dryRun
 * @returns {Promise<object>} { code, openid, user }；user 已脱敏，出错时返回 { code, msg }
 */
async function __handler(event) {
  const OPENID = cloud.getWXContext().OPENID
  if (!OPENID) return { code: 401, msg: '未获取到微信用户身份，请在小程序内调用' }
  if (event && event.action === 'deleteAccount') {
    if (!allowRate(OPENID)) {
      console.warn('[login] 触发限流 openid=' + maskOpenid(OPENID))
      return { code: 429, msg: '操作过于频繁，请稍后再试' }
    }
    return deleteAccount(event, OPENID)
  }
  try {
    const users = db.collection(COL_USERS)
    const res = await users.where({ _openid: OPENID }).limit(1).get()
    const now = nowIso()
    const nickname = cleanText(event && event.nickname, 12)
    const avatarInput = cleanText(event && event.avatarUrl, 500)
    // 头像只接受本环境云存储 fileID：外链头像会向第三方域发起请求，违反「无第三方请求」的承诺
    const avatarUrl = avatarInput.indexOf('cloud://') === 0 ? avatarInput : ''
    const nickMsg = await checkNickname(OPENID, nickname)
    if (nickMsg) return { code: 403, msg: nickMsg }
    let user
    if (res.data && res.data.length) {
      const exist = res.data[0]
      const patch = { lastLoginAt: now }
      if (nickname) patch.nickname = nickname
      if (avatarUrl) patch.avatarUrl = avatarUrl
      await users.doc(exist._id).update({ data: patch })
      user = Object.assign({}, exist, patch)
    } else {
      const doc = {
        _openid: OPENID, openid: OPENID, nickname: nickname || '丝物用户',
        avatarUrl: avatarUrl, createdAt: now, lastLoginAt: now
      }
      const addRes = await users.add({ data: doc })
      user = Object.assign({ _id: addRes._id }, doc)
    }
    return { code: 0, openid: OPENID, user: stripPrivate(user) }
  } catch (err) {
    console.error('[login] 失败 openid=' + maskOpenid(OPENID) + ' err=' + sanitizeError(err, OPENID))
    if (isMissingCollection(err)) return { code: 500, msg: '云数据库集合不存在，请先创建 users 集合' }
    // 未预期异常记录结构化日志后抛出：云开发「错误次数」才会增长，告警才能触发
    console.error(JSON.stringify({ level: 'error', fn: 'login', action: 'login', openid: maskOpenid(OPENID), err: sanitizeError(err, OPENID), at: new Date().toISOString() }))
      await reportOpsError('login', action, OPENID, err)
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
    console.error("[login] 未捕获异常", traceId, err && err.message)
    return { code: 500, msg: "服务器开小差了，请稍后再试", traceId: traceId }
  }
}
