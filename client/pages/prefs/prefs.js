const app = getApp()
const config = require('../../config')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')

Page({
  data: {
    version: config.APP_VERSION || '2.0.0',
    appName: config.APP_NAME || '丝物手记',
    nickname: '',
    avatarUrl: '',
    avatarLetter: '丝',
    openidMasked: ''
  },

  onShow() {
    const self = this
    app.ensureLogin().then(function (res) {
      const user = (res && res.user) || app.globalData.user || {}
      const openid = (res && res.openid) || app.globalData.openid || ''
      const nickname = user.nickname || ''
      self.setData({
        nickname: nickname,
        avatarUrl: user.avatarUrl || '',
        avatarLetter: nickname ? nickname.slice(0, 1) : '丝',
        openidMasked: fmt.maskOpenid(openid)
      })
    }).catch(function () {
      // 账号信息失败不阻塞设置页使用
    })
  },

  goUser() {
    wx.navigateTo({ url: '/pages/user/user' })
  },

  goData() {
    wx.navigateTo({ url: '/pages/data/data' })
  },

  goAbout() {
    wx.navigateTo({ url: '/pages/about/about' })
  },

  copyFeedback() {
    wx.setClipboardData({
      data: ['【丝物手记 · 反馈信息】', '版本：v' + this.data.version, '时间：' + new Date().toLocaleString(), '本人标识：' + (this.data.openidMasked || '未登录')].join('\n'),
      success: function () { ui.toast('反馈信息已复制') },
      fail: function () { ui.toast('复制失败，请稍后重试') }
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
  }
})
