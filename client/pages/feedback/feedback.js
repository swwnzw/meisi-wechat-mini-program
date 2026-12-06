// pages/feedback/feedback.js — 意见反馈页：填写问题、自动附带环境信息，提交到后台（限流 + 内容筛查）
const app = getApp()
const config = require('../../config')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const cloudApi = require('../../utils/cloud')
const track = require('../../utils/analytics.js').track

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

// 反馈说明文案：说明提交去向、隐私范围与限流规则
function buildHint(lastText) {
  const base = '反馈会直接提交到后台，只包含你填写的内容和上面的环境信息，不包含档案、图片或昵称。同一账号 10 分钟内只能提交一次，每条反馈都会人工查看。'
  return lastText ? base + '你上次提交：' + lastText + '。' : base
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
    submitting: false,
    lastFeedbackText: '',
    // 开发者回复：没回复时为空，wxml 用 wx:if 控制显示
    replyText: '',
    replyAtText: '',
    hintText: buildHint('')
  },

  onLoad() {
    this.setData({
      deviceText: readDeviceText(),
      fromPage: readFromPage()
    })
    this.restoreDraft()
    this.loadAccount()
    this.loadLatest()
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

  // 读取本人最近一条反馈，用于展示「上次提交」和开发者回复（失败静默）
  loadLatest() {
    const self = this
    cloudApi.feedback('latest', {}).then(function (res) {
      const item = res && res.item
      if (!item) return
      const text = fmt.formatDateTime(new Date(Number(item.createdAt) || Date.now()))
      const status = item.status === 'done' ? '已处理' : '待处理'
      const lastText = text + ' · ' + status
      // 开发者回复：有回复就单独显示一块，没有则保持隐藏
      const reply = String(item.reply || '').trim()
      const patch = { lastFeedbackText: lastText, hintText: buildHint(lastText), replyText: reply }
      if (reply) {
        patch.replyAtText = item.replyAt
          ? fmt.formatDateTime(new Date(Number(item.replyAt) || Date.now()))
          : ''
      }
      self.setData(patch)
    }).catch(function () {})
  },

  onContentInput(e) {
    this.setData({ content: String((e && e.detail && e.detail.value) || '').slice(0, MAX_LEN) })
  },

  onContactInput(e) {
    this.setData({ contact: String((e && e.detail && e.detail.value) || '').slice(0, MAX_CONTACT) })
  },

  // 校验内容后提交到后台：成功清草稿并提示；限流/不合规按云函数返回的文案提示
  submit() {
    if (this.data.submitting) return
    const content = String(this.data.content || '').trim()
    if (content.length < MIN_LEN) {
      ui.toast('请把情况写得再具体一点（至少 ' + MIN_LEN + ' 个字）')
      return
    }
    const self = this
    this.setData({ submitting: true })
    cloudApi.feedback('submit', {
      content: content,
      contact: String(this.data.contact || '').trim(),
      version: 'v' + this.data.version,
      device: this.data.deviceText,
      page: this.data.fromPage
    }).then(function () {
      try { wx.removeStorageSync(DRAFT_KEY) } catch (err) {}
      self.setData({ submitting: false, content: '', contact: '', lastFeedbackText: '' })
      self.loadLatest()
      track('feedback_submit')
      ui.alertModal('反馈已提交，感谢你！\n我们会尽快在后台查看；如果留了联系方式，需要时会联系你。')
    }).catch(function (err) {
      self.setData({ submitting: false })
      const msg = (err && err.message) || '提交失败，请稍后重试'
      if (err && err.code === 403) {
        ui.alertModal(msg)
      } else if (err && err.code === 429) {
        ui.alertModal(msg)
      } else {
        ui.toast(msg)
      }
    })
  }
})
