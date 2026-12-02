const app = getApp()
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const store = require('../../utils/store')

Page({
  data: {
    loaded: false,
    nickname: '',
    avatarUrl: '',
    avatarLetter: '美',
    openidMasked: '未登录',
    saving: false
  },

  onShow() {
    this.load()
  },

  load() {
    const self = this
    return app.ensureLogin().then(function (res) {
      self.applyUser((res && res.user) || app.globalData.user || {}, (res && res.openid) || app.globalData.openid || '')
    }).catch(function (err) {
      self.setData({ loaded: true })
      ui.errorToast(err)
    })
  },

  applyUser(user, openid) {
    const nickname = (user && user.nickname) || ''
    this.setData({
      loaded: true,
      nickname: nickname,
      avatarUrl: (user && user.avatarUrl) || '',
      avatarLetter: nickname ? nickname.slice(0, 1) : '美',
      openidMasked: fmt.maskOpenid(openid)
    })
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
        if (file) self.uploadAvatar(file.tempFilePath)
      },
      fail: function () {}
    })
  },

  uploadAvatar(tempPath) {
    const self = this
    const loading = ui.loading('正在更新头像')
    const fail = function (err) { loading.hide(); ui.errorToast(err) }
    const doUpload = function (path) {
      return cloudApi.uploadAvatar(path).then(function (fileID) {
        return app.login({ avatarUrl: fileID }).then(function () {
          loading.hide()
          self.setData({ avatarUrl: fileID })
          ui.toast('头像已更新', 'success')
        })
      })
    }
    wx.compressImage({
      src: tempPath,
      quality: 70,
      compressedWidth: 512,
      success: function (r) { doUpload(r.tempFilePath || tempPath).catch(fail) },
      fail: function () { doUpload(tempPath).catch(fail) }
    })
  },

  onNicknameInput(e) {
    this.setData({ nickname: (e.detail && e.detail.value) || '' })
  },

  saveProfile() {
    if (this.data.saving) return
    const self = this
    const nickname = String(this.data.nickname || '').trim()
    if (!nickname) { ui.toast('请先填写昵称'); return }
    if (nickname.length > 12) { ui.toast('昵称最多 12 个字'); return }
    this.setData({ saving: true })
    const loading = ui.loading('正在保存')
    const payload = { nickname: nickname }
    if (this.data.avatarUrl) payload.avatarUrl = this.data.avatarUrl
    app.login(payload).then(function (res) {
      loading.hide()
      const user = (res && res.user) || {}
      self.setData({
        saving: false,
        nickname: user.nickname || nickname,
        avatarLetter: (user.nickname || nickname).slice(0, 1) || '美'
      })
      store.markDirty('index')
      ui.toast('资料已保存', 'success')
    }).catch(function (err) {
      loading.hide()
      self.setData({ saving: false })
      ui.errorToast(err)
    })
  },

  copyAccountId() {
    const openid = app.globalData.openid
    if (!openid) { ui.toast('尚未同步账号，请稍后重试'); return }
    wx.setClipboardData({
      data: openid,
      success: function () { ui.toast('账号标识已复制') },
      fail: function () { ui.toast('复制失败，请稍后重试') }
    })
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
  }
})
