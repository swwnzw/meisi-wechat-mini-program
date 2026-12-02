// pages/data/data.js — 数据管理页：展示数据概览、导出备份到剪贴板、清空全部数据
const app = getApp()
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const store = require('../../utils/store')

const PURGE_CONFIRM_TEXT = '确认清空'

Page({
  data: {
    summary: { count: 0, amountText: '¥0.00', monthNew: 0, wears: 0 },
    exporting: false,
    purging: false
  },

  // 每次显示都刷新数据概览（有脏标记或缓存过期才会真正请求）
  onShow() {
    this.loadSummary()
  },

  // 下拉刷新：强制重新拉取概览，结束后收起刷新动画
  onPullDownRefresh() {
    this.loadSummary(true).then(function () {
      wx.stopPullDownRefresh()
    }).catch(function () {
      wx.stopPullDownRefresh()
    })
  },

  /**
   * 加载数据概览：非强制且数据没变脏时优先用 30 秒缓存，避免重复请求。
   * @param {boolean} [force] 传 true 跳过缓存强制请求
   * @returns {Promise<void>} 请求结束即 resolve
   */
  loadSummary(force) {
    const self = this
    const dirty = store.consumeDirty('settings')
    if (!force && !dirty) {
      const cached = store.cacheGet('data:overview', 30000)
      if (cached) { this.setData({ summary: cached }); return Promise.resolve() }
    }
    return cloudApi.stats('overview').then(function (res) {
      const data = res || {}
      const summary = {
        count: data.total || 0,
        amountText: fmt.formatMoney(typeof data.totalAmountAll === 'number' ? data.totalAmountAll : (data.totalAmount || 0)),
        monthNew: data.monthNew || 0,
        wears: data.wears || 0
      }
      self.setData({ summary: summary })
      store.cacheSet('data:overview', summary, 30000)
    }).catch(function () {})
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

  // 换手机/重装后的数据恢复说明弹窗
  copySyncTip() {
    ui.confirm('数据保存在你的微信里，换手机或重装后，用同一个微信打开小程序即可恢复。\n如果暂时看不到，下拉刷新或重新进入即可。', {
      title: '换手机 / 重装',
      confirmText: '知道了',
      cancelText: '关闭'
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

  // 真正执行清空：成功后清本地缓存、标记全部数据过期，并回到首页
  runPurge() {
    const self = this
    this.setData({ purging: true })
    const loading = ui.loading('正在清空')
    return cloudApi.stocking('purge', { confirm: 'DELETE-ALL' }).then(function (res) {
      loading.hide()
      self.setData({ purging: false, summary: { count: 0, amountText: '¥0.00', monthNew: 0, wears: 0 } })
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
