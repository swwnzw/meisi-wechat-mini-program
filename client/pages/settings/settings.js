const app = getApp()
const config = require('../../config')
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const store = require('../../utils/store')

const SUMMARY_KEY = 'settings:overview'

Page({
  data: {
    loaded: false,
    loginError: '',
    nickname: '',
    avatarUrl: '',
    avatarLetter: '美',
    openidMasked: '',
    version: config.APP_VERSION || '2.0.0',
    appName: config.APP_NAME || '美丝',
    summary: { count: 0, amountText: '¥0.00', monthNew: 0, wears: 0 }
  },

  onShow() {
    this.load()
  },

  onPullDownRefresh() {
    this.load(true).then(function () {
      wx.stopPullDownRefresh()
    }).catch(function () {
      wx.stopPullDownRefresh()
    })
  },

  load(force) {
    const self = this
    return app.ensureLogin().then(function (res) {
      self.applyUser((res && res.user) || app.globalData.user || {}, (res && res.openid) || app.globalData.openid || '')
      return self.loadSummary(force)
    }).catch(function (err) {
      self.setData({ loaded: true, loginError: ui.errorText(err) })
    })
  },

  applyUser(user, openid) {
    const nickname = (user && user.nickname) || ''
    this.setData({
      loaded: true,
      loginError: '',
      nickname: nickname,
      avatarUrl: (user && user.avatarUrl) || '',
      avatarLetter: nickname ? nickname.slice(0, 1) : '美',
      openidMasked: fmt.maskOpenid(openid)
    })
  },

  loadSummary(force) {
    const self = this
    const dirty = store.consumeDirty('settings')
    if (!force && !dirty) {
      const cached = store.cacheGet(SUMMARY_KEY, 30000)
      if (cached) { this.setData({ summary: cached }); return Promise.resolve() }
    }
    return cloudApi.stats('overview').then(function (res) {
      const data = res || {}
      const summary = {
        count: data.total || 0,
        amountText: fmt.formatMoney(typeof data.totalAmountAll === 'number' ? data.totalAmountAll : (data.totalAmount || 0)),
        monthNew: data.monthNew || 0,
        wears: data.wears || 0
      }
      self.setData({ summary: summary })
      store.cacheSet(SUMMARY_KEY, summary, 30000)
    }).catch(function () {})
  },

  goUser() {
    wx.navigateTo({ url: '/pages/user/user' })
  },

  goData() {
    wx.navigateTo({ url: '/pages/data/data' })
  },

  goRecord() {
    wx.navigateTo({ url: '/pages/record/record' })
  },

  goGallery() {
    wx.navigateTo({ url: '/pages/gallery/gallery' })
  },

  goStats() {
    wx.switchTab({ url: '/pages/stats/stats' })
  },

  goTrash() {
    store.setIntent({ view: 'trash', state: '' })
    wx.switchTab({ url: '/pages/bills/bills' })
  },

  goHelp() {
    wx.navigateTo({ url: '/pages/about/about?section=help' })
  },

  copyFeedback() {
    wx.setClipboardData({
      data: ['【美丝 · 反馈信息】', '版本：v' + this.data.version, '时间：' + new Date().toLocaleString(), '本人标识：' + (this.data.openidMasked || '未登录')].join('\n'),
      success: function () { ui.toast('反馈信息已复制') },
      fail: function () { ui.toast('复制失败，请稍后重试') }
    })
  },

  goAbout() {
    wx.navigateTo({ url: '/pages/about/about' })
  },

  switchAccount() {
    ui.confirm('小程序使用你当前登录的微信账号，档案也按该账号保存。\n如需换号，请先在微信里切换账号，再重新打开小程序。', {
      title: '切换账号',
      confirmText: '退出当前账号',
      cancelText: '知道了'
    }).then(function (ok) {
      if (!ok) return
      app.logout()
      wx.reLaunch({ url: '/pages/login/login' })
      ui.toast('已退出，请在微信中切换账号后重新打开')
    }).catch(function (err) {
      ui.errorToast(err)
    })
  },

  logout() {
    ui.confirm('退出后本机不再自动登录，需要重新点「微信一键登录」。\n你的档案保存在微信云端，不会被删除。', {
      title: '退出登录',
      confirmText: '退出',
      danger: true
    }).then(function (ok) {
      if (!ok) return
      app.logout()
      wx.reLaunch({ url: '/pages/login/login' })
    }).catch(function (err) {
      ui.errorToast(err)
    })
  },

  retry() {
    app.globalData.loginReady = null
    this.setData({ loginError: '' })
    this.load(true)
  }
})
