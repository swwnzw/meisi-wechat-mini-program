// utils/store.js — 本地缓存层：内存 + 延迟落盘的两级缓存、页面快照，以及跨页面的「数据脏了」标记
const PREFIX = 'ms:cache:'
const SNAP_PREFIX = 'ms:snap:'
const SNAPSHOT_VERSION = 3
const DEFAULT_TTL = 30 * 1000
const dirtyMap = {}
let pendingIntent = null
const memCache = {}
const memSnap = {}
const writeTimers = {}
/**
 * 延迟落盘：先记下待写值，200ms 内的重复写入只保留最后一次，减少 setStorage 次数。
 * @param {string} key 完整缓存 key（含前缀）
 * @param {*} value 要写入的值
 */
function writeLater(key, value) {
  if (writeTimers[key]) clearTimeout(writeTimers[key])
  writeTimers[key] = setTimeout(function () {
    delete writeTimers[key]
    try {
      wx.setStorage({ key: key, data: value })
    } catch (err) {}
  }, 200)
}
const DIRTY_KEYS = ['list', 'index', 'stats', 'detail', 'gallery', 'settings']
// 标记某一类数据已过期（默认 list），对应页面下次 onShow 时会主动重新拉取
function markDirty(kind) {
  dirtyMap[kind || 'list'] = true
}
// 标记所有数据域都过期并顺带清空快照，适用于切换账号、清空数据等全局变更
function markAllDirty() {
  DIRTY_KEYS.forEach(function (key) {
    dirtyMap[key] = true
  })
  snapshotClear()
}
// 读取并清除某数据域的脏标记：返回 true 表示本次需要重新加载
function consumeDirty(kind) {
  const key = kind || 'list'
  const value = !!dirtyMap[key]
  dirtyMap[key] = false
  return value
}
// 暂存「本次操作意图」，供下一页 onLoad 读取（例如记一笔后要定位到某条）
function setIntent(payload) {
  pendingIntent = payload || null
}
// 取出并清空暂存的意图，保证同一份意图只被消费一次
function takeIntent() {
  const value = pendingIntent
  pendingIntent = null
  return value
}
/**
 * 读缓存：优先命中内存，其次读 storage，并按 expireAt 与 savedAt + ttl 双重判断过期。
 * @param {string} key 业务 key（不含前缀）
 * @param {number} [ttl] 有效期毫秒数，缺省用 DEFAULT_TTL
 * @returns {*} 未命中或已过期时返回 undefined
 */
function cacheGet(key, ttl) {
  const mem = memCache[key]
  if (mem && mem.expireAt > Date.now()) return mem.value
  if (mem && mem.expireAt <= Date.now()) delete memCache[key]
  const life = typeof ttl === 'number' ? ttl : DEFAULT_TTL
  try {
    const raw = wx.getStorageSync(PREFIX + key)
    if (raw && typeof raw === 'object' && raw.expireAt > Date.now() && raw.savedAt + life > Date.now()) {
      memCache[key] = raw
      return raw.value
    }
    if (raw) wx.removeStorageSync(PREFIX + key)
  } catch (err) {
  }
  return undefined
}
/**
 * 写缓存：先更新内存让下次读取立即命中，再延迟 200ms 异步落盘。
 * @param {string} key 业务 key（不含前缀）
 * @param {*} value 要缓存的数据
 * @param {number} [ttl] 有效期毫秒数，缺省用 DEFAULT_TTL
 */
function cacheSet(key, value, ttl) {
  const life = typeof ttl === 'number' ? ttl : DEFAULT_TTL
  const entry = {
    value: value,
    savedAt: Date.now(),
    expireAt: Date.now() + life
  }
  memCache[key] = entry
  writeLater(PREFIX + key, entry)
}
// 删除单个缓存：内存与 storage 一起清，用于数据变更后强制下次重新请求
function cacheRemove(key) {
  delete memCache[key]
  try {
    wx.removeStorageSync(PREFIX + key)
  } catch (err) {}
}
// 读页面快照（比普通缓存活得久）：版本号对不上视为失效，并顺手删除旧数据
function snapshotGet(key) {
  if (!key) return null
  const cached = memSnap[key]
  if (cached && cached.version === SNAPSHOT_VERSION) return { savedAt: cached.savedAt, value: cached.value }
  try {
    const entry = wx.getStorageSync(SNAP_PREFIX + key)
    if (!entry || typeof entry !== 'object') return null
    if (entry.version !== SNAPSHOT_VERSION || typeof entry.savedAt !== 'number') {
      try {
        wx.removeStorageSync(SNAP_PREFIX + key)
      } catch (err) {}
      return null
    }
    memSnap[key] = entry
    return { savedAt: entry.savedAt, value: entry.value }
  } catch (err) {
    return null
  }
}
/**
 * 写页面快照：带版本号与保存时间，同样先写内存再延迟落盘。
 * @param {string} key 快照 key
 * @param {*} value 要保存的快照数据
 */
function snapshotSet(key, value) {
  if (!key) return
  const entry = { version: SNAPSHOT_VERSION, savedAt: Date.now(), value: value }
  memSnap[key] = entry
  writeLater(SNAP_PREFIX + key, entry)
}
// 删除单份页面快照，例如下拉刷新或数据变脏时
function snapshotRemove(key) {
  if (!key) return
  delete memSnap[key]
  try {
    wx.removeStorage({ key: SNAP_PREFIX + key })
  } catch (err) {}
}
// 清空全部快照：遍历 storage 里带快照前缀的 key 逐个删除
function snapshotClear() {
  Object.keys(memSnap).forEach(function (key) { delete memSnap[key] })
  try {
    const info = wx.getStorageInfoSync()
    ;(info.keys || []).forEach(function (key) {
      if (key.indexOf(SNAP_PREFIX) === 0) wx.removeStorage({ key: key })
    })
  } catch (err) {}
}
const EXTRA_KEYS = ['ms:search-history']
// 清空全部缓存：清内存、取消待落盘定时器、删 storage 的缓存与快照 key，再清搜索历史
function clearCache() {
  Object.keys(memCache).forEach(function (key) {
    delete memCache[key]
  })
  Object.keys(memSnap).forEach(function (key) {
    delete memSnap[key]
  })
  Object.keys(writeTimers).forEach(function (key) {
    clearTimeout(writeTimers[key])
    delete writeTimers[key]
  })
  try {
    const info = wx.getStorageInfoSync()
    ;(info.keys || []).forEach(function (key) {
      if (key.indexOf(PREFIX) === 0 || key.indexOf(SNAP_PREFIX) === 0) wx.removeStorageSync(key)
    })
  } catch (err) {}
  EXTRA_KEYS.forEach(function (key) {
    try {
      wx.removeStorageSync(key)
    } catch (err) {}
  })
}
module.exports = {
  markDirty: markDirty,
  markAllDirty: markAllDirty,
  consumeDirty: consumeDirty,
  setIntent: setIntent,
  takeIntent: takeIntent,
  cacheGet: cacheGet,
  cacheSet: cacheSet,
  cacheRemove: cacheRemove,
  snapshotGet: snapshotGet,
  snapshotSet: snapshotSet,
  snapshotRemove: snapshotRemove,
  clearCache: clearCache
}
