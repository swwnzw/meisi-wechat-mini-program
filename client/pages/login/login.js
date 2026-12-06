// pages/login/login.js — 登录页：微信一键登录/重新登录，并说明账号切换规则
const app = getApp()
const config = require('../../config')
const ui = require('../../utils/ui')
const track = require('../../utils/analytics.js').track

Page({
  data: {
    appName: config.APP_NAME || '丝物手记',
    version: config.APP_VERSION || '2.0.0',
    lastAccountMasked: '',
    logging: false,
    error: ''
  },

  // 已登录且没退出过时直接切到首页，避免停留在登录页
  onLoad() {
    if (!app.globalData.loggedOut && app.globalData.openid) {
      wx.switchTab({ url: '/pages/index/index' })
    }
  },

  // 显示上次登录账号的脱敏标识，方便认出当前账号
  onShow() {
    this.setData({ lastAccountMasked: app.lastAccountMasked() })
  },

  // 一键登录：清退出标记后重新拉起登录，成功切首页，失败展示错误
  doLogin() {
    if (this.data.logging) return
    const self = this
    this.setData({ logging: true, error: '' })
    const loading = ui.loading('正在登录')
    app.relogin().then(function () {
      loading.hide()
      self.setData({ logging: false, lastAccountMasked: app.lastAccountMasked() })
      ui.toast('登录成功', 'success')
      track('login_success')
      setTimeout(function () {
        wx.switchTab({ url: '/pages/index/index' })
      }, 300)
    }).catch(function (err) {
      loading.hide()
      self.setData({ logging: false, error: ui.errorText(err) })
      ui.errorToast(err)
    })
  },

  // 小程序无法选择微信账号：说清楚规则，而不是给一个假的「切换」动作
  openSwitchHelp() {
    const lines = [
      '小程序固定使用你当前登录的微信账号，一个微信对应一份档案。',
      '',
      '如果有多个微信账号：',
      '1. 先在微信「我 → 设置 → 切换账号」换到另一个号',
      '2. 再重新打开本小程序（或在右上角「…」里重新进入）',
      '3. 数据会按新账号隔离，原账号档案不会出现在新账号里'
    ]
    ui.confirm(lines.join('\n'), {
      title: '关于切换账号',
      confirmText: '知道了',
      cancelText: '关闭'
    })
  },

  // 进入关于页查看隐私政策与服务条款
  goAgreement() {
    wx.navigateTo({ url: '/pages/about/about' })
  },

  // 登录失败后重试：清错误文案再走一次登录
  retry() {
    this.setData({ error: '' })
    this.doLogin()
  }
})
