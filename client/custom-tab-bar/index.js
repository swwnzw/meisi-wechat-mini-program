// custom-tab-bar/index.js — 悬浮毛玻璃底栏（app.json 中 tabBar.custom = true 生效）
Component({
  data: {
    selected: 0,
    hidden: false,
    list: [
      {
        pagePath: '/pages/index/index',
        text: '首页',
        icon: '/images/tabbar/home.png',
        activeIcon: '/images/tabbar/home-on.png'
      },
      {
        pagePath: '/pages/bills/bills',
        text: '衣橱',
        icon: '/images/tabbar/bills.png',
        activeIcon: '/images/tabbar/bills-on.png'
      },
      {
        pagePath: '/pages/stats/stats',
        text: '统计',
        icon: '/images/tabbar/stats.png',
        activeIcon: '/images/tabbar/stats-on.png'
      },
      {
        pagePath: '/pages/settings/settings',
        text: '我的',
        icon: '/images/tabbar/settings.png',
        activeIcon: '/images/tabbar/settings-on.png'
      }
    ]
  },
  methods: {
    onTap(e) {
      const index = Number(e.currentTarget.dataset.index)
      const item = this.data.list[index]
      if (!item) return
      if (index === this.data.selected) return
      this.setData({ selected: index })
      wx.switchTab({ url: item.pagePath })
    }
  }})
