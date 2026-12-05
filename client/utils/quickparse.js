/**
 * 粘贴文本拆档：把从商品页/聊天里复制的一长串描述拆成档案字段。
 *
 * 设计原则：
 * 1. 只做「尽力而为」的猜测，识别不到就留空，由用户自己改；
 * 2. 品牌优先命中字典（用户自己的品牌表），其次用常见品牌兜底；
 * 3. 价格只认带货币符号、带「元」或小数两位的数字，避免把「15D」「3 双」当价格。
 */

// 常见袜子品牌兜底（字典里还没有时也能识别常见写法）
const BRAND_HINTS = [
  '涞觅', '绫', '辣妹日记', '蒋大猫', '南极人', '浪莎', '宝娜斯', '梦娜', '恒源祥',
  '厚木', 'FALKE', 'Wolford', 'ATSUGI', '嘉娜宝', '提花', '猫人', '婷美', '浪沙'
]

// 颜色/材质/款式/场景的常见写法（命中即填，和字典不完全绑定）
const COLOR_HINTS = [
  '黑色', '白色', '肤色', '肉色', '裸色', '灰色', '藏青', '深蓝', '浅蓝', '咖色', '棕色',
  '酒红', '正红', '粉色', '紫色', '墨绿', '玉色', '深肤', '浅肤', '冷白', '自然', '黑红', '浅黑'
]
const STYLE_HINTS = ['连裤袜', '丝袜', '打底裤', '九分裤', '踩脚', '连体袜', '短袜', '中筒袜', '长筒袜', '光腿神器', '瑜伽']
const MATERIAL_HINTS = ['天鹅绒', '包芯丝', '锦纶', '氨纶', '真丝', '棉', '莫代尔', '冰丝', '网纱']
const SEASON_HINTS = ['春秋', '夏季', '冬季', '四季', '薄款', '厚款', '加绒']
const SCENARIO_HINTS = ['日常通勤', '秋冬保暖', '约会', '运动', '防勾丝', '隐形']

/**
 * 在文本里找第一个命中的候选词
 * @param {string} text 待匹配文本
 * @param {string[]} hints 候选词（长词优先命中）
 * @returns {string} 命中的词，没有返回空串
 */
function pick(text, hints) {
  const list = (hints || []).slice().sort(function (a, b) { return b.length - a.length })
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] && text.indexOf(list[i]) >= 0) return list[i]
  }
  return ''
}

/**
 * 解析 D 数：15D、20 丹、800d 都算
 * @param {string} text 文本
 * @returns {string} 数字字符串，没识别到返回空串
 */
function parseDenier(text) {
  const match = text.match(/(\d{1,4})\s*(?:d|D|丹尼|丹)\b/) || text.match(/(\d{1,4})\s*(?:d|D|丹尼|丹)/)
  return match ? String(Number(match[1])) : ''
}

/**
 * 解析价格：¥40.8 / 40.8 元 / ￥40 / 40.80
 * @param {string} text 文本
 * @returns {string} 价格字符串（最多两位小数），没识别到返回空串
 */
function parsePrice(text) {
  const money = text.match(/[¥￥]\s*(\d{1,5}(?:\.\d{1,2})?)/) ||
    text.match(/(\d{1,5}(?:\.\d{1,2})?)\s*元/) ||
    text.match(/(\d{1,5}\.\d{2})/)
  if (!money) return ''
  const value = Number(money[1])
  if (!value || value > 99999) return ''
  return String(value)
}

/**
 * 解析双数（3 双装这类），quantity 字段只接受 1-20
 * @param {string} text 文本
 * @returns {string} 数量字符串（未识别返回空）
 */
function parseQuantity(text) {
  const match = text.match(/(\d{1,2})\s*(?:双|条|件|个)(?:装)?/)
  if (!match) return ''
  const value = Number(match[1])
  return value >= 1 && value <= 20 ? String(value) : ''
}

/**
 * 解析尺码：均码 / 均码+ / S-XL / 身高体重段
 * @param {string} text 文本
 * @returns {string} 尺码文本
 */
function parseSize(text) {
  const direct = text.match(/均码\+?|S\s*[-~]\s*XL|S\s*[-~]\s*XXL|XL|XXL|L|M|S(?![a-zA-Z])/g)
  if (!direct) return ''
  const first = direct[0].replace(/\s+/g, '')
  return first
}

/**
 * 主入口：把一段文本拆成表单字段
 * @param {string} raw 剪贴板文本
 * @param {{brand?: string[], color?: string[]}} dict 品牌/颜色的字典值
 * @returns {{fields: Object, hitCount: number}} 识别到的字段（未识别的不出现在 fields 里）
 */
function parseText(raw, dict) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim()
  const fields = {}
  if (!text) return { fields: fields, hitCount: 0 }
  const brands = (dict && dict.brand) || []
  const brand = pick(text, brands.length ? brands : BRAND_HINTS) || pick(text, BRAND_HINTS)
  if (brand) fields.brand = brand
  const color = pick(text, ((dict && dict.color) || []).concat(COLOR_HINTS))
  if (color) fields.color = color
  const style = pick(text, STYLE_HINTS)
  if (style) fields.style = style
  const material = pick(text, MATERIAL_HINTS)
  if (material) fields.material = material
  const season = pick(text, SEASON_HINTS)
  if (season) fields.season = season
  const scenario = pick(text, SCENARIO_HINTS)
  if (scenario) fields.scenario = scenario
  const denier = parseDenier(text)
  if (denier) fields.denier = denier
  const price = parsePrice(text)
  if (price) fields.price = price
  const quantity = parseQuantity(text)
  if (quantity) fields.quantity = quantity
  const size = parseSize(text)
  if (size) fields.size = size
  return { fields: fields, hitCount: Object.keys(fields).length }
}

module.exports = {
  parseText: parseText,
  BRAND_HINTS: BRAND_HINTS
}
