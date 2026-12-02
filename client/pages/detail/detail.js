const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const C = require('../../utils/constants')
const store = require('../../utils/store')
const RECORD_PAGE_SIZE = 20
const DAMAGE_FIELD_MAP = { types: 'typeIndex', levels: 'levelIndex', parts: 'partIndex' }
const DAMAGE_SHEET_TITLES = { types: '损耗类型', levels: '损耗程度', parts: '部位' }
Page({
  data: {
    id: '', item: null, view: {}, images: [], actions: [], lifecycleHint: '',
    recordTab: 'all',
    events: [], eventTotal: 0, eventPage: 1, eventHasMore: false,
    damages: [], damageTotal: 0, damagePage: 1, damageHasMore: false,
    recordError: '', loadingMoreEvents: false, loadingMoreDamages: false,
    damageOptions: {
      types: C.DAMAGE_TYPES, levels: C.DAMAGE_LEVELS.map(function (item) { return item.label }),
      parts: C.DAMAGE_PARTS
    },
    damageSheets: { types: ui.optionList(C.DAMAGE_TYPES), levels: ui.optionList(C.DAMAGE_LEVELS), parts: ui.optionList(C.DAMAGE_PARTS) },
    damageSheetVisible: false, damageSheetTitle: '', damageSheetOptions: [], damageSheetValue: -1,
    damageForm: { typeIndex: 0, levelIndex: 0, partIndex: 0, remark: '' },
    showDamage: false, showMore: false, loading: true, busy: false, error: ''
  },
  onLoad(options) {
    const id = options && options.id ? options.id : ''
    if (!id) {
      this.setData({ loading: false, error: '没找到要打开的档案，请返回衣橱重新点一次' })
      return
    }
    this.setData({ id: id })
    store.consumeDirty('detail')
    this.loadDetail()
  },
  onShow() {
    if (!this.data.id) return
    if (store.consumeDirty('detail')) this.loadDetail()
  },
  onPullDownRefresh() {
    if (!this.data.id) {
      wx.stopPullDownRefresh()
      return
    }
    return this.loadDetail().then(function () { wx.stopPullDownRefresh() })
      .catch(function () { wx.stopPullDownRefresh() })
  },
  loadDetail() {
    const self = this
    this.setData({ loading: true, error: '' })
    return cloudApi.stocking('get', { id: this.data.id }).then(function (res) {
      const item = res && res.item
      if (!item) throw new Error('档案不存在或已被删除')
      self.setData({
        item: item, view: self.buildView(item), images: fmt.imageList(item),
        actions: self.buildActions(item), lifecycleHint: self.buildLifecycleHint(item)
      })
      return self.loadRecords()
    }).catch(function (err) {
      self.setData({ error: ui.plainError(err) })
    }).then(function () { self.setData({ loading: false }) })
  },
  loadRecords() {
    const self = this
    const query = function (action) {
      return cloudApi.stocking(action, { id: self.data.id, page: 1, pageSize: RECORD_PAGE_SIZE })
        .catch(function () { return null })
    }
    return Promise.all([query('events'), query('damages')]).then(function (res) {
      const eventRes = res[0]
      const damageRes = res[1]
      const patch = { recordError: !eventRes && !damageRes ? '记录没加载出来，点这里重试' : '' }
      if (eventRes) {
        patch.events = self.buildEvents(eventRes.list || [])
        patch.eventTotal = eventRes.total || 0
        patch.eventPage = 1
        patch.eventHasMore = !!eventRes.hasMore
      }
      if (damageRes) {
        patch.damages = self.buildDamages(damageRes.list || [])
        patch.damageTotal = damageRes.total || 0
        patch.damagePage = 1
        patch.damageHasMore = !!damageRes.hasMore
      }
      self.setData(patch)
    })
  },
  retryRecords() { this.loadRecords() },
  buildActions(item) {
    if (item.deleted) return []
    return C.actionsOf(item.state).map(function (action) {
      return { key: action.key, label: action.label, theme: action.theme }
    })
  },
  buildLifecycleHint(item) {
    if (item.deleted) return '档案在回收站，恢复后才能继续记录'
    const actions = C.actionsOf(item.state)
    if (!actions.length) return '已结束使用（' + C.stateMeta(item.state).label + '），不能再记录穿着或清洗了'
    return '当前「' + C.stateMeta(item.state).label + '」，可用操作：' +
      actions.map(function (action) { return action.label }).join(' / ')
  },
  buildView(item) {
    const state = C.stateMeta(item.state)
    const fields = [
      { label: '品牌', value: item.brand || '—' }, { label: '颜色', value: item.color || '—' },
      { label: '款式', value: item.style || '—' }, { label: '材质', value: item.material || '—' },
      { label: '渠道', value: item.channel || '—' }, { label: '尺码', value: item.size || '—' },
      { label: 'D 数', value: item.denier ? item.denier + 'D' : '—' }, { label: '季节', value: item.season || '—' },
      { label: '场景', value: item.scenario || '—' },
      { label: '购买日期', value: fmt.formatDate(item.purchaseDate) || '未填写' }
    ]
    return {
      title: fmt.itemTitle(item), subtitle: fmt.itemSubtitle(item),
      stateLabel: state.label, stateColor: state.color, stateBg: state.bg, stateDesc: state.desc,
      priceText: fmt.formatMoney(item.price || 0), createdText: fmt.formatDateTime(item.createdAt),
      retiredText: item.retiredAt ? fmt.formatDate(item.retiredAt) : '',
      lastWornText: item.lastWorn ? fmt.formatDate(item.lastWorn) : '暂无',
      lastWashedText: item.lastWashed ? fmt.formatDate(item.lastWashed) : '暂无',
      wearCount: item.wearCount || 0, washCount: item.washCount || 0, damageCount: item.damageCount || 0,
      tags: item.tags || [], note: item.note || '', fields: fields
    }
  },
  buildEvents(list) {
    return list.map(function (ev) {
      const meta = C.EVENT_META[ev.type] || { label: '记录', color: '#8A8A90' }
      const from = ev.fromState ? C.stateMeta(ev.fromState).label : ''
      const to = ev.toState ? C.stateMeta(ev.toState).label : ''
      const transition = from && to && from !== to ? '（' + from + ' → ' + to + '）' : ''
      const detail = ev.detail || {}
      let text = ''
      if (ev.type === 'create') text = '创建档案'
      else if (ev.type === 'wear') text = '记录一次穿着' + transition
      else if (ev.type === 'wash') text = '清洗完成' + transition
      else if (ev.type === 'retire') text = '标记报废' + transition
      else if (ev.type === 'resume') text = '恢复使用' + transition
      else if (ev.type === 'damage') {
        const parts = [detail.damageType, detail.damageLevel, detail.damagePart].filter(function (v) { return !!v })
        text = '登记损耗' + (parts.length ? '：' + parts.join(' · ') : '')
      }
      return {
        id: ev._id || '', label: meta.label, color: meta.color, text: text,
        remark: detail.remark || ev.note || '', time: fmt.formatDateTime(ev.createdAt),
        day: fmt.formatDate(ev.createdAt)
      }
    })
  },
  buildDamages(list) {
    return list.map(function (ev) {
      const detail = ev.detail || {}
      const parts = [detail.damageType, detail.damageLevel, detail.damagePart].filter(function (v) { return !!v })
      return {
        id: ev._id || '', title: parts.join(' · ') || '损耗记录',
        remark: detail.remark || '', time: fmt.formatDateTime(ev.createdAt)
      }
    })
  },
  switchRecordTab(e) {
    const tab = e.currentTarget.dataset.tab === 'damage' ? 'damage' : 'all'
    if (tab === this.data.recordTab) return
    this.setData({ recordTab: tab })
  },
  previewImage(e) {
    const urls = this.data.images
    if (!urls.length) return
    wx.previewImage({ current: e.currentTarget.dataset.src || urls[0], urls: urls })
  },
  runAction(key, content, toastText, options) {
    const self = this
    const opt = options || {}
    if (opt.hideMore) this.setData({ showMore: false })
    return ui.confirm(content, opt.confirm).then(function (ok) {
      if (!ok) return
      return cloudApi.stocking(key, { id: self.data.id }).then(function () {
        store.markAllDirty()
        ui.toast(toastText, 'success')
        if (opt.back) {
          setTimeout(function () { wx.navigateBack() }, 600)
          return
        }
        return self.loadDetail()
      })
    }).catch(function (err) {
      ui.errorToast(err)
    })
  },
  onAction(e) {
    const key = e.currentTarget.dataset.key
    if (key === 'damage') {
      this.openDamage()
      return
    }
    const action = C.ACTIONS[key]
    if (!action) return
    this.runAction(key, action.confirm, '已记录')
  },
  openDamage() {
    this.setData({ showDamage: true })
  },
  closeDamage() {
    this._damageSheetKey = ''
    this.setData({ showDamage: false, damageSheetVisible: false })
  },
  noop() {},
  openDamageSheet(e) {
    const key = e.currentTarget.dataset.field
    const options = this.data.damageSheets[key]
    const formField = DAMAGE_FIELD_MAP[key]
    if (!options || !formField) return
    const current = parseInt(this.data.damageForm[formField], 10)
    this._damageSheetKey = key
    this.setData({
      damageSheetVisible: true, damageSheetTitle: DAMAGE_SHEET_TITLES[key] || '请选择',
      damageSheetOptions: options, damageSheetValue: isNaN(current) ? -1 : current
    })
  },
  closeDamageSheet() {
    this._damageSheetKey = ''
    this.setData({ damageSheetVisible: false })
  },
  onDamageSelect(e) {
    const formField = DAMAGE_FIELD_MAP[this._damageSheetKey]
    if (!formField) return
    const index = parseInt(e.detail && e.detail.index, 10)
    const form = Object.assign({}, this.data.damageForm)
    form[formField] = isNaN(index) || index < 0 ? 0 : index
    this._damageSheetKey = ''
    this.setData({ damageForm: form, damageSheetVisible: false })
  },
  onDamageRemarkInput(e) {
    const form = Object.assign({}, this.data.damageForm)
    form.remark = e.detail.value
    this.setData({ damageForm: form })
  },
  submitDamage() {
    if (this.data.busy) return
    const self = this
    const form = this.data.damageForm
    const options = this.data.damageOptions
    this.setData({ busy: true })
    cloudApi.stocking('damage', {
      id: this.data.id,
      damageType: options.types[form.typeIndex],
      damageLevel: options.levels[form.levelIndex],
      damagePart: options.parts[form.partIndex],
      remark: form.remark
    }).then(function () {
      store.markAllDirty()
      ui.toast('已登记损耗', 'success')
      self.setData({ showDamage: false, busy: false })
      return self.loadDetail()
    }).catch(function (err) {
      self.setData({ busy: false })
      ui.errorToast(err)
    })
  },
  openMore() {
    this.setData({ showMore: true })
  },
  closeMore() {
    this.setData({ showMore: false })
  },
  goEdit() {
    if (!this.data.id || !this.data.item || this.data.item.deleted) return
    this.setData({ showMore: false })
    wx.navigateTo({ url: '/pages/record/record?id=' + this.data.id })
  },
  copyInfo() {
    const item = this.data.item
    if (!item) return
    this.setData({ showMore: false })
    wx.setClipboardData({
      data: this.buildCopyText(item, this.data.view),
      success: function () {
        ui.toast('已复制档案信息', 'success')
      },
      fail: function () {
        ui.toast('复制失败，请重试')
      }
    })
  },
  buildCopyText(item, view) {
    const lines = ['丝物手记 · 档案信息', view.title]
    lines.push('状态：' + view.stateLabel + (item.deleted ? '（回收站）' : ''))
    view.fields.forEach(function (row) {
      lines.push(row.label + '：' + (row.value === '—' ? '未填写' : row.value))
    })
    lines.push('价格：' + view.priceText)
    lines.push('穿着 ' + view.wearCount + ' 次 · 清洗 ' + view.washCount + ' 次 · 损耗 ' + view.damageCount + ' 次')
    if (view.tags.length) lines.push('标签：' + view.tags.join('、'))
    if (view.note) lines.push('备注：' + view.note)
    lines.push('建档时间：' + view.createdText)
    return lines.join('\n')
  },
  goBatch() {
    const item = this.data.item
    if (!item) return
    if (!item.batchId) {
      ui.toast('这件没有同次购买的记录')
      return
    }
    store.setIntent({ batchId: item.batchId, brand: item.brand || '', from: 'detail' })
    this.setData({ showMore: false })
    wx.switchTab({ url: '/pages/bills/bills' })
  },
  removeFromMore() {
    this.runAction('remove', '删除后会放进回收站，之后还能恢复。', '已移入回收站', {
      hideMore: true,
      confirm: { confirmText: '删除' }
    })
  },
  restoreFromMore() {
    this.runAction('restore', '确认将档案从回收站恢复？', '已恢复档案', {
      hideMore: true,
      confirm: { confirmText: '恢复' }
    })
  },
  restoreItem() { this.runAction('restore', '确认将档案从回收站恢复？', '已恢复档案', { confirm: { confirmText: '恢复' } }) },
  forceDelete() {
    this.runAction('force', '彻底删除后不能恢复，这件的穿着和清洗记录也会一起删掉。', '已彻底删除', {
      confirm: { confirmText: '彻底删除', confirmColor: '#B3453B' },
      back: true
    })
  },
  loadMore(action, listKey, pageKey, hasMoreKey, loadingKey, builder) {
    if (this.data.loading || this.data[loadingKey] || !this.data[hasMoreKey]) return
    const self = this
    const nextPage = this.data[pageKey] + 1
    const patch = {}
    patch[loadingKey] = true
    this.setData(patch)
    cloudApi.stocking(action, { id: this.data.id, page: nextPage, pageSize: RECORD_PAGE_SIZE }).then(function (res) {
      const next = {}
      next[listKey] = self.data[listKey].concat(builder((res && res.list) || []))
      next[pageKey] = nextPage
      next[hasMoreKey] = !!(res && res.hasMore)
      self.setData(next)
    }).catch(function (err) {
      ui.errorToast(err)
    }).then(function () {
      const done = {}
      done[loadingKey] = false
      self.setData(done)
    })
  },
  loadMoreEvents() { this.loadMore('events', 'events', 'eventPage', 'eventHasMore', 'loadingMoreEvents', this.buildEvents) },
  loadMoreDamages() { this.loadMore('damages', 'damages', 'damagePage', 'damageHasMore', 'loadingMoreDamages', this.buildDamages) },
  goBack() { wx.navigateBack() }
})
