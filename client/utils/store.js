const PREFIX = 'ms:cache:'
const SNAP_PREFIX = 'ms:snap:'
const SNAPSHOT_VERSION = 3
const DEFAULT_TTL = 30 * 1000
const dirtyMap = {}
let pendingIntent = null
const memCache = {}
const DIRTY_KEYS = ['list', 'index', 'stats', 'detail', 'gallery', 'settings']
function markDirty(kind) {
  dirtyMap[kind || 'list'] = true
}
function markAllDirty() {
  DIRTY_KEYS.forEach(function (key) {
    dirtyMap[key] = true
  })
  snapshotClear()
}
function isDirty(kind) {
  return !!dirtyMap[kind || 'list']
}
function consumeDirty(kind) {
  const key = kind || 'list'
  const value = !!dirtyMap[key]
  dirtyMap[key] = false
  return value
}
function setIntent(payload) {
  pendingIntent = payload || null
}
function takeIntent() {
  const value = pendingIntent
  pendingIntent = null
  return value
}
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
function cacheSet(key, value, ttl) {
  const life = typeof ttl === 'number' ? ttl : DEFAULT_TTL
  const entry = {
    value: value,
    savedAt: Date.now(),
    expireAt: Date.now() + life
  }
  memCache[key] = entry
  try {
    wx.setStorageSync(PREFIX + key, entry)
  } catch (err) {
  }
}
function cacheRemove(key) {
  delete memCache[key]
  try {
    wx.removeStorageSync(PREFIX + key)
  } catch (err) {}
}
function snapshotGet(key) {
  if (!key) return null
  try {
    const entry = wx.getStorageSync(SNAP_PREFIX + key)
    if (!entry || typeof entry !== 'object') return null
    if (entry.version !== SNAPSHOT_VERSION || typeof entry.savedAt !== 'number') {
      try {
        wx.removeStorageSync(SNAP_PREFIX + key)
      } catch (err) {}
      return null
    }
    return { savedAt: entry.savedAt, value: entry.value }
  } catch (err) {
    return null
  }
}
function snapshotSet(key, value) {
  if (!key) return
  try {
    wx.setStorageSync(SNAP_PREFIX + key, {
      version: SNAPSHOT_VERSION,
      savedAt: Date.now(),
      value: value
    })
  } catch (err) {
  }
}
function snapshotRemove(key) {
  if (!key) return
  try {
    wx.removeStorageSync(SNAP_PREFIX + key)
  } catch (err) {}
}
function snapshotClear() {
  try {
    const info = wx.getStorageInfoSync()
    ;(info.keys || []).forEach(function (key) {
      if (key.indexOf(SNAP_PREFIX) === 0) wx.removeStorageSync(key)
    })
  } catch (err) {}
}
const EXTRA_KEYS = ['ms:search-history']
function clearCache() {
  Object.keys(memCache).forEach(function (key) {
    delete memCache[key]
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
  isDirty: isDirty,
  consumeDirty: consumeDirty,
  setIntent: setIntent,
  takeIntent: takeIntent,
  cacheGet: cacheGet,
  cacheSet: cacheSet,
  cacheRemove: cacheRemove,
  snapshotGet: snapshotGet,
  snapshotSet: snapshotSet,
  snapshotRemove: snapshotRemove,
  snapshotClear: snapshotClear,
  clearCache: clearCache,
  DEFAULT_TTL: DEFAULT_TTL,
  SNAPSHOT_VERSION: SNAPSHOT_VERSION
}
