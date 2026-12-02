// utils/bus.js — 极简事件总线：页面与组件通过它解耦通讯（反馈层 toast/对话框等事件都走这里）
const listeners = {}
/**
 * 内部用：把某个监听器从事件表里摘掉；handler 不是函数时直接清空整个事件。
 * @param {string} eventName 事件名
 * @param {Function} handler 要移除的监听函数
 */
function removeHandler(eventName, handler) {
  const list = listeners[eventName]
  if (!list || !list.length) return
  if (typeof handler !== 'function') {
    delete listeners[eventName]
    return
  }
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i] === handler) list.splice(i, 1)
  }
  if (!list.length) delete listeners[eventName]
}
/**
 * 订阅事件：返回一个只生效一次的取消函数，页面卸载时调用即可解绑。
 * @param {string} eventName 事件名
 * @param {Function} handler 收到 payload 时执行的回调
 * @returns {Function} 取消订阅的函数（重复调用无副作用）
 */
function on(eventName, handler) {
  if (!eventName || typeof handler !== 'function') return function () {}
  const list = listeners[eventName] || (listeners[eventName] = [])
  let removed = false
  list.push(handler)
  return function () {
    if (removed) return
    removed = true
    removeHandler(eventName, handler)
  }
}
/**
 * 派发事件：对监听器列表的副本依次调用，单个监听器抛错只告警，不影响其余监听器。
 * @param {string} eventName 事件名
 * @param {*} [payload] 透传给监听器的数据
 * @returns {number} 本次实际通知到的监听器数量
 */
function emit(eventName, payload) {
  const list = listeners[eventName]
  if (!list || !list.length) return 0
  const queue = list.slice()
  for (let i = 0; i < queue.length; i += 1) {
    try {
      queue[i](payload)
    } catch (err) {
      console.warn('[bus] ' + eventName + ' 监听器执行出错：', err)
    }
  }
  return queue.length
}
// 统计某事件当前的监听器数量，用来判断反馈组件是否已挂载
function listenerCount(eventName) {
  const list = listeners[eventName]
  return list ? list.length : 0
}
module.exports = {
  on: on,
  emit: emit,
  listenerCount: listenerCount
}
