// pages/admin/admin.js — 开发者后台：反馈处理、数据概览、巡检与工具
// 入口隐藏：设置页底部版本号连续长按 5 次进入；权限完全由云函数 admin 的白名单决定，
// 普通用户即使打开页面也只会看到「没有权限」。
const app = getApp()
const config = require('../../config')
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')

const STATUS_TEXT = { new: '待处理', processing: '处理中', done: '已处理' }

/**
 * 把云函数返回的时间戳转成「MM-DD HH:mm」。
 * @param {number|string} value 时间戳或 ISO 字符串
 * @returns {string} 展示用时间
 */
function timeText(value) {
  const time = Number(value)
  if (!time) return ''
  const date = new Date(time)
  const pad = function (n) { return n < 10 ? '0' + n : String(n) }
  return pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
}

Page({
  data: {
    checking: true,
    isAdmin: false,
    adminsConfigured: true,
    maskedOpenid: '',
    appName: config.APP_NAME || '丝物手记',
    version: config.APP_VERSION || '2.0.0',
    tab: 'overview',
    overview: null,
    audit: null,
    auditBusy: false,
    cleanupBusy: false,
    fbStatus: 'new',
    fbList: [],
    fbCounts: { all: 0, new: 0, processing: 0, done: 0 },
    fbBusy: false,
    detail: null,
    replyText: '',
    detailBusy: false
  },

  // 页面加载：先向云函数确认身份，是管理员才拉数据
  onLoad() {
    this.checkAccess()
  },

  // 管理员身份校验：非管理员直接显示无权限提示，不发起任何数据请求
  checkAccess() {
    const self = this
    this.setData({ checking: true })
    cloudApi.admin('whoami').then(function (res) {
      self.setData({
        checking: false,
        isAdmin: !!(res && res.isAdmin),
        adminsConfigured: !!(res && res.adminsConfigured),
        maskedOpenid: (res && res.maskedOpenid) || ''
      })
      if (res && res.isAdmin) {
        self.loadOverview()
        return
      }
      // 非管理员：静默退回首页，不向普通用户暴露「后台存在」这一事实；
      // 仅当白名单未配置（开发者自身配置缺失）时保留提示，便于自查。
      if (res && res.adminsConfigured) {
        wx.reLaunch({ url: '/pages/index/index' })
      }
    }).catch(function (err) {
      self.setData({ checking: false, isAdmin: false })
      ui.errorToast(err)
    })
  },

  // 切换顶部页签：概览 / 反馈 / 数据 / 工具，按需懒加载
  onTabTap(e) {
    const tab = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.tab) || 'overview'
    if (tab === this.data.tab) return
    this.setData({ tab: tab })
    if (tab === 'overview' && !this.data.overview) this.loadOverview()
    if (tab === 'feedback' && !this.data.fbList.length) this.loadFeedbacks()
    if (tab === 'data' && !this.data.audit) this.loadAudit()
  },

  // 概览：用户数、档案/事件/反馈总量与今日、近 7 天新增
  loadOverview() {
    const self = this
    return cloudApi.admin('overview').then(function (res) {
      self.setData({ overview: res || null })
    }).catch(function (err) {
      ui.errorToast(err)
    })
  },

  // 反馈列表：按状态筛选，带各状态总数
  loadFeedbacks() {
    const self = this
    if (this.data.fbBusy) return Promise.resolve()
    this.setData({ fbBusy: true })
    return cloudApi.admin('feedbackList', { status: this.data.fbStatus, page: 1, pageSize: 30 }).then(function (res) {
      const list = (res && res.list) || []
      self.setData({
        fbBusy: false,
        fbList: list.map(function (item) {
          return Object.assign({}, item, {
            statusText: STATUS_TEXT[item.status] || item.status,
            timeText: timeText(item.createdAt),
            versionText: /^v/i.test(String(item.version || '')) ? String(item.version) : 'v' + (item.version || '—'),
            shortContent: String(item.content || '').slice(0, 80)
          })
        }),
        fbCounts: (res && res.counts) || { all: 0, new: 0, processing: 0, done: 0 }
      })
    }).catch(function (err) {
      self.setData({ fbBusy: false })
      ui.errorToast(err)
    })
  },

  // 切换反馈状态筛选（空串表示全部，不能把空串当成默认值）
  onFbStatus(e) {
    const raw = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.status) || ''
    const status = ['new', 'processing', 'done'].indexOf(raw) >= 0 ? raw : ''
    this.setData({ fbStatus: status, fbList: [] })
    this.loadFeedbacks()
  },

  // 打开某条反馈详情弹窗
  openFeedback(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || ''
    const row = this.data.fbList.filter(function (item) { return item.id === id })[0]
    if (!row) return
    this.setData({ detail: row, replyText: row.reply || '' })
  },

  // 关闭反馈详情弹窗
  closeDetail() {
    if (this.data.detailBusy) return
    this.setData({ detail: null, replyText: '' })
  },

  // 阻止弹窗内部点击冒泡到遮罩
  noop() {},

  // 输入回复内容（最多 300 字，后端还会再截断一次）
  onReplyInput(e) {
    this.setData({ replyText: String((e && e.detail && e.detail.value) || '') })
  },

  // 保存回复：状态不变的「处理中」也允许先写回复
  saveReply() {
    const detail = this.data.detail
    if (!detail) return Promise.resolve()
    const self = this
    this.setData({ detailBusy: true })
    return cloudApi.admin('feedbackUpdate', { id: detail.id, reply: this.data.replyText }).then(function () {
      self.setData({ detailBusy: false })
      ui.toast('回复已保存')
      self.closeDetail()
      self.loadFeedbacks()
    }).catch(function (err) {
      self.setData({ detailBusy: false })
      ui.errorToast(err)
    })
  },

  // 修改反馈状态：待处理 / 处理中 / 已处理
  setStatus(e) {
    const status = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.status) || ''
    const detail = this.data.detail
    if (!detail || !status) return Promise.resolve()
    const self = this
    this.setData({ detailBusy: true })
    return cloudApi.admin('feedbackUpdate', { id: detail.id, status: status, reply: this.data.replyText }).then(function () {
      self.setData({ detailBusy: false })
      ui.toast('已标记为「' + (STATUS_TEXT[status] || status) + '」')
      self.closeDetail()
      self.loadFeedbacks()
      self.loadOverview()
    }).catch(function (err) {
      self.setData({ detailBusy: false })
      ui.errorToast(err)
    })
  },

  // 删除一条反馈：二次确认后彻底删除
  removeFeedback() {
    const detail = this.data.detail
    if (!detail) return Promise.resolve()
    const self = this
    return ui.confirm('删除后无法恢复，确定删除这条反馈吗？', { title: '删除反馈', confirmText: '删除', danger: true }).then(function (ok) {
      if (!ok) return null
      self.setData({ detailBusy: true })
      return cloudApi.admin('feedbackRemove', { id: detail.id, confirm: 'DELETE-FEEDBACK' }).then(function () {
        self.setData({ detailBusy: false })
        ui.toast('已删除')
        self.closeDetail()
        self.loadFeedbacks()
        self.loadOverview()
      })
    }).catch(function (err) {
      self.setData({ detailBusy: false })
      ui.errorToast(err)
    })
  },

  // 数据巡检：测试档案、孤儿事件、图片一致性、未处理反馈
  loadAudit() {
    const self = this
    if (this.data.auditBusy) return Promise.resolve()
    this.setData({ auditBusy: true })
    return cloudApi.admin('dataAudit').then(function (res) {
      self.setData({ auditBusy: false, audit: res || null })
    }).catch(function (err) {
      self.setData({ auditBusy: false })
      ui.errorToast(err)
    })
  },

  // 清理测试档案（品牌 T- 开头 / 含 CHK、测试）：双重确认后删除档案与事件
  cleanTest() {
    const self = this
    const count = (this.data.audit && this.data.audit.testStockings) || 0
    if (!count) {
      ui.toast('没有检测到测试档案')
      return Promise.resolve()
    }
    return ui.confirm('将删除 ' + count + ' 条测试档案及其事件记录，真实档案不受影响。继续吗？', {
      title: '清理测试数据',
      confirmText: '继续',
      danger: true
    }).then(function (ok) {
      if (!ok) return null
      return ui.prompt('二次确认：输入 CLEAN-TEST 清理测试数据', 'CLEAN-TEST').then(function (text) {
        if (!text) return null
        if (String(text).trim() !== 'CLEAN-TEST') {
          ui.toast('确认文字不正确，已取消')
          return null
        }
        self.setData({ cleanupBusy: true })
        return cloudApi.admin('cleanupTest', { confirm: 'CLEAN-TEST' }).then(function (res) {
          self.setData({ cleanupBusy: false })
          ui.alertModal('已清理 ' + ((res && res.removedStockings) || 0) + ' 条测试档案、' + ((res && res.removedEvents) || 0) + ' 条事件记录')
          self.loadAudit()
          self.loadOverview()
        })
      })
    }).catch(function (err) {
      self.setData({ cleanupBusy: false })
      ui.errorToast(err)
    })
  },

  // 复制脱敏账号标识，方便在云开发控制台核对
  copyOpenid() {
    const text = this.data.maskedOpenid
    if (!text) return
    wx.setClipboardData({ data: text, success: function () { ui.toast('账号标识已复制') } })
  },

  // 刷新当前页签数据
  refresh() {
    const tab = this.data.tab
    if (tab === 'overview') this.loadOverview()
    else if (tab === 'feedback') this.loadFeedbacks()
    else this.loadAudit()
    ui.toast('已刷新')
  },

  // 返回上一页
  back() {
    wx.navigateBack()
  }
})
