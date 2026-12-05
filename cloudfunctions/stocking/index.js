// 文件职责：档案核心云函数（云开发函数 stocking）——负责档案增删改查、状态机流转、事件流水、图片清理、数据导出与清库。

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

// 路由入口：exports.main 按 event.action 查 HANDLERS 表分发（默认 list），未知 action 返回 400。
// 鉴权方式：以 cloud.getWXContext().OPENID 为唯一数据归属，所有读写都强制带 _openid 条件（_id + _openid 双重校验，杜绝越权）；
// 写操作另做内容安全检测，读/写按 action 分别限流，任何返回都不包含 _openid。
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
const EXPORT_STOCKINGS_MAX = 2000, EXPORT_EVENTS_MAX = 5000, EXPORT_DICTS_MAX = 1000, EXPORT_VERSION = 2
const RATE_WINDOW_MS = 60 * 1000, RATE_CREATE_MAX = 30, RATE_WRITE_MAX = 60, RATE_READ_MAX = 300, RATE_KEY_MAX = 2000
const WRITE_ACTIONS = ['create', 'update', 'remove', 'restore', 'force', 'wear', 'wash', 'damage', 'retire', 'resume', 'purge']
const READ_ACTIONS = ['list', 'get', 'detail', 'events', 'damages', 'export']
const rateBuckets = new Map()
const LIST_KEYS = '_id brand color style material channel price quantity purchaseDate size season denier scenario ' +
  'tags note images hasImage state wearCount washCount damageCount lastWorn lastWashed retiredAt createdAt updatedAt batchId deleted'
const LIST_FIELDS = {}
LIST_KEYS.split(' ').forEach(function (key) { LIST_FIELDS[key] = true })
// 统一成功响应包装（code=0 + data）
function ok(data) { return { code: 0, data: data } }
/**
 * 统一失败响应包装：业务错误一律走 { code, msg }，不向调用方暴露内部异常细节。
 * @param {number} code 业务错误码（400/401/403/404/409/429/500）
 * @param {string} msg 面向用户的提示文案
 * @returns {object} { code, msg }
 */
function fail(code, msg) { return { code: code, msg: msg } }
// 返回当前时间的 ISO 字符串（统一用于 createdAt / updatedAt / 事件时间）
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
/**
 * 清洗用户文本：转字符串 → trim → 按 max 截断，null/undefined 返回空串。
 * @param {*} value 原始输入
 * @param {number} [max] 最大长度，默认 200
 * @returns {string} 清洗后的文本
 */
function cleanText(value, max) {
  if (value === undefined || value === null) return ''
  return String(value).trim().slice(0, max || 200)
}
/**
 * 解析整数：非法输入返回兜底值，避免 NaN 进入查询条件或写库。
 * @param {*} value 原始输入
 * @param {number} fallback 解析失败时的兜底值
 * @returns {number} 解析结果或兜底值
 */
function toInt(value, fallback) {
  const n = parseInt(value, 10)
  return isNaN(n) ? fallback : n
}
/**
 * 把数值限制在 [min, max] 区间内。
 * @param {number} n 原始数值
 * @param {number} min 下限
 * @param {number} max 上限
 * @returns {number} 夹取后的数值
 */
function clamp(n, min, max) { return Math.min(max, Math.max(min, n)) }
// 保留两位小数（金额展示用，先加 EPSILON 规避浮点误差）
function round2(value) {
  const n = parseFloat(value)
  return isNaN(n) ? 0 : Math.round((n + Number.EPSILON) * 100) / 100
}
// 归一化价格：非法或超出 0 ~ PRICE_MAX 时返回 null（由调用方拒绝入参）
function normalizePrice(value) {
  const n = parseFloat(value)
  if (isNaN(n) || n < 0 || n > PRICE_MAX) return null
  return Math.round((n + Number.EPSILON) * 100) / 100
}
// 归一化购买日期：只接受真实存在的 YYYY-MM-DD，非法返回空串
function normalizeDate(value) {
  const text = cleanText(value, 10)
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return ''
  const d = new Date(text + 'T00:00:00Z')
  if (isNaN(d.getTime())) return ''
  return d.toISOString().slice(0, 10) === text ? text : ''
}
// 归一化图片列表：最多 9 张，只保留本环境 cloud:// 文件，非法项静默丢弃
function normalizeImages(images) {
  if (!Array.isArray(images)) return []
  const out = []
  for (let i = 0; i < images.length && out.length < IMAGE_MAX; i++) {
    const raw = images[i]
    const src = typeof raw === 'string' ? raw : (raw && raw.fileID)
    if (!src || typeof src !== 'string') continue
    // 只接受本环境云存储文件，避免外链图片绕过内容安全
    if (src.indexOf('cloud://') !== 0) continue
    out.push({
      fileID: src.slice(0, IMAGE_FILEID_MAX), width: clamp(toInt(raw && raw.width, 0), 0, IMAGE_SIDE_MAX),
      height: clamp(toInt(raw && raw.height, 0), 0, IMAGE_SIDE_MAX)
    })
  }
  return out
}
// 从档案文档中提取云存储图片 fileID（只认 cloud://，忽略字符串以外的脏数据）
function imageFileIDs(docs) {
  const ids = []
  ;(docs || []).forEach(function (doc) {
    const images = doc && doc.images
    if (!Array.isArray(images)) return
    images.forEach(function (image) {
      const fileID = typeof image === 'string' ? image : (image && image.fileID)
      if (fileID && typeof fileID === 'string' && fileID.indexOf('cloud://') === 0) ids.push(fileID)
    })
  })
  return ids
}
// 分批删除云存储文件（每批 50 个，失败仅告警不阻断主流程），返回去重后的文件数
async function deleteCloudFiles(fileIDs) {
  const list = []
  ;(fileIDs || []).forEach(function (fileID) {
    if (typeof fileID === 'string' && fileID.indexOf('cloud://') === 0 && list.indexOf(fileID) < 0) list.push(fileID)
  })
  for (let i = 0; i < list.length; i += 50) {
    const batch = list.slice(i, i + 50)
    try {
      await cloud.deleteFile({ fileList: batch })
    } catch (err) {
      console.warn('[stocking] 删除云存储文件失败：' + sanitizeError(err))
    }
  }
  return list.length
}
// 归一化标签：去空、去重，限制个数与单个长度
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
// 转义正则元字符，避免用户关键词被当作正则执行（正则注入）
function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
// 生成用于关键词检索的小写检索串（拼接品牌/颜色等维度与标签，截断 1000 字符）
function searchTextOf(doc) {
  const parts = [doc.brand, doc.color, doc.style, doc.material, doc.channel, doc.size, doc.season, doc.scenario, doc.note]
  if (Array.isArray(doc.tags)) parts.push(doc.tags.join(' '))
  return parts.filter(function (value) { return !!value }).join(' ').toLowerCase().slice(0, 1000)
}
// 判断错误是否为「集合不存在」，用于返回创建集合的提示而非通用异常
function isMissingCollection(err) {
  const msg = String((err && (err.errMsg || err.message)) || '')
  return msg.indexOf('-502005') >= 0 || msg.indexOf('collection not exists') >= 0 || msg.indexOf('DATABASE_COLLECTION_NOT_EXIST') >= 0
}
// 从入参中提取固定白名单的文本维度字段并逐个清洗
function pickText(input) {
  const out = {}
  TEXT_FIELDS.forEach(function (key) {
    out[key] = cleanText(input[key], TEXT_MAX)
  })
  return out
}
// 按 action 取限流阈值：创建 30 次、其他写 60 次、读 300 次每分钟
function rateMaxOf(action) {
  if (action === 'create') return RATE_CREATE_MAX
  if (WRITE_ACTIONS.indexOf(action) >= 0) return RATE_WRITE_MAX
  if (READ_ACTIONS.indexOf(action) >= 0) return RATE_READ_MAX
  return RATE_WRITE_MAX
}
/**
 * 单实例内存限流桶：按 action + openid 分桶，60 秒窗口内超过该 action 的阈值即拒绝（返回 false）。
 * 仅约束当前实例内存（不跨实例共享）；桶数量超上限时先清理过期 key，必要时整体清空。
 * @param {string} openid 微信用户身份
 * @param {string} action 本次操作名（决定限流阈值）
 * @returns {boolean} true 放行，false 超限拒绝
 */
function allowRate(openid, action) {
  const max = rateMaxOf(action)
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
/**
 * 内容安全检测：把多条待检文本（品牌/备注/标签等）拼成一次 msgSecCheck 调用，减少接口调用次数；
 * 命中违规或需人工审核时返回提示文案，接口不可用时失败开放（返回空串，不阻断用户主流程）。
 * @param {string} openid 微信用户身份
 * @param {string[]} contents 待检测文本列表
 * @returns {Promise<string>} 违规提示文案；空串表示检测通过
 */
async function checkContent(openid, contents) {
  // 多条文本拼接成一次检测，减少 msgSecCheck 调用次数
  const parts = []
  ;(Array.isArray(contents) ? contents : []).forEach(function (value) {
    const text = cleanText(value, 2000)
    if (text) parts.push(text)
  })
  const content = parts.join('\n').slice(0, 2000)
  if (!content) return ''
  try {
    const res = await cloud.openapi.security.msgSecCheck({ version: 2, scene: 2, openid: openid, content: content })
    const suggest = res && res.result ? res.result.suggest : ''
    if (suggest === 'risky') return '内容包含违规信息，请修改后再提交'
    if (suggest === 'review') return '内容需要人工审核，请调整后再提交'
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
/**
 * 按 _id + _openid 双重条件读取档案：只能命中本人数据，杜绝越权读取他人档案；
 * 客户端传入的 id 不被信任，先做清洗再参与查询。
 * @param {string} openid 微信用户身份
 * @param {string} id 客户端传入的档案 _id
 * @returns {Promise<object|null>} 档案文档；不存在或非本人时返回 null
 */
async function loadOwned(openid, id) {
  const docId = cleanText(id, ID_MAX)
  if (!docId) return null
  const res = await db.collection(COL_STOCKINGS).where({ _id: docId, _openid: openid }).limit(1).get()
  return res.data && res.data[0] ? res.data[0] : null
}
/**
 * 写入事件流水（events 集合）：记录状态流转/操作轨迹，附带 _openid 与创建时间。
 * 副作用：向 events 集合新增一条文档；写入失败会向上抛出，由入口统一兜底。
 * @param {string} openid 微信用户身份
 * @param {object} payload 事件字段（stockingId/type/fromState/toState/detail/note 等）
 * @returns {Promise<void>}
 */
async function writeEvent(openid, payload) {
  await db.collection(COL_EVENTS).add({ data: Object.assign({ _openid: openid, createdAt: nowIso() }, payload) })
}
/**
 * 解析并夹取分页参数，防止超大 page/pageSize 拖垮数据库查询。
 * @param {object} event 小程序入参（page、pageSize）
 * @returns {{page: number, pageSize: number}} 夹取后的页码与每页条数
 */
function pageArgs(event) {
  return {
    page: clamp(toInt(event.page, 1), 1, PAGE_MAX),
    pageSize: clamp(toInt(event.pageSize, 20), 1, PAGE_SIZE_MAX)
  }
}
/**
 * 分页查询本人档案：支持视图（active/retired/trash）、状态、品牌、批次、是否有图、关键词筛选与排序。
 * 返回列表、真实总数、是否还有下一页，以及筛选结果的金额汇总（needSum=false 时跳过求和聚合）。
 * @param {object} event 查询条件（view/sort/order/state/brand/batchId/hasImage/keyword/page/pageSize/needSum）
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { list, total, page, pageSize, hasMore, sum }
 */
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
  // 只需要总数的场景（首页回收站角标、图库、随机推荐）不触发求和聚合
  const needSum = event.needSum !== false
  // 列表、求和聚合、计数三路并行：needSum 时聚合结果已含条数，省掉一次单独 count
  const parts = await Promise.all([
    db.collection(COL_STOCKINGS).where(where).field(LIST_FIELDS)
      .orderBy(sort, order).skip((pos.page - 1) * pos.pageSize).limit(pos.pageSize).get(),
    needSum ? sumOf(where) : null,
    needSum ? null : db.collection(COL_STOCKINGS).where(where).count()
  ])
  const rows = (parts[0] && parts[0].data) || []
  const sum = parts[1] || { amount: 0, count: (parts[2] && parts[2].total) || 0 }
  const total = sum.count
  return ok({ list: rows, total: total, page: pos.page, pageSize: pos.pageSize,
    hasMore: (pos.page - 1) * pos.pageSize + rows.length < total, sum: sum })
}
/**
 * 计算筛选条件下的金额合计与条数：用一次聚合同时拿到 sum 与 count；
 * 聚合不可用时回退「count + 逐页累加」。
 * @param {object} where 查询条件（与列表查询保持一致）
 * @returns {Promise<{amount: number, count: number}>} 两位小数金额与筛选条数
 */
async function sumOf(where) {
  let amount = 0
  let count = 0
  let aggregated = false
  try {
    const res = await db.collection(COL_STOCKINGS).aggregate().match(where)
      .group({ _id: null, amount: $.sum('$price'), count: $.sum(1) }).end()
    const rows = (res && res.list) || []
    if (!rows.length) {
      // 没有任何匹配：聚合返回空数组，本身就是确定的 0，无需回退
      aggregated = true
    } else {
      const aggCount = toInt(rows[0].count, -1)
      const aggAmount = parseFloat(rows[0].amount)
      if (aggCount >= 0 && !isNaN(aggAmount)) {
        amount = aggAmount
        count = aggCount
        aggregated = true
      }
    }
  } catch (err) {
    console.warn('[stocking] list 聚合求和失败，回退逐页累加：' + sanitizeError(err, ''))
  }
  if (!aggregated) {
    const countRes = await db.collection(COL_STOCKINGS).where(where).count()
    count = countRes.total || 0
    amount = await sumFallback(where)
  }
  return { amount: round2(amount), count: count }
}
// 聚合不可用时的兜底：逐页读取 price 字段累加（每页 100、最多 200 页），仅用于展示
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
/**
 * 读取单条档案：先按 _id + _openid 校验归属，命中后返回脱敏文档。
 * @param {object} event 小程序入参，含 id
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} 统一响应，成功时 data.item 为脱敏档案
 */
async function get(event, openid) {
  const item = await loadOwned(openid, event.id)
  if (!item) return fail(404, '档案不存在或无权访问')
  return ok({ item: stripPrivate(item) })
}
/**
 * 新建档案：校验品牌/价格/数量/日期/图片等入参 → 内容安全检测 → 按 quantity 写入多条档案，
 * 并为每条档案写入一条 create 事件流水（副作用：写 stockings + events 两个集合）。
 * @param {object} event 小程序入参，data 为档案字段
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { ids, count, batchId }
 */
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
  const tags = normalizeTags(input.tags)
  const textValues = [brand, note, tags.join(' ')]
  TEXT_FIELDS.forEach(function (field) { textValues.push(cleanText(input[field], TEXT_MAX)) })
  const contentMsg = await checkContent(openid, textValues)
  if (contentMsg) return fail(403, contentMsg)
  const now = nowIso()
  const batchId = now + '-' + Math.random().toString(36).slice(2, 8)
  const baseDoc = Object.assign({
    _openid: openid, brand: brand, price: price, quantity: 1, batchId: batchId, purchaseDate: purchaseDate,
    denier: clamp(toInt(input.denier, 0), 0, DENIER_MAX), tags: tags, note: note,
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
/**
 * 更新档案：仅允许编辑本人且不在回收站的档案；按字段增量合并，对涉及文本做内容安全检测后整段回写。
 * @param {object} event 小程序入参，含 id 与 data 增量字段
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} 更新后的档案（已脱敏）
 */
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
  if (patch.tags && patch.tags.length) contents.push(patch.tags.join(' '))
  TEXT_FIELDS.forEach(function (field) {
    if (patch[field]) contents.push(patch[field])
  })
  const contentMsg = contents.length ? await checkContent(openid, contents) : ''
  if (contentMsg) return fail(403, contentMsg)
  patch.searchText = searchTextOf(Object.assign({}, item, patch))
  await db.collection(COL_STOCKINGS).doc(item._id).update({ data: patch })
  return ok({ item: Object.assign({}, item, patch) })
}
/**
 * 移入回收站（软删除）：只置 deleted/deletedAt 与 updatedAt，不删除数据，可随时 restore 恢复。
 * @param {object} event 小程序入参，含 id
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} 统一响应，含 id
 */
async function remove(event, openid) {  const item = await loadOwned(openid, event.id)
  if (!item) return fail(404, '档案不存在或无权访问')
  if (item.deleted) return fail(400, '档案已在回收站')
  const now = nowIso()
  await db.collection(COL_STOCKINGS).doc(item._id).update({ data: { deleted: true, deletedAt: now, updatedAt: now } })
  return ok({ id: item._id })
}
/**
 * 从回收站恢复：把 deleted 置回 false 并更新 updatedAt。
 * @param {object} event 小程序入参，含 id
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} 统一响应，含 id
 */
async function restore(event, openid) {
  const item = await loadOwned(openid, event.id)
  if (!item) return fail(404, '档案不存在或无权访问')
  if (!item.deleted) return fail(400, '档案不在回收站')
  await db.collection(COL_STOCKINGS).doc(item._id).update({ data: { deleted: false, deletedAt: '', updatedAt: nowIso() } })
  return ok({ id: item._id })
}
/**
 * 彻底删除单条档案：要求档案已在回收站；先删该档案的事件流水与档案文档，再删除其云存储图片，
 * 避免图片文件成为孤儿（副作用：删除 events、stockings 文档及云存储文件）。
 * @param {object} event 小程序入参，含 id
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { id, forced, deletedFiles }
 */
async function force(event, openid) {
  const item = await loadOwned(openid, event.id)
  if (!item) return fail(404, '档案不存在或无权访问')
  if (!item.deleted) return fail(400, '请先将档案移入回收站，再彻底删除')
  const fileIDs = imageFileIDs([item])
  await db.collection(COL_EVENTS).where({ _openid: openid, stockingId: item._id }).remove()
  await db.collection(COL_STOCKINGS).doc(item._id).remove()
  const deletedFiles = await deleteCloudFiles(fileIDs)
  return ok({ id: item._id, forced: true, deletedFiles: deletedFiles })
}
// 输出前剥离 _openid 与内部检索串 searchText，避免隐私字段回传前端
function stripPrivate(doc) {
  const out = {}
  Object.keys(doc || {}).forEach(function (key) {
    if (key !== '_openid' && key !== 'searchText') out[key] = doc[key]
  })
  return out
}
/**
 * 分批拉取数据：按 skip/limit 循环取页，直到达到 max 上限或数据取尽，用于导出等大结果集读取。
 * @param {() => object} makeQuery 返回待分页查询的函数（每页重新构造查询）
 * @param {number} max 最多拉取的条数
 * @returns {Promise<object[]>} 拉取到的文档数组
 */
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
// 读取用户昵称/头像用于导出；读取失败时返回空对象，不影响导出主流程
async function loadUser(openid) {
  try {
    const res = await db.collection(COL_USERS).where({ _openid: openid }).field({ nickname: true, avatarUrl: true }).limit(1).get()
    return (res.data && res.data[0]) || {}
  } catch (err) {
    console.warn('[stocking] 读取用户资料失败（导出继续）：' + sanitizeError(err, openid))
    return {}
  }
}
/**
 * 导出本人全部数据：档案、事件流水、字典与用户资料；各集合有导出上限，
 * 返回每类实际条数、数据库真实总数与整体是否被截断，供前端提示「数据过多」。
 * @param {object} event 小程序入参（当前未使用，保留统一签名）
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} 导出包（version/exportedAt/user/stockings/events/dicts/counts/totals/truncated）
 */
async function exportAll(event, openid) {
  const stockings = await fetchExport(COL_STOCKINGS, EXPORT_STOCKINGS_MAX, openid)
  const events = await fetchExport(COL_EVENTS, EXPORT_EVENTS_MAX, openid)
  const dicts = await fetchExport(COL_DICTS, EXPORT_DICTS_MAX, openid)
  const user = await loadUser(openid)
  return ok({
    version: EXPORT_VERSION, exportedAt: nowIso(),
    user: { nickname: cleanText(user.nickname, 12), avatarUrl: cleanText(user.avatarUrl, 500) },
    stockings: stockings.list.map(stripPrivate),
    events: events.list.map(stripPrivate),
    dicts: dicts.list.map(stripPrivate),
    counts: { stockings: stockings.list.length, events: events.list.length, dicts: dicts.list.length },
    totals: { stockings: stockings.total, events: events.total, dicts: dicts.total },
    truncated: !!(stockings.truncated || events.truncated || dicts.truncated)
  })
}
// 读取待导出数据：返回列表、数据库真实总数、是否被上限截断
async function fetchExport(name, max, openid) {
  try {
    const countRes = await db.collection(name).where({ _openid: openid }).count()
    const total = countRes.total || 0
    const list = await fetchChunked(function () {
      return db.collection(name).where({ _openid: openid }).orderBy('createdAt', 'desc')
    }, max)
    return { list: list, total: total, truncated: total > list.length }
  } catch (err) {
    if (!isMissingCollection(err)) throw err
    console.warn('[stocking] export 时 ' + name + ' 集合不存在，按空处理')
    return { list: [], total: 0, truncated: false }
  }
}
/**
 * 清空某个集合中本人的全部数据：分批 remove 直到删除 0 条或达到循环上限，返回实际删除条数。
 * 集合不存在时按 0 处理；结果与预期不一致时写告警日志。
 * @param {string} name 集合名
 * @param {string} openid 微信用户身份
 * @returns {Promise<number>} 实际删除条数
 */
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
/**
 * 一键清空本人全部数据：必须带 confirm=DELETE-ALL 二次确认；先收集图片 fileID，删库后再删除云存储文件，
 * 避免云存储文件成为孤儿（副作用：清空 stockings/events/dicts 并删除云存储图片），结果写告警日志。
 * @param {object} event 小程序入参，confirm 必须为 DELETE-ALL
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} 各类删除数量与完成时间
 */
async function purge(event, openid) {
  if (cleanText(event.confirm, 20) !== 'DELETE-ALL') return fail(400, '危险操作需要确认：confirm 必须为 DELETE-ALL')
  // 先收集图片文件 ID，删库后再删云存储，避免文件成为孤儿
  const fileIDs = await collectImageFileIDs(openid)
  const stockings = await purgeCollection(COL_STOCKINGS, openid)
  const events = await purgeCollection(COL_EVENTS, openid)
  const dicts = await purgeCollection(COL_DICTS, openid)
  const deletedFiles = await deleteCloudFiles(fileIDs)
  console.warn('[stocking] purge 完成 openid=' + maskOpenid(openid) +
    ' stockings=' + stockings + ' events=' + events + ' dicts=' + dicts + ' files=' + deletedFiles)
  return ok({ counts: { stockings: stockings, events: events, dicts: dicts, files: deletedFiles }, purgedAt: nowIso() })
}
// 分页收集本人全部档案的图片文件 ID（仅读取 images 字段）
async function collectImageFileIDs(openid) {
  const ids = []
  let skip = 0
  for (let i = 0; i < 200; i++) {
    const res = await db.collection(COL_STOCKINGS).where({ _openid: openid })
      .field({ images: true }).skip(skip).limit(MAX_CHUNK).get()
    const rows = res.data || []
    imageFileIDs(rows).forEach(function (fileID) { ids.push(fileID) })
    if (rows.length < MAX_CHUNK) break
    skip += MAX_CHUNK
  }
  return ids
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
/**
 * 执行状态流转：先按 TRANSITIONS 校验状态机（非法流转直接 400），再做内容安全检测，
 * 最后以「旧状态」为条件 CAS 更新（避免双击/并发导致重复计数），成功后写入事件流水。
 * @param {object} event 小程序入参，含 id 与 note/remark 等流转附加字段
 * @param {string} openid 微信用户身份
 * @param {string} key 流转类型（wear/wash/damage/retire/resume）
 * @returns {Promise<object>} 流转后的档案（已脱敏）；CAS 失败返回 409
 */
async function transition(event, openid, key) {
  const config = TRANSITIONS[key]
  const item = await loadOwned(openid, event.id)
  if (!item) return fail(404, '档案不存在或无权访问')
  if (item.deleted) return fail(400, '回收站中的档案不可操作')
  const guardMsg = config.guard(item)
  if (guardMsg) return fail(400, guardMsg)
  // 状态流转里用户可写的备注/损耗描述也要做内容安全检测
  const contentTexts = [event.note]
  if (key === 'damage') contentTexts.push(event.remark, event.damageType, event.damageLevel, event.damagePart)
  const contentMsg = await checkContent(openid, contentTexts)
  if (contentMsg) return fail(403, contentMsg)
  const now = nowIso()
  const patch = Object.assign({ state: config.toState, updatedAt: now }, config.patch ? config.patch(item, event) : {})
  // CAS：以「当前状态」为条件更新，避免双击/并发导致重复计数
  const updateRes = await db.collection(COL_STOCKINGS)
    .where({ _id: item._id, _openid: openid, state: item.state, deleted: _.neq(true) })
    .update({ data: patch })
  const updated = updateRes && updateRes.stats ? updateRes.stats.updated : 0
  if (!updated) return fail(409, '操作有冲突，请刷新后重试')
  await writeEvent(openid, {
    stockingId: item._id, type: config.type, fromState: item.state, toState: config.toState,
    detail: config.detail ? config.detail(event) : {}, note: cleanText(event.note, 200)
  })
  const fresh = await loadOwned(openid, item._id)
  return ok({ item: stripPrivate(fresh || Object.assign({}, item, patch)) })
}
// 记录一次穿着：状态转「待洗」、wearCount+1 并记 lastWorn，随后写入事件流水
async function wear(event, openid) {
  return transition(event, openid, 'wear')
}
// 记录一次清洗：状态转「可穿」、washCount+1 并记 lastWashed，随后写入事件流水
async function wash(event, openid) {
  return transition(event, openid, 'wash')
}
// 登记一次损耗：状态转「损耗」、damageCount+1，事件流水带损耗明细
async function damage(event, openid) {
  return transition(event, openid, 'damage')
}
// 报废档案：状态转「已报废」并记录报废时间，随后写入事件流水
async function retire(event, openid) {
  return transition(event, openid, 'retire')
}
// 从「损耗」恢复使用：状态转回「可穿」，随后写入事件流水
async function resume(event, openid) {
  return transition(event, openid, 'resume')
}
/**
 * 分页查询某条档案的事件流水（可按 type 过滤），先校验档案属主，返回真实总数与是否还有下一页。
 * @param {object} event 小程序入参，含 id、page、pageSize，可选 type
 * @param {string} openid 微信用户身份
 * @param {string} type 事件类型过滤；空串表示不过滤
 * @returns {Promise<object>} { list, total, page, pageSize, hasMore }
 */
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
  return ok({ list: rows.map(stripPrivate), total: total, page: pos.page, pageSize: pos.pageSize,
    hasMore: (pos.page - 1) * pos.pageSize + rows.length < total })
}
// 查询档案的全部事件流水（转发 queryEvents，不按类型过滤）
async function events(event, openid) {
  return queryEvents(event, openid, '')
}
// 查询档案的损耗记录（转发 queryEvents，只取 damage 类型）
async function damages(event, openid) {
  return queryEvents(event, openid, 'damage')
}
/**
 * 详情合并接口：一次返回档案本体 + 首页事件 + 首页损耗记录，避免详情页连续发 3 次云调用。
 * 档案只按属主读一次，两组记录并行计数与查询（各 2 次 DB 操作并行）。
 * @param {object} event 小程序入参，含 id、pageSize
 * @param {string} openid 微信用户身份
 * @returns {Promise<object>} { item, events, damages }，记录结构与 events/damages 接口一致
 */
async function detail(event, openid) {
  const item = await loadOwned(openid, event.id)
  if (!item) return fail(404, '档案不存在或无权访问')
  const page = clamp(toInt(event.page, 1), 1, PAGE_MAX)
  const pageSize = clamp(toInt(event.pageSize, 20), 1, PAGE_SIZE_MAX)
  const base = { _openid: openid, stockingId: item._id }
  const evWhere = Object.assign({}, base)
  const dmWhere = Object.assign({}, base, { type: 'damage' })
  const pick = function (where) {
    return Promise.all([
      db.collection(COL_EVENTS).where(where).count(),
      db.collection(COL_EVENTS).where(where).orderBy('createdAt', 'desc')
        .skip((page - 1) * pageSize).limit(pageSize).get()
    ])
  }
  const parts = await Promise.all([pick(evWhere), pick(dmWhere)])
  const build = function (pair) {
    const total = (pair[0] && pair[0].total) || 0
    const rows = (pair[1] && pair[1].data) || []
    return {
      list: rows.map(stripPrivate), total: total, page: page, pageSize: pageSize,
      hasMore: (page - 1) * pageSize + rows.length < total
    }
  }
  return ok({ item: stripPrivate(item), events: build(parts[0]), damages: build(parts[1]) })
}
const HANDLERS = {
  list: list, get: get, detail: detail, create: create, update: update, remove: remove, restore: restore, force: force,
  wear: wear, wash: wash, damage: damage, retire: retire, resume: resume, events: events, damages: damages,
  export: exportAll, purge: purge
}
/**
 * 云函数入口：校验微信身份 → 规范化 event → 按 action 查 HANDLERS 分发（hasOwnProperty 防原型链命中）
 * → 限流 → 统一异常兜底，集合不存在时给出创建集合的提示。
 * @param {object} event 小程序入参，action 决定具体操作（默认 list）
 * @returns {Promise<object>} 统一响应 { code, data } 或 { code, msg }
 */
async function __handler(event) {
  const openid = cloud.getWXContext().OPENID
  if (!openid) return fail(401, '未获取到微信用户身份，请在小程序内调用')
  if (!event || typeof event !== 'object') event = {}
  const action = cleanText(event.action, 20) || 'list'
  // 用 hasOwnProperty 查表，避免 constructor/toString 命中原型链
  const handler = Object.prototype.hasOwnProperty.call(HANDLERS, action) ? HANDLERS[action] : null
  if (!handler) return fail(400, '未知操作')
  if (!allowRate(openid, action)) {
    console.warn('[stocking] 触发限流 action=' + action + ' openid=' + maskOpenid(openid))
    return fail(429, '操作过于频繁，请稍后再试')
  }
  try {
    return await handler(event, openid)
  } catch (err) {
    console.error('[stocking] action=' + action + ' 执行失败 openid=' + maskOpenid(openid) +
      ' err=' + sanitizeError(err, openid))
    if (isMissingCollection(err)) return fail(500, '云数据库集合不存在，请先创建 stockings / events 集合')
    // 未预期异常记录结构化日志后抛出：云开发「错误次数」才会增长，告警才能触发
    console.error(JSON.stringify({ level: 'error', fn: 'stocking', action: action, openid: maskOpenid(openid), err: sanitizeError(err, openid), at: new Date().toISOString() }))
      await reportOpsError('stocking', action, openid, err)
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
    console.error("[stocking] 未捕获异常", traceId, err && err.message)
    return { code: 500, msg: "服务器开小差了，请稍后再试", traceId: traceId }
  }
}
