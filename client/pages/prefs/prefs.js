// pages/prefs/prefs.js — 设置入口页：展示账号信息与版本号，并跳转用户资料、数据管理、关于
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

  // 每次显示都刷新账号资料与脱敏 openid；登录失败静默处理，不影响各入口可用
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

  // 进入用户资料编辑页
  goUser() {
    wx.navigateTo({ url: '/pages/user/user' })
  },

  // 进入数据管理页（导出备份 / 清空数据）
  goData() {
    wx.navigateTo({ url: '/pages/data/data' })
  },

  // 进入关于页（帮助、隐私政策、服务条款）
  goAbout() {
    wx.navigateTo({ url: '/pages/about/about' })
  },

  // 把版本、时间、账号标识拼成反馈信息写入剪贴板，方便反馈问题时附上
  copyFeedback() {
    wx.setClipboardData({
      data: ['【丝物手记 · 反馈信息】', '版本：v' + this.data.version, '时间：' + new Date().toLocaleString(), '本人标识：' + (this.data.openidMasked || '未登录')].join('\n'),
      success: function () { ui.toast('反馈信息已复制') },
      fail: function () { ui.toast('复制失败，请稍后重试') }
    })
  },

  // 退出登录：二次确认后清本地登录态并重启到登录页，云端档案不动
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
