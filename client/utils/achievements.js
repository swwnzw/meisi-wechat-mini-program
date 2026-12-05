/**
 * 成就徽章计算（纯函数）
 * 输入：stats 云函数 snapshot 返回体（overview / usage / cost / checkins）
 * 输出：{ total, unlocked, list }，每枚徽章含 key/name/desc/progress/unlocked
 * 说明：只做展示用，不写库，因此换手机后进度会随云端数据自动重算。
 */
const fmt = require('./format.js')

// 徽章定义：metric 决定用哪个指标、goal 为达成阈值
const BADGES = [
  { key: 'first', name: '开张', desc: '建立第一条档案', metric: 'totalAll', goal: 1 },
  { key: 'ten', name: '十条衣橱', desc: '档案达到 10 条', metric: 'total', goal: 10 },
  { key: 'wear1', name: '第一次穿', desc: '累计穿着 1 次', metric: 'wears', goal: 1 },
  { key: 'wear30', name: '穿着达人', desc: '累计穿着 30 次', metric: 'wears', goal: 30 },
  { key: 'streak7', name: '连续七天', desc: '连续 7 天有穿着', metric: 'streak', goal: 7 },
  { key: 'cheap2', name: '穿回本', desc: '有档案的单次成本 ≤ ¥2', metric: 'minCost', goal: 2, lowerBetter: true },
  { key: 'wash20', name: '洗护达人', desc: '累计清洗 20 次', metric: 'washes', goal: 20 },
  { key: 'retire2', name: '断舍离', desc: '报废 2 条以上', metric: 'retired', goal: 2 }
]

// 从 snapshot 里取出各项指标；缺失字段一律按 0 处理，避免计算炸掉
function readMetrics(payload) {
  const data = payload || {}
  const overview = data.overview || {}
  const cost = data.cost || {}
  const checkins = data.checkins || {}
  const usage = data.usage || {}
  const lowest = (cost.lowest || []).map(function (item) {
    return fmt.toNumber(item && item.cost, 0)
  }).filter(function (value) {
    return value > 0
  })
  const minCost = lowest.length ? Math.min.apply(null, lowest) : 0
  return {
    totalAll: fmt.toNumber(overview.totalAll, 0),
    total: fmt.toNumber(overview.total, 0),
    retired: fmt.toNumber(overview.retired, 0),
    wears: fmt.toNumber(overview.wears, 0),
    washes: fmt.toNumber(overview.washes, 0),
    streak: fmt.toNumber(checkins.streak, 0),
    minCost: minCost,
    totalWears: fmt.toNumber(usage.totalWears, 0)
  }
}

// 计算成就进度：返回按「已解锁优先、其次按完成度」排序的列表
function computeBadges(payload) {
  const metrics = readMetrics(payload)
  const list = BADGES.map(function (badge) {
    const value = fmt.toNumber(metrics[badge.metric], 0)
    let pct = 0
    let unlocked = false
    if (badge.lowerBetter) {
      // 越低越好：有值且 ≤ 阈值即解锁
      unlocked = value > 0 && value <= badge.goal
      pct = unlocked ? 100 : 0
    } else {
      pct = badge.goal > 0 ? Math.min(100, Math.round((value / badge.goal) * 100)) : 100
      unlocked = value >= badge.goal
    }
    let progressText = ''
    if (badge.lowerBetter) {
      progressText = value > 0 ? '最低 ' + fmt.formatMoney(value) + ' / 次' : '还没有可计算的单次成本'
    } else if (unlocked) {
      progressText = '已达成 ' + value
    } else {
      progressText = value + ' / ' + badge.goal
    }
    return {
      key: badge.key,
      name: badge.name,
      desc: badge.desc,
      unlocked: unlocked,
      pct: pct,
      progressText: progressText
    }
  })
  list.sort(function (a, b) {
    if (a.unlocked !== b.unlocked) return a.unlocked ? -1 : 1
    return b.pct - a.pct
  })
  const unlocked = list.filter(function (item) {
    return item.unlocked
  }).length
  return { total: list.length, unlocked: unlocked, list: list }
}

module.exports = {
  computeBadges: computeBadges
}
