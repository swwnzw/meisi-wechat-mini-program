function pad2(n) { return n < 10 ? '0' + n : '' + n }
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
function formatDate(value, pattern) {
  const d = toDate(value)
  if (!d) return ''
  return (pattern || 'YYYY-MM-DD')
    .replace('YYYY', d.getFullYear()).replace('MM', pad2(d.getMonth() + 1))
    .replace('DD', pad2(d.getDate())).replace('HH', pad2(d.getHours()))
    .replace('mm', pad2(d.getMinutes())).replace('ss', pad2(d.getSeconds()))
}
function formatDateTime(value) { return formatDate(value, 'YYYY-MM-DD HH:mm') }
function monthLabel(monthKey) {
  if (!monthKey) return ''
  const parts = String(monthKey).split('-')
  if (parts.length < 2) return monthKey
  return parseInt(parts[1], 10) + '月'
}
function today() { return formatDate(new Date(), 'YYYY-MM-DD') }
function toNumber(value, fallback) {
  const n = parseFloat(value)
  return isNaN(n) ? (fallback === undefined ? 0 : fallback) : n
}
function round(n, digits) {
  const factor = Math.pow(10, digits === undefined ? 2 : digits)
  return Math.round((toNumber(n) + Number.EPSILON) * factor) / factor
}
function formatMoney(value, withSymbol) {
  const text = toNumber(value, 0).toFixed(2)
  return withSymbol === false ? text : '¥' + text
}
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
function daysText(days) {
  const n = toNumber(days, 0)
  if (n <= 0) return '今天'
  if (n < 30) return n + '天'
  if (n < 365) return Math.floor(n / 30) + '个月'
  return round(n / 365, 1) + '年'
}
function itemTitle(item) {
  if (!item) return '未命名档案'
  const parts = [item.brand, item.color, item.style].filter(function (v) { return !!v })
  return parts.length ? parts.join(' · ') : '未命名档案'
}
function itemSubtitle(item) {
  if (!item) return ''
  const parts = []
  if (item.denier) parts.push(item.denier + 'D')
  if (item.size) parts.push(item.size)
  if (item.material) parts.push(item.material)
  return parts.join(' / ') || '—'
}
function imageSrc(img) {
  if (!img) return ''
  if (typeof img === 'string') return img
  return img.fileID || img.url || ''
}
function imageList(item) {
  return ((item && item.images) || []).map(function (img) { return imageSrc(img) })
    .filter(function (src) { return !!src })
}
function parseTags(input) {
  if (!input) return []
  if (Array.isArray(input)) return input
  return String(input).split(/[,，、\s]+/)
    .map(function (t) { return t.trim() })
    .filter(function (t) { return !!t })
    .slice(0, 12)
}
function maskOpenid(openid) {
  if (!openid) return '未登录'
  const text = String(openid)
  return text.length <= 10 ? text : text.slice(0, 4) + ' **** ' + text.slice(-4)
}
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
  itemTitle: itemTitle, itemSubtitle: itemSubtitle, imageSrc: imageSrc, imageList: imageList,
  parseTags: parseTags, maskOpenid: maskOpenid, debounce: debounce
}
