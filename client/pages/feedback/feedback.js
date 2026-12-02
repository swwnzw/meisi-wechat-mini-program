// pages/feedback/feedback.js — 意见反馈页：填写问题、自动附带环境信息，复制成一段反馈文本
const app = getApp()
const config = require('../../config')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')

const DRAFT_KEY = 'ms:feedback-draft'
const MIN_LEN = 5
const MAX_LEN = 500
const MAX_CONTACT = 40

// 拼接设备型号、系统与微信版本，尽量兼容旧基础库
function readDeviceText() {
  try {
    const dev = wx.getDeviceInfo ? wx.getDeviceInfo() : {}
    const appBase = wx.getAppBaseInfo ? wx.getAppBaseInfo() : {}
    const win = wx.getWindowInfo ? wx.getWindowInfo() : {}
    const model = dev.model || dev.brand || ''
    const system = dev.system || ''
    const wxVersion = appBase.version || ''
    const screen = win.screenWidth && win.screenHeight ? win.screenWidth + 'x' + win.screenHeight : ''
    return [model, system, wxVersion ? '微信 ' + wxVersion : '', screen].filter(function (v) { return !!v }).join(' · ')
  } catch (err) {
    return ''
  }
}

// 记录用户从哪个页面进入反馈，方便开发者复现
function readFromPage() {
  try {
    const pages = getCurrentPages()
    const prev = pages.length > 1 ? pages[pages.length - 2] : null
    return (prev && prev.route) || ''
  } catch (err) {
    return ''
  }
}

Page({
  data: {
    appName: config.APP_NAME || '丝物手记',
    version: config.APP_VERSION || '2.0.0',
    content: '',
    contact: '',
    deviceText: '',
    fromPage: '',
    openidMasked: '',
    copying: false
  },

  onLoad() {
    this.setData({
      deviceText: readDeviceText(),
      fromPage: readFromPage()
    })
    this.restoreDraft()
    this.loadAccount()
  },

  // 离开页面时保存草稿，避免误触返回丢失已经写好的内容
  onUnload() {
    this.saveDraft()
  },

  // 读取上次未发送的草稿（内容或联系方式任一非空才恢复）
  restoreDraft() {
    let draft = null
    try {
      draft = wx.getStorageSync(DRAFT_KEY)
    } catch (err) {
      draft = null
    }
    if (!draft || typeof draft !== 'object') return
    const content = typeof draft.content === 'string' ? draft.content.slice(0, MAX_LEN) : ''
    const contact = typeof draft.contact === 'string' ? draft.contact.slice(0, MAX_CONTACT) : ''
    if (!content && !contact) return
    this.setData({ content: content, contact: contact })
  },

  // 把当前内容写入本地草稿；内容为空时删除草稿
  saveDraft() {
    try {
      const content = (this.data.content || '').slice(0, MAX_LEN)
      const contact = (this.data.contact || '').slice(0, MAX_CONTACT)
      if (!content && !contact) {
        wx.removeStorageSync(DRAFT_KEY)
        return
      }
      wx.setStorageSync(DRAFT_KEY, { content: content, contact: contact, savedAt: Date.now() })
    } catch (err) {
      // 存储失败不影响反馈主流程
    }
  },

  // 登录后展示脱敏账号标识；失败不阻塞反馈
  loadAccount() {
    const self = this
    app.ensureLogin().then(function (res) {
      const openid = (res && res.openid) || app.globalData.openid || ''
      self.setData({ openidMasked: fmt.maskOpenid(openid) })
    }).catch(function () {})
  },

  onContentInput(e) {
    this.setData({ content: String((e && e.detail && e.detail.value) || '').slice(0, MAX_LEN) })
  },

  onContactInput(e) {
    this.setData({ contact: String((e && e.detail && e.detail.value) || '').slice(0, MAX_CONTACT) })
  },

  // 校验内容长度后拼出反馈文本并复制到剪贴板，提示用户发送给开发者
  submit() {
    if (this.data.copying) return
    const content = String(this.data.content || '').trim()
    if (content.length < MIN_LEN) {
      ui.toast('请把情况写得再具体一点（至少 ' + MIN_LEN + ' 个字）')
      return
    }
    const contact = String(this.data.contact || '').trim()
    const time = fmt.formatDateTime(new Date())
    const lines = [
      '【' + this.data.appName + ' · 意见反馈】',
      '内容：' + content,
      '联系方式：' + (contact || '未填写'),
      '版本：v' + this.data.version,
      '时间：' + time,
      '设备：' + (this.data.deviceText || '未知'),
      '来源：' + (this.data.fromPage || '未知'),
      '账号：' + (this.data.openidMasked || '未登录')
    ]
    const self = this
    this.setData({ copying: true })
    wx.setClipboardData({
      data: lines.join('\n'),
      success: function () {
        self.setData({ copying: false })
        try { wx.removeStorageSync(DRAFT_KEY) } catch (err) {}
        ui.alertModal('反馈内容已复制。\n请把它粘贴发送给开发者（微信或邮箱都可以），尽量再附上截图；\n复制的内容不包含档案、图片或昵称。')
      },
      fail: function () {
        self.setData({ copying: false })
        ui.toast('复制失败，请检查剪贴板权限后重试')
      }
    })
  }
})
