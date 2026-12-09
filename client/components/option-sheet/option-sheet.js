// components/option-sheet/option-sheet.js — 通用选项面板：受控显示，负责与底栏联动并把选中下标回传父组件
const tabbar = require('../../utils/tabbar')

Component({
  properties: {
    visible: { type: Boolean, value: false },
    title: { type: String, value: '' },
    options: { type: Array, value: [] },
    value: { type: Number, value: -1 },
    // 面板底部附加操作文案（如「＋ 新增品牌」）；为空则不显示
    extraText: { type: String, value: '' }
  },
  data: {
    rows: []
  },
  observers: {
    // 显示时收起自定义底栏，隐藏时恢复，避免遮罩盖住底栏
    visible(value) {
      if (value) tabbar.hide()
      else tabbar.show()
    },
    // 选项变化时重新生成带序号的渲染行
    options(list) { this.syncRows(list) }
  },
  lifetimes: {
    // 首次挂载按初始 options 生成渲染行
    attached() { this.syncRows(this.data.options) }
  },
  methods: {
    // 把选项数组（字符串或 {label,hint}）统一成渲染行，并补上序号 key
    syncRows(list) {
      const rows = (list || []).map(function (item, index) {
        const label = item && item.label !== undefined && item.label !== null ? String(item.label) : ''
        return { key: index, label: label, hint: item && item.hint ? String(item.hint) : '' }
      })
      this.setData({ rows: rows })
    },
    // 点选某项：校验下标后通过 select 事件把 index 抛给父组件
    onSelect(e) {
      const index = parseInt(e.currentTarget.dataset.index, 10)
      if (isNaN(index) || index < 0) return
      this.triggerEvent('select', { index: index })
    },
    // 关闭面板：通过 close 事件交给父组件决定是否收起
    onClose() { this.triggerEvent('close') },
    // 点底部附加操作：交给父组件处理（例如新增字典项）
    onExtra() { this.triggerEvent('extra') },
    // 占位空函数：用于 catchtap 吞掉点击
    noop() {}
  }
})
