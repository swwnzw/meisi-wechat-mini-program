// utils/ui.js — 统一交互反馈层：优先走页面内自绘组件（toast/对话框/选择面板/loading），组件未挂载时回落到微信原生 API
const cloud = require('./cloud')
const bus = require('./bus')
const EV = {
  toast: 'feedback:toast', dialog: 'feedback:dialog', sheet: 'feedback:sheet',
  loading: 'feedback:loading', loadingHide: 'feedback:loading-hide'
}
// 安全取 wx 对象：没有 wx 的环境返回 null，避免直接访问报错
function nativeApi() { return typeof wx === 'undefined' || !wx ? null : wx }
// 判断页面里是否挂载了 feedback 组件，决定用自绘弹层还是原生 API
function hasFeedback() {
  return [EV.toast, EV.dialog, EV.sheet, EV.loading].some(function (name) {
    return bus.listenerCount(name) > 0
  })
}
const errorText = cloud.friendlyError
// 把技术味太重的错误（云/环境/集合等）统一换成「暂时连不上」的白话提示
function plainError(err) {
  const raw = String(errorText(err) || '')
  if (!raw || /云|环境|集合|部署|字典|身份|基础库|超时|网络|fail|collection|env/i.test(raw)) {
    return '暂时连不上，检查网络后点「重新加载」'
  }
  return raw
}
// 把字符串数组或 {label} 数组统一成 {label} 结构，供 WXML 渲染选项
function optionList(list) {
  return (list || []).map(function (item) {
    if (typeof item === 'string') return { label: item }
    return { label: item && item.label ? String(item.label) : '' }
  })
}
// 通过事件总线让 feedback 组件弹出对话框，并补齐标题、按钮文案等默认值
function emitDialog(opt) {
  bus.emit(EV.dialog, {
    mode: opt.mode, title: opt.title || '提示', content: opt.content || '',
    confirmText: opt.confirmText || '确定', cancelText: opt.cancelText || '取消',
    danger: opt.danger === true, placeholder: opt.placeholder || '',
    value: opt.value === undefined || opt.value === null ? '' : String(opt.value),
    cancelValue: opt.cancelValue, done: opt.done
  })
}
/**
 * 只接受正数，否则返回兜底值（用于 toast 时长这类参数）。
 * @param {*} value 原始值
 * @param {number} fallback 兜底值
 * @returns {number} 正数或兜底值
 */
function positiveNumber(value, fallback) { return typeof value === 'number' && value > 0 ? value : fallback }
/**
 * 回落到原生 wx.showToast：文案截断到 60 字，success 之外一律用无图标样式。
 * @param {string} text 提示文案
 * @param {string} type success | error | none
 * @param {number} duration 停留毫秒数
 */
function nativeToast(text, type, duration) {
  const api = nativeApi()
  if (!api || !api.showToast) return
  api.showToast({
    title: String(text || '').slice(0, 60),
    icon: type === 'success' ? 'success' : 'none', duration: duration, mask: false
  })
}
/**
 * 轻提示：有自绘组件时走事件总线，否则用 wx.showToast；时长缺省 1800ms。
 * @param {string} title 提示文案
 * @param {string} [icon] success | error | none
 * @param {number} [duration] 停留毫秒数
 */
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
// 单按钮提示框（只有「知道了」），用于较长的说明文案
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
/**
 * 错误提示：短文案用 toast，超过 20 字改用单按钮弹窗，保证能看全。
 * @param {*} err 任意错误对象或文案
 * @param {number} [duration] toast 停留毫秒数
 */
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
/**
 * 二次确认：返回 Promise，确认 resolve(true)，取消或失败 resolve(false)。
 * @param {string} content 正文
 * @param {Object} [options] title/confirmText/cancelText/danger/confirmColor
 * @returns {Promise<boolean>} 是否确认
 */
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
/**
 * 输入框弹窗：返回 Promise，确认拿到 trim 后的文本，取消返回 null。
 * @param {string} title 标题
 * @param {string} [placeholder] 输入框占位文案
 * @param {string} [content] 预填内容
 * @returns {Promise<string|null>} 用户输入或 null
 */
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
/**
 * 底部选择面板：返回被点选项的下标，取消或为空时返回 -1。
 * @param {Array<string|number>} itemList 选项文案
 * @param {string} [title] 面板标题
 * @param {Object} [options] selectedIndex 等附加配置
 * @returns {Promise<number>} 选项下标
 */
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
/**
 * 显示加载中，返回带 hide() 的句柄；多次显示时内部按引用计数，最后一个 hide 才真正关闭。
 * @param {string} [title] 加载文案，缺省「加载中」
 * @returns {{hide: Function}} 关闭句柄
 */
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
  errorToast: errorToast, confirm: confirm, prompt: prompt, actionSheet: actionSheet, loading: loading,
  alertModal: alertModal
}
