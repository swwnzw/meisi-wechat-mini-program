// pages/user/user.js — 用户资料页：展示与修改昵称、更换头像、复制账号标识与切换账号说明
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
    avatarLetter: '丝',
    openidMasked: '未登录',
    saving: false
  },

  // 每次显示都重新拉取用户资料，保证在别处改过也能同步
  onShow() {
    this.load()
  },

  // 确保登录后把用户资料与 openid 写入页面，失败时提示错误
  load() {
    const self = this
    return app.ensureLogin().then(function (res) {
      self.applyUser((res && res.user) || app.globalData.user || {}, (res && res.openid) || app.globalData.openid || '')
    }).catch(function (err) {
      self.setData({ loaded: true })
      ui.errorToast(err)
    })
  },

  /**
   * 把用户资料写入页面，昵称为空时头像字母用「丝」兜底。
   * @param {Object} user 用户信息（nickname/avatarUrl）
   * @param {string} openid 用于展示脱敏账号标识
   */
  applyUser(user, openid) {
    const nickname = (user && user.nickname) || ''
    this.setData({
      loaded: true,
      nickname: nickname,
      avatarUrl: (user && user.avatarUrl) || '',
      avatarLetter: nickname ? nickname.slice(0, 1) : '丝',
      openidMasked: fmt.maskOpenid(openid)
    })
  },

  // 从相册或相机选一张图作为新头像，选完立即上传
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

  // 更换头像：先压缩到 512 宽（质量 70）再上传，成功后用返回的 fileID 更新资料
  uploadAvatar(tempPath) {
    const self = this
    const loading = ui.loading('正在更新头像')
    // 上传失败的统一收尾：关掉 loading 并提示错误
    const fail = function (err) { loading.hide(); ui.errorToast(err) }
    // 执行头像上传：拿到 fileID 后写入用户资料并刷新页面展示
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

  // 昵称输入实时同步到 data，保存时再统一校验
  onNicknameInput(e) {
    this.setData({ nickname: (e.detail && e.detail.value) || '' })
  },

  // 保存资料：校验昵称非空且不超过 12 字，保存后标记首页数据变脏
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
        avatarLetter: (user.nickname || nickname).slice(0, 1) || '丝'
      })
      store.markDirty('index')
      ui.toast('资料已保存', 'success')
    }).catch(function (err) {
      loading.hide()
      self.setData({ saving: false })
      ui.errorToast(err)
    })
  },

  // 复制账号标识（openid）到剪贴板，方便反馈问题时提供
  copyAccountId() {
    const openid = app.globalData.openid
    if (!openid) { ui.toast('尚未同步账号，请稍后重试'); return }
    ui.confirm('账号标识用于定位问题，属于个人身份信息。\n复制后请只发给开发者，不要公开发布。', {
      title: '复制账号标识',
      confirmText: '复制',
      cancelText: '取消'
    }).then(function (ok) {
      if (!ok) return
      wx.setClipboardData({
        data: openid,
        success: function () { ui.toast('账号标识已复制') },
        fail: function () { ui.toast('复制失败，请稍后重试') }
      })
    })
  },

  // 切换账号说明：小程序无法选号，只能退出后用另一个微信重新打开
  switchAccount() {
    ui.confirm('小程序固定使用你当前登录的微信账号，一个微信对应一份档案。\n\n如果有多个微信账号：\n1. 先在微信「我 → 设置 → 切换账号」换到另一个号\n2. 再重新打开本小程序\n\n也可以用下面的按钮先退出当前账号。', {
      title: '切换账号',
      confirmText: '退出当前账号',
      cancelText: '知道了'
    }).then(function (ok) {
      if (!ok) return
      app.logout()
      wx.reLaunch({ url: '/pages/login/login' })
    }).catch(function (err) {
      ui.errorToast(err)
    })
  }
})
