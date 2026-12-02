// components/feedback/feedback.js — 全局反馈组件：订阅事件总线渲染 toast/对话框/选择面板/loading，并联动底栏显隐
const bus = require('../../utils/bus')
const tabbar = require('../../utils/tabbar')
const ANIM_OUT = 200
const TOAST_DEFAULT = 1800
// 判断是否函数，用于安全调用外部传入的回调
function isFunction(fn) { return typeof fn === 'function' }
/**
 * 把任意值转成字符串并按上限截断，避免超长文案撑破弹层。
 * @param {*} value 原始值
 * @param {number} [max] 最大字符数
 * @returns {string} 处理后的文本
 */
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
    // 挂载时初始化定时器/弹层状态并订阅事件总线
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
    // 卸载时解绑事件、取消挂起的弹层并重置 loading，避免内存泄漏
    detached: function () {
      this._unbindBus()
      this._cancelPendingModal()
      this._resetLoading()
      this._clearToast()
    }
  },
  pageLifetimes: {
    // 页面显示时重新订阅总线（组件可能随页面隐藏被解绑）
    show: function () {
      this._bindBus()
    },
    // 页面隐藏时解绑事件并清理所有弹层与 loading 状态
    hide: function () {
      this._unbindBus()
      this._cancelPendingModal()
      this._resetLoading()
      this._clearToast()
    }
  },
  methods: {
    // 占位空函数：WXML 里用于 catchtap 吞掉点击
    noop: function () {},
    // 弹层/遮罩出现时收起自定义底栏，避免底栏浮在遮罩之上
    _syncTabBar: function () {
      const d = this.data
      const covered = !!(d.dialog && d.dialog.show) || !!(d.sheet && d.sheet.show) || !!(d.loading && d.loading.show)
      if (covered) tabbar.hide()
      else tabbar.show()
    },
    // 订阅反馈事件（toast/对话框/选择面板/loading），重复调用不会重复绑定
    _bindBus: function () {
      if (this._bound) return
      this._bound = true
      const self = this
      /**
       * 订阅单个事件：把回调 this 绑定到组件实例，并返回取消函数。
       * @param {string} name 事件名
       * @param {Function} fn 组件方法
       * @returns {Function} 取消订阅函数
       */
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
    // 解绑事件：逐个执行 bus.on 返回的取消函数并清空记录
    _unbindBus: function () {
      if (!this._bound) return
      this._bound = false
      const offs = this._offs || []
      for (let i = 0; i < offs.length; i += 1) {
        if (isFunction(offs[i])) offs[i]()
      }
      this._offs = []
    },
    // 收到 toast 事件：先展示，到时后播关闭动画，再由 ANIM_OUT 计时真正移除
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
    // 清掉 toast 的显示/隐藏定时器，避免旧 toast 把新 toast 提前关掉
    _clearToastTimers: function () {
      if (this._toastTimer) clearTimeout(this._toastTimer)
      if (this._toastHideTimer) clearTimeout(this._toastHideTimer)
      this._toastTimer = null
      this._toastHideTimer = null
    },
    // 立即清空 toast（页面隐藏或卸载时用）
    _clearToast: function () {
      this._clearToastTimers()
      if (this.data.toast.show) this.setData({ toast: { show: false, closing: false, type: 'none', text: '' } })
    },
    // 收到对话框事件：先把上一个弹层按取消值结束，再渲染新对话框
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
    // 输入框内容实时写回 data，确认时再统一 trim
    onDialogInput: function (e) {
      this.setData({ 'dialog.value': e && e.detail ? e.detail.value : '' })
    },
    // 确认按钮：prompt 模式取输入文本，其余模式传 true
    onDialogConfirm: function () {
      const modal = this._modal
      if (!modal) return
      const result = modal.mode === 'prompt' ? String(this.data.dialog.value || '').trim() : true
      this._dismissModal(result)
    },
    // 取消按钮：按弹层记录的 cancelValue 收起对话框
    onDialogCancel: function () { this._cancelModal() },
    // 点遮罩等同取消，避免误操作后无法关闭
    onDialogMaskTap: function () { this._cancelModal() },
    // 收到选择面板事件：构建带选中态的选项行，最多展示 6 行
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
    // 点选某一项：校验下标后按该下标收起面板
    onSheetSelect: function (e) {
      const dataset = e && e.currentTarget ? e.currentTarget.dataset : null
      const index = dataset ? Number(dataset.index) : -1
      const items = this.data.sheet.items || []
      if (!(index >= 0) || index >= items.length) return
      this._dismissModal(index)
    },
    // 取消按钮：按 cancelValue 收起选择面板
    onSheetCancel: function () { this._cancelModal() },
    // 点遮罩等同取消选择面板
    onSheetMaskTap: function () { this._cancelModal() },
    // 取出当前弹层记录并清空，保证 done 回调只执行一次
    _takeModal: function () {
      const modal = this._modal
      this._modal = null
      this._modalShape = ''
      return modal
    },
    /**
     * 安全执行弹层的 done 回调，回调里抛错只告警，不影响弹层收起。
     * @param {Object} modal 弹层记录，含 done/cancelValue
     * @param {*} value 回传给调用方的结果
     */
    _doneModal: function (modal, value) {
      if (!modal || !isFunction(modal.done)) return
      try {
        modal.done(value)
      } catch (err) {
        console.warn('[feedback] done 回调出错：', err)
      }
    },
    // 立即隐藏对话框与选择面板（不走收起动画），用于被新弹层顶掉时
    _hideModalNow: function () {
      this.setData({ 'dialog.show': false, 'dialog.closing': false, 'sheet.show': false, 'sheet.closing': false })
      this._syncTabBar()
    },
    // 收起当前弹层：先回调结果，再按 ANIM_OUT 播放关闭动画后移除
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
    // 结束被顶掉的旧弹层：只回调结果并立即隐藏，不播放动画
    _finishPendingModal: function (value) {
      const modal = this._takeModal()
      if (!modal) return
      this._doneModal(modal, value)
      this._clearModalTimer()
      this._hideModalNow()
    },
    // 按弹层自身记录的取消值收起当前弹层
    _cancelModal: function () { if (this._modal) this._dismissModal(this._modal.cancelValue) },
    // 页面隐藏/卸载时兜底：把挂起弹层按取消值结束并隐藏
    _cancelPendingModal: function () {
      const modal = this._takeModal()
      this._clearModalTimer()
      if (modal) this._doneModal(modal, modal.cancelValue)
      if (this.data.dialog.show || this.data.sheet.show) this._hideModalNow()
    },
    // 清掉弹层收起动画定时器
    _clearModalTimer: function () {
      if (this._modalTimer) clearTimeout(this._modalTimer)
      this._modalTimer = null
    },
    // 收到 loading 事件：计数加一并显示/更新文案，多个并发请求不会互相盖掉
    _onLoading: function (payload) {
      const p = payload || {}
      const title = toText(p.title, 60) || '加载中'
      this._loadingCount += 1
      this.setData(this.data.loading.show ? { 'loading.title': title } : { 'loading.show': true, 'loading.title': title })
      this._syncTabBar()
    },
    // 收到 loading 隐藏事件：计数减一，只有减到 0 才真正关闭
    _onLoadingHide: function () {
      this._loadingCount -= 1
      if (this._loadingCount > 0) return
      this._loadingCount = 0
      if (this.data.loading.show) this.setData({ 'loading.show': false })
      this._syncTabBar()
    },
    // 强制重置 loading：计数清零并立即关闭，用于异常退出兜底
    _resetLoading: function () {
      this._loadingCount = 0
      if (this.data.loading.show) this.setData({ 'loading.show': false })
      this._syncTabBar()
    }
  }
})
