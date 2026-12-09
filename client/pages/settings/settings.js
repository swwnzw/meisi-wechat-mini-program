// pages/settings/settings.js — 「我的」设置页：账号资料、今日穿哪条、随便翻一条、衣橱体检与二级入口
const app = getApp()
const config = require('../../config')
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const store = require('../../utils/store')
const wardrobe = require('../../utils/wardrobe')
const achievements = require('../../utils/achievements')
const tabbar = require('../../utils/tabbar')

const DAY = 24 * 60 * 60 * 1000
const TIPS = [
  '新丝袜先低温手洗再穿，寿命会更长',
  '深色和浅色分开洗，能少很多染色',
  '穿之前把指甲边缘磨平，钩丝会少很多',
  '穿完先晾一晾再收，能减少异味',
  '同款多备一条轮换穿，单条更耐穿',
  '冷水加洗衣袋，比直接丢进机洗更护丝'
]

// 计算某个日期距今天数；解析失败按 0 天处理
function daysSince(value) {
  const time = value ? Date.parse(value) : NaN
  if (!time || isNaN(time)) return 0
  return Math.floor((Date.now() - time) / DAY)
}

Page({
  data: {
    loaded: false,
    loginError: '',
    nickname: '',
    avatarUrl: '',
    avatarLetter: '丝',
    version: config.APP_VERSION || '2.0.0',
    appName: config.APP_NAME || '丝物手记',
    pickVisible: false,
    pickBusy: false,
    pickItem: null,
    healthVisible: false,
    healthLines: [],
    healthTip: '',
    tip: TIPS[0],
    // 成就总等级：昵称右侧的 Lv 徽章，点进去看徽章与排行
    level: 0,
    levelTitle: '',
    // 排行榜：本页直接展示前三名与我的名次，点卡片进成就页看全部
    rankTop: [],
    rankMine: null,
    myRankText: '',
    rankTotal: 0,
    rankLoading: true,
    rankError: ''
  },

  // 每次显示：同步底栏、随机换一条保养提示，并刷新账号信息
  onShow() {
    const self = this
    this.syncTabBar()
    this.setData({ tip: TIPS[Math.floor(Math.random() * TIPS.length)] })
    this.load()
    // 先算等级（会顺手同步云端），再拉排行，避免排行里自己的等级落后一档
    this.loadLevel().then(function () {
      return self.loadRank()
    }).catch(function () {
      self.loadRank()
    })
  },

  // 把自定义底栏高亮到「我的」并取消隐藏
  syncTabBar() {
    if (typeof this.getTabBar !== 'function') return
    const tabBar = this.getTabBar()
    if (tabBar) tabBar.setData({ selected: 3, hidden: false })
  },

  // 下拉刷新账号信息与等级，无论成功失败都收起刷新动画
  onPullDownRefresh() {
    const self = this
    this.load(true).then(function () {
      return self.loadLevel()
    }).then(function () {
      return self.loadRank(true)
    }).then(function () {
      wx.stopPullDownRefresh()
    }).catch(function () {
      wx.stopPullDownRefresh()
    })
  },

  // 确保登录后把用户资料写入页面；失败只记录错误文案，不阻塞其它操作
  load() {
    const self = this
    return app.ensureLogin().then(function (res) {
      self.applyUser((res && res.user) || app.globalData.user || {})
      return true
    }).catch(function (err) {
      self.setData({ loaded: true, loginError: ui.errorText(err) })
    })
  },

  // 把用户信息写入 data，昵称为空时头像字母用「丝」兜底
  applyUser(user) {
    const nickname = (user && user.nickname) || ''
    this.setData({
      loaded: true,
      loginError: '',
      nickname: nickname,
      avatarUrl: (user && user.avatarUrl) || '',
      avatarLetter: nickname ? nickname.slice(0, 1) : '丝'
    })
  },

  // 登录失败后重试：清掉缓存的登录 Promise 再重新加载
  retry() {
    app.globalData.loginReady = null
    this.setData({ loginError: '' })
    this.load()
  },

  /**
   * 读一次统计快照算出成就总等级，只用于昵称右侧的 Lv 徽章。
   * 优先用统计页预取的缓存（2 分钟内），避免每次进「我的」都打一次云函数；
   * 失败静默，等级保持原值，不影响页面其它内容。
   * @returns {Promise<void>}
   */
  loadLevel() {
    const self = this
    const cached = store.cacheGet('prefetch:stats', 120 * 1000)
    if (cached) {
      this.applyLevel(cached)
      return Promise.resolve()
    }
    return app.ensureLogin().then(function () {
      return cloudApi.stats('snapshot')
    }).then(function (payload) {
      self.applyLevel(payload)
    }).catch(function () {
    })
  },

  /**
   * 把快照换算成等级并写入 data。
   * @param {Object} payload stats.snapshot 的返回体
   */
  applyLevel(payload) {
    if (!payload) return
    const result = achievements.computeBadges(payload)
    this._levelResult = result
    this.setData({ level: result.level, levelTitle: result.title })
    this.syncLevel(result)
  },

  /**
   * 把本地算出的等级同步到云端，让排行榜里自己这一行始终是最新等级。
   * 同一等级只同步一次；失败静默，不阻塞页面。
   * @param {Object} result computeBadges 的结果
   * @returns {Promise<void>}
   */
  syncLevel(result) {
    if (!result) return Promise.resolve()
    const stamp = result.level + ':' + result.unlocked
    if (this._syncedLevel === stamp) return Promise.resolve()
    this._syncedLevel = stamp
    const self = this
    return cloudApi.achievement('sync', {
      level: result.level,
      unlocked: result.unlocked,
      title: result.title
    }).then(function () {
      // 等级有变化时把排行重拉一次，避免「资料卡 Lv.14、排行里还是 Lv.13」
      if (self.data.rankTop.length) return self.loadRank(true)
    }).catch(function () {})
  },

  /**
   * 拉取等级排行榜，把前三名与「我的名次」直接铺在「我的」页。
   * force 为 true 时跳过一次缓存（下拉刷新用）；失败只显示提示，不影响页面其它内容。
   * @param {boolean} [force] 是否强制刷新
   * @returns {Promise<void>}
   */
  loadRank(force) {
    const self = this
    if (this._rankInflight) return this._rankInflight
    if (!force && this.data.rankTop.length) return Promise.resolve()
    this.setData({ rankLoading: true, rankError: '' })
    this._rankInflight = app.ensureLogin().then(function () {
      return cloudApi.achievement('rank')
    }).then(function (data) {
      self._rankInflight = null
      self.applyRank(data || {})
    }).catch(function (err) {
      self._rankInflight = null
      self.setData({ rankLoading: false, rankError: ui.plainError(err) })
    })
    return this._rankInflight
  },

  /**
   * 把排行榜返回体拆成「前三名」与「我的名次」两组写入 data。
   * 自己已经在前三名时不再重复展示；名次只用于展示，不参与成就计算。
   * @param {Object} data achievement.rank 的返回体
   */
  applyRank(data) {
    const self = this
    const rows = (data.list || []).map(function (item, index) {
      return {
        rank: index + 1,
        name: item.nickname || item.maskedOpenid || '匿名用户',
        level: item.level || 0,
        unlocked: item.unlocked || 0,
        mine: !!item.mine
      }
    })
    const mine = rows.filter(function (row) { return row.mine })[0] || null
    // 自己这一行用本地刚算出的等级兜底，保证与资料卡上的 Lv 一致（哪怕云端还没同步完）
    if (mine && self.data.level) mine.level = self.data.level
    rows.forEach(function (row) {
      row.levelText = row.level > 0 ? 'Lv.' + row.level : '未定级'
    })
    this.setData({
      rankLoading: false,
      rankError: '',
      rankTop: rows.slice(0, 3),
      rankMine: mine && mine.rank > 3 ? mine : null,
      myRankText: data.myRank ? '第 ' + data.myRank + ' 名' : '还没有名次',
      rankTotal: data.total || rows.length
    })
  },

  // 打开成就页：看总等级、已解锁徽章与完整排行榜
  goAchievements() {
    wx.navigateTo({ url: '/pages/achievements/achievements' })
  },

  // 进入偏好/设置二级页
  goPrefs() {
    wx.navigateTo({ url: '/pages/prefs/prefs' })
  },

  // 占位空函数：用于 catchtap 吞掉点击冒泡
  noop() {},

  // ---------- 今日穿哪条 ----------
  // 展示「今日穿哪条」弹层；没有可穿档案时提示先去记一笔
  setWearPick(item) {
    if (!item) {
      this.setData({ pickBusy: false, pickVisible: false })
      ui.toast('还没有可穿的档案，先去记一笔吧')
      return
    }
    this._pick = item
    this.setData({
      pickBusy: false,
      pickVisible: true,
      pickItem: {
        title: fmt.itemTitle(item),
        meta: (item.wearCount ? '穿过 ' + item.wearCount + ' 次' : '还没穿过') + ' · ' + fmt.formatMoney(item.price || 0)
      }
    })
    tabbar.hide()
  },

  // 随机抽一条可穿档案展示（抽的过程中按钮置 busy 防重复点击）
  onWearPick() {
    if (this.data.pickBusy) return
    const self = this
    this.setData({ pickBusy: true })
    app.ensureLogin().then(function () {
      return wardrobe.wearableItems()
    }).then(function (items) {
      self.setWearPick(wardrobe.pickRandom(items || []))
    }).catch(function (err) {
      self.setData({ pickBusy: false })
      ui.errorToast(err)
    })
  },

  // 换一条：尽量避开当前这条，只有一条时仍返回它
  repick() {
    const self = this
    const current = this._pick
    wardrobe.wearableItems().then(function (items) {
      const list = items || []
      if (list.length > 1 && current) {
        const others = list.filter(function (item) { return item._id !== current._id })
        self.setWearPick(wardrobe.pickRandom(others))
        return
      }
      self.setWearPick(wardrobe.pickRandom(list))
    }).catch(function (err) {
      ui.errorToast(err)
    })
  },

  // 确认穿着：写入穿着记录后清缓存、标记全部数据变脏，并收起弹层
  wearPick() {
    const item = this._pick
    if (!item || this.data.pickBusy) return
    const self = this
    this.setData({ pickBusy: true })
    cloudApi.stocking('wear', { id: item._id }).then(function () {
      wardrobe.invalidate()
      store.markAllDirty()
      self.setData({ pickBusy: false, pickVisible: false })
      self._pick = null
      tabbar.show()
      ui.toast('已记录穿着 · ' + fmt.itemTitle(item), 'success')
    }).catch(function (err) {
      self.setData({ pickBusy: false })
      ui.errorToast(err)
    })
  },

  // 关闭「今日穿哪条」弹层并恢复底栏
  closePick() {
    this.setData({ pickVisible: false })
    tabbar.show()
  },

  // ---------- 随便翻一条 ----------
  // 随便翻一条：从在用档案里随机挑一条跳详情
  onRandomDetail() {
    if (this.data.pickBusy) return
    const self = this
    this.setData({ pickBusy: true })
    app.ensureLogin().then(function () {
      return wardrobe.activeItems()
    }).then(function (items) {
      self.setData({ pickBusy: false })
      const item = wardrobe.pickRandom(items || [])
      if (!item) {
        ui.toast('衣橱还是空的，先记一笔吧')
        return
      }
      wx.navigateTo({ url: '/pages/detail/detail?id=' + item._id })
    }).catch(function (err) {
      self.setData({ pickBusy: false })
      ui.errorToast(err)
    })
  },

  // ---------- 衣橱体检 ----------
  // 衣橱体检：统计从未穿过、待洗、超过 60 天没穿、损耗待处理，并生成建议文案
  onHealthCheck() {
    if (this.data.pickBusy) return
    const self = this
    this.setData({ pickBusy: true })
    app.ensureLogin().then(function () {
      return wardrobe.activeItems()
    }).then(function (items) {
      self.setData({ pickBusy: false })
      const list = items || []
      if (!list.length) {
        ui.toast('衣橱还是空的，先记一笔吧')
        return
      }
      const counts = { never: 0, wash: 0, damaged: 0, idle: 0 }
      list.forEach(function (item) {
        if (!item.wearCount) counts.never += 1
        if (item.state === 'NEED_WASH') counts.wash += 1
        if (item.state === 'DAMAGED') counts.damaged += 1
        const ref = item.lastWorn || item.createdAt || ''
        if (daysSince(ref) > 60) counts.idle += 1
      })
      const lines = [
        { label: '从未穿过', value: counts.never + ' 条' },
        { label: '待洗', value: counts.wash + ' 条' },
        { label: '超过 60 天没穿', value: counts.idle + ' 条' },
        { label: '损耗待处理', value: counts.damaged + ' 条' }
      ]
      const tips = []
      if (counts.never) tips.push('有 ' + counts.never + ' 条还没穿过，翻出来搭一次吧')
      if (counts.wash) tips.push(counts.wash + ' 条该洗了')
      if (counts.idle) tips.push(counts.idle + ' 条躺了两个月，考虑断舍离')
      if (counts.damaged) tips.push(counts.damaged + ' 条损耗待处理')
      self.setData({
        healthVisible: true,
        healthLines: lines,
        healthTip: tips.length ? tips.join('；') : '衣橱状态很健康，继续保持'
      })
      tabbar.hide()
    }).catch(function (err) {
      self.setData({ pickBusy: false })
      ui.errorToast(err)
    })
  },

  // 关闭体检弹层并恢复底栏
  closeHealth() {
    this.setData({ healthVisible: false })
    tabbar.show()
  }
})
