/**
 * 成就页：总等级 + 9 枚徽章（每枚 5 级）+ 等级排行。
 * 数据来自 stats snapshot（本地算徽章）与 achievement 云函数（排行榜）。
 * 只读展示，不改任何档案。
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
    level: 0,
    maxLevel: achievements.MAX_LEVEL,
    title: '新来的',
    levelPct: 0,
    unlocked: 0,
    total: achievements.BADGES.length,
    streak: 0,
    streakText: '今天还没穿',
    totalDays: 0,
    lastWornText: '—',
    badges: [],
    rankList: [],
    rankLoading: true,
    rankError: '',
    myRank: 0,
    myRankText: '—'
  },

  onLoad() {
    const self = this
    // 先算等级并同步，再拉排行，保证榜单里自己的等级是刚算出来的这一档
    this.load().then(function () {
      return self.loadRank()
    }).catch(function () {
      self.loadRank()
    })
  },

  // 下拉刷新：重算等级并重新拉排行榜
  onPullDownRefresh() {
    const self = this
    this.load(true).then(function () {
      return self.loadRank(true)
    }).then(function () {
      wx.stopPullDownRefresh()
    }).catch(function () {
      wx.stopPullDownRefresh()
    })
  },

  /**
   * 加载统计快照并计算等级与徽章；force 为 true 时忽略缓存
   * @param {boolean} force 是否强制请求云端
   * @returns {Promise} 加载结果
   */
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

  /**
   * 把 snapshot 转成页面数据：等级、称号、徽章进度、连续记录
   * @param {object} payload stats('snapshot') 返回数据
   */
  apply(payload) {
    const result = achievements.computeBadges(payload)
    const checkins = (payload && payload.checkins) || {}
    const streak = fmt.toNumber(checkins.streak, 0)
    this.setData({
      loading: false,
      error: '',
      level: result.level,
      maxLevel: result.maxLevel,
      title: result.title,
      levelPct: Math.round((result.level / result.maxLevel) * 100),
      unlocked: result.unlocked,
      total: result.total,
      badges: result.list,
      streak: streak,
      streakText: streak > 0 ? '连续 ' + streak + ' 天' : '今天还没穿',
      totalDays: fmt.toNumber(checkins.totalDays, 0),
      lastWornText: checkins.lastWornDate ? fmt.formatDate(checkins.lastWornDate) : '—'
    })
    // 返回同步 Promise，让调用方可以「先同步等级、再拉排行」
    return this.syncLevel(result)
  },

  /**
   * 把总等级同步到云端，供排行榜展示；失败静默，不影响页面
   * @param {object} result computeBadges 的结果
   * @returns {Promise<void>}
   */
  syncLevel(result) {
    if (!result) return Promise.resolve()
    const stamp = result.level + ':' + result.unlocked
    if (this._syncedLevel === stamp) return Promise.resolve()
    this._syncedLevel = stamp
    this._myLevel = result.level
    return cloudApi.achievement('sync', {
      level: result.level,
      unlocked: result.unlocked,
      title: result.title
    }).catch(function () {})
  },

  /**
   * 拉取等级排行榜；force 为 true 时跳过一次缓存
   * @param {boolean} force 是否强制刷新
   * @returns {Promise} 加载结果
   */
  loadRank(force) {
    const self = this
    if (this._rankInflight) return this._rankInflight
    if (!force && this.data.rankList.length) return Promise.resolve()
    this.setData({ rankLoading: true, rankError: '' })
    this._rankInflight = cloudApi.achievement('rank').then(function (data) {
      self._rankInflight = null
      const list = (data && data.list) || []
      self.setData({
        rankLoading: false,
        rankError: '',
        rankList: list.map(function (item, index) {
          // 自己这一行用本地刚算的等级兜底，避免云端同步慢时显示旧等级
          const level = item.mine && self._myLevel ? self._myLevel : (item.level || 0)
          return {
            rank: index + 1,
            name: item.nickname || item.maskedOpenid || '匿名用户',
            level: level,
            levelText: level > 0 ? 'Lv.' + level : '未定级',
            unlocked: item.unlocked || 0,
            mine: !!item.mine
          }
        }),
        myRank: (data && data.myRank) || 0,
        myRankText: (data && data.myRank) ? '第 ' + data.myRank + ' 名' : '还没有名次'
      })
    }).catch(function (err) {
      self._rankInflight = null
      self.setData({
        rankLoading: false,
        rankError: ui.plainError(err)
      })
    })
    return this._rankInflight
  },

  // 排行榜重试
  retryRank() {
    this.loadRank(true)
  },

  // 去统计页看日历与曲线
  goStats() {
    wx.switchTab({ url: '/pages/stats/stats' })
  }
})
