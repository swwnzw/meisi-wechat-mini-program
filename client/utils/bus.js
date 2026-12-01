const listeners = {}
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
function once(eventName, handler) {
  if (!eventName || typeof handler !== 'function') return function () {}
  function wrapper(payload) {
    removeHandler(eventName, wrapper)
    handler(payload)
  }
  return on(eventName, wrapper)
}
function off(eventName, handler) { removeHandler(eventName, handler) }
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
function listenerCount(eventName) {
  const list = listeners[eventName]
  return list ? list.length : 0
}
module.exports = {
  on: on,
  once: once,
  off: off,
  emit: emit,
  listenerCount: listenerCount
}
