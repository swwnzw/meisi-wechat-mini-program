// pages/prefs/prefs.js — 设置入口页：展示账号信息与版本号，并跳转用户资料、数据管理、关于
const app = getApp()
const config = require('../../config')
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const subscribe = require('../../utils/subscribe')

// 开发者入口：底部版本号连续长按 5 次；次数只存在内存里，离开页面即重置
const DEV_TAP_NEED = 5

Page({
  data: {
    version: config.APP_VERSION || '2.0.0',
    appName: config.APP_NAME || '丝物手记',
    remindDesc: subscribe.configured() ? '点一下开启，待洗和久未穿会提醒你' : '开发者还没配置模板，暂时不可用',
    nickname: '',
    avatarUrl: '',
    avatarLetter: '丝',
    openidMasked: ''
  },

  // 开发者入口计数：非管理员连点不会暴露任何信息
  devTaps: 0,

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

  // 长按底部版本号：累计 5 次后校验开发者身份，是管理员才进入后台；普通用户静默无反应
  onFooterLongPress() {
    const self = this
    this.devTaps += 1
    if (this.devTaps < DEV_TAP_NEED) return
    this.devTaps = 0
    cloudApi.admin('whoami').then(function (res) {
      if (res && res.isAdmin) {
        wx.navigateTo({ url: '/pages/admin/admin' })
      }
    }).catch(function () {
      // 校验失败不提示，避免暴露入口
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

  // 进入意见反馈页：填写问题与联系方式，自动附带版本/设备等环境信息
  goFeedback() {
    wx.navigateTo({ url: '/pages/feedback/feedback' })
  },

  // 开启订阅提醒：弹一次微信订阅面板，授权结果回传云函数保存
  openRemind() {
    if (!subscribe.configured()) {
      subscribe.request()
      return
    }
    subscribe.request().then(function (res) {
      if (res && res.ok) {
        getApp().globalData.remindOn = true
        getApp().globalData.remindDesc = '已开启，待洗和久未穿会提醒你'
        const page = getCurrentPages()
        const current = page[page.length - 1]
        if (current && current.setData) current.setData({ remindDesc: '已开启，待洗和久未穿会提醒你' })
      }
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
