// utils/tabbar.js — 自定义底栏显隐（弹层出现时收起，避免盖住对话框/遮罩）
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

function setHidden(hidden) {
  const bar = currentBar()
  if (!bar || !bar.setData) return
  if (bar.data && bar.data.hidden === hidden) return
  bar.setData({ hidden: hidden })
}

module.exports = {
  hide: function () { setHidden(true) },
  show: function () { setHidden(false) }
}
