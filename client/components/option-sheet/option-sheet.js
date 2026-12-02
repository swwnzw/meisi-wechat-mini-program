const tabbar = require('../../utils/tabbar')

Component({
  properties: {
    visible: { type: Boolean, value: false },
    title: { type: String, value: '' },
    options: { type: Array, value: [] },
    value: { type: Number, value: -1 }
  },
  data: {
    rows: []
  },
  observers: {
    visible(value) {
      if (value) tabbar.hide()
      else tabbar.show()
    },
    options(list) { this.syncRows(list) }
  },
  lifetimes: {
    attached() { this.syncRows(this.data.options) }
  },
  methods: {
    syncRows(list) {
      const rows = (list || []).map(function (item, index) {
        const label = item && item.label !== undefined && item.label !== null ? String(item.label) : ''
        return { key: index, label: label, hint: item && item.hint ? String(item.hint) : '' }
      })
      this.setData({ rows: rows })
    },
    onSelect(e) {
      const index = parseInt(e.currentTarget.dataset.index, 10)
      if (isNaN(index) || index < 0) return
      this.triggerEvent('select', { index: index })
    },
    onClose() { this.triggerEvent('close') },
    noop() {}
  }
})
