// components/nav-bar/nav-bar.js — 沉浸式顶部导航：状态栏/胶囊自适应 + 毛玻璃背景
Component({
  properties: {
    title: { type: String, value: '' },
    subtitle: { type: String, value: '' },
    back: { type: Boolean, value: true },
    brand: { type: Boolean, value: false },
    plain: { type: Boolean, value: false }
  },
  data: {
    statusH: 20,
    navH: 44,
    holderH: 64
  },
  lifetimes: {
    // 优先用 app 启动时算好的尺寸；取不到时按系统状态栏高度估算兜底
    attached() {
      let app = null
      try {
        app = getApp()
      } catch (err) {}
      const metrics = (app && app.globalData && app.globalData.navMetrics) || null
      if (metrics && metrics.totalHeight) {
        this.setData({
          statusH: metrics.statusBarHeight,
          navH: metrics.navBarHeight,
          holderH: metrics.totalHeight
        })
        return
      }
      // 兜底：拿不到启动期尺寸时用系统信息估算
      try {
        const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
        const statusH = (win && win.statusBarHeight) || 20
        this.setData({ statusH: statusH, navH: 44, holderH: statusH + 44 })
      } catch (err) {}
    }
  },
  methods: {
    // 返回上一页；没有上一页时（被 reLaunch 进入）回到首页
    onBack() {
      const pages = getCurrentPages ? getCurrentPages() : []
      if (pages.length > 1) {
        wx.navigateBack({ delta: 1 })
        return
      }
      wx.switchTab({ url: '/pages/index/index' })
    }
  }
})
