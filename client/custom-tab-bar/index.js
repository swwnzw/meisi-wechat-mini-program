// custom-tab-bar/index.js — 悬浮毛玻璃底栏（app.json 中 tabBar.custom = true 生效）
Component({
  data: {
    selected: 0,
    hidden: false,
    list: [
      {
        pagePath: '/pages/index/index',
        text: '首页',
        icon: 'home'
      },
      {
        pagePath: '/pages/bills/bills',
        text: '衣橱',
        icon: 'bills'
      },
      {
        pagePath: '/pages/stats/stats',
        text: '统计',
        icon: 'stats'
      },
      {
        pagePath: '/pages/settings/settings',
        text: '我的',
        icon: 'settings'
      }
    ]
  },
  methods: {
    // 点底栏项：已选中则忽略，否则更新高亮并 switchTab 到对应页面
    onTap(e) {
      const index = Number(e.currentTarget.dataset.index)
      const item = this.data.list[index]
      if (!item) return
      if (index === this.data.selected) return
      this.setData({ selected: index })
      wx.switchTab({ url: item.pagePath })
    }
  }})
