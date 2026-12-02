// utils/constants.js — 业务常量表：状态、状态可执行动作、事件类型、字典分类、筛选维度与损耗枚举
const STATES = [
  { key: 'NEW', label: '全新', color: '#6E6E73', bg: '#F2F1F2', desc: '尚未穿着' },
  { key: 'IN_USE', label: '可穿', color: '#B0415F', bg: '#F8EAEE', desc: '已清洗，随时可穿' },
  { key: 'NEED_WASH', label: '待洗', color: '#A06A18', bg: '#FBF3E3', desc: '穿过待清洗' },
  { key: 'DAMAGED', label: '损耗', color: '#B3453B', bg: '#FBECEA', desc: '已登记损耗' },
  { key: 'RETIRED', label: '报废', color: '#8A8A90', bg: '#F2F1F2', desc: '已结束使用' }
]
const STATE_MAP = {}
STATES.forEach(function (item) { STATE_MAP[item.key] = item })
const STATE_ACTIONS = {
  NEW: ['wear', 'damage', 'retire'], IN_USE: ['wear', 'damage', 'retire'],
  NEED_WASH: ['wash', 'damage', 'retire'], DAMAGED: ['resume', 'retire'], RETIRED: []
}
const ACTIONS = {
  wear: { key: 'wear', label: '穿一件', short: '穿', theme: 'primary', confirm: '确认记录一次穿着？状态将变为「待洗」' },
  wash: { key: 'wash', label: '洗好了', short: '洗', theme: 'primary', confirm: '确认清洗完成？状态将变为「可穿」' },
  damage: { key: 'damage', label: '登记损耗', short: '损耗', theme: 'ghost', confirm: '' },
  retire: { key: 'retire', label: '报废', short: '报废', theme: 'danger', confirm: '报废后档案将进入「已报废」，确认继续？' },
  resume: { key: 'resume', label: '恢复使用', short: '恢复', theme: 'primary', confirm: '确认恢复使用？状态将变为「可穿」' }
}
const EVENT_META = {
  create: { label: '建档', color: '#B0415F' }, wear: { label: '穿着', color: '#B0415F' },
  wash: { label: '清洗', color: '#4E8B6A' }, damage: { label: '损耗', color: '#B3453B' },
  retire: { label: '报废', color: '#8A8A90' }, resume: { label: '恢复', color: '#4E8B6A' }
}
const DICT_CATEGORIES = [
  { key: 'brand', label: '品牌' }, { key: 'color', label: '颜色' }, { key: 'style', label: '款式' },
  { key: 'material', label: '材质' }, { key: 'channel', label: '渠道' }, { key: 'size', label: '尺码' },
  { key: 'season', label: '季节' }, { key: 'scenario', label: '场景' }
]
const VIEWS = [{ key: 'active', label: '在用' }, { key: 'retired', label: '已报废' }, { key: 'trash', label: '回收站' }]
const SORTS = [{ key: 'createdAt', label: '建档时间' }, { key: 'purchaseDate', label: '购买日期' }, { key: 'price', label: '价格' }]
const PERIODS = [{ key: 'all', label: '全部' }, { key: 'month', label: '本月' }, { key: 'year', label: '今年' }, { key: 'days90', label: '近90天' }]
const STATS_DIMENSIONS = DICT_CATEGORIES
const DAMAGE_TYPES = ['钩丝', '起球', '破洞', '弹性下降', '褪色', '变形', '脱线', '其他']
const DAMAGE_LEVELS = [{ key: 'slight', label: '轻微' }, { key: 'medium', label: '中度' }, { key: 'severe', label: '严重' }]
const DAMAGE_PARTS = ['脚尖', '脚跟', '大腿', '裆部', '腰头', '整体', '其他']
const SEASONS = ['春', '夏', '秋', '冬', '通用']
const SCENARIOS = ['日常通勤', '正式场合', '运动', '秋冬保暖', '家居', '其他']
const SIZES = ['S-M', 'M-L', 'L-XL', '均码', '定制']
const PAGE_SIZE = 20
// 按状态 key 取展示元信息（文案/配色），未知状态返回灰色「未知」兜底
function stateMeta(key) {
  return STATE_MAP[key] || { key: key || 'UNKNOWN', label: '未知', color: '#8A8A90', bg: '#F2F1F2', desc: '' }
}
// 取某状态下可执行的动作列表，供详情页/列表页渲染操作按钮
function actionsOf(state) {
  return (STATE_ACTIONS[state] || []).map(function (key) { return ACTIONS[key] })
}
module.exports = {
  STATES: STATES, STATE_MAP: STATE_MAP, STATE_ACTIONS: STATE_ACTIONS, ACTIONS: ACTIONS,
  EVENT_META: EVENT_META, DICT_CATEGORIES: DICT_CATEGORIES, VIEWS: VIEWS, SORTS: SORTS,
  PERIODS: PERIODS, STATS_DIMENSIONS: STATS_DIMENSIONS, DAMAGE_TYPES: DAMAGE_TYPES,
  DAMAGE_LEVELS: DAMAGE_LEVELS, DAMAGE_PARTS: DAMAGE_PARTS, SEASONS: SEASONS,
  SCENARIOS: SCENARIOS, SIZES: SIZES, PAGE_SIZE: PAGE_SIZE, stateMeta: stateMeta, actionsOf: actionsOf
}
