const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const $ = db.command.aggregate
const COL_STOCKINGS = 'stockings'
const COL_EVENTS = 'events'
const COL_DICTS = 'dicts'
const COL_USERS = 'users'
const PAGE_MAX = 10000
const PAGE_SIZE_MAX = 50
const STATES = ['NEW', 'IN_USE', 'NEED_WASH', 'DAMAGED', 'RETIRED']
const VIEWS = ['active', 'retired', 'trash']
const SORTABLE = ['createdAt', 'purchaseDate', 'price']
const TEXT_FIELDS = ['color', 'style', 'material', 'channel', 'size', 'season', 'scenario']
const TEXT_MAX = 20, NOTE_MAX = 500, TAG_MAX = 12, TAG_LEN_MAX = 20
const IMAGE_MAX = 9, IMAGE_FILEID_MAX = 500, IMAGE_SIDE_MAX = 20000
const PRICE_MAX = 99999, QUANTITY_MAX = 20, DENIER_MAX = 500, KEYWORD_MAX = 40, ID_MAX = 64, MAX_CHUNK = 100
const EXPORT_STOCKINGS_MAX = 2000, EXPORT_EVENTS_MAX = 5000, EXPORT_VERSION = 1
const RATE_WINDOW_MS = 60 * 1000, RATE_CREATE_MAX = 30, RATE_WRITE_MAX = 60, RATE_KEY_MAX = 2000
const WRITE_ACTIONS = ['create', 'update', 'remove', 'restore', 'force', 'wear', 'wash', 'damage', 'retire', 'resume', 'purge']
const rateBuckets = new Map()
const LIST_KEYS = '_id brand color style material channel price quantity purchaseDate size season denier scenario ' +
  'tags note images hasImage state wearCount washCount damageCount lastWorn lastWashed retiredAt createdAt updatedAt batchId deleted'
const LIST_FIELDS = {}
LIST_KEYS.split(' ').forEach(function (key) { LIST_FIELDS[key] = true })
function ok(data) { return { code: 0, data: data } }
function fail(code, msg) { return { code: code, msg: msg } }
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
function cleanText(value, max) {
  if (value === undefined || value === null) return ''
  return String(value).trim().slice(0, max || 200)
}
function toInt(value, fallback) {
  const n = parseInt(value, 10)
  return isNaN(n) ? fallback : n
}
function clamp(n, min, max) { return Math.min(max, Math.max(min, n)) }
function round2(value) {
  const n = parseFloat(value)
  return isNaN(n) ? 0 : Math.round((n + Number.EPSILON) * 100) / 100
}
function normalizePrice(value) {
  const n = parseFloat(value)
  if (isNaN(n) || n < 0 || n > PRICE_MAX) return null
  return Math.round((n + Number.EPSILON) * 100) / 100
}
function normalizeDate(value) {
  const text = cleanText(value, 10)
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return ''
  const d = new Date(text + 'T00:00:00Z')
  if (isNaN(d.getTime())) return ''
  return d.toISOString().slice(0, 10) === text ? text : ''
}
function normalizeImages(images) {
  if (!Array.isArray(images)) return []
  const out = []
  for (let i = 0; i < images.length && out.length < IMAGE_MAX; i++) {
    const raw = images[i]
    const src = typeof raw === 'string' ? raw : (raw && raw.fileID)
    if (!src || typeof src !== 'string') continue
    if (src.indexOf('cloud://') !== 0 && src.indexOf('https://') !== 0) continue
    out.push({
      fileID: src.slice(0, IMAGE_FILEID_MAX), width: clamp(toInt(raw && raw.width, 0), 0, IMAGE_SIDE_MAX),
      height: clamp(toInt(raw && raw.height, 0), 0, IMAGE_SIDE_MAX)
    })
  }
  return out
}
function normalizeTags(tags) {
  if (!Array.isArray(tags)) return []
  const out = []
  const seen = {}
  for (let i = 0; i < tags.length && out.length < TAG_MAX; i++) {
    const text = cleanText(tags[i], TAG_LEN_MAX)
    if (!text || seen[text]) continue
    seen[text] = true
    out.push(text)
  }
  return out
}
function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
function searchTextOf(doc) {
  const parts = [doc.brand, doc.color, doc.style, doc.material, doc.channel, doc.size, doc.season, doc.scenario, doc.note]
  if (Array.isArray(doc.tags)) parts.push(doc.tags.join(' '))
  return parts.filter(function (value) { return !!value }).join(' ').toLowerCase().slice(0, 1000)
}
function isMissingCollection(err) {
  const msg = String((err && (err.errMsg || err.message)) || '')
  return msg.indexOf('-502005') >= 0 || msg.indexOf('collection not exists') >= 0 || msg.indexOf('DATABASE_COLLECTION_NOT_EXIST') >= 0
}
function pickText(input) {
  const out = {}
  TEXT_FIELDS.forEach(function (key) {
    out[key] = cleanText(input[key], TEXT_MAX)
  })
  return out
}
function allowRate(openid, action) {
  const max = action === 'create' ? RATE_CREATE_MAX : RATE_WRITE_MAX
  const key = action + ':' + openid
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
async function checkContent(openid, contents) {
  const texts = []
  const list = Array.isArray(contents) ? contents : []
  list.forEach(function (value) {
    const text = cleanText(value, 2000)
    if (text) texts.push(text)
  })
  if (!texts.length) return ''
  try {
    for (let i = 0; i < texts.length; i++) {
      const res = await cloud.openapi.security.msgSecCheck({ version: 2, scene: 2, openid: openid, content: texts[i] })
      const suggest = res && res.result ? res.result.suggest : ''
      if (suggest === 'risky') return '内容包含违规信息，请修改后再提交'
    }
  } catch (err) {
    const errCode = err && err.errCode !== undefined ? err.errCode : (err && err.code)
    const errMsg = String((err && (err.errMsg || err.message)) || '')
    if (errCode === 87014 || errMsg.indexOf('87014') >= 0 || errMsg.indexOf('risky') >= 0) {
      return '内容包含违规信息，请修改后再提交'
    }
    console.warn('[stocking] 内容安全检测不可用（失败开放）：openid=' + maskOpenid(openid) +
      ' err=' + sanitizeError(err, openid))
  }
  return ''
}
async function loadOwned(openid, id) {
  const docId = cleanText(id, ID_MAX)
  if (!docId) return null
  const res = await db.collection(COL_STOCKINGS).where({ _id: docId, _openid: openid }).limit(1).get()
  return res.data && res.data[0] ? res.data[0] : null
}
async function writeEvent(openid, payload) {
  await db.collection(COL_EVENTS).add({ data: Object.assign({ _openid: openid, createdAt: nowIso() }, payload) })
}
function pageArgs(event) {
  return {
    page: clamp(toInt(event.page, 1), 1, PAGE_MAX),
    pageSize: clamp(toInt(event.pageSize, 20), 1, PAGE_SIZE_MAX)
  }
}
async function list(event, openid) {
  const pos = pageArgs(event)
  const view = VIEWS.indexOf(event.view) >= 0 ? event.view : 'active'
  const sort = SORTABLE.indexOf(event.sort) >= 0 ? event.sort : 'createdAt'
  const order = event.order === 'asc' ? 'asc' : 'desc'
  const where = { _openid: openid }
  if (view === 'trash') {
    where.deleted = true
  } else {
    where.deleted = _.neq(true)
    where.state = view === 'retired' ? 'RETIRED' : _.neq('RETIRED')
  }
  if (event.state) {
    const states = Array.isArray(event.state)
      ? event.state.filter(function (s) { return STATES.indexOf(s) >= 0 })
      : (STATES.indexOf(event.state) >= 0 ? [event.state] : [])
    if (states.length === 1) where.state = states[0]
    else if (states.length > 1) where.state = _.in(states)
  }
  if (event.brand) where.brand = cleanText(event.brand, TEXT_MAX)
  if (event.hasImage) where.hasImage = true
  const batchId = cleanText(event.batchId, 40)
  if (batchId) where.batchId = batchId
  const keyword = cleanText(event.keyword, KEYWORD_MAX)
  if (keyword) where.searchText = db.RegExp({ regexp: escapeRegExp(keyword.toLowerCase()), options: 'i' })
  const countRes = await db.collection(COL_STOCKINGS).where(where).count()
  const total = countRes.total || 0
  const listRes = await db.collection(COL_STOCKINGS).where(where).field(LIST_FIELDS)
    .orderBy(sort, order).skip((pos.page - 1) * pos.pageSize).limit(pos.pageSize).get()
  const rows = listRes.data
  const sum = await sumOf(where, total, openid)
  return ok({ list: rows, total: total, page: pos.page, pageSize: pos.pageSize,
    hasMore: (pos.page - 1) * pos.pageSize + rows.length < total, sum: sum })
}
async function sumOf(where, total, openid) {
  let amount = 0
  let aggregated = false
  try {
    const res = await db.collection(COL_STOCKINGS).aggregate().match(where)
      .group({ _id: null, amount: $.sum('$price'), count: $.sum(1) }).end()
    const rows = (res && res.list) || []
    const row = rows.length ? rows[0] : null
    const aggCount = row ? toInt(row.count, -1) : 0
    const aggAmount = row ? parseFloat(row.amount) : 0
    if (aggCount === total && !isNaN(aggAmount)) {
      amount = aggAmount
      aggregated = true
    } else {
      console.warn('[stocking] list 聚合条数与筛选条数不一致（' + aggCount + ' != ' + total + '），回退逐页累加')
    }
  } catch (err) {
    console.warn('[stocking] list 聚合求和失败，回退逐页累加：' + sanitizeError(err, openid))
  }
  if (!aggregated) amount = await sumFallback(where)
  return { amount: round2(amount), count: total }
}
async function sumFallback(where) {
  let amount = 0
  let skip = 0
  for (let i = 0; i < 200; i++) {
    const res = await db.collection(COL_STOCKINGS).where(where).field({ price: true }).skip(skip).limit(MAX_CHUNK).get()
    const rows = res.data || []
    rows.forEach(function (row) {
      const n = parseFloat(row.price)
      if (!isNaN(n)) amount += n
    })
    if (rows.length < MAX_CHUNK) break
    skip += MAX_CHUNK
  }
  return amount
}
async function get(event, openid) {
  const item = await loadOwned(openid, event.id)
  if (!item) return fail(404, '档案不存在或无权访问')
  return ok({ item: item })
}
async function create(event, openid) {
  const input = event.data || {}
  const brand = cleanText(input.brand, TEXT_MAX)
  if (!brand) return fail(400, '请填写品牌')
  const price = normalizePrice(input.price)
  if (price === null) return fail(400, '价格必须是 0 ~ ' + PRICE_MAX + ' 之间的数字')
  const rawQuantity = toInt(input.quantity, 1)
  if (input.quantity !== undefined && (rawQuantity < 1 || rawQuantity > QUANTITY_MAX)) {
    return fail(400, '数量必须是 1 ~ ' + QUANTITY_MAX + ' 之间的整数')
  }
  const quantity = clamp(rawQuantity, 1, QUANTITY_MAX)
  const purchaseDate = normalizeDate(input.purchaseDate)
  if (input.purchaseDate && !purchaseDate) return fail(400, '购买日期格式应为 YYYY-MM-DD')
  const images = normalizeImages(input.images)
  const note = cleanText(input.note, NOTE_MAX)
  const contentMsg = await checkContent(openid, [brand, note])
  if (contentMsg) return fail(403, contentMsg)
  const now = nowIso()
  const batchId = now + '-' + Math.random().toString(36).slice(2, 8)
  const baseDoc = Object.assign({
    _openid: openid, brand: brand, price: price, quantity: 1, batchId: batchId, purchaseDate: purchaseDate,
    denier: clamp(toInt(input.denier, 0), 0, DENIER_MAX), tags: normalizeTags(input.tags), note: note,
    images: images, hasImage: images.length > 0, state: 'NEW', wearCount: 0, washCount: 0, damageCount: 0,
    lastWorn: '', lastWashed: '', createdAt: now, updatedAt: now, deleted: false
  }, pickText(input))
  baseDoc.searchText = searchTextOf(baseDoc)
  const created = []
  for (let i = 0; i < quantity; i++) {
    const res = await db.collection(COL_STOCKINGS).add({ data: Object.assign({}, baseDoc) })
    created.push(res._id)
    await writeEvent(openid, {
      stockingId: res._id, type: 'create', fromState: '', toState: 'NEW',
      detail: { batchId: batchId, quantity: 1 }, note: ''
    })
  }
  return ok({ ids: created, count: created.length, batchId: batchId })
}
async function update(event, openid) {
  const item = await loadOwned(openid, event.id)
  if (!item) return fail(404, '档案不存在或无权访问')
  if (item.deleted) return fail(400, '回收站中的档案不可编辑')
  const changes = event.data || {}
  const patch = { updatedAt: nowIso() }
  if (changes.brand !== undefined) {
    patch.brand = cleanText(changes.brand, TEXT_MAX)
    if (!patch.brand) return fail(400, '品牌不能为空')
  }
  if (changes.price !== undefined) {
    patch.price = normalizePrice(changes.price)
    if (patch.price === null) return fail(400, '价格必须是 0 ~ ' + PRICE_MAX + ' 之间的数字')
  }
  if (changes.purchaseDate !== undefined) {
    patch.purchaseDate = normalizeDate(changes.purchaseDate)
    if (changes.purchaseDate && !patch.purchaseDate) return fail(400, '购买日期格式应为 YYYY-MM-DD')
  }
  if (changes.denier !== undefined) patch.denier = clamp(toInt(changes.denier, 0), 0, DENIER_MAX)
  if (changes.tags !== undefined) patch.tags = normalizeTags(changes.tags)
  if (changes.images !== undefined) {
    patch.images = normalizeImages(changes.images)
    patch.hasImage = patch.images.length > 0
  }
  TEXT_FIELDS.forEach(function (field) {
    if (changes[field] !== undefined) patch[field] = cleanText(changes[field], TEXT_MAX)
  })
  if (changes.note !== undefined) patch.note = cleanText(changes.note, NOTE_MAX)
  const contents = []
  if (patch.brand) contents.push(patch.brand)
  if (patch.note) contents.push(patch.note)
  const contentMsg = contents.length ? await checkContent(openid, contents) : ''
  if (contentMsg) return fail(403, contentMsg)
  patch.searchText = searchTextOf(Object.assign({}, item, patch))
  await db.collection(COL_STOCKINGS).doc(item._id).update({ data: patch })
  return ok({ item: Object.assign({}, item, patch) })
}
async function remove(event, openid) {
  const item = await loadOwned(openid, event.id)
  if (!item) return fail(404, '档案不存在或无权访问')
  if (item.deleted) return fail(400, '档案已在回收站')
  const now = nowIso()
  await db.collection(COL_STOCKINGS).doc(item._id).update({ data: { deleted: true, deletedAt: now, updatedAt: now } })
  return ok({ id: item._id })
}
async function restore(event, openid) {
  const item = await loadOwned(openid, event.id)
  if (!item) return fail(404, '档案不存在或无权访问')
  if (!item.deleted) return fail(400, '档案不在回收站')
  await db.collection(COL_STOCKINGS).doc(item._id).update({ data: { deleted: false, deletedAt: '', updatedAt: nowIso() } })
  return ok({ id: item._id })
}
async function force(event, openid) {
  const item = await loadOwned(openid, event.id)
  if (!item) return fail(404, '档案不存在或无权访问')
  if (!item.deleted) return fail(400, '请先将档案移入回收站，再彻底删除')
  await db.collection(COL_EVENTS).where({ _openid: openid, stockingId: item._id }).remove()
  await db.collection(COL_STOCKINGS).doc(item._id).remove()
  return ok({ id: item._id, forced: true })
}
function stripPrivate(doc) {
  const out = {}
  Object.keys(doc || {}).forEach(function (key) {
    if (key !== '_openid' && key !== 'searchText') out[key] = doc[key]
  })
  return out
}
async function fetchChunked(makeQuery, max) {
  const out = []
  let skip = 0
  while (out.length < max) {
    const size = Math.min(MAX_CHUNK, max - out.length)
    const res = await makeQuery().skip(skip).limit(size).get()
    const rows = res.data || []
    out.push.apply(out, rows)
    if (rows.length < size) break
    skip += size
  }
  return out
}
async function loadUser(openid) {
  try {
    const res = await db.collection(COL_USERS).where({ _openid: openid }).field({ nickname: true, avatarUrl: true }).limit(1).get()
    return (res.data && res.data[0]) || {}
  } catch (err) {
    console.warn('[stocking] 读取用户资料失败（导出继续）：' + sanitizeError(err, openid))
    return {}
  }
}
async function exportAll(event, openid) {
  const stockings = await fetchExport(COL_STOCKINGS, EXPORT_STOCKINGS_MAX, openid)
  const events = await fetchExport(COL_EVENTS, EXPORT_EVENTS_MAX, openid)
  const user = await loadUser(openid)
  return ok({
    version: EXPORT_VERSION, exportedAt: nowIso(),
    user: { nickname: cleanText(user.nickname, 12), avatarUrl: cleanText(user.avatarUrl, 500) },
    stockings: stockings.map(stripPrivate), events: events.map(stripPrivate),
    counts: { stockings: stockings.length, events: events.length }
  })
}
async function fetchExport(name, max, openid) {
  try {
    return await fetchChunked(function () {
      return db.collection(name).where({ _openid: openid }).orderBy('createdAt', 'desc')
    }, max)
  } catch (err) {
    if (!isMissingCollection(err)) throw err
    console.warn('[stocking] export 时 ' + name + ' 集合不存在，按空处理')
    return []
  }
}
async function purgeCollection(name, openid) {
  try {
    const beforeRes = await db.collection(name).where({ _openid: openid }).count()
    const before = beforeRes.total || 0
    if (!before) return 0
    for (let i = 0; i < 200; i++) {
      const res = await db.collection(name).where({ _openid: openid }).remove()
      const removed = res && res.stats ? toInt(res.stats.removed, -1) : -1
      if (removed === 0) break
      if (removed < 0) {
        const restRes = await db.collection(name).where({ _openid: openid }).count()
        if (!(restRes.total || 0)) break
      }
    }
    const afterRes = await db.collection(name).where({ _openid: openid }).count()
    const left = afterRes.total || 0
    if (left) console.warn('[stocking] purge 未清空集合 ' + name + ' 剩余 ' + left + ' 条（openid=' + maskOpenid(openid) + '）')
    return Math.max(0, before - left)
  } catch (err) {
    if (isMissingCollection(err)) return 0
    throw err
  }
}
async function purge(event, openid) {
  if (cleanText(event.confirm, 20) !== 'DELETE-ALL') return fail(400, '危险操作需要确认：confirm 必须为 DELETE-ALL')
  const stockings = await purgeCollection(COL_STOCKINGS, openid)
  const events = await purgeCollection(COL_EVENTS, openid)
  const dicts = await purgeCollection(COL_DICTS, openid)
  console.warn('[stocking] purge 完成 openid=' + maskOpenid(openid) +
    ' stockings=' + stockings + ' events=' + events + ' dicts=' + dicts)
  return ok({ counts: { stockings: stockings, events: events, dicts: dicts }, purgedAt: nowIso() })
}
const TRANSITIONS = {
  wear: {
    type: 'wear', toState: 'NEED_WASH',
    guard: function (item) { return item.state === 'NEW' || item.state === 'IN_USE' ? '' : '当前状态不可记录穿着（仅「全新 / 可穿」可穿）' },
    patch: function () { return { wearCount: _.inc(1), lastWorn: nowIso() } }
  },
  wash: {
    type: 'wash', toState: 'IN_USE',
    guard: function (item) { return item.state === 'NEED_WASH' ? '' : '当前状态不可清洗完成（仅「待洗」可洗）' },
    patch: function () { return { washCount: _.inc(1), lastWashed: nowIso() } }
  },
  damage: {
    type: 'damage', toState: 'DAMAGED',
    guard: function (item) { return item.state === 'RETIRED' ? '已报废的档案不能登记损耗' : '' },
    patch: function () { return { damageCount: _.inc(1) } },
    detail: function (ev) {
      return {
        damageType: cleanText(ev.damageType, 20) || '其他', damageLevel: cleanText(ev.damageLevel, 10) || '轻微',
        damagePart: cleanText(ev.damagePart, 10) || '整体', remark: cleanText(ev.remark || ev.note, 200)
      }
    }
  },
  retire: {
    type: 'retire', toState: 'RETIRED',
    guard: function (item) { return item.state === 'RETIRED' ? '档案已报废，无需重复操作' : '' },
    patch: function () { return { retiredAt: nowIso() } }
  },
  resume: {
    type: 'resume', toState: 'IN_USE',
    guard: function (item) { return item.state === 'DAMAGED' ? '' : '仅「损耗」状态可以恢复使用' }
  }
}
async function transition(event, openid, key) {
  const config = TRANSITIONS[key]
  const item = await loadOwned(openid, event.id)
  if (!item) return fail(404, '档案不存在或无权访问')
  if (item.deleted) return fail(400, '回收站中的档案不可操作')
  const guardMsg = config.guard(item)
  if (guardMsg) return fail(400, guardMsg)
  const now = nowIso()
  const patch = Object.assign({ state: config.toState, updatedAt: now }, config.patch ? config.patch(item, event) : {})
  await db.collection(COL_STOCKINGS).doc(item._id).update({ data: patch })
  await writeEvent(openid, {
    stockingId: item._id, type: config.type, fromState: item.state, toState: config.toState,
    detail: config.detail ? config.detail(event) : {}, note: cleanText(event.note, 200)
  })
  const fresh = await loadOwned(openid, item._id)
  return ok({ item: fresh || Object.assign({}, item, patch) })
}
async function wear(event, openid) {
  return transition(event, openid, 'wear')
}
async function wash(event, openid) {
  return transition(event, openid, 'wash')
}
async function damage(event, openid) {
  return transition(event, openid, 'damage')
}
async function retire(event, openid) {
  return transition(event, openid, 'retire')
}
async function resume(event, openid) {
  return transition(event, openid, 'resume')
}
async function queryEvents(event, openid, type) {
  const item = await loadOwned(openid, event.id)
  if (!item) return fail(404, '档案不存在或无权访问')
  const pos = pageArgs(event)
  const where = { _openid: openid, stockingId: item._id }
  if (type) where.type = type
  const countRes = await db.collection(COL_EVENTS).where(where).count()
  const total = countRes.total || 0
  const listRes = await db.collection(COL_EVENTS).where(where)
    .orderBy('createdAt', 'desc').skip((pos.page - 1) * pos.pageSize).limit(pos.pageSize).get()
  const rows = listRes.data
  return ok({ list: rows, total: total, page: pos.page, pageSize: pos.pageSize,
    hasMore: (pos.page - 1) * pos.pageSize + rows.length < total })
}
async function events(event, openid) {
  return queryEvents(event, openid, '')
}
async function damages(event, openid) {
  return queryEvents(event, openid, 'damage')
}
const HANDLERS = {
  list: list, get: get, create: create, update: update, remove: remove, restore: restore, force: force,
  wear: wear, wash: wash, damage: damage, retire: retire, resume: resume, events: events, damages: damages,
  export: exportAll, purge: purge
}
exports.main = async function (event) {
  const openid = cloud.getWXContext().OPENID
  if (!openid) return fail(401, '未获取到微信用户身份，请在小程序内调用')
  if (!event || typeof event !== 'object') event = {}
  const action = cleanText(event.action, 20) || 'list'
  const handler = HANDLERS[action]
  if (!handler) return fail(400, '未知操作：' + action)
  if (WRITE_ACTIONS.indexOf(action) >= 0 && !allowRate(openid, action)) {
    console.warn('[stocking] 触发限流 action=' + action + ' openid=' + maskOpenid(openid))
    return fail(429, '操作过于频繁，请稍后再试')
  }
  try {
    return await handler(event, openid)
  } catch (err) {
    console.error('[stocking] action=' + action + ' 执行失败 openid=' + maskOpenid(openid) +
      ' err=' + sanitizeError(err, openid))
    if (isMissingCollection(err)) return fail(500, '云数据库集合不存在，请先创建 stockings / events 集合')
    return fail(500, '服务异常，请稍后重试')
  }
}
