const bus = require('../../utils/bus')
const tabbar = require('../../utils/tabbar')
const ANIM_OUT = 200
const TOAST_DEFAULT = 1800
function isFunction(fn) { return typeof fn === 'function' }
function toText(value, max) {
  const text = String(value === undefined || value === null ? '' : value)
  return max && text.length > max ? text.slice(0, max) : text
}
Component({
  options: { styleIsolation: 'isolated' },
  data: {
    toast: { show: false, closing: false, type: 'none', text: '' },
    dialog: { show: false, closing: false, mode: 'confirm', title: '', content: '', confirmText: '确定', cancelText: '取消', danger: false, input: false, placeholder: '', value: '', focus: false, single: false },
    sheet: { show: false, closing: false, title: '', items: [], listHeight: 0 },
    loading: { show: false, title: '加载中' }
  },
  lifetimes: {
    attached: function () {
      this._bound = false
      this._offs = []
      this._toastTimer = null
      this._toastHideTimer = null
      this._modalTimer = null
      this._modal = null
      this._modalShape = ''
      this._loadingCount = 0
      this._bindBus()
    },
    detached: function () {
      this._unbindBus()
      this._cancelPendingModal()
      this._resetLoading()
      this._clearToast()
    }
  },
  pageLifetimes: {
    show: function () {
      this._bindBus()
    },
    hide: function () {
      this._unbindBus()
      this._cancelPendingModal()
      this._resetLoading()
      this._clearToast()
    }
  },
  methods: {
    noop: function () {},
    // 弹层/遮罩出现时收起自定义底栏，避免底栏浮在遮罩之上
    _syncTabBar: function () {
      const d = this.data
      const covered = !!(d.dialog && d.dialog.show) || !!(d.sheet && d.sheet.show) || !!(d.loading && d.loading.show)
      if (covered) tabbar.hide()
      else tabbar.show()
    },
    _bindBus: function () {
      if (this._bound) return
      this._bound = true
      const self = this
      const bind = function (name, fn) {
        return bus.on(name, function (payload) {
          fn.call(self, payload)
        })
      }
      this._offs = [
        bind('feedback:toast', this._onToast),
        bind('feedback:dialog', this._onDialog),
        bind('feedback:sheet', this._onSheet),
        bind('feedback:loading', this._onLoading),
        bind('feedback:loading-hide', this._onLoadingHide)
      ]
    },
    _unbindBus: function () {
      if (!this._bound) return
      this._bound = false
      const offs = this._offs || []
      for (let i = 0; i < offs.length; i += 1) {
        if (isFunction(offs[i])) offs[i]()
      }
      this._offs = []
    },
    _onToast: function (payload) {
      const p = payload || {}
      const text = toText(p.title, 120)
      if (!text) return
      let type = 'none'
      if (p.type === 'success') type = 'success'
      else if (p.type === 'error') type = 'error'
      const duration = typeof p.duration === 'number' && p.duration > 0 ? p.duration : TOAST_DEFAULT
      const self = this
      this._clearToastTimers()
      this.setData({ toast: { show: true, closing: false, type: type, text: text } })
      this._toastTimer = setTimeout(function () {
        self._toastTimer = null
        if (!self.data.toast.show) return
        self.setData({ 'toast.closing': true })
        self._toastHideTimer = setTimeout(function () {
          self._toastHideTimer = null
          self.setData({ toast: { show: false, closing: false, type: 'none', text: '' } })
        }, ANIM_OUT)
      }, duration)
    },
    _clearToastTimers: function () {
      if (this._toastTimer) clearTimeout(this._toastTimer)
      if (this._toastHideTimer) clearTimeout(this._toastHideTimer)
      this._toastTimer = null
      this._toastHideTimer = null
    },
    _clearToast: function () {
      this._clearToastTimers()
      if (this.data.toast.show) this.setData({ toast: { show: false, closing: false, type: 'none', text: '' } })
    },
    _onDialog: function (payload) {
      const p = payload || {}
      const mode = p.mode === 'alert' ? 'alert' : (p.mode === 'prompt' ? 'prompt' : 'confirm')
      const cancelValue = mode === 'prompt' ? null : false
      if (this._modal) this._finishPendingModal(this._modal.cancelValue)
      this._clearModalTimer()
      this._modal = {
        shape: 'dialog', mode: mode, done: isFunction(p.done) ? p.done : null,
        cancelValue: typeof p.cancelValue !== 'undefined' ? p.cancelValue : cancelValue
      }
      this._modalShape = 'dialog'
      this.setData({
        dialog: { show: true, closing: false, mode: mode, title: toText(p.title, 40), content: toText(p.content, 600), confirmText: toText(p.confirmText, 8) || '确定', cancelText: toText(p.cancelText, 8) || '取消', danger: p.danger === true, input: mode === 'prompt', placeholder: toText(p.placeholder, 40), value: toText(p.value, 200), focus: mode === 'prompt', single: mode === 'alert' },
        'sheet.show': false, 'sheet.closing': false
      })
      this._syncTabBar()
    },
    onDialogInput: function (e) {
      this.setData({ 'dialog.value': e && e.detail ? e.detail.value : '' })
    },
    onDialogConfirm: function () {
      const modal = this._modal
      if (!modal) return
      const result = modal.mode === 'prompt' ? String(this.data.dialog.value || '').trim() : true
      this._dismissModal(result)
    },
    onDialogCancel: function () { this._cancelModal() },
    onDialogMaskTap: function () { this._cancelModal() },
    _onSheet: function (payload) {
      const p = payload || {}
      const raw = p.list || []
      const selected = typeof p.selectedIndex === 'number' ? p.selectedIndex : -1
      const items = []
      for (let i = 0; i < raw.length; i += 1) {
        items.push({ key: i, text: toText(raw[i], 60), selected: i === selected })
      }
      if (!items.length) {
        if (isFunction(p.done)) p.done(-1)
        return
      }
      if (this._modal) this._finishPendingModal(this._modal.cancelValue)
      this._clearModalTimer()
      this._modal = {
        shape: 'sheet', mode: 'sheet', done: isFunction(p.done) ? p.done : null,
        cancelValue: typeof p.cancelValue === 'number' ? p.cancelValue : -1
      }
      this._modalShape = 'sheet'
      const visibleRows = items.length > 6 ? 6 : items.length
      this.setData({
        sheet: { show: true, closing: false, title: toText(p.title, 40), items: items, listHeight: visibleRows * 88 },
        'dialog.show': false, 'dialog.closing': false
      })
      this._syncTabBar()
    },
    onSheetSelect: function (e) {
      const dataset = e && e.currentTarget ? e.currentTarget.dataset : null
      const index = dataset ? Number(dataset.index) : -1
      const items = this.data.sheet.items || []
      if (!(index >= 0) || index >= items.length) return
      this._dismissModal(index)
    },
    onSheetCancel: function () { this._cancelModal() },
    onSheetMaskTap: function () { this._cancelModal() },
    _takeModal: function () {
      const modal = this._modal
      this._modal = null
      this._modalShape = ''
      return modal
    },
    _doneModal: function (modal, value) {
      if (!modal || !isFunction(modal.done)) return
      try {
        modal.done(value)
      } catch (err) {
        console.warn('[feedback] done 回调出错：', err)
      }
    },
    _hideModalNow: function () {
      this.setData({ 'dialog.show': false, 'dialog.closing': false, 'sheet.show': false, 'sheet.closing': false })
      this._syncTabBar()
    },
    _dismissModal: function (value) {
      const shape = this._modalShape
      const modal = this._takeModal()
      if (!modal) return
      this._doneModal(modal, value)
      this._clearModalTimer()
      const self = this
      if (shape === 'dialog') this.setData({ 'dialog.closing': true })
      if (shape === 'sheet') this.setData({ 'sheet.closing': true })
      this._modalTimer = setTimeout(function () {
        self._modalTimer = null
        if (shape === 'dialog') self.setData({ 'dialog.show': false, 'dialog.closing': false })
        if (shape === 'sheet') self.setData({ 'sheet.show': false, 'sheet.closing': false })
        self._syncTabBar()
      }, ANIM_OUT)
    },
    _finishPendingModal: function (value) {
      const modal = this._takeModal()
      if (!modal) return
      this._doneModal(modal, value)
      this._clearModalTimer()
      this._hideModalNow()
    },
    _cancelModal: function () { if (this._modal) this._dismissModal(this._modal.cancelValue) },
    _cancelPendingModal: function () {
      const modal = this._takeModal()
      this._clearModalTimer()
      if (modal) this._doneModal(modal, modal.cancelValue)
      if (this.data.dialog.show || this.data.sheet.show) this._hideModalNow()
    },
    _clearModalTimer: function () {
      if (this._modalTimer) clearTimeout(this._modalTimer)
      this._modalTimer = null
    },
    _onLoading: function (payload) {
      const p = payload || {}
      const title = toText(p.title, 60) || '加载中'
      this._loadingCount += 1
      this.setData(this.data.loading.show ? { 'loading.title': title } : { 'loading.show': true, 'loading.title': title })
      this._syncTabBar()
    },
    _onLoadingHide: function () {
      this._loadingCount -= 1
      if (this._loadingCount > 0) return
      this._loadingCount = 0
      if (this.data.loading.show) this.setData({ 'loading.show': false })
      this._syncTabBar()
    },
    _resetLoading: function () {
      this._loadingCount = 0
      if (this.data.loading.show) this.setData({ 'loading.show': false })
      this._syncTabBar()
    }
  }
})
