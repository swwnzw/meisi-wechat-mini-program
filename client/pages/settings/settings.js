const app = getApp()
const config = require('../../config')
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const store = require('../../utils/store')
const PURGE_CONFIRM_TEXT = '确认清空'
const SUMMARY_KEY = 'settings:overview'
const SUMMARY_TTL = 30 * 1000
Page({
  data: {
    loaded: false,
    loginError: '',
    nickname: '',
    avatarUrl: '',
    avatarLetter: '美',
    openidMasked: '',
    summary: {
      count: 0,
      amountText: '¥0.00',
      wears: 0
    },
    version: config.APP_VERSION || '2.0.0',
    appName: config.APP_NAME || '美丝',
    editing: false,
    draftNickname: '',
    savingProfile: false,
    exporting: false,
    purging: false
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
      const user = (res && res.user) || app.globalData.user || {}
      const openid = (res && res.openid) || app.globalData.openid || ''
      self.applyUser(user, openid)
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
      const cached = store.cacheGet(SUMMARY_KEY, SUMMARY_TTL)
      if (cached) {
        this.setData({ summary: cached })
        return Promise.resolve()
      }
    }
    return cloudApi.stats('overview').then(function (res) {
      const data = res || {}
      const summary = {
        count: data.total || 0,
        amountText: fmt.formatMoney(typeof data.totalAmountAll === 'number' ? data.totalAmountAll : (data.totalAmount || 0)),
        wears: data.wears || 0
      }
      self.setData({ summary: summary })
      store.cacheSet(SUMMARY_KEY, summary, SUMMARY_TTL)
    }).catch(function () {
    })
  },
  openEdit() {
    this.setData({ editing: true, draftNickname: this.data.nickname || '' })
  },
  closeEdit() {
    this.setData({ editing: false })
  },
  noop() {},
  onNicknameInput(e) {
    const value = (e.detail && e.detail.value) || ''
    this.setData({ draftNickname: value })
  },
  onAvatarTap() {
    const self = this
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: function (res) {
        const file = res.tempFiles && res.tempFiles[0]
        if (!file) return
        self.uploadAvatar(file.tempFilePath)
      },
      fail: function () {}
    })
  },
  uploadAvatar(tempPath) {
    const self = this
    const loading = ui.loading('正在更新头像')
    const doUpload = function (path) {
      return cloudApi.uploadAvatar(path).then(function (fileID) {
        return app.login({ avatarUrl: fileID }).then(function () {
          loading.hide()
          self.setData({ avatarUrl: fileID })
          ui.toast('头像已更新', 'success')
        })
      })
    }
    const compress = function () {
      wx.compressImage({
        src: tempPath,
        quality: 70,
        compressedWidth: 512,
        success: function (r) { doUpload(r.tempFilePath || tempPath).catch(fail) },
        fail: function () { doUpload(tempPath).catch(fail) }
      })
    }
    const fail = function (err) { loading.hide(); ui.errorToast(err) }
    compress()
  },
  saveProfile() {
    if (this.data.savingProfile) return
    const self = this
    const nickname = String(this.data.draftNickname || '').trim()
    if (!nickname) {
      ui.toast('请先填写昵称')
      return
    }
    if (nickname.length > 12) {
      ui.toast('昵称最多 12 个字')
      return
    }
    const payload = { nickname: nickname }
    if (this.data.avatarUrl) payload.avatarUrl = this.data.avatarUrl
    this.setData({ savingProfile: true })
    const loading = ui.loading('正在保存')
    app.login(payload).then(function (res) {
      loading.hide()
      const user = (res && res.user) || app.globalData.user || {}
      self.setData({
        savingProfile: false,
        editing: false,
        nickname: user.nickname || nickname,
        avatarLetter: (user.nickname || nickname).slice(0, 1) || '美'
      })
      store.markDirty('index')
      ui.toast('资料已保存', 'success')
    }).catch(function (err) {
      loading.hide()
      self.setData({ savingProfile: false })
      ui.errorToast(err)
    })
  },
  switchAccount() {
    ui.confirm('小程序会使用你当前登录的微信账号，档案也按该账号保存。\n如需换号，请先在微信里切换账号，再重新打开小程序。', {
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
      const stockingCount = typeof counts.stockings === 'number' ? counts.stockings : stockings.length
      const eventCount = typeof counts.events === 'number' ? counts.events : events.length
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
  purgeAll() {
    if (this.data.purging) return
    const self = this
    ui.confirm('将删除你的全部档案与记录，删除后无法恢复。\n建议先「导出备份」保存一份。', {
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
  runPurge() {
    const self = this
    this.setData({ purging: true })
    const loading = ui.loading('正在清空')
    return cloudApi.stocking('purge', { confirm: 'DELETE-ALL' }).then(function (res) {
      loading.hide()
      self.setData({ purging: false, summary: { count: 0, amountText: '¥0.00', wears: 0 } })
      store.markAllDirty()
      store.clearCache()
      const counts = (res && res.counts) || {}
      const removedCount = (counts.stockings || 0) + (counts.events || 0) + (counts.dicts || 0)
      const removed = res && (removedCount || res.removed || res.count || res.deleted)
      ui.toast(removed ? '已清空 ' + removed + ' 条记录' : '已清空全部数据', 'success', 2200)
      setTimeout(function () {
        wx.switchTab({ url: '/pages/index/index' })
      }, 900)
    }).catch(function (err) {
      loading.hide()
      self.setData({ purging: false })
      ui.errorToast('清空失败：' + ui.errorText(err))
    })
  },
  goHelp() {
    wx.navigateTo({ url: '/pages/about/about?section=help' })
  },
  copyFeedback() {
    const lines = [
      '【美丝 · 反馈信息】',
      '版本：v' + this.data.version,
      '时间：' + new Date().toLocaleString(),
      '本人标识：' + (this.data.openidMasked || '未登录')
    ]
    wx.setClipboardData({
      data: lines.join('\n'),
      success: function () {
        ui.toast('反馈信息已复制')
      },
      fail: function () {
        ui.toast('复制失败，请稍后重试')
      }
    })
  },
  goBills() {
    store.setIntent({ view: 'active', state: '' })
    wx.switchTab({ url: '/pages/bills/bills' })
  },
  goAbout() {
    wx.navigateTo({ url: '/pages/about/about' })
  },
  retry() {
    app.globalData.loginReady = null
    this.setData({ loginError: '' })
    this.load(true)
  }
})


