const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const COL_DICTS = 'dicts'
const COLLECTIONS = ['users', 'stockings', 'events', 'dicts']
const PAGE = 100
const MAX_LOOP = 10
const DEFAULTS = {
  brand: ['浪莎', '南极人', '猫人', '恒源祥', '宝娜斯', '梦娜', '俞兆林', '北极绒'],
  color: ['黑色', '肉色', '灰色', '白色', '咖啡色', '藏青色', '酒红色', '肤色'],
  style: ['连裤袜', '长筒袜', '短袜', '船袜', '吊带袜', '踩脚袜', '九分裤', '五分裤'],
  material: ['锦纶', '氨纶', '棉', '天鹅绒', '包芯丝', '冰丝', '莫代尔', '羊毛'],
  channel: ['淘宝', '京东', '实体店', '拼多多', '代购', '抖音', '唯品会', '天猫'],
  size: ['S-M', 'M-L', 'L-XL', '均码', '定制'],
  season: ['春', '夏', '秋', '冬', '通用'],
  scenario: ['日常通勤', '正式场合', '运动', '秋冬保暖', '家居', '其他']
}
function nowIso() { return new Date().toISOString() }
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
const RATE_WINDOW_MS = 60 * 1000
const RATE_MAX = 60
const RATE_KEY_MAX = 2000
const rateBuckets = new Map()
function allowRate(openid) {
  const key = 'seed:' + openid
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
async function fetchExisting(openid) {
  const all = []
  let skip = 0
  for (let i = 0; i < MAX_LOOP; i++) {
    const res = await db.collection(COL_DICTS).where({ _openid: openid }).skip(skip).limit(PAGE).get()
    all.push.apply(all, res.data)
    if (res.data.length < PAGE) break
    skip += PAGE
  }
  return all
}
async function ensureCollections() {
  const created = []
  if (typeof db.createCollection !== 'function') return created
  for (let i = 0; i < COLLECTIONS.length; i++) {
    try {
      await db.createCollection(COLLECTIONS[i])
      created.push(COLLECTIONS[i])
    } catch (err) {
    }
  }
  return created
}
exports.main = async function () {
  const openid = cloud.getWXContext().OPENID
  if (!openid) {
    return { code: 401, msg: '未获取到微信用户身份，请在小程序内调用（或在控制台手动初始化数据）' }
  }
  if (!allowRate(openid)) {
    console.warn('[seed] 触发限流 openid=' + maskOpenid(openid))
    return { code: 429, msg: '操作过于频繁，请稍后再试' }
  }
  try {
    const createdCollections = await ensureCollections()
    const existing = await fetchExisting(openid)
    const seen = {}
    existing.forEach(function (item) {
      seen[item.category + '|' + item.value] = true
    })
    const now = nowIso()
    let inserted = 0
    let total = existing.length
    const categories = Object.keys(DEFAULTS)
    for (let c = 0; c < categories.length; c++) {
      const category = categories[c]
      const values = DEFAULTS[category]
      for (let i = 0; i < values.length; i++) {
        const value = values[i]
        const key = category + '|' + value
        if (seen[key]) continue
        await db.collection(COL_DICTS).add({
          data: { _openid: openid, category: category, value: value, sortOrder: i, createdAt: now, seeded: true }
        })
        seen[key] = true
        inserted += 1
        total += 1
      }
    }
    return {
      code: 0,
      data: { inserted: inserted, total: total, categories: categories.length, createdCollections: createdCollections, seededAt: now }
    }
  } catch (err) {
    console.error('[seed] 失败 openid=' + maskOpenid(openid) + ' err=' + sanitizeError(err, openid))
    if (isMissingCollection(err)) return { code: 500, msg: '云数据库集合不存在，请先创建 dicts 集合' }
    return { code: 500, msg: '初始化字典失败，请稍后重试' }
  }
}
