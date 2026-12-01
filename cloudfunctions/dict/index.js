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
const RATE_KEY_MAX = 2000
const rateBuckets = new Map()
function ok(data) {
  return { code: 0, data: data }
}
function fail(code, msg) {
  return { code: code, msg: msg }
}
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
function allowRate(openid, action) {
  const key = action + ':' + openid
  const now = Date.now()
  const stamps = (rateBuckets.get(key) || []).filter(function (t) { return now - t < RATE_WINDOW_MS })
  if (stamps.length >= RATE_WRITE_MAX) {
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
async function list(event, openid) {
  const items = await fetchAll(openid)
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
async function add(event, openid) {
  const category = cleanText(event.category, 20)
  const value = cleanText(event.value, 200)
  if (CATEGORIES.indexOf(category) < 0) return fail(400, '未知字典分类：' + category)
  if (!value) return fail(400, '字典值不能为空')
  if (value.length > VALUE_MAX) return fail(400, '字典值不能超过 ' + VALUE_MAX + ' 个字符')
  const exist = await db.collection(COL_DICTS)
    .where({ _openid: openid, category: category, value: value }).limit(1).get()
  if (exist.data && exist.data.length) return ok({ item: exist.data[0], duplicated: true })
  const maxRes = await db.collection(COL_DICTS)
    .where({ _openid: openid, category: category }).orderBy('sortOrder', 'desc').limit(1).get()
  const sortOrder = maxRes.data && maxRes.data.length ? (maxRes.data[0].sortOrder || 0) + 1 : 0
  const doc = { _openid: openid, category: category, value: value, sortOrder: sortOrder, createdAt: nowIso() }
  const addRes = await db.collection(COL_DICTS).add({ data: doc })
  return ok({ item: Object.assign({ _id: addRes._id }, doc), duplicated: false })
}
exports.main = async function (event) {
  const openid = cloud.getWXContext().OPENID
  if (!openid) return fail(401, '未获取到微信用户身份，请在小程序内调用')
  if (!event || typeof event !== 'object') event = {}
  const action = cleanText(event.action, 20) || 'list'
  if (action !== 'list' && action !== 'add') return fail(400, '未知操作：' + action)
  if (action === 'add' && !allowRate(openid, action)) {
    console.warn('[dict] 触发限流 action=' + action + ' openid=' + maskOpenid(openid))
    return fail(429, '操作过于频繁，请稍后再试')
  }
  try {
    return action === 'list' ? await list(event, openid) : await add(event, openid)
  } catch (err) {
    console.error('[dict] action=' + action + ' 失败 openid=' + maskOpenid(openid) +
      ' err=' + sanitizeError(err, openid))
    if (isMissingCollection(err)) return fail(500, '云数据库集合不存在，请先创建 dicts 集合')
    return fail(500, '服务异常，请稍后重试')
  }
}
