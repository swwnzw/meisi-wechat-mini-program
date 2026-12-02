// utils/tabbar.js — 自定义底栏显隐（弹层出现时收起，避免盖住对话框/遮罩）
// 取当前页面挂载的自定义 tabBar 组件实例；非 tab 页或未启用时返回 null
function currentBar() {
  try {
    const pages = getCurrentPages ? getCurrentPages() : []
    if (!pages || !pages.length) return null
    const page = pages[pages.length - 1]
    if (!page || typeof page.getTabBar !== 'function') return null
    return page.getTabBar() || null
  } catch (err) {
    return null
  }
}

// 设置底栏显隐，值没变时跳过 setData，避免无谓渲染
function setHidden(hidden) {
  const bar = currentBar()
  if (!bar || !bar.setData) return
  if (bar.data && bar.data.hidden === hidden) return
  bar.setData({ hidden: hidden })
}

module.exports = {
  // 对外：隐藏底栏（弹层出现时调用）
  hide: function () { setHidden(true) },
  // 对外：恢复显示底栏（弹层关闭时调用）
  show: function () { setHidden(false) }
}
