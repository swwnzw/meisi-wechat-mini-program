const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const C = require('../../utils/constants')
const store = require('../../utils/store')
const tabbar = require('../../utils/tabbar')
const PAGE_SIZE = 20
const HISTORY_KEY = 'ms:search-history'
const HISTORY_MAX = 8
const SNAP_PREFIX = 'bills'
const SNAP_TTL = 30 * 1000
function plainError(err) {
  const raw = String(ui.errorText(err) || '')
  if (!raw || /云|环境|集合|部署|字典|身份|基础库|超时|网络|fail|collection|env/i.test(raw)) {
    return '暂时连不上，检查网络后点「重新加载」，或下拉刷新'
  }
  return raw
}
function buildStateFilters() {
  return [{ key: '', label: '全部' }].concat(C.STATES.map(function (item) {
    return { key: item.key, label: item.label }
  }))
}
Page({
  data: {
    list: [],
    views: C.VIEWS,
    view: 'active',
    stateFilters: buildStateFilters(),
    stateKey: '',
    keyword: '',
    batchId: '',
    sorts: C.SORTS,
    sortIndex: 0,
    sortLabel: C.SORTS[0].label,
    order: 'desc',
    orderLabel: '倒序',
    sortActive: false,
    dialogSortIndex: 0,
    dialogOrder: 'desc',
    history: [],
    historyVisible: false,
    page: 1,
    total: 0,
    sumText: '',
    hasMore: true,
    loading: false,
    loaded: false,
    skeleton: false,
    skeletons: [1, 2, 3],
    emptyText: '还没有档案',
    error: '',
    hasFilter: false,
    filterCount: 0
  },
  onLoad() {
    this._seq = 0
    this._hideTimer = null
    this._snapAt = 0
    this._baseList = []
    this._baseRaw = []
    this._baseTotal = 0
    this._baseSumText = ''
    this._baseHasMore = false
    this.debouncedReload = fmt.debounce(function () {
      this.loadList({ background: true })
    }.bind(this), 350)
    this.loadHistory()
  },
  onShow() {
    this.syncTabBar()
    const intent = store.takeIntent()
    const hasIntent = !!(intent && (intent.view || intent.state || intent.keyword || intent.batchId))
    if (hasIntent) this.applyIntent(intent)
    const dirty = store.consumeDirty('list')
    const firstLoad = !this.data.loaded
    if (!firstLoad && !hasIntent && !dirty) return
    if (hasIntent || dirty) {
      this.restoreSnapshot()
      this.loadList({ background: this.data.loaded })
      return
    }
    if (this.restoreSnapshot()) {
      if (Date.now() - (this._snapAt || 0) >= SNAP_TTL) this.loadList({ background: true })
      return
    }
    this.loadList()
  },
  syncTabBar() {
    if (typeof this.getTabBar !== 'function') return
    const tabBar = this.getTabBar()
    if (tabBar) tabBar.setData({ selected: 1, hidden: false })
  },
  onUnload() {
    if (this._hideTimer) {
      clearTimeout(this._hideTimer)
      this._hideTimer = null
    }
  },
  onPullDownRefresh() {
    this.loadList().then(function () {
      wx.stopPullDownRefresh()
    }).catch(function () {
      wx.stopPullDownRefresh()
    })
  },
  onReachBottom() {
    this.loadMore()
  },
  applyIntent(intent) {
    const view = intent.view === 'retired' || intent.view === 'trash' ? intent.view : 'active'
    const batchId = String(intent.batchId || '').trim()
    const patch = { view: view, stateKey: '', historyVisible: false, batchId: batchId }
    if (!batchId && view === 'active' && intent.state && C.STATE_MAP[intent.state]) {
      patch.stateKey = intent.state
    }
    if (intent.keyword !== undefined) {
      patch.keyword = batchId ? '' : String(intent.keyword || '').trim()
    }
    this.setData(patch)
    this.refreshFlag()
    if (this.data.loaded) wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  buildParams(page) {
    const params = {
      page: page,
      pageSize: PAGE_SIZE,
      view: this.data.view,
      sort: this.data.sorts[this.data.sortIndex].key,
      order: this.data.order
    }
    if (this.data.stateKey) params.state = this.data.stateKey
    if (this.data.batchId) params.batchId = this.data.batchId
    const keyword = (this.data.keyword || '').trim()
    if (keyword) params.keyword = keyword
    return params
  },
  snapshotKey(params) {
    return SNAP_PREFIX + ':' + [params.view, params.state || '', params.batchId || '', params.sort, params.order].join('|')
  },
  restoreSnapshot() {
    if ((this.data.keyword || '').trim()) return false
    const entry = store.snapshotGet(this.snapshotKey(this.buildParams(1)))
    if (!entry || !entry.value) return false
    const snap = entry.value
    this._snapAt = entry.savedAt || 0
    this._baseList = snap.list || []
    this._baseRaw = snap.raw || []
    this._baseTotal = typeof snap.total === 'number' ? snap.total : this._baseList.length
    this._baseSumText = snap.sumText || ''
    this._baseHasMore = !!snap.hasMore
    this.setData({
      list: this._baseList,
      total: this._baseTotal,
      sumText: this._baseSumText,
      page: 1,
      hasMore: this._baseHasMore,
      loaded: true,
      loading: false,
      skeleton: false,
      error: '',
      emptyText: this.emptyText()
    })
    return true
  },
  saveSnapshot(decorated, raw, total, sumText, hasMore) {
    if ((this.data.keyword || '').trim()) return
    store.snapshotSet(this.snapshotKey(this.buildParams(1)), {
      list: decorated,
      raw: raw,
      total: total,
      sumText: sumText,
      hasMore: hasMore
    })
    this._snapAt = Date.now()
  },
  loadList(options) {
    const opts = options || {}
    const background = !!opts.background
    const seq = ++this._seq
    const self = this
    const first = !this.data.loaded
    const keyword = (this.data.keyword || '').trim()
    this.setData({ loading: true, error: '', skeleton: first && !background })
    return cloudApi.stocking('list', this.buildParams(1)).then(function (res) {
      if (seq !== self._seq) return
      const rows = (res && res.list) || []
      const decorated = rows.map(function (item) {
        return self.decorateItem(item)
      })
      const total = (res && res.total) || 0
      const sumText = self.sumTextOf(res && res.sum)
      const hasMore = !!(res && res.hasMore)
      const currentKeyword = (self.data.keyword || '').trim()
      if (keyword !== currentKeyword) {
        if (!keyword) {
          self._baseList = decorated
          self._baseRaw = rows
          self._baseTotal = total
          self._baseSumText = sumText
          self._baseHasMore = hasMore
          self.saveSnapshot(decorated, rows, total, sumText, hasMore)
          self.applyLocalFilter(currentKeyword)
        }
        return
      }
      if (!keyword) {
        self._baseList = decorated
        self._baseRaw = rows
        self._baseTotal = total
        self._baseSumText = sumText
        self._baseHasMore = hasMore
      }
      self.setData({
        list: decorated,
        total: total,
        sumText: sumText,
        page: 1,
        hasMore: hasMore,
        loaded: true,
        skeleton: false,
        emptyText: self.emptyText()
      })
      if (!keyword) self.saveSnapshot(decorated, rows, total, sumText, hasMore)
      store.consumeDirty('list')
    }).catch(function (err) {
      if (seq !== self._seq) return
      self.setData({
        error: plainError(err),
        loaded: true,
        skeleton: false,
        list: [],
        total: 0,
        sumText: '',
        hasMore: false
      })
    }).then(function () {
      if (seq === self._seq) self.setData({ loading: false })
    })
  },
  loadMore() {
    if (this.data.loading || !this.data.hasMore) return
    const seq = this._seq
    const self = this
    const nextPage = this.data.page + 1
    this.setData({ loading: true })
    cloudApi.stocking('list', this.buildParams(nextPage)).then(function (res) {
      if (seq !== self._seq) return
      const rows = (res && res.list) || []
      const more = rows.map(function (item) {
        return self.decorateItem(item)
      })
      const list = self.data.list.concat(more)
      const total = (res && res.total) || self.data.total
      const hasMore = !!(res && res.hasMore)
      self.setData({
        list: list,
        page: nextPage,
        hasMore: hasMore,
        total: total
      })
      if (!(self.data.keyword || '').trim()) {
        self._baseList = list
        self._baseRaw = self._baseRaw.concat(rows)
        self._baseTotal = total
        self._baseHasMore = hasMore
        self.saveSnapshot(list, self._baseRaw, total, self._baseSumText, hasMore)
      }
    }).catch(function (err) {
      ui.errorToast(err)
    }).then(function () {
      if (seq === self._seq) self.setData({ loading: false })
    })
  },
  applyLocalFilter(keyword) {
    const kw = String(keyword || '').trim()
    if (!kw) {
      this.setData({
        list: this._baseList || [],
        total: this._baseTotal || 0,
        sumText: this._baseSumText || '',
        hasMore: !!this._baseHasMore,
        loading: false,
        loaded: true,
        emptyText: this.emptyText()
      })
      return
    }
    const needle = kw.toLowerCase()
    const baseRaw = this._baseRaw || []
    const baseList = this._baseList || []
    const matched = []
    let amount = 0
    for (let i = 0; i < baseRaw.length; i++) {
      if (!this.matchKeyword(baseRaw[i], needle)) continue
      matched.push(baseList[i])
      amount += fmt.toNumber(baseRaw[i] && baseRaw[i].price, 0)
    }
    this.setData({
      list: matched,
      total: matched.length,
      sumText: matched.length ? '合计 ' + fmt.formatMoney(amount) : '',
      hasMore: false,
      loading: false,
      loaded: true,
      emptyText: '没有匹配「' + kw + '」的档案'
    })
  },
  matchKeyword(item, needle) {
    if (!item) return false
    const parts = [item.brand, item.color, item.style, item.material, item.channel, item.size, item.season, item.scenario, item.note]
    if (Array.isArray(item.tags)) parts.push(item.tags.join(' '))
    const text = parts
      .filter(function (value) {
        return !!value
      })
      .join(' ')
      .toLowerCase()
    return text.indexOf(needle) >= 0
  },
  sumTextOf(sum) {
    if (!sum || typeof sum !== 'object') return ''
    if (typeof sum.amount !== 'number') return ''
    return '合计 ' + fmt.formatMoney(sum.amount)
  },
  decorateItem(item) {
    const meta = C.stateMeta(item.state)
    let flagLabel = ''
    let flagColor = ''
    let flagBg = ''
    if (item.state === 'NEED_WASH') {
      flagLabel = '待洗'
      flagColor = '#A06A18'
      flagBg = '#FBF3E3'
    } else if (item.state === 'DAMAGED') {
      flagLabel = '损耗'
      flagColor = '#B3453B'
      flagBg = '#FBECEA'
    }
    return {
      id: item._id,
      title: fmt.itemTitle(item),
      subtitle: fmt.itemSubtitle(item),
      state: item.state,
      stateLabel: meta.label,
      stateColor: meta.color,
      stateBg: meta.bg,
      flagLabel: flagLabel,
      flagColor: flagColor,
      flagBg: flagBg,
      priceText: fmt.formatMoney(item.price || 0),
      dateText: fmt.formatDate(item.purchaseDate || item.createdAt),
      wearText: item.wearCount ? '穿过 ' + item.wearCount + ' 次' : '未穿过',
      thumb: fmt.imageList(item)[0] || ''
    }
  },
  emptyText(viewKey) {
    const view = viewKey || this.data.view
    if (view === 'trash') return '回收站是空的'
    if (view === 'retired') return '没有已报废的档案'
    if (this.data.batchId) return '这次购买没有其它档案'
    const keyword = (this.data.keyword || '').trim()
    if (keyword) return '没有匹配「' + keyword + '」的档案'
    if (this.data.stateKey) return '没有「' + C.stateMeta(this.data.stateKey).label + '」状态的档案'
    return '还没有档案'
  },
  refreshFlag() {
    const stateKey = this.data.stateKey
    const keyword = (this.data.keyword || '').trim()
    const batchId = this.data.batchId
    const sortIndex = this.data.sortIndex
    const order = this.data.order
    let count = 0
    if (batchId) count += 1
    if (stateKey) count += 1
    if (sortIndex > 0 || order !== 'desc') count += 1
    this.setData({
      hasFilter: !!(keyword || stateKey || batchId || sortIndex > 0 || order !== 'desc'),
      filterCount: count
    })
  },
  clearBatch() {
    this.setData({ batchId: '' })
    this.refreshFlag()
    this.loadList()
  },
  findItem(id) {
    const list = this.data.list
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i]
    }
    return null
  },
  onTapItem(e) {
    wx.navigateTo({ url: '/pages/detail/detail?id=' + e.currentTarget.dataset.id })
  },
  onViewTap(e) {
    const key = e.currentTarget.dataset.key
    if (key === this.data.view) return
    const patch = { view: key, page: 1, hasMore: true, historyVisible: false, batchId: '' }
    if (key !== 'active') patch.stateKey = ''
    this.setData(patch)
    this.refreshFlag()
    this.loadList()
  },
  onStateTap(e) {
    const key = e.currentTarget.dataset.key || ''
    if (key === this.data.stateKey) return
    this.setData({ stateKey: key, historyVisible: false })
    this.refreshFlag()
    this.loadList()
  },
  onSearchFocus() {
    if (this._hideTimer) {
      clearTimeout(this._hideTimer)
      this._hideTimer = null
    }
    this.setData({ historyVisible: this.data.history.length > 0 })
  },
  onSearchBlur() {
    const self = this
    if (this._hideTimer) clearTimeout(this._hideTimer)
    this._hideTimer = setTimeout(function () {
      self._hideTimer = null
      self.setData({ historyVisible: false })
    }, 200)
  },
  onSearchInput(e) {
    const value = e.detail.value || ''
    this.setData({ keyword: value })
    this.refreshFlag()
    this.applyLocalFilter(value)
    this.debouncedReload()
  },
  onSearchConfirm() {
    const keyword = (this.data.keyword || '').trim()
    this.setData({ keyword: keyword, historyVisible: false })
    this.pushHistory(keyword)
    this.refreshFlag()
    this.applyLocalFilter(keyword)
    this.loadList({ background: true })
  },
  onHistoryTap(e) {
    const keyword = e.currentTarget.dataset.keyword || ''
    this.setData({ keyword: keyword, historyVisible: false })
    this.pushHistory(keyword)
    this.refreshFlag()
    this.applyLocalFilter(keyword)
    this.loadList({ background: true })
  },
  clearSearch() {
    this.setData({ keyword: '', historyVisible: false })
    this.refreshFlag()
    this.applyLocalFilter('')
    this.loadList({ background: true })
  },
  loadHistory() {
    let list = []
    try {
      const raw = wx.getStorageSync(HISTORY_KEY)
      if (Array.isArray(raw)) {
        list = raw
          .filter(function (item) {
            return typeof item === 'string' && !!item.trim()
          })
          .slice(0, HISTORY_MAX)
      }
    } catch (err) {
      list = []
    }
    this.setData({ history: list })
  },
  pushHistory(keyword) {
    const value = String(keyword || '').trim()
    if (!value) return
    const next = [value].concat(this.data.history.filter(function (item) {
      return item !== value
    })).slice(0, HISTORY_MAX)
    this.setData({ history: next })
    try {
      wx.setStorageSync(HISTORY_KEY, next)
    } catch (err) {
    }
  },
  clearHistory() {
    this.setData({ history: [], historyVisible: false })
    try {
      wx.removeStorageSync(HISTORY_KEY)
    } catch (err) {}
  },
  openFilter() {
    this.setData({
      sortActive: true,
      historyVisible: false,
      dialogSortIndex: this.data.sortIndex,
      dialogOrder: this.data.order
    })
    tabbar.hide()
  },
  closeFilter() {
    this.setData({ sortActive: false })
    tabbar.show()
  },
  noop() {},
  onDialogSort(e) {
    const index = parseInt(e.currentTarget.dataset.index, 10) || 0
    this.setData({ dialogSortIndex: index })
  },
  onDialogOrder(e) {
    const order = e.currentTarget.dataset.order === 'asc' ? 'asc' : 'desc'
    this.setData({ dialogOrder: order })
  },
  applyFilter() {
    const index = this.data.dialogSortIndex
    const order = this.data.dialogOrder
    this.setData({
      sortActive: false,
      sortIndex: index,
      sortLabel: this.data.sorts[index].label,
      order: order,
      orderLabel: order === 'desc' ? '倒序' : '正序'
    })
    this.refreshFlag()
    this.loadList()
    tabbar.show()
  },
  resetFilter() {
    this.setData({
      sortActive: false,
      sortIndex: 0,
      sortLabel: this.data.sorts[0].label,
      order: 'desc',
      orderLabel: '倒序'
    })
    this.refreshFlag()
    this.loadList()
    tabbar.show()
  },
  clearFilters() {
    this.setData({
      view: 'active',
      keyword: '',
      stateKey: '',
      batchId: '',
      sortIndex: 0,
      sortLabel: this.data.sorts[0].label,
      order: 'desc',
      orderLabel: '倒序',
      historyVisible: false
    })
    this.refreshFlag()
    this.loadList()
  },
  onLongPress(e) {
    const id = e.currentTarget.dataset.id
    const item = this.findItem(id)
    if (!item) return
    const self = this
    const options = []
    if (this.data.view === 'trash') {
      options.push({ label: '查看详情', action: 'detail' })
      options.push({ label: '恢复档案', action: 'restore' })
      options.push({ label: '彻底删除', action: 'force' })
    } else {
      options.push({ label: '查看详情', action: 'detail' })
      const allowed = C.STATE_ACTIONS[item.state] || []
      allowed.forEach(function (key) {
        if (C.ACTIONS[key]) options.push({ label: C.ACTIONS[key].label, action: key })
      })
      options.push({ label: '删除档案', action: 'remove' })
    }
    ui.actionSheet(options.map(function (option) {
      return option.label
    }), item.title).then(function (index) {
      if (index < 0 || !options[index]) return
      self.runMenuAction(options[index].action, id)
    })
  },
  runMenuAction(action, id) {
    if (action === 'detail') {
      wx.navigateTo({ url: '/pages/detail/detail?id=' + id })
      return
    }
    if (action === 'remove') {
      this.removeItem(id)
      return
    }
    if (action === 'restore') {
      this.restoreItem(id)
      return
    }
    if (action === 'force') {
      this.forceDelete(id)
      return
    }
    this.runAction(action, id)
  },
  runAction(action, id) {
    const self = this
    const meta = C.ACTIONS[action]
    if (!meta) return
    const content = meta.confirm || '确认登记一次损耗？状态将变为「损耗」'
    ui.confirm(content).then(function (ok) {
      if (!ok) return
      return cloudApi.stocking(action, { id: id }).then(function () {
        ui.toast('已记录', 'success')
        self.afterWrite()
      })
    }).catch(function (err) {
      ui.errorToast(err)
    })
  },
  removeItem(id) {
    const self = this
    ui.confirm('删除后会放进回收站，之后还能恢复。', { confirmText: '删除' }).then(function (ok) {
      if (!ok) return
      return cloudApi.stocking('remove', { id: id }).then(function () {
        ui.toast('已移入回收站', 'success')
        self.afterWrite()
      })
    }).catch(function (err) {
      ui.errorToast(err)
    })
  },
  restoreItem(id) {
    const self = this
    cloudApi.stocking('restore', { id: id }).then(function () {
      ui.toast('已恢复', 'success')
      self.afterWrite()
    }).catch(function (err) {
      ui.errorToast(err)
    })
  },
  forceDelete(id) {
    const self = this
    ui.confirm('彻底删除后不能恢复，这件的穿着和清洗记录也会一起删掉。', {
      confirmText: '彻底删除',
      confirmColor: '#B3453B'
    }).then(function (ok) {
      if (!ok) return
      return cloudApi.stocking('force', { id: id }).then(function () {
        ui.toast('已彻底删除', 'success')
        self.afterWrite()
      })
    }).catch(function (err) {
      ui.errorToast(err)
    })
  },
  afterWrite() {
    store.markAllDirty()
    this.loadList()
  },
  goRecord() {
    wx.navigateTo({ url: '/pages/record/record' })
  },
  retry() {
    this.loadList()
  }
})
