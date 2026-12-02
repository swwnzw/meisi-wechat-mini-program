// utils/logger.js — 轻量日志与性能上报：优先写微信实时日志（云开发控制台可查），不可用时退回 console
// 说明：实时日志只在开发者工具/真机上可用，落盘由微信侧管理；不上传任何档案内容，只记录模块、动作与耗时。
let rlog = null
try {
  if (wx.getRealtimeLogManager) rlog = wx.getRealtimeLogManager()
} catch (err) {}

// 把任意错误转成可上报的短文本，避免把整段堆栈或用户数据写进日志
function textOf(err) {
  if (!err) return ''
  if (typeof err === 'string') return err.slice(0, 400)
  return String(err.errMsg || err.message || err).slice(0, 400)
}
// 附加字段统一序列化并截断，防止单条日志过大
function extraOf(extra) {
  if (!extra) return ''
  try {
    return JSON.stringify(extra).slice(0, 500)
  } catch (err) {
    return ''
  }
}
/**
 * 写一条信息日志。
 * @param {string} tag 模块名，如 cloud/app/stats
 * @param {string} message 日志内容
 * @param {object} [extra] 附加字段（会自动截断）
 */
function info(tag, message, extra) {
  const line = '[' + tag + '] ' + message + (extra ? ' ' + extraOf(extra) : '')
  try {
    if (rlog && rlog.info) rlog.info(line)
    else console.log(line)
  } catch (err) {}
}
/**
 * 写一条告警日志。
 * @param {string} tag 模块名
 * @param {string} message 日志内容
 * @param {object} [extra] 附加字段
 */
function warn(tag, message, extra) {
  const line = '[' + tag + '] ' + message + (extra ? ' ' + extraOf(extra) : '')
  try {
    if (rlog && rlog.warn) rlog.warn(line)
    else console.warn(line)
  } catch (err) {}
}
/**
 * 写一条错误日志（错误对象会被截断为短文本）。
 * @param {string} tag 模块名
 * @param {string} message 日志内容
 * @param {*} [err] 错误对象或文本
 */
function error(tag, message, err) {
  const line = '[' + tag + '] ' + message + (err ? ' err=' + textOf(err) : '')
  try {
    if (rlog && rlog.error) rlog.error(line)
    else console.error(line)
  } catch (e) {}
}
/**
 * 上报一次云调用耗时；超过阈值记为慢调用，方便在实时日志里按 [slow] 过滤。
 * @param {string} name 云函数名
 * @param {string} action 业务动作
 * @param {number} ms 耗时毫秒
 * @param {boolean} ok 是否成功
 * @param {number} [slowMs] 慢调用阈值，默认 800ms
 */
function perf(name, action, ms, ok, slowMs) {
  const limit = slowMs || 800
  const line = '[perf] ' + name + '.' + (action || '-') + ' ' + ms + 'ms ' + (ok ? 'ok' : 'fail')
  if (ms >= limit || !ok) {
    warn('slow', line)
  } else if (ms >= 300) {
    info('perf', line)
  }
}
module.exports = {
  info: info,
  warn: warn,
  error: error,
  perf: perf
}
