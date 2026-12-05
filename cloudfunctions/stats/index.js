// 文件职责：统计云函数（云开发函数 stats）——为首页与统计页提供只读聚合：概览、状态分布、维度分布、月度趋势、成本与待办。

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

// 路由入口：exports.main 按 event.action 分发（overview/states/dimension/trend/cost/todos/snapshot/home，默认 overview）。
// 鉴权方式：以 cloud.getWXContext().OPENID 作为唯一数据边界，所有查询强制带 _openid（且排除回收站），未取到身份返回 401；
// 读接口做单实例内存限流，避免脚本刷统计消耗数据库配额。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const COL_STOCKINGS = 'stockings'
const COL_EVENTS = 'events'
const STATES = ['NEW', 'IN_USE', 'NEED_WASH', 'DAMAGED', 'RETIRED']
const DIM_FIELDS = ['brand', 'color', 'style', 'material', 'channel', 'size', 'season', 'scenario']
const PERIODS = ['all', 'month', 'year', 'days90']
const CHUNK = 100
const FETCH_LIMIT = 5000
const IDLE_DAYS = 90
const HOME_RECENT = 3
// 签到（连续穿着）窗口：日历展示最近 90 天，事件最多读 400 条 wear
const CHECKIN_DAYS = 90
const CHECKIN_LIMIT = 400
const TZ_OFFSET_MS = 8 * 60 * 60 * 1000
const RATE_WINDOW_MS = 60 * 1000
const RATE_READ_MAX = 600
const RATE_KEY_MAX = 2000
const rateBuckets = new Map()
const FIELDS = {
  states: ['state'],
  trend: ['price', 'purchaseDate', 'createdAt'],
  cost: ['brand', 'color', 'style', 'price', 'wearCount'],
  usage: ['brand', 'color', 'style', 'state', 'wearCount', 'lastWorn', 'damageCount'],
  radar: ['brand', 'color', 'style', 'material', 'season', 'scenario', 'channel', 'size'],
  todos: ['brand', 'color', 'style', 'state', 'price', 'purchaseDate', 'lastWorn', 'wearCount', 'damageCount', 'createdAt']
}
const SNAPSHOT_FIELDS = ['state', 'price', 'purchaseDate', 'createdAt', 'wearCount', 'washCount', 'lastWorn', 'damageCount', 'brand', 'color', 'style', 'material', 'scenario', 'season', 'channel', 'size']
const RECENT_FIELDS = {
  _id: true,
  brand: true,
  color: true,
  style: true,
  state: true,
  price: true,
  createdAt: true,
  purchaseDate: true,
  images: true
}
// 统一成功响应包装（code=0 + data）
function ok(data) {
  return { code: 0, data: data }
}
/**
 * 统一失败响应包装。
 * @param {number} code 业务错误码（400/401/429/500）
 * @param {string} msg 面向用户的提示文案
 * @returns {object} { code, msg }
 */
function fail(code, msg) {
  return { code: code, msg: msg }
}
/**
 * 清洗文本：转字符串 → trim → 按 max 截断，null/undefined 返回空串。
 * @param {*} value 原始输入
 * @param {number} [max] 最大长度，默认 100
 * @returns {string} 清洗后的文本
 */
function cleanText(value, max) {
  if (value === undefined || value === null) return ''
  return String(value).trim().slice(0, max || 100)
}
/**
 * 解析整数：非法输入返回兜底值，避免 NaN 参与统计计算。
 * @param {*} value 原始输入
 * @param {number} fallback 解析失败时的兜底值
 * @returns {number} 解析结果或兜底值
 */
function toInt(value, fallback) {
  const n = parseInt(value, 10)
  return isNaN(n) ? fallback : n
}
/**
 * 把数值限制在 [min, max] 区间内（用于 months/limit 等入参夹取）。
 * @param {number} n 原始数值
 * @param {number} min 下限
 * @param {number} max 上限
 * @returns {number} 夹取后的数值
 */
function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n))
}
// 转数值：非法或空值一律按 0 处理，统计不因脏数据中断
function num(value) {
  const n = parseFloat(value)
  return isNaN(n) ? 0 : n
}
// 保留两位小数（金额展示用，先加 EPSILON 规避浮点误差）
function round2(value) {
  return Math.round((num(value) + Number.EPSILON) * 100) / 100
}
// 两位补零（用于拼 YYYY-MM 形式的月份 key）
function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}
// 打码 openid 后再写日志，避免日志中泄露用户身份
function maskOpenid(openid) {
  if (!openid) return 'anonymous'
  const text = String(openid)
  if (text.length <= 8) return text.slice(0, 2) + '****'
  return text.slice(0, 4) + '****' + text.slice(-4)
}
/**
 * 生成可安全写日志的错误摘要：把错误文本中的明文 openid 替换为打码值，并截断到 300 字符。
 * @param {*} err 原始错误
 * @param {string} [openid] 当前用户身份，用于脱敏替换
 * @returns {string} 脱敏后的错误文本
 */
function sanitizeError(err, openid) {
  let text = ''
  if (err) text = String(err.errMsg || err.message || err)
  if (openid && text && text.indexOf(String(openid)) >= 0) {
    text = text.split(String(openid)).join(maskOpenid(openid))
  }
  return text.slice(0, 300)
}
// 读接口限流（单实例内存桶），防止脚本高频刷统计接口消耗数据库配额
function allowRate(openid) {
  const key = 'stats:' + openid
  const now = Date.now()
  const stamps = (rateBuckets.get(key) || []).filter(function (t) { return now - t < RATE_WINDOW_MS })
  if (stamps.length >= RATE_READ_MAX) {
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
// 判断错误是否为「集合不存在」，用于返回创建集合的提示而非通用异常
function isMissingCollection(err) {
  const msg = String((err && (err.errMsg || err.message)) || '')
  return msg.indexOf('-502005') >= 0 ||
    msg.indexOf('collection not exists') >= 0 ||
    msg.indexOf('DATABASE_COLLECTION_NOT_EXIST') >= 0
}
// 解析日期字符串（YYYY-MM-DD 或时间串），解析失败返回 null
function parseDate(value) {
  if (!value) return null
  const text = String(value)
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const d = new Date(text + 'T00:00:00')
    return isNaN(d.getTime()) ? null : d
  }
  const d = new Date(text)
  return isNaN(d.getTime()) ? null : d
}
// 提取 YYYY-MM 月份 key，解析失败返回空串
function monthOf(value) {
  if (!value) return ''
  const text = String(value)
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text.slice(0, 7)
  const d = new Date(text)
  if (isNaN(d.getTime())) return ''
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1)
}
// 取档案的统计月份：优先购买日期，缺失时回退创建时间
function itemMonth(item) {
  return monthOf(item.purchaseDate) || monthOf(item.createdAt)
}
// 把任意时间值换算成东八区的 YYYY-MM-DD（签到日历按自然日统计）
function dayKeyOf(value) {
  const d = value instanceof Date ? value : parseDate(value)
  if (!d) return ''
  const shifted = new Date(d.getTime() + TZ_OFFSET_MS)
  return shifted.getUTCFullYear() + '-' + pad2(shifted.getUTCMonth() + 1) + '-' + pad2(shifted.getUTCDate())
}
// 日期 key 加减天数（dayKey 形如 YYYY-MM-DD）
function shiftDay(key, delta) {
  const d = new Date(String(key) + 'T00:00:00Z')
  if (isNaN(d.getTime())) return ''
  d.setUTCDate(d.getUTCDate() + delta)
  return d.toISOString().slice(0, 10)
}
/**
 * 拉取本人最近 400 条穿着事件的日期集合（用于签到日历与连续天数）。
 * 集合不存在时降级为空集合，保证统计页不会因为没建 events 而整页失败。
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { 'YYYY-MM-DD': true }
 */
async function fetchWearDays(openid) {
  const dayMap = {}
  let rows = []
  try {
    const res = await db.collection(COL_EVENTS)
      .where({ _openid: openid, type: 'wear' })
      .field({ createdAt: true })
      .orderBy('createdAt', 'desc')
      .limit(CHECKIN_LIMIT)
      .get()
    rows = (res && res.data) || []
  } catch (err) {
    if (!isMissingCollection(err)) throw err
    console.warn('[stats] events 集合不存在，签到数据降级为空')
    return dayMap
  }
  rows.forEach(function (row) {
    const key = dayKeyOf(row.createdAt)
    if (key) dayMap[key] = true
  })
  return dayMap
}
/**
 * 计算签到指标：累计穿着天数、当前连续天数、最近穿着日期与近 90 天日历。
 * 连续天数允许「今天还没穿但从昨天连续」仍算连续，避免早上一打开就断签。
 * @param {object} dayMap 穿着日期集合 { 'YYYY-MM-DD': true }
 * @returns {object} { totalDays, streak, lastWornDate, calendar }
 */
function buildCheckins(dayMap) {
  const days = Object.keys(dayMap).sort()
  const today = dayKeyOf(new Date())
  let cursor = dayMap[today] ? today : shiftDay(today, -1)
  let streak = 0
  while (cursor && dayMap[cursor]) {
    streak += 1
    cursor = shiftDay(cursor, -1)
  }
  const calendar = []
  for (let i = CHECKIN_DAYS - 1; i >= 0; i -= 1) {
    const key = shiftDay(today, -i)
    calendar.push({ date: key, worn: !!dayMap[key] })
  }
  return {
    totalDays: days.length,
    streak: streak,
    lastWornDate: days.length ? days[days.length - 1] : '',
    calendar: calendar
  }
}
// 生成档案展示标题（品牌 · 颜色 · 风格），全空时回退「未命名档案」
function titleOf(item) {
  const parts = [item.brand, item.color, item.style].filter(function (v) {
    return !!v
  })
  return parts.length ? parts.join(' · ') : '未命名档案'
}
// 压缩档案为列表展示所需的最小字段集（不含 _openid）
function compact(item) {
  return {
    _id: item._id,
    brand: item.brand || '',
    color: item.color || '',
    style: item.style || '',
    state: item.state || '',
    price: round2(item.price || 0),
    purchaseDate: item.purchaseDate || '',
    lastWorn: item.lastWorn || '',
    wearCount: toInt(item.wearCount, 0),
    damageCount: toInt(item.damageCount, 0),
    createdAt: item.createdAt || ''
  }
}
// 把字段名数组转成云数据库 field() 需要的投影对象
function project(fields) {
  const out = {}
  ;(fields || []).forEach(function (key) {
    out[key] = true
  })
  return out
}
/**
 * 分页拉取本人档案：强制排除回收站数据，默认排除已报废；按 createdAt 倒序分批读取，最多 FETCH_LIMIT 条。
 * @param {string} openid 微信用户身份
 * @param {boolean} includeRetired 是否包含「已报废」档案
 * @param {string[]} [fields] 需要读取的字段白名单（为空则取全字段）
 * @returns {Promise<object[]>} 档案数组
 */
async function fetchAll(openid, includeRetired, fields) {
  const where = { _openid: openid, deleted: _.neq(true) }
  if (!includeRetired) where.state = _.neq('RETIRED')
  const projection = fields && fields.length ? project(fields) : null
  const out = []
  let skip = 0
  while (out.length < FETCH_LIMIT) {
    let query = db.collection(COL_STOCKINGS).where(where)
    if (projection) query = query.field(projection)
    const res = await query
      .orderBy('createdAt', 'desc')
      .skip(skip)
      .limit(CHUNK)
      .get()
    out.push.apply(out, res.data)
    if (res.data.length < CHUNK) break
    skip += CHUNK
  }
  return out
}
// 按条件统计条数（只用于回收站角标等计数场景）
async function countWhere(where) {
  const res = await db.collection(COL_STOCKINGS).where(where).count()
  return res.total || 0
}
/**
 * 一次性收集统计所需的全部档案：返回全部（含已报废）、在册（不含已报废）、已报废数量与回收站数量。
 * @param {string} openid 微信用户身份
 * @param {string[]} [extraFields] 额外需要读取的字段（如 lastWorn/damageCount）
 * @returns {Promise<{all: object[], active: object[], retired: number, trashed: number}>} 收集结果
 */
async function collect(openid, extraFields) {
  const fields = SNAPSHOT_FIELDS.concat(extraFields || [])
  const all = await fetchAll(openid, true, fields)
  const active = []
  let retired = 0
  all.forEach(function (item) {
    if (item.state === 'RETIRED') retired += 1
    else active.push(item)
  })
  const trashed = await countWhere({ _openid: openid, deleted: true })
  return { all: all, active: active, retired: retired, trashed: trashed }
}
// 计算闲置天数：以最近穿着/购买/创建时间中最近的时间为基准
function idleDays(item) {
  const d = parseDate(item.lastWorn) || parseDate(item.purchaseDate) || parseDate(item.createdAt)
  if (!d) return 0
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000))
}
// 汇总概览：在册件数、在册金额、含报废总额、本月新增与金额、穿着次数、回收站数量
function buildOverview(collected) {
  const active = collected.active
  const currentMonth = monthOf(new Date().toISOString())
  let totalAmount = 0
  let totalAmountAll = 0
  let monthAmount = 0
  let monthNew = 0
  let wears = 0
  let washes = 0
  active.forEach(function (item) {
    const price = num(item.price)
    totalAmount += price
    if (itemMonth(item) === currentMonth) {
      monthNew += 1
      monthAmount += price
    }
  })
  // 累计穿着/清洗与「累计花费」口径一致：含已报废档案穿过的次数
  collected.all.forEach(function (item) {
    totalAmountAll += num(item.price)
    wears += toInt(item.wearCount, 0)
    washes += toInt(item.washCount, 0)
  })
  const damagedCount = active.filter(function (item) {
    return item.state === 'DAMAGED'
  }).length
  return {
    total: active.length,
    totalAmount: round2(totalAmount),
    totalAmountAll: round2(totalAmountAll),
    monthAmount: round2(monthAmount),
    monthNew: monthNew,
    wears: wears,
    washes: washes,
    damaged: damagedCount,
    totalAll: collected.all.length,
    retired: collected.retired,
    trashed: collected.trashed
  }
}
// 按状态统计分布（固定输出 STATES 中的每个状态，缺省为 0）
function buildStates(items) {
  const countMap = {}
  STATES.forEach(function (key) {
    countMap[key] = 0
  })
  items.forEach(function (item) {
    if (countMap[item.state] === undefined) countMap[item.state] = 0
    countMap[item.state] += 1
  })
  return {
    list: STATES.map(function (key) {
      return { state: key, count: countMap[key] || 0 }
    }),
    total: items.length
  }
}
// 判断档案是否落在统计周期内（all/month/year/days90）
function inPeriod(item, period) {
  if (period === 'all') return true
  const month = itemMonth(item)
  const now = new Date()
  if (period === 'month') return month === monthOf(now.toISOString())
  if (period === 'year') return month.slice(0, 4) === String(now.getFullYear())
  if (period === 'days90') {
    const d = parseDate(item.purchaseDate) || parseDate(item.createdAt)
    return !!d && Date.now() - d.getTime() <= IDLE_DAYS * 86400000
  }
  return true
}
/**
 * 按维度（品牌/颜色/风格等）分组统计：先按周期过滤，再按 count、amount 降序排序并截取前 limit 项。
 * @param {object[]} items 档案数组
 * @param {string} dim 统计维度字段（已由 resolveDim 白名单校验）
 * @param {string} period 统计周期（all/month/year/days90）
 * @param {number} limit 最多返回的分组数
 * @returns {object} { dim, period, list:[{value, count, amount}] }
 */
function buildDimension(items, dim, period, limit) {
  const filtered = items.filter(function (item) {
    return inPeriod(item, period)
  })
  const map = {}
  filtered.forEach(function (item) {
    const value = cleanText(item[dim], 30) || '未填写'
    if (!map[value]) map[value] = { value: value, count: 0, amount: 0 }
    map[value].count += 1
    map[value].amount += num(item.price)
  })
  const list = Object.keys(map)
    .map(function (key) {
      return map[key]
    })
    .sort(function (a, b) {
      if (b.count !== a.count) return b.count - a.count
      return b.amount - a.amount
    })
    .slice(0, limit)
    .map(function (row) {
      return { value: row.value, count: row.count, amount: round2(row.amount) }
    })
  return { dim: dim, period: period, list: list }
}
/**
 * 偏好画像：逐维度统计在册档案的取值分布，各取占比最高的一项，用于「偏好雷达」。
 * 与 buildDimension 不同，这里一次性算全部维度，避免客户端发起 8 次请求。
 * @param {object[]} items 在册档案数组
 * @returns {object} { total, list:[{key,label,value,count,share}] }
 */
function buildRadar(items) {
  const dims = ['brand', 'color', 'style', 'material', 'season', 'scenario', 'channel', 'size']
  const labels = {
    brand: '品牌',
    color: '颜色',
    style: '款式',
    material: '材质',
    season: '季节',
    scenario: '场景',
    channel: '渠道',
    size: '尺码'
  }
  const total = items.length
  const list = []
  dims.forEach(function (dim) {
    const map = {}
    items.forEach(function (item) {
      const value = cleanText(item[dim], 30) || '未填写'
      map[value] = (map[value] || 0) + 1
    })
    const keys = Object.keys(map)
    if (!keys.length) return
    keys.sort(function (a, b) {
      if (map[b] !== map[a]) return map[b] - map[a]
      return a < b ? -1 : 1
    })
    const value = keys[0]
    const count = map[value]
    list.push({
      key: dim,
      label: labels[dim],
      value: value,
      count: count,
      share: total > 0 ? round2((count / total) * 100) : 0
    })
  })
  list.sort(function (a, b) {
    // 「未填写」沉底：否则空值维度会顶到画像最前面
    const blankA = a.value === '未填写'
    const blankB = b.value === '未填写'
    if (blankA !== blankB) return blankA ? 1 : -1
    if (b.share !== a.share) return b.share - a.share
    if (b.count !== a.count) return b.count - a.count
    return a.key < b.key ? -1 : 1
  })
  return { total: total, list: list }
}
/**
 * 生成最近 N 个月的月度趋势：按月份分桶统计件数与金额，缺失月份补 0。
 * @param {object[]} items 档案数组
 * @param {number} months 月份数量（1~24）
 * @returns {object} { list:[{month, label, count, amount}], months }
 */
function buildTrend(items, months) {
  const now = new Date()
  const keys = []
  const buckets = {}
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const key = d.getFullYear() + '-' + pad2(d.getMonth() + 1)
    keys.push(key)
    buckets[key] = { month: key, count: 0, amount: 0 }
  }
  items.forEach(function (item) {
    const key = itemMonth(item)
    if (!buckets[key]) return
    buckets[key].count += 1
    buckets[key].amount += num(item.price)
  })
  return {
    list: keys.map(function (key) {
      return {
        month: key,
        label: parseInt(key.slice(5, 7), 10) + '月',
        count: buckets[key].count,
        amount: round2(buckets[key].amount)
      }
    }),
    months: months
  }
}
// 计算成本：总金额、总穿着次数、平均单次成本、从未穿着数量与单次成本最高/最低排行
function buildCost(items) {
  let totalAmount = 0
  let totalWears = 0
  let neverWorn = 0
  const perWear = []
  items.forEach(function (item) {
    const price = num(item.price)
    const wears = toInt(item.wearCount, 0)
    totalAmount += price
    totalWears += wears
    if (wears <= 0) {
      neverWorn += 1
      return
    }
    perWear.push({
      _id: item._id,
      title: titleOf(item),
      brand: item.brand || '',
      color: item.color || '',
      price: round2(price),
      wearCount: wears,
      cost: round2(price / wears)
    })
  })
  const sorted = perWear.slice().sort(function (a, b) {
    return b.cost - a.cost
  })
  return {
    totalAmount: round2(totalAmount),
    totalWears: totalWears,
    avgCost: totalWears > 0 ? round2(totalAmount / totalWears) : 0,
    neverWorn: neverWorn,
    highest: sorted.slice(0, 5),
    lowest: sorted.slice(-5).reverse()
  }
}
// 汇总使用情况：累计/平均穿着次数、从未穿过、穿得最多 TOP5 与待报废（损耗中）清单
function buildUsage(items) {
  let totalWears = 0
  let neverWorn = 0
  const worn = []
  const damaged = []
  items.forEach(function (item) {
    const wears = toInt(item.wearCount, 0)
    totalWears += wears
    if (wears <= 0) neverWorn += 1
    const row = {
      _id: item._id,
      title: titleOf(item),
      brand: item.brand || '',
      color: item.color || '',
      state: item.state || '',
      wearCount: wears,
      damageCount: toInt(item.damageCount, 0),
      lastWorn: item.lastWorn || ''
    }
    if (wears > 0) worn.push(row)
    if (item.state === 'DAMAGED') damaged.push(row)
  })
  const topWorn = worn.slice().sort(function (a, b) {
    if (b.wearCount !== a.wearCount) return b.wearCount - a.wearCount
    return a.title < b.title ? -1 : (a.title > b.title ? 1 : 0)
  }).slice(0, 5)
  // 待报废清单按最近穿着时间倒序，最容易先看到的排前面
  const pending = damaged.slice().sort(function (a, b) {
    return String(b.lastWorn || '').localeCompare(String(a.lastWorn || ''))
  })
  return {
    total: items.length,
    totalWears: totalWears,
    avgWears: items.length ? round2(totalWears / items.length) : 0,
    neverWorn: neverWorn,
    wornCount: worn.length,
    topWorn: topWorn,
    damaged: {
      count: pending.length,
      list: pending.slice(0, 20)
    }
  }
}
// 汇总待办：待洗、损耗待处理、闲置超 90 天的档案（每类最多返回 20 条）
function buildTodos(items) {
  const wash = items.filter(function (item) {
    return item.state === 'NEED_WASH'
  })
  const damage = items.filter(function (item) {
    return item.state === 'DAMAGED'
  })
  const idle = items
    .filter(function (item) {
      return (item.state === 'NEW' || item.state === 'IN_USE') && idleDays(item) >= IDLE_DAYS
    })
    .map(function (item) {
      return Object.assign(compact(item), { days: idleDays(item) })
    })
    .sort(function (a, b) {
      return b.days - a.days
    })
  return {
    wash: { count: wash.length, list: wash.slice(0, 20).map(compact) },
    damage: { count: damage.length, list: damage.slice(0, 20).map(compact) },
    idle: { count: idle.length, list: idle.slice(0, 20) },
    total: wash.length + damage.length + idle.length
  }
}
// 白名单校验统计维度，非法值回退 brand
function resolveDim(dim) {
  return DIM_FIELDS.indexOf(dim) >= 0 ? dim : 'brand'
}
// 白名单校验统计周期，非法值回退 all
function resolvePeriod(period) {
  return PERIODS.indexOf(period) >= 0 ? period : 'all'
}
/**
 * 概览统计：读取全部档案后汇总在册件数、金额、本月数据与回收站数量。
 * @param {object} event 小程序入参（当前未使用，保留统一签名）
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} 概览数据
 */
async function overview(event, openid) {
  const collected = await collect(openid)
  return ok(buildOverview(collected))
}
/**
 * 状态分布统计：输出每个状态的档案数（用于统计页环形图）。
 * @param {object} event 小程序入参（当前未使用，保留统一签名）
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { list:[{state, count}], total }
 */
async function states(event, openid) {
  const items = await fetchAll(openid, true, FIELDS.states)
  return ok(buildStates(items))
}
/**
 * 维度分布统计：按 dim 维度在指定周期内聚合件数与金额（如各品牌占比）。
 * @param {object} event 小程序入参（dim/period/limit）
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { dim, period, list:[{value, count, amount}] }
 */
async function dimension(event, openid) {
  const dim = resolveDim(event.dim)
  const period = resolvePeriod(event.period)
  const limit = clamp(toInt(event.limit, 10), 1, 50)
  const fields = ['price', 'purchaseDate', 'createdAt', dim]
  const items = await fetchAll(openid, false, fields)
  return ok(buildDimension(items, dim, period, limit))
}
/**
 * 偏好画像：一次返回全部维度的占比最高项，供统计页「偏好雷达」渲染。
 * @param {object} event 小程序入参（当前未使用，保留统一签名）
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { total, list:[{key,label,value,count,share}] }
 */
async function radar(event, openid) {
  const items = await fetchAll(openid, false, FIELDS.radar)
  return ok(buildRadar(items))
}
/**
 * 月度趋势统计：最近 months 个月的新增件数与金额。
 * @param {object} event 小程序入参（months，1~24）
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { list:[{month, label, count, amount}], months }
 */
async function trend(event, openid) {
  const months = clamp(toInt(event.months, 12), 1, 24)
  const items = await fetchAll(openid, false, FIELDS.trend)
  return ok(buildTrend(items, months))
}
/**
 * 成本统计：按穿着次数计算单次成本，给出平均成本与最高/最低排行。
 * @param {object} event 小程序入参（当前未使用，保留统一签名）
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { totalAmount, totalWears, avgCost, neverWorn, highest, lowest }
 */
async function cost(event, openid) {
  const items = await fetchAll(openid, false, FIELDS.cost)
  return ok(buildCost(items))
}
/**
 * 待办统计：汇总待洗、损耗、闲置超 90 天的档案。
 * @param {object} event 小程序入参（当前未使用，保留统一签名）
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { wash, damage, idle, total }
 */
async function todos(event, openid) {
  const items = await fetchAll(openid, false, FIELDS.todos)
  return ok(buildTodos(items))
}
/**
 * 使用情况统计：累计/平均穿着次数、从未穿过数量、穿得最多 TOP5、待报废清单。
 * @param {object} event 小程序入参（当前未使用，保留统一签名）
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { total, totalWears, avgWears, neverWorn, wornCount, topWorn, damaged }
 */
async function usage(event, openid) {
  const items = await fetchAll(openid, false, FIELDS.usage)
  return ok(buildUsage(items))
}
/**
 * 签到统计：连续穿着天数、累计穿着天数、最近穿着日期与近 90 天日历。
 * 数据源为 events 集合的 wear 事件，供统计页日历与成就页复用。
 * @param {object} event 小程序入参（当前未使用，保留统一签名）
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { totalDays, streak, lastWornDate, calendar }
 */
async function checkins(event, openid) {
  const dayMap = await fetchWearDays(openid)
  return ok(buildCheckins(dayMap))
}
/**
 * 快照统计：一次读取同时算出概览、状态分布、趋势、成本、使用情况与维度分布，减少前端多次调用。
 * @param {object} event 小程序入参（dim/period/months/limit）
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { overview, states, trend, cost, usage, dimension }
 */
async function snapshot(event, openid) {
  const dim = resolveDim(event.dim)
  const period = resolvePeriod(event.period)
  const months = clamp(toInt(event.months, 12), 1, 24)
  const limit = clamp(toInt(event.limit, 10), 1, 50)
  const extra = dim === 'brand' ? [] : [dim]
  const collected = await collect(openid, extra)
  const dayMap = await fetchWearDays(openid)
  return ok({
    overview: buildOverview(collected),
    states: buildStates(collected.all),
    trend: buildTrend(collected.active, months),
    cost: buildCost(collected.active),
    usage: buildUsage(collected.active),
    checkins: buildCheckins(dayMap),
    dimension: buildDimension(collected.active, dim, period, limit),
    radar: buildRadar(collected.active)
  })
}
/**
 * 首页聚合：一次返回概览、状态分布、待办与最近 3 条档案，供首页一次性渲染。
 * @param {object} event 小程序入参（当前未使用，保留统一签名）
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { overview, states, todos, recent }
 */
async function home(event, openid) {
  const collected = await collect(openid, ['lastWorn', 'damageCount'])
  const recentRes = await db.collection(COL_STOCKINGS)
    .where({ _openid: openid, deleted: _.neq(true), state: _.neq('RETIRED') })
    .field(RECENT_FIELDS)
    .orderBy('createdAt', 'desc')
    .limit(HOME_RECENT)
    .get()
  return ok({
    overview: buildOverview(collected),
    states: buildStates(collected.all),
    todos: buildTodos(collected.active),
    recent: (recentRes && recentRes.data) || []
  })
}
/**
 * 云函数入口：校验微信身份 → 规范化 event → 按 action 查表分发（hasOwnProperty 防原型链命中）
 * → 读接口限流 → 统一异常兜底。
 * @param {object} event 小程序入参，action 决定统计口径（默认 overview）
 * @returns {Promise<object>} 统一响应 { code, data } 或 { code, msg }
 */
async function __handler(event) {
  const wxContext = cloud.getWXContext()
  const openid = wxContext.OPENID
  if (!openid) return fail(401, '未获取到微信用户身份，请在小程序内调用')
  if (!event || typeof event !== 'object') event = {}
  const action = cleanText(event && event.action, 20) || 'overview'
  const handlers = {
    overview: overview,
    states: states,
    dimension: dimension,
    radar: radar,
    trend: trend,
    cost: cost,
    usage: usage,
    checkins: checkins,
    todos: todos,
    snapshot: snapshot,
    home: home
  }
  const handler = Object.prototype.hasOwnProperty.call(handlers, action) ? handlers[action] : null
  if (!handler) return fail(400, '未知操作')
  if (!allowRate(openid)) {
    console.warn('[stats] 触发限流 openid=' + maskOpenid(openid))
    return fail(429, '操作过于频繁，请稍后再试')
  }
  try {
    return await handler(event, openid)
  } catch (err) {
    console.error('[stats] action=' + action + ' 失败 openid=' + maskOpenid(openid) +
      ' err=' + sanitizeError(err, openid))
    if (isMissingCollection(err)) {
      return fail(500, '云数据库集合不存在，请先创建 stockings 集合')
    }
    // 未预期异常记录结构化日志后抛出：云开发「错误次数」才会增长，告警才能触发
    console.error(JSON.stringify({ level: 'error', fn: 'stats', action: action, openid: maskOpenid(openid), err: sanitizeError(err, openid), at: new Date().toISOString() }))
      await reportOpsError('stats', action, openid, err)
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
    console.error("[stats] 未捕获异常", traceId, err && err.message)
    return { code: 500, msg: "服务器开小差了，请稍后再试", traceId: traceId }
  }
}
