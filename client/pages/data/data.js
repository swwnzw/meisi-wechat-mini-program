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

  onShow() {
    this.loadSummary()
  },

  onPullDownRefresh() {
    this.loadSummary(true).then(function () {
      wx.stopPullDownRefresh()
    }).catch(function () {
      wx.stopPullDownRefresh()
    })
  },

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

  copySyncTip() {
    ui.confirm('数据保存在你的微信里，换手机或重装后，用同一个微信打开小程序即可恢复。\n如果暂时看不到，下拉刷新或重新进入即可。', {
      title: '换手机 / 重装',
      confirmText: '知道了',
      cancelText: '关闭'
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
      self.setData({ purging: false, summary: { count: 0, amountText: '¥0.00', monthNew: 0, wears: 0 } })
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
  }
})
