// 文件职责：图片内容安全云函数（云开发函数 mediacheck）——把用户上传的档案图片送微信内容安全异步检测，
// 并接收微信的检测结果消息推送（wxa_media_check），命中违规时删除云存储文件、记录处置结果。
// 鉴权方式：submit 由小程序内调用，身份取 cloud.getWXContext().OPENID；消息推送入口由微信侧调用，按 TraceId 幂等处理。
// 设计取舍：图片接口官方只保留异步 mediaCheckAsync（同步 imgSecCheck 已停止维护且限制 750×1334 / 1MB），
// 因此这里采用「先入库 pending → 异步结果回写 → 违规删文件」的链路，检测结果落 media_checks 集合便于留存与人工复核。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const COL_CHECKS = 'media_checks'
const COL_STOCKINGS = 'stockings'
const IMAGE_MAX = 9
const FILEID_MAX = 500
const RATE_WINDOW_MS = 60 * 1000
const RATE_MAX = 30
const RATE_KEY_MAX = 2000
const rateBuckets = new Map()
/**
 * 单实例内存限流桶：同一 openid 每分钟最多提交 30 次图片检测，超限直接拒绝。
 * 仅约束当前实例内存（不跨实例共享）；桶数量超上限时清理过期 key，防止内存无界增长。
 * @param {string} openid 微信用户身份
 * @returns {boolean} true 放行，false 超限拒绝
 */
function allowRate(openid) {
  const key = 'mediacheck:' + openid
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
// 打码 openid 后再写日志，避免日志中泄露用户身份
function maskOpenid(openid) {
  if (!openid) return 'anonymous'
  const text = String(openid)
  return text.length <= 8 ? text.slice(0, 2) + '****' : text.slice(0, 4) + '****' + text.slice(-4)
}
// 返回当前时间的 ISO 字符串
function nowIso() { return new Date().toISOString() }
// 判断错误是否为「集合不存在」（集合懒创建，首次调用时自动建）
function isMissingCollection(err) {
  const msg = String((err && (err.errMsg || err.message)) || '')
  return msg.indexOf('-502005') >= 0 || msg.indexOf('collection not exists') >= 0 || msg.indexOf('DATABASE_COLLECTION_NOT_EXIST') >= 0
}
// 懒创建集合：不存在时创建一次，已存在则忽略错误
async function ensureCollection() {
  try {
    await db.createCollection(COL_CHECKS)
  } catch (err) {
    if (!isMissingCollection(err)) {
      const msg = String((err && (err.errMsg || err.message)) || '')
      if (msg.indexOf('already exists') < 0 && msg.indexOf('ALREADY_EXISTS') < 0) return
    }
  }
}
/**
 * 提交检测：把刚上传到云存储的图片送 mediaCheckAsync，逐张写 pending 记录。
 * 异步接口只接受公网 URL，因此先 getTempFileURL 换临时链接（默认 30 分钟有效，足够接口拉取）。
 * @param {object} event 小程序入参，含 fileIDs（1–9 个本环境 cloud:// 文件 ID）
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { pending, skipped } 或 { code, msg }
 */
async function submit(event, openid) {
  const input = Array.isArray(event.fileIDs) ? event.fileIDs : []
  const ids = []
  for (let i = 0; i < input.length && ids.length < IMAGE_MAX; i++) {
    const fileID = typeof input[i] === 'string' ? input[i].trim() : ''
    if (fileID.indexOf('cloud://') !== 0 || fileID.length > FILEID_MAX) continue
    if (ids.indexOf(fileID) < 0) ids.push(fileID)
  }
  if (!ids.length) return { code: 400, msg: '缺少要检测的图片' }
  await ensureCollection()
  const urls = await cloud.getTempFileURL({ fileList: ids })
  const map = {}
  ;(urls.fileList || []).forEach(function (row) {
    if (row && row.fileID && row.tempFileURL) map[row.fileID] = row.tempFileURL
  })
  let pending = 0
  let skipped = 0
  for (let i = 0; i < ids.length; i++) {
    const fileID = ids[i]
    const mediaUrl = map[fileID]
    if (!mediaUrl) { skipped += 1; continue }
    try {
      const res = await cloud.openapi.security.mediaCheckAsync({
        mediaUrl: mediaUrl, mediaType: 2, version: 2, scene: 4, openid: openid
      })
      const traceId = res && (res.traceId || res.trace_id)
      if (!traceId) { skipped += 1; continue }
      await db.collection(COL_CHECKS).add({
        data: {
          _openid: openid, fileID: fileID, traceId: String(traceId), status: 'pending',
          suggest: '', label: 0, createdAt: nowIso(), updatedAt: nowIso()
        }
      })
      pending += 1
    } catch (err) {
      skipped += 1
      console.warn('[mediacheck] 提交失败 openid=' + maskOpenid(openid) + ' fileID=' + fileID +
        ' err=' + String((err && (err.errMsg || err.message)) || err).slice(0, 200))
    }
  }
  return { code: 0, data: { pending: pending, skipped: skipped } }
}
/**
 * 读取本人图片检测状态：返回 { fileID: status } 映射，供客户端过滤违规图片、展示「检测中」。
 * @param {object} event 小程序入参，可含 fileIDs 限定查询范围
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { status: { fileID: 'pending'|'pass'|'review'|'risky' } }
 */
async function status(event, openid) {
  const ids = Array.isArray(event.fileIDs) ? event.fileIDs.filter(function (id) {
    return typeof id === 'string' && id.indexOf('cloud://') === 0
  }).slice(0, IMAGE_MAX) : []
  const where = { _openid: openid }
  if (ids.length) where.fileID = db.command.in(ids)
  try {
    const res = await db.collection(COL_CHECKS).where(where).orderBy('createdAt', 'desc').limit(100).get()
    const out = {}
    ;(res.data || []).forEach(function (row) {
      if (row && row.fileID && !out[row.fileID]) out[row.fileID] = row.status || 'pending'
    })
    return { code: 0, data: { status: out } }
  } catch (err) {
    if (isMissingCollection(err)) return { code: 0, data: { status: {} } }
    throw err
  }
}
/**
 * 处理微信推送的检测结果：按 trace_id 幂等更新 media_checks，命中 risky 时删除云存储文件。
 * 微信要求 5 秒内返回成功，因此只做必要写操作；找不到记录（非本应用/已清理）也直接返回成功。
 * @param {object} event 微信消息推送体（MsgType=event、Event=wxa_media_check）
 * @returns {Promise<object>} { errcode: 0 }
 */
async function onPush(event) {
  const traceId = String(event.TraceId || event.trace_id || '')
  const result = event.result || event.Result || {}
  const suggest = String(result.suggest || event.suggest || '').toLowerCase() || 'pass'
  const label = Number(result.label || event.label || 0) || 0
  // 每次收到推送都留一条日志：排查「记录一直 pending」时，先看这里有没有日志，即可区分「微信没推」和「推了但没匹配上」
  console.log(JSON.stringify({
    level: 'info', fn: 'mediacheck', action: 'onPush', traceId: traceId, suggest: suggest,
    label: label, hasResult: !!result, at: nowIso()
  }))
  if (!traceId) return { errcode: 0 }
  try {
    const res = await db.collection(COL_CHECKS).where({ traceId: traceId }).limit(1).get()
    const doc = (res.data || [])[0]
    if (!doc) {
      console.warn('[mediacheck] 推送未匹配记录 traceId=' + traceId)
      return { errcode: 0 }
    }
    if (doc.status && doc.status !== 'pending') return { errcode: 0 }
    const patch = { status: suggest === 'risky' || suggest === 'review' ? suggest : 'pass', suggest: suggest, label: label, updatedAt: nowIso() }
    await db.collection(COL_CHECKS).doc(doc._id).update({ data: patch })
    if (patch.status === 'risky') {
      try {
        await cloud.deleteFile({ fileList: [doc.fileID] })
        await db.collection(COL_CHECKS).doc(doc._id).update({ data: { fileDeletedAt: nowIso() } })
      } catch (err) {
        console.warn('[mediacheck] 删除违规图片失败 fileID=' + doc.fileID + ' err=' + String((err && err.errMsg) || err).slice(0, 200))
      }
      await removeImageFromStockings(doc._openid, doc.fileID)
    }
    return { errcode: 0 }
  } catch (err) {
    console.warn('[mediacheck] 处理推送失败 traceId=' + traceId + ' err=' + String((err && (err.errMsg || err.message)) || err).slice(0, 200))
    return { errcode: 0 }
  }
}
/**
 * 违规图片被删除后，把该 fileID 从用户档案的 images 里摘掉，避免详情页出现裂图。
 * 只处理本人档案（双条件），逐条读改；命中概率极低，不做额外索引依赖。
 * @param {string} openid 图片所属用户
 * @param {string} fileID 已删除的文件 ID
 */
async function removeImageFromStockings(openid, fileID) {
  try {
    const res = await db.collection(COL_STOCKINGS).where({ _openid: openid }).limit(200).get()
    for (let i = 0; i < (res.data || []).length; i++) {
      const item = res.data[i]
      const images = Array.isArray(item.images) ? item.images : []
      const kept = images.filter(function (img) { return !(img && img.fileID === fileID) })
      if (kept.length === images.length) continue
      await db.collection(COL_STOCKINGS).doc(item._id).update({
        data: { images: kept, hasImage: kept.length > 0, updatedAt: nowIso() }
      })
    }
  } catch (err) {
    console.warn('[mediacheck] 回写档案图片失败 openid=' + maskOpenid(openid) + ' err=' + String((err && err.errMsg) || err).slice(0, 200))
  }
}
/**
 * 云函数入口：先判断是否为微信消息推送（wxa_media_check），否则按小程序调用处理 submit / status。
 * @param {object} event 入参
 * @returns {Promise<object>} 业务响应或 { errcode: 0 }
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

exports.main = async function (event) {
  if (!event || typeof event !== 'object') event = {}
  const isPush = event.Event === 'wxa_media_check' || event.MsgType === 'event' && event.TraceId
  if (isPush) return onPush(event)
  const openid = cloud.getWXContext().OPENID
  if (!openid) return { code: 401, msg: '未获取到微信用户身份，请在小程序内调用' }
  const action = event.action === 'status' ? 'status' : 'submit'
  if (action === 'submit' && !allowRate(openid)) {
    return { code: 429, msg: '图片检测提交太频繁，请稍后再试' }
  }
  try {
    if (action === 'status') return await status(event, openid)
    return await submit(event, openid)
  } catch (err) {
    const errText = String((err && (err.errMsg || err.message)) || err).slice(0, 300)
    console.error('[mediacheck] 失败 openid=' + maskOpenid(openid) + ' err=' + errText)
    if (isMissingCollection(err)) return { code: 500, msg: '云数据库集合不存在，请稍后重试' }
    // 未预期异常记录结构化日志后抛出：云开发「错误次数」才会增长，告警才能触发
    console.error(JSON.stringify({ level: 'error', fn: 'mediacheck', action: action, openid: maskOpenid(openid), err: errText, at: new Date().toISOString() }))
      await reportOpsError('mediacheck', action, openid, err)
    throw err
  }
}
