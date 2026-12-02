const app = getApp()
const config = require('../../config')
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const store = require('../../utils/store')
const wardrobe = require('../../utils/wardrobe')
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
    tip: TIPS[0]
  },

  onShow() {
    this.syncTabBar()
    this.setData({ tip: TIPS[Math.floor(Math.random() * TIPS.length)] })
    this.load()
  },

  syncTabBar() {
    if (typeof this.getTabBar !== 'function') return
    const tabBar = this.getTabBar()
    if (tabBar) tabBar.setData({ selected: 3, hidden: false })
  },

  onPullDownRefresh() {
    this.load(true).then(function () {
      wx.stopPullDownRefresh()
    }).catch(function () {
      wx.stopPullDownRefresh()
    })
  },

  load() {
    const self = this
    return app.ensureLogin().then(function (res) {
      self.applyUser((res && res.user) || app.globalData.user || {})
      return true
    }).catch(function (err) {
      self.setData({ loaded: true, loginError: ui.errorText(err) })
    })
  },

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

  retry() {
    app.globalData.loginReady = null
    this.setData({ loginError: '' })
    this.load()
  },

  goPrefs() {
    wx.navigateTo({ url: '/pages/prefs/prefs' })
  },

  noop() {},

  // ---------- 今日穿哪条 ----------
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

  closePick() {
    this.setData({ pickVisible: false })
    tabbar.show()
  },

  // ---------- 随便翻一条 ----------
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

  closeHealth() {
    this.setData({ healthVisible: false })
    tabbar.show()
  }
})
