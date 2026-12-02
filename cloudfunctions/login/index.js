const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const COL_USERS = 'users'
function nowIso() { return new Date().toISOString() }
function cleanText(value, max) {
  if (value === undefined || value === null) return ''
  return String(value).trim().slice(0, max || 100)
}
function maskOpenid(openid) {
  if (!openid) return 'anonymous'
  const text = String(openid)
  return text.length <= 8 ? text.slice(0, 2) + '****' : text.slice(0, 4) + '****' + text.slice(-4)
}
function sanitizeError(err, openid) {
  const text = String((err && (err.errMsg || err.message || err)) || '')
  const masked = openid && text.indexOf(String(openid)) >= 0 ? text.split(String(openid)).join(maskOpenid(openid)) : text
  return masked.slice(0, 300)
}
function isMissingCollection(err) {
  const msg = String((err && (err.errMsg || err.message)) || '')
  return msg.indexOf('-502005') >= 0 || msg.indexOf('collection not exists') >= 0 || msg.indexOf('DATABASE_COLLECTION_NOT_EXIST') >= 0
}
exports.main = async function (event) {
  const OPENID = cloud.getWXContext().OPENID
  if (!OPENID) return { code: 401, msg: '未获取到微信用户身份，请在小程序内调用' }
  try {
    const users = db.collection(COL_USERS)
    const res = await users.where({ _openid: OPENID }).limit(1).get()
    const now = nowIso()
    const nickname = cleanText(event && event.nickname, 12)
    const avatarInput = cleanText(event && event.avatarUrl, 500)
    const avatarUrl = (avatarInput.indexOf('cloud://') === 0 || avatarInput.indexOf('https://') === 0) ? avatarInput : ''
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
    return { code: 0, openid: OPENID, user: user }
  } catch (err) {
    console.error('[login] 失败 openid=' + maskOpenid(OPENID) + ' err=' + sanitizeError(err, OPENID))
    if (isMissingCollection(err)) return { code: 500, msg: '云数据库集合不存在，请先创建 users 集合' }
    return { code: 500, msg: '登录失败，请稍后重试' }
  }
}
