const cloud = require('./cloud')
const bus = require('./bus')
const EV = {
  toast: 'feedback:toast', dialog: 'feedback:dialog', sheet: 'feedback:sheet',
  loading: 'feedback:loading', loadingHide: 'feedback:loading-hide'
}
function nativeApi() { return typeof wx === 'undefined' || !wx ? null : wx }
function hasFeedback() {
  return [EV.toast, EV.dialog, EV.sheet, EV.loading].some(function (name) {
    return bus.listenerCount(name) > 0
  })
}
const errorText = cloud.friendlyError
function plainError(err) {
  const raw = String(errorText(err) || '')
  if (!raw || /云|环境|集合|部署|字典|身份|基础库|超时|网络|fail|collection|env/i.test(raw)) {
    return '暂时连不上，检查网络后点「重新加载」'
  }
  return raw
}
function optionList(list) {
  return (list || []).map(function (item) {
    if (typeof item === 'string') return { label: item }
    return { label: item && item.label ? String(item.label) : '' }
  })
}
function emitDialog(opt) {
  bus.emit(EV.dialog, {
    mode: opt.mode, title: opt.title || '提示', content: opt.content || '',
    confirmText: opt.confirmText || '确定', cancelText: opt.cancelText || '取消',
    danger: opt.danger === true, placeholder: opt.placeholder || '',
    value: opt.value === undefined || opt.value === null ? '' : String(opt.value),
    cancelValue: opt.cancelValue, done: opt.done
  })
}
function positiveNumber(value, fallback) { return typeof value === 'number' && value > 0 ? value : fallback }
function nativeToast(text, type, duration) {
  const api = nativeApi()
  if (!api || !api.showToast) return
  api.showToast({
    title: String(text || '').slice(0, 60),
    icon: type === 'success' ? 'success' : 'none', duration: duration, mask: false
  })
}
function toast(title, icon, duration) {
  const text = String(title || '').slice(0, 120)
  if (!text) return
  const type = icon === 'success' ? 'success' : (icon === 'error' ? 'error' : 'none')
  const ms = positiveNumber(duration, 1800)
  if (hasFeedback()) {
    bus.emit(EV.toast, { title: text, type: type, duration: ms })
    return
  }
  nativeToast(text, type, ms)
}
function alertModal(content) {
  if (hasFeedback()) {
    emitDialog({ mode: 'alert', content: content, confirmText: '知道了', cancelValue: false, done: function () {} })
    return
  }
  const api = nativeApi()
  if (!api || !api.showModal) return
  api.showModal({
    title: '提示', content: content, showCancel: false,
    confirmText: '知道了', confirmColor: '#B0415F'
  })
}
function errorToast(err, duration) {
  const text = String(errorText(err) || '')
  if (!text) return
  const ms = positiveNumber(duration, 2600)
  if (text.length <= 20) {
    toast(text, 'error', ms)
    return
  }
  alertModal(text)
}
function confirm(content, options) {
  const opt = options || {}
  const danger = opt.danger === true || opt.confirmColor === '#B3453B'
  return new Promise(function (resolve) {
    if (hasFeedback()) {
      emitDialog({
        mode: 'confirm', title: opt.title || '提示', content: content || '',
        confirmText: opt.confirmText || '确定', cancelText: opt.cancelText || '取消', danger: danger,
        cancelValue: false,
        done: function (result) { resolve(!!result) }
      })
      return
    }
    const api = nativeApi()
    if (!api || !api.showModal) {
      resolve(false)
      return
    }
    api.showModal({
      title: opt.title || '提示', content: content || '',
      confirmText: opt.confirmText || '确定', cancelText: opt.cancelText || '取消',
      confirmColor: opt.confirmColor || (danger ? '#B3453B' : '#B0415F'), cancelColor: '#8A8A90',
      success: function (res) { resolve(!!(res && res.confirm)) },
      fail: function () { resolve(false) }
    })
  })
}
function prompt(title, placeholder, content) {
  return new Promise(function (resolve) {
    if (hasFeedback()) {
      emitDialog({
        mode: 'prompt', title: title || '请输入', confirmText: '确定', cancelText: '取消',
        placeholder: placeholder || '', value: content === undefined || content === null ? '' : String(content),
        cancelValue: null,
        done: function (result) {
          if (result === null || result === undefined) {
            resolve(null)
            return
          }
          resolve(String(result).trim())
        }
      })
      return
    }
    const api = nativeApi()
    if (!api || !api.showModal) {
      resolve(null)
      return
    }
    api.showModal({
      title: title || '请输入', editable: true, placeholderText: placeholder || '',
      content: content || '', confirmColor: '#B0415F', cancelColor: '#8A8A90',
      success: function (res) {
        if (res && res.confirm) resolve(String(res.content || '').trim())
        else resolve(null)
      },
      fail: function () { resolve(null) }
    })
  })
}
function actionSheet(itemList, title, options) {
  const opt = options || {}
  const raw = itemList || []
  const list = []
  for (let i = 0; i < raw.length; i += 1) {
    list.push(String(raw[i] === undefined || raw[i] === null ? '' : raw[i]))
  }
  return new Promise(function (resolve) {
    if (!list.length) {
      resolve(-1)
      return
    }
    if (hasFeedback()) {
      bus.emit(EV.sheet, {
        title: title || '', list: list,
        selectedIndex: typeof opt.selectedIndex === 'number' ? opt.selectedIndex : -1,
        cancelValue: -1,
        done: function (index) { resolve(typeof index === 'number' ? index : -1) }
      })
      return
    }
    const api = nativeApi()
    if (!api || !api.showActionSheet) {
      resolve(-1)
      return
    }
    api.showActionSheet({
      itemList: list.slice(0, 6), alertText: title || '',
      success: function (res) { resolve(typeof res.tapIndex === 'number' ? res.tapIndex : -1) },
      fail: function () { resolve(-1) }
    })
  })
}
let nativeLoadingCount = 0
function loading(title) {
  const text = String(title || '加载中')
  const useComponent = hasFeedback()
  if (useComponent) {
    bus.emit(EV.loading, { title: text })
  } else {
    nativeLoadingCount += 1
    if (nativeLoadingCount === 1) {
      const api = nativeApi()
      if (api && api.showLoading) api.showLoading({ title: text, mask: true })
    }
  }
  let hidden = false
  return {
    hide: function () {
      if (hidden) return
      hidden = true
      if (useComponent) {
        bus.emit(EV.loadingHide, {})
        return
      }
      nativeLoadingCount -= 1
      if (nativeLoadingCount <= 0) {
        nativeLoadingCount = 0
        const api = nativeApi()
        if (api && api.hideLoading) api.hideLoading()
      }
    }
  }
}
module.exports = {
  errorText: errorText, plainError: plainError, optionList: optionList, toast: toast,
  errorToast: errorToast, confirm: confirm, prompt: prompt, actionSheet: actionSheet, loading: loading
}
