// utils/achievements.js — 成就徽章：9 枚徽章、每枚 5 级进阶、总等级与称号
// 设计原则：所有计算都在本地完成（服务端只存一份「总等级/解锁数」用于排行榜），
// 这样成就页打开即可出结果，不额外消耗云调用；门槛逐级抬高，越往后越难。

const MAX_BADGE_LEVEL = 5

/**
 * 徽章定义表：levels 为每一级的目标值，索引 0 即 1 级
 * lowerBetter 为真时目标值越小越难（例如「穿回本」的单次成本）
 */
const BADGES = [
  {
    key: 'first',
    name: '开张',
    desc: '记下第一条档案',
    metric: 'totalAll',
    unit: '条',
    levels: [1, 3, 10, 30, 60]
  },
  {
    key: 'keep',
    name: '记一笔',
    desc: '持续记录新档案',
    metric: 'total',
    unit: '件',
    levels: [1, 5, 15, 40, 100]
  },
  {
    key: 'wear1',
    name: '初次穿搭',
    desc: '第一次记录穿着',
    metric: 'wears',
    unit: '次',
    levels: [1, 5, 20, 60, 150]
  },
  {
    key: 'streak',
    name: '连续记录',
    desc: '连续多少天有记录',
    metric: 'streak',
    unit: '天',
    levels: [2, 5, 10, 20, 40]
  },
  {
    key: 'days',
    name: '穿着天数',
    desc: '累计有多少天穿过',
    metric: 'totalDays',
    unit: '天',
    levels: [7, 30, 90, 180, 365]
  },
  {
    key: 'cheap',
    name: '穿回本',
    desc: '把单次穿着成本压到多低',
    metric: 'minCost',
    unit: '元/次',
    lowerBetter: true,
    levels: [5, 3, 2, 1, 0.5]
  },
  {
    key: 'wash',
    name: '洗护达人',
    desc: '记录清洗的次数',
    metric: 'washes',
    unit: '次',
    levels: [5, 20, 50, 120, 300]
  },
  {
    key: 'retire',
    name: '断舍离',
    desc: '把穿不了的体面告别',
    metric: 'retired',
    unit: '件',
    levels: [1, 3, 8, 20, 40]
  },
  {
    key: 'ten',
    name: '十条衣橱',
    desc: '在册档案的数量',
    metric: 'total',
    unit: '件',
    levels: [10, 20, 40, 80, 150]
  }
]

/** 总等级对应的称号（level 从 0 开始，0 级是还没开始用） */
const LEVEL_TITLES = [
  { min: 0, title: '新来的' },
  { min: 1, title: '刚开张' },
  { min: 3, title: '有习惯的人' },
  { min: 6, title: '常客' },
  { min: 10, title: '熟练玩家' },
  { min: 15, title: '衣橱老手' },
  { min: 21, title: '整理达人' },
  { min: 31, title: '丝物专家' },
  { min: 41, title: '丝袜仙人' }
]

/** 总等级上限：徽章数 × 每枚最高级 */
const MAX_LEVEL = BADGES.length * MAX_BADGE_LEVEL

/**
 * 按总等级取称号
 * @param {number} level 总等级
 * @returns {string} 称号文案
 */
function levelTitle(level) {
  let title = LEVEL_TITLES[0].title
  LEVEL_TITLES.forEach(function (item) {
    if (level >= item.min) title = item.title
  })
  return title
}

/**
 * 从统计快照里读出所有徽章需要的指标
 * @param {object} payload stats('snapshot') 的返回数据
 * @returns {object} 指标映射
 */
function readMetrics(payload) {
  const data = payload || {}
  const overview = data.overview || {}
  const checkins = data.checkins || {}
  const cost = data.cost || {}
  const usage = data.usage || {}
  const lowest = Number(cost.lowest)
  return {
    totalAll: Number(overview.totalAll) || 0,
    total: Number(overview.total) || 0,
    retired: Number(overview.retired) || 0,
    wears: Number(overview.wears) || 0,
    washes: Number(overview.washes) || 0,
    streak: Number(checkins.streak) || 0,
    totalDays: Number(checkins.totalDays) || 0,
    minCost: isFinite(lowest) && lowest > 0 ? lowest : 0,
    usageWears: Number(usage.totalWears) || 0
  }
}

/**
 * 算某一枚徽章当前到第几级：达到几个门槛就是几级
 * @param {object} badge 徽章定义
 * @param {number} value 当前指标值
 * @returns {number} 等级（0 表示还没解锁）
 */
function badgeLevel(badge, value) {
  let level = 0
  badge.levels.forEach(function (goal) {
    const reached = badge.lowerBetter ? value > 0 && value <= goal : value >= goal
    if (reached) level += 1
  })
  return level
}

/**
 * 把数值格式化成展示文案（成本保留两位小数，其余取整）
 * @param {object} badge 徽章定义
 * @param {number} value 数值
 * @returns {string} 展示文案
 */
function formatValue(badge, value) {
  if (badge.lowerBetter) return '¥' + (Math.round(value * 100) / 100).toFixed(2)
  return String(Math.round(value)) + badge.unit
}

/**
 * 算单枚徽章的进度信息（当前级 / 下一级还差多少 / 进度条百分比）
 * @param {object} badge 徽章定义
 * @param {number} value 当前指标值
 * @returns {object} 进度信息
 */
function badgeProgress(badge, value) {
  const level = badgeLevel(badge, value)
  const maxLevel = badge.levels.length
  const unlocked = level > 0
  const maxed = level >= maxLevel
  const prevGoal = level > 0 ? badge.levels[level - 1] : 0
  const nextGoal = maxed ? null : badge.levels[level]
  let pct = 0
  let progressText = ''
  if (maxed) {
    pct = 1
    progressText = '已满级 · ' + formatValue(badge, value)
  } else if (badge.lowerBetter) {
    // 成本类：起点按「首次解锁前的 2 倍门槛」估，越接近门槛进度越满
    const start = prevGoal > 0 ? prevGoal * 2 : badge.levels[0] * 2
    pct = (start - Math.min(value || start, start)) / (start - nextGoal)
    progressText = '再省 ' + formatValue(badge, Math.max(0, value - nextGoal)) + ' 升到 ' + (level + 1) + ' 级'
  } else {
    pct = (value - prevGoal) / (nextGoal - prevGoal)
    progressText = '还差 ' + formatValue(badge, Math.max(0, nextGoal - value)) + ' 升到 ' + (level + 1) + ' 级'
  }
  if (!isFinite(pct)) pct = 0
  pct = Math.max(0, Math.min(1, pct))
  return {
    key: badge.key,
    name: badge.name,
    desc: badge.desc,
    unlocked: unlocked,
    maxed: maxed,
    level: level,
    maxLevel: maxLevel,
    value: value,
    valueText: unlocked ? formatValue(badge, value) : '',
    goalText: nextGoal === null ? '' : formatValue(badge, nextGoal),
    pct: Math.round(pct * 100),
    progressText: progressText
  }
}

/**
 * 计算整套成就：总等级、已解锁数、每枚徽章进度
 * @param {object} payload stats('snapshot') 的返回数据
 * @returns {object} 成就汇总
 */
function computeBadges(payload) {
  const metrics = readMetrics(payload)
  const list = BADGES.map(function (badge) {
    return badgeProgress(badge, Number(metrics[badge.metric]) || 0)
  })
  let level = 0
  let unlocked = 0
  list.forEach(function (item) {
    level += item.level
    if (item.unlocked) unlocked += 1
  })
  list.sort(function (a, b) {
    if (a.unlocked !== b.unlocked) return a.unlocked ? -1 : 1
    if (a.level !== b.level) return b.level - a.level
    return b.pct - a.pct
  })
  return {
    total: list.length,
    unlocked: unlocked,
    level: level,
    maxLevel: MAX_LEVEL,
    title: levelTitle(level),
    list: list
  }
}

module.exports = {
  BADGES: BADGES,
  MAX_BADGE_LEVEL: MAX_BADGE_LEVEL,
  MAX_LEVEL: MAX_LEVEL,
  LEVEL_TITLES: LEVEL_TITLES,
  levelTitle: levelTitle,
  readMetrics: readMetrics,
  computeBadges: computeBadges
}
