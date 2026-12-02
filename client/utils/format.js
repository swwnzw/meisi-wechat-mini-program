// utils/format.js — 展示层格式化工具：日期、金额、档案标题、标签解析与防抖
// 补零成两位，供日期和时间格式化使用
function pad2(n) { return n < 10 ? '0' + n : '' + n }
/**
 * 把日期字符串、时间戳或 Date 统一转成 Date；纯日期按当天 00:00 解析。
 * @param {string|number|Date} value 原始时间
 * @returns {Date|null} 无法解析时返回 null
 */
function toDate(value) {
  if (!value) return null
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value
  if (typeof value === 'number') {
    const num = new Date(value)
    return isNaN(num.getTime()) ? null : num
  }
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text) return null
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(text) ? text + 'T00:00:00' : text)
  return isNaN(d.getTime()) ? null : d
}
/**
 * 按模板格式化日期，支持 YYYY/MM/DD/HH/mm/ss 占位符。
 * @param {string|number|Date} value 原始时间
 * @param {string} [pattern] 模板，缺省 YYYY-MM-DD
 * @returns {string} 格式化结果；时间非法时返回空串
 */
function formatDate(value, pattern) {
  const d = toDate(value)
  if (!d) return ''
  return (pattern || 'YYYY-MM-DD')
    .replace('YYYY', d.getFullYear()).replace('MM', pad2(d.getMonth() + 1))
    .replace('DD', pad2(d.getDate())).replace('HH', pad2(d.getHours()))
    .replace('mm', pad2(d.getMinutes())).replace('ss', pad2(d.getSeconds()))
}
// 格式化到分钟，用于「YYYY-MM-DD HH:mm」这类展示
function formatDateTime(value) { return formatDate(value, 'YYYY-MM-DD HH:mm') }
// 把 2026-03 这类月份 key 转成「3月」；解析不了就原样返回
function monthLabel(monthKey) {
  if (!monthKey) return ''
  const parts = String(monthKey).split('-')
  if (parts.length < 2) return monthKey
  return parseInt(parts[1], 10) + '月'
}
// 取今天的日期串（YYYY-MM-DD），用于默认购买日期等
function today() { return formatDate(new Date(), 'YYYY-MM-DD') }
/**
 * 宽松转数字：parseFloat 失败时返回兜底值。
 * @param {*} value 原始值
 * @param {number} [fallback] 兜底值，缺省 0
 * @returns {number} 解析结果或兜底值
 */
function toNumber(value, fallback) {
  const n = parseFloat(value)
  return isNaN(n) ? (fallback === undefined ? 0 : fallback) : n
}
/**
 * 四舍五入到指定小数位，并用 EPSILON 修正浮点误差。
 * @param {number} n 原数值
 * @param {number} [digits] 保留位数，缺省 2
 * @returns {number} 取整后的数值
 */
function round(n, digits) {
  const factor = Math.pow(10, digits === undefined ? 2 : digits)
  return Math.round((toNumber(n) + Number.EPSILON) * factor) / factor
}
/**
 * 金额格式化：固定两位小数，默认带 ¥ 前缀。
 * @param {*} value 金额
 * @param {boolean} [withSymbol] 传 false 时不加 ¥
 * @returns {string} 形如 ¥12.00 的文案
 */
function formatMoney(value, withSymbol) {
  const text = toNumber(value, 0).toFixed(2)
  return withSymbol === false ? text : '¥' + text
}
// 转成「刚刚 / N分钟前 / N小时前 / N天前」，超过 30 天直接显示日期
function relativeTime(value) {
  const d = toDate(value)
  if (!d) return ''
  const diff = Date.now() - d.getTime()
  if (diff < 0) return formatDate(value, 'YYYY-MM-DD')
  const min = Math.floor(diff / 60000)
  if (min < 1) return '刚刚'
  if (min < 60) return min + '分钟前'
  const hour = Math.floor(min / 60)
  if (hour < 24) return hour + '小时前'
  const day = Math.floor(hour / 24)
  if (day <= 30) return day + '天前'
  return formatDate(value, 'YYYY-MM-DD')
}
// 天数转口语化文案：今天 / N天 / N个月 / N年
function daysText(days) {
  const n = toNumber(days, 0)
  if (n <= 0) return '今天'
  if (n < 30) return n + '天'
  if (n < 365) return Math.floor(n / 30) + '个月'
  return round(n / 365, 1) + '年'
}
// 用「品牌 · 颜色 · 款式」拼档案标题，都为空时显示「未命名档案」
function itemTitle(item) {
  if (!item) return '未命名档案'
  const parts = [item.brand, item.color, item.style].filter(function (v) { return !!v })
  return parts.length ? parts.join(' · ') : '未命名档案'
}
// 拼副标题：丹尼数 D、尺码、材质，缺省显示破折号
function itemSubtitle(item) {
  if (!item) return ''
  const parts = []
  if (item.denier) parts.push(item.denier + 'D')
  if (item.size) parts.push(item.size)
  if (item.material) parts.push(item.material)
  return parts.join(' / ') || '—'
}
// 兼容字符串和对象两种图片结构，统一取出可直接渲染的地址
function imageSrc(img) {
  if (!img) return ''
  if (typeof img === 'string') return img
  return img.fileID || img.url || ''
}
// 取出档案的全部图片地址，过滤空值后返回数组
function imageList(item) {
  return ((item && item.images) || []).map(function (img) { return imageSrc(img) })
    .filter(function (src) { return !!src })
}
// 把逗号/顿号/空格分隔的标签串拆成数组，去空并最多保留 12 个
function parseTags(input) {
  if (!input) return []
  if (Array.isArray(input)) return input
  return String(input).split(/[,，、\s]+/)
    .map(function (t) { return t.trim() })
    .filter(function (t) { return !!t })
    .slice(0, 12)
}
// 脱敏 openid：只留前 4 位和后 4 位，过短则原样返回
function maskOpenid(openid) {
  if (!openid) return '未登录'
  const text = String(openid)
  return text.length <= 10 ? text : text.slice(0, 4) + ' **** ' + text.slice(-4)
}
/**
 * 防抖：仅在最后一次调用后 wait 毫秒执行一次，并保持原调用者的 this 与参数。
 * @param {Function} fn 要防抖的函数
 * @param {number} [wait] 等待毫秒数，缺省 300
 * @returns {Function} 包装后的函数
 */
function debounce(fn, wait) {
  let timer = null
  const delay = wait || 300
  return function () {
    const ctx = this
    const args = arguments
    if (timer) clearTimeout(timer)
    timer = setTimeout(function () {
      timer = null
      fn.apply(ctx, args)
    }, delay)
  }
}
module.exports = {
  formatDate: formatDate, formatDateTime: formatDateTime, monthLabel: monthLabel, today: today,
  toNumber: toNumber, formatMoney: formatMoney, relativeTime: relativeTime, daysText: daysText,
  round: round, itemTitle: itemTitle, itemSubtitle: itemSubtitle, imageSrc: imageSrc, imageList: imageList,
  parseTags: parseTags, maskOpenid: maskOpenid, debounce: debounce
}
