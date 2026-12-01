const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const COL_STOCKINGS = 'stockings'
const STATES = ['NEW', 'IN_USE', 'NEED_WASH', 'DAMAGED', 'RETIRED']
const DIM_FIELDS = ['brand', 'color', 'style', 'material', 'channel', 'size', 'season', 'scenario']
const PERIODS = ['all', 'month', 'year', 'days90']
const CHUNK = 100
const FETCH_LIMIT = 5000
const IDLE_DAYS = 90
const HOME_RECENT = 3
const FIELDS = {
  overview: ['state', 'price', 'purchaseDate', 'createdAt', 'wearCount'],
  states: ['state'],
  trend: ['price', 'purchaseDate', 'createdAt'],
  cost: ['brand', 'color', 'style', 'price', 'wearCount'],
  todos: ['brand', 'color', 'style', 'state', 'price', 'purchaseDate', 'lastWorn', 'wearCount', 'damageCount', 'createdAt']
}
const SNAPSHOT_FIELDS = ['state', 'price', 'purchaseDate', 'createdAt', 'wearCount', 'brand', 'color', 'style']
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
function ok(data) {
  return { code: 0, data: data }
}
function fail(code, msg) {
  return { code: code, msg: msg }
}
function cleanText(value, max) {
  if (value === undefined || value === null) return ''
  return String(value).trim().slice(0, max || 100)
}
function toInt(value, fallback) {
  const n = parseInt(value, 10)
  return isNaN(n) ? fallback : n
}
function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n))
}
function num(value) {
  const n = parseFloat(value)
  return isNaN(n) ? 0 : n
}
function round2(value) {
  return Math.round((num(value) + Number.EPSILON) * 100) / 100
}
function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}
function maskOpenid(openid) {
  if (!openid) return 'anonymous'
  const text = String(openid)
  if (text.length <= 8) return text.slice(0, 2) + '****'
  return text.slice(0, 4) + '****' + text.slice(-4)
}
function sanitizeError(err, openid) {
  let text = ''
  if (err) text = String(err.errMsg || err.message || err)
  if (openid && text && text.indexOf(String(openid)) >= 0) {
    text = text.split(String(openid)).join(maskOpenid(openid))
  }
  return text.slice(0, 300)
}
function isMissingCollection(err) {
  const msg = String((err && (err.errMsg || err.message)) || '')
  return msg.indexOf('-502005') >= 0 ||
    msg.indexOf('collection not exists') >= 0 ||
    msg.indexOf('DATABASE_COLLECTION_NOT_EXIST') >= 0
}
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
function monthOf(value) {
  if (!value) return ''
  const text = String(value)
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text.slice(0, 7)
  const d = new Date(text)
  if (isNaN(d.getTime())) return ''
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1)
}
function itemMonth(item) {
  return monthOf(item.purchaseDate) || monthOf(item.createdAt)
}
function titleOf(item) {
  const parts = [item.brand, item.color, item.style].filter(function (v) {
    return !!v
  })
  return parts.length ? parts.join(' · ') : '未命名档案'
}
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
function project(fields) {
  const out = {}
  ;(fields || []).forEach(function (key) {
    out[key] = true
  })
  return out
}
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
async function countWhere(where) {
  const res = await db.collection(COL_STOCKINGS).where(where).count()
  return res.total || 0
}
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
function idleDays(item) {
  const d = parseDate(item.lastWorn) || parseDate(item.purchaseDate) || parseDate(item.createdAt)
  if (!d) return 0
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000))
}
function buildOverview(collected) {
  const active = collected.active
  const currentMonth = monthOf(new Date().toISOString())
  let totalAmount = 0
  let totalAmountAll = 0
  let monthAmount = 0
  let monthNew = 0
  let wears = 0
  active.forEach(function (item) {
    const price = num(item.price)
    totalAmount += price
    wears += toInt(item.wearCount, 0)
    if (itemMonth(item) === currentMonth) {
      monthNew += 1
      monthAmount += price
    }
  })
  collected.all.forEach(function (item) {
    totalAmountAll += num(item.price)
  })
  return {
    total: active.length,
    totalAmount: round2(totalAmount),
    totalAmountAll: round2(totalAmountAll),
    monthAmount: round2(monthAmount),
    monthNew: monthNew,
    wears: wears,
    totalAll: collected.all.length,
    retired: collected.retired,
    trashed: collected.trashed
  }
}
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
function resolveDim(dim) {
  return DIM_FIELDS.indexOf(dim) >= 0 ? dim : 'brand'
}
function resolvePeriod(period) {
  return PERIODS.indexOf(period) >= 0 ? period : 'all'
}
async function overview(event, openid) {
  const collected = await collect(openid)
  return ok(buildOverview(collected))
}
async function states(event, openid) {
  const items = await fetchAll(openid, true, FIELDS.states)
  return ok(buildStates(items))
}
async function dimension(event, openid) {
  const dim = resolveDim(event.dim)
  const period = resolvePeriod(event.period)
  const limit = clamp(toInt(event.limit, 10), 1, 50)
  const fields = ['price', 'purchaseDate', 'createdAt', dim]
  const items = await fetchAll(openid, false, fields)
  return ok(buildDimension(items, dim, period, limit))
}
async function trend(event, openid) {
  const months = clamp(toInt(event.months, 12), 1, 24)
  const items = await fetchAll(openid, false, FIELDS.trend)
  return ok(buildTrend(items, months))
}
async function cost(event, openid) {
  const items = await fetchAll(openid, false, FIELDS.cost)
  return ok(buildCost(items))
}
async function todos(event, openid) {
  const items = await fetchAll(openid, false, FIELDS.todos)
  return ok(buildTodos(items))
}
async function snapshot(event, openid) {
  const dim = resolveDim(event.dim)
  const period = resolvePeriod(event.period)
  const months = clamp(toInt(event.months, 12), 1, 24)
  const limit = clamp(toInt(event.limit, 10), 1, 50)
  const extra = dim === 'brand' ? [] : [dim]
  const collected = await collect(openid, extra)
  return ok({
    overview: buildOverview(collected),
    states: buildStates(collected.all),
    trend: buildTrend(collected.active, months),
    cost: buildCost(collected.active),
    dimension: buildDimension(collected.active, dim, period, limit)
  })
}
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
exports.main = async function (event) {
  const wxContext = cloud.getWXContext()
  const openid = wxContext.OPENID
  if (!openid) return fail(401, '未获取到微信用户身份，请在小程序内调用')
  if (!event || typeof event !== 'object') event = {}
  const action = cleanText(event && event.action, 20) || 'overview'
  const handlers = {
    overview: overview,
    states: states,
    dimension: dimension,
    trend: trend,
    cost: cost,
    todos: todos,
    snapshot: snapshot,
    home: home
  }
  const handler = handlers[action]
  if (!handler) return fail(400, '未知操作：' + action)
  try {
    return await handler(event, openid)
  } catch (err) {
    console.error('[stats] action=' + action + ' 失败 openid=' + maskOpenid(openid) +
      ' err=' + sanitizeError(err, openid))
    if (isMissingCollection(err)) {
      return fail(500, '云数据库集合不存在，请先创建 stockings 集合')
    }
    return fail(500, '服务异常，请稍后重试')
  }
}
