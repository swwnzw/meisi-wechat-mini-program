const app = getApp()
const config = require('../../config')
const ui = require('../../utils/ui')
Page({
  data: {
    appName: config.APP_NAME || '丝物手记',
    version: config.APP_VERSION || '2.0.0',
    logging: false,
    error: ''
  },
  onLoad() {
    if (!app.globalData.loggedOut && app.globalData.openid) {
      wx.switchTab({ url: '/pages/index/index' })
    }
  },
  doLogin() {
    if (this.data.logging) return
    const self = this
    this.setData({ logging: true, error: '' })
    const loading = ui.loading('正在登录')
    app.relogin().then(function () {
      loading.hide()
      self.setData({ logging: false })
      ui.toast('登录成功', 'success')
      setTimeout(function () {
        wx.switchTab({ url: '/pages/index/index' })
      }, 300)
    }).catch(function (err) {
      loading.hide()
      self.setData({ logging: false, error: ui.errorText(err) })
      ui.errorToast(err)
    })
  },
  switchAccount() {
    ui.confirm('小程序会使用你当前登录的微信账号，数据也按该账号保存。\n如需换号，请先在微信里切换账号，再重新打开小程序。', {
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
  goAgreement() {
    wx.navigateTo({ url: '/pages/about/about' })
  },
  retry() {
    this.setData({ error: '' })
    this.doLogin()
  }
})
