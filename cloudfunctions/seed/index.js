// 文件职责：字典种子云函数（云开发函数 seed）——为当前用户在 dicts 集合写入 8 类默认字典项，已存在的项会跳过（幂等，可重复调用）。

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

// 路由入口：exports.main 无 action，调用一次即执行初始化；也可在云开发控制台手动触发。
// 鉴权方式：以 cloud.getWXContext().OPENID 作为数据归属（未取到身份返回 401），数据只写本人名下，并按 openid 做单实例内存限流。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const COL_DICTS = 'dicts'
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
// 返回当前时间的 ISO 字符串（统一写入 createdAt / seededAt）
function nowIso() { return new Date().toISOString() }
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
const RATE_WINDOW_MS = 60 * 1000
const RATE_MAX = 60
const RATE_KEY_MAX = 2000
const rateBuckets = new Map()
/**
 * 单实例内存限流桶：同一 openid 在 60 秒窗口内最多 60 次初始化，超限直接拒绝。
 * 仅约束当前实例内存（不跨实例共享）；桶数量超上限时先清理过期 key，必要时整体清空。
 * @param {string} openid 微信用户身份
 * @returns {boolean} true 放行，false 超限拒绝
 */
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
// 分页读取本人已有字典项（每页 100、最多 10 页），用于去重判断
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
/**
 * 初始化入口：读取已有字典项 → 按 category|value 去重 → 只补写缺失的默认值，
 * 重复调用不会产生重复项（副作用：向 dicts 集合批量新增文档）。
 * @returns {Promise<object>} { code, data:{ inserted, total, categories, seededAt } }
 */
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
      data: { inserted: inserted, total: total, categories: categories.length, seededAt: now }
    }
  } catch (err) {
    console.error('[seed] 失败 openid=' + maskOpenid(openid) + ' err=' + sanitizeError(err, openid))
    if (isMissingCollection(err)) return { code: 500, msg: '云数据库集合不存在，请先创建 dicts 集合' }
    // 未预期异常记录结构化日志后抛出：云开发「错误次数」才会增长，告警才能触发
    console.error(JSON.stringify({ level: 'error', fn: 'seed', action: 'seed', openid: maskOpenid(openid), err: sanitizeError(err, openid), at: new Date().toISOString() }))
      await reportOpsError('seed', action, openid, err)
    throw err
  }
}
