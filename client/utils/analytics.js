/**
 * 轻量埋点工具：批量、失败重试、本地缓存上限 100 条。
 *
 * 设计目标：埋点绝不能影响主流程 —— 任何异常都吞掉，最多丢数据。
 * - 事件名必须与云函数 cloudfunctions/analytics/index.js 的 EVENTS 白名单一致；
 * - 攒够 5 条或隔 20 秒上报一次；页面隐藏/退出时也会尝试 flush；
 * - 网络失败时把队列写进 storage，下次启动继续发（最多保留 100 条）。
 */
const cloudApi = require('./cloud.js')

const QUEUE_KEY = 'ms:analytics-queue'
const MAX_QUEUE = 100
const FLUSH_SIZE = 5
const FLUSH_INTERVAL = 20 * 1000

let queue = []
let deviceTag = ''
let flushing = false
let timer = null
let failStreak = 0

/** 从 storage 恢复上次未发出去的队列 */
function restore() {
  try {
    const cached = wx.getStorageSync(QUEUE_KEY)
    if (Array.isArray(cached) && cached.length) {
      queue = queue.concat(cached).slice(-MAX_QUEUE)
    }
  } catch (err) {
    // 缓存坏了就忽略
  }
}

/** 把队列落盘，避免小程序被杀时丢事件 */
function persist() {
  try {
    if (queue.length) {
      wx.setStorageSync(QUEUE_KEY, queue.slice(-MAX_QUEUE))
    } else {
      wx.removeStorageSync(QUEUE_KEY)
    }
  } catch (err) {
    // storage 不可用时放弃持久化
  }
}

/** 真正上报；失败保留队列（连续失败会退避，避免云函数限流时疯狂重试烧数据） */
function flush() {
  if (flushing || !queue.length) return Promise.resolve()
  flushing = true
  const batch = queue.slice(0, 20)
  let progressed = false
  return cloudApi
    .analytics('report', { events: batch, device: detectDevice() })
    .then(function (res) {
      // 云函数可能返回非 0（集合不存在/触发限流），这种情况不能出队，否则数据会丢
      if (!res || res.code !== 0) return
      queue = queue.slice(batch.length)
      persist()
      progressed = true
      failStreak = 0
    })
    .catch(function () {
      // 网络/云函数异常：保留队列，下次再发
    })
    .then(function () {
      flushing = false
      if (!progressed) {
        // 失败一次就停，等下一次定时器/下次进入页面再试，绝不在这里递归
        failStreak += 1
        schedule(Math.min(FLUSH_INTERVAL * Math.pow(2, failStreak), 10 * 60 * 1000))
        return null
      }
      if (queue.length >= FLUSH_SIZE) return flush()
      return null
    })
}

/** 机型标签（用于设备维度统计）：brand + model，取不到就留空 */
function detectDevice() {
  if (deviceTag) return deviceTag
  try {
    let info = null
    if (typeof wx.getDeviceInfo === 'function') {
      info = wx.getDeviceInfo()
    } else if (typeof wx.getSystemInfoSync === 'function') {
      info = wx.getSystemInfoSync()
    }
    if (info) {
      const brand = String(info.brand || '').trim()
      const model = String(info.model || '').trim()
      deviceTag = (brand && model && model.indexOf(brand) === 0 ? model : (brand + ' ' + model)).trim().slice(0, 40)
    }
  } catch (err) {
    // 取不到就当未知机型
  }
  return deviceTag
}

function schedule(delay) {
  if (timer) return
  timer = setTimeout(function () {
    timer = null
    flush()
  }, delay || FLUSH_INTERVAL)
}

/**
 * 记录一个事件。
 * @param {string} event 事件名（白名单，见云函数）
 * @param {object} [extra] 附加信息（只允许字符串/数字/布尔，≤5 个键）
 * @param {string} [page] 页面路径，缺省取当前页面 route
 */
function track(event, extra, page) {
  try {
    if (!event) return
    let route = page
    if (!route) {
      const pages = getCurrentPages()
      const current = pages.length ? pages[pages.length - 1] : null
      route = (current && current.route) || ''
    }
    queue.push({ event: String(event), page: String(route || '').slice(0, 64), extra: extra || {} })
    if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE)
    persist()
    if (queue.length >= FLUSH_SIZE) {
      flush()
    } else {
      schedule()
    }
  } catch (err) {
    // 埋点失败不影响业务
  }
}

/** 手动立即上报（如 onHide / onUnload） */
function flushNow() {
  return flush()
}

restore()

module.exports = { track: track, flush: flushNow }
