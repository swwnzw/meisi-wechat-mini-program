/**
 * 成就页：展示 8 枚徽章与连续穿着概况。
 * 数据来自 stats snapshot，只做展示，不改任何档案。
 */
const cloudApi = require('../../utils/cloud.js')
const store = require('../../utils/store.js')
const ui = require('../../utils/ui.js')
const fmt = require('../../utils/format.js')
const achievements = require('../../utils/achievements.js')

Page({
  data: {
    loading: true,
    error: '',
    badges: [],
    unlocked: 0,
    total: 0,
    streak: 0,
    streakText: '今天还没穿',
    totalDays: 0,
    lastWornText: '—'
  },

  onLoad() {
    this.load()
  },

  onPullDownRefresh() {
    this.load(true)
  },

  // 加载统计快照并计算徽章；force 为 true 时忽略缓存
  load(force) {
    const self = this
    if (this._inflight) return this._inflight
    if (!force) {
      const cached = store.cacheGet('prefetch:stats', 120 * 1000)
      if (cached && cached.overview) {
        this.apply(cached)
      }
    }
    if (!force && this.data.badges.length) return Promise.resolve()
    this.setData({ loading: true, error: '' })
    this._inflight = cloudApi.stats('snapshot').then(function (payload) {
      self._inflight = null
      self.apply(payload || {})
    }).catch(function (err) {
      self._inflight = null
      self.setData({
        loading: false,
        error: ui.plainError(err)
      })
    })
    return this._inflight
  },

  // 把 snapshot 转成页面数据
  apply(payload) {
    const result = achievements.computeBadges(payload)
    const checkins = (payload && payload.checkins) || {}
    this.setData({
      loading: false,
      error: '',
      badges: result.list,
      unlocked: result.unlocked,
      total: result.total,
      streak: fmt.toNumber(checkins.streak, 0),
      streakText: fmt.toNumber(checkins.streak, 0) > 0 ? '连续 ' + fmt.toNumber(checkins.streak, 0) + ' 天' : '今天还没穿',
      totalDays: fmt.toNumber(checkins.totalDays, 0),
      lastWornText: checkins.lastWornDate ? fmt.formatDate(checkins.lastWornDate) : '—'
    })
  },

  // 去统计页看日历与曲线
  goStats() {
    wx.switchTab({ url: '/pages/stats/stats' })
  }
})
