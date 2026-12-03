// pages/data/data.js — 数据管理页：导出备份到剪贴板、清空全部数据
const cloudApi = require('../../utils/cloud')
const ui = require('../../utils/ui')
const store = require('../../utils/store')

const PURGE_CONFIRM_TEXT = '确认清空'
const DELETE_ACCOUNT_CONFIRM_TEXT = '注销'

Page({
  data: {
    exporting: false,
    purging: false,
    deletingAccount: false
  },

  // 导出备份：把云函数返回的全量数据转成 JSON 文本复制到剪贴板，并提示档案/记录条数
  exportData() {
    if (this.data.exporting) return
    const self = this
    this.setData({ exporting: true })
    const loading = ui.loading('正在准备备份')
    cloudApi.stocking('export').then(function (res) {
      loading.hide()
      self.setData({ exporting: false })
      const payload = res || {}
      const counts = payload.counts || {}
      const stockings = payload.stockings || []
      const events = payload.events || []
      const dicts = payload.dicts || []
      const stockingCount = typeof counts.stockings === 'number' ? counts.stockings : stockings.length
      const eventCount = typeof counts.events === 'number' ? counts.events : events.length
      const dictCount = typeof counts.dicts === 'number' ? counts.dicts : dicts.length
      const truncated = payload.truncated === true
      let text = ''
      try {
        text = JSON.stringify(payload, null, 2)
      } catch (err) {
        ui.toast('备份生成失败，请重试')
        return
      }
      wx.setClipboardData({
        data: text,
        success: function () {
          if (truncated) {
            ui.alertModal('备份已复制，但超过单次导出上限：档案 ' + stockingCount + ' 条、记录 ' + eventCount + ' 条，可能不完整。\n请确认记录条数后再决定是否清空数据。')
            return
          }
          ui.toast('备份已复制：档案 ' + stockingCount + ' 条 · 记录 ' + eventCount + ' 条', 'success', 2600)
        },
        fail: function () {
          ui.toast('复制失败，请检查剪贴板权限后重试')
        }
      })
    }).catch(function (err) {
      loading.hide()
      self.setData({ exporting: false })
      ui.errorToast('备份失败：' + ui.errorText(err))
    })
  },

  // 清空数据三步确认：危险确认 → 手动输入「确认清空」→ 调用清空接口
  purgeAll() {
    if (this.data.purging) return
    const self = this
    ui.confirm('将删除你的全部档案、记录、自定义品牌等字典项与云端图片，删除后无法恢复。\n头像与昵称会保留。\n建议先「导出备份」保存一份。', {
      title: '清空全部数据',
      confirmText: '继续',
      danger: true
    }).then(function (ok) {
      if (!ok) return null
      return ui.prompt('再确认一次', '请输入“' + PURGE_CONFIRM_TEXT + '”', '').then(function (input) {
        if (input === null) return null
        if (input !== PURGE_CONFIRM_TEXT) {
          ui.toast('输入不匹配，已取消')
          return null
        }
        return self.runPurge()
      })
    }).catch(function (err) {
      ui.errorToast(err)
    })
  },

  // 注销账号三步确认：说明影响 → 手动输入「注销」→ 调用删除接口，成功后清本地状态回登录页
  deleteAccount() {
    if (this.data.deletingAccount) return
    const self = this
    ui.confirm('将删除你的账号与全部数据：档案、穿着记录、自定义字典、意见反馈、云端图片和头像，删除后无法恢复。\n只想清空档案请用「清空全部数据」。', {
      title: '注销账号',
      confirmText: '继续',
      danger: true
    }).then(function (ok) {
      if (!ok) return null
      return ui.prompt('再确认一次', '请输入“' + DELETE_ACCOUNT_CONFIRM_TEXT + '”', '').then(function (input) {
        if (input === null) return null
        if (input !== DELETE_ACCOUNT_CONFIRM_TEXT) {
          ui.toast('输入不匹配，已取消')
          return null
        }
        return self.runDeleteAccount()
      })
    }).catch(function (err) {
      ui.errorToast(err)
    })
  },

  // 真正执行注销：清除本地缓存与登录态，回到登录页（该微信号再次进入即为全新账号）
  runDeleteAccount() {
    const self = this
    const app = getApp()
    this.setData({ deletingAccount: true })
    const loading = ui.loading('正在注销')
    return cloudApi.deleteAccount('DELETE-MY-ACCOUNT').then(function (res) {
      loading.hide()
      self.setData({ deletingAccount: false })
      store.markAllDirty()
      store.clearCache()
      wx.clearStorageSync()
      if (app && app.globalData) {
        app.globalData.loggedOut = true
        app.globalData.openid = ''
        app.globalData.user = null
        app.globalData.loginReady = null
      }
      const payload = res || {}
      let text = '账号已注销'
      if (payload.stockings) text += '，删除档案 ' + payload.stockings + ' 条'
      if (payload.events) text += '、记录 ' + payload.events + ' 条'
      ui.toast(text, 'success', 2400)
      setTimeout(function () {
        wx.reLaunch({ url: '/pages/login/login' })
      }, 1000)
    }).catch(function (err) {
      loading.hide()
      self.setData({ deletingAccount: false })
      ui.errorToast('注销失败：' + ui.errorText(err))
    })
  },

  // 真正执行清空：成功后清本地缓存、标记全部数据过期，并回到首页
  runPurge() {
    const self = this
    this.setData({ purging: true })
    const loading = ui.loading('正在清空')
    return cloudApi.stocking('purge', { confirm: 'DELETE-ALL' }).then(function (res) {
      loading.hide()
      self.setData({ purging: false })
      store.markAllDirty()
      store.clearCache()
      const counts = (res && res.counts) || {}
      const stockingCount = counts.stockings || 0
      const eventCount = counts.events || 0
      const fileCount = counts.files || 0
      let text = '已清空'
      if (stockingCount || eventCount) text += ' 档案 ' + stockingCount + ' 条、记录 ' + eventCount + ' 条'
      if (fileCount) text += '，删除图片 ' + fileCount + ' 张'
      if (!stockingCount && !eventCount && !fileCount) text = '已清空全部数据'
      ui.toast(text, 'success', 2400)
      setTimeout(function () {
        wx.switchTab({ url: '/pages/index/index' })
      }, 900)
    }).catch(function (err) {
      loading.hide()
      self.setData({ purging: false })
      ui.errorToast('清空失败：' + ui.errorText(err))
    })
  }
})
