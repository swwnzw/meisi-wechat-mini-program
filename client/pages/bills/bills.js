// 档案列表页：按归属（在用/已报废/回收站）、状态、关键词和排序分页查询档案，支持本地即时过滤、快照缓存与长按操作菜单
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const C = require('../../utils/constants')
const store = require('../../utils/store')
const tabbar = require('../../utils/tabbar')
const track = require('../../utils/analytics.js').track
const PAGE_SIZE = 20
const HISTORY_KEY = 'ms:search-history'
const HISTORY_MAX = 8
const SNAP_PREFIX = 'bills'
const SNAP_TTL = 30 * 1000
/**
 * 把接口错误翻译成列表页的提示文案，连不上时引导用户重新加载
 * @param {*} err 原始错误
 * @returns {string} 给用户看的错误文案
 */
function plainError(err) {
  const raw = String(ui.errorText(err) || '')
  if (!raw || /云|环境|集合|部署|字典|身份|基础库|超时|网络|fail|collection|env/i.test(raw)) {
    return '暂时连不上，检查网络后点「重新加载」，或下拉刷新'
  }
  return raw
}
// 生成状态筛选 chip：第一项是「全部」，其余来自状态字典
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
    filterCount: 0,
    // 多选批量：长按或点「批量」进入，勾选后底部出现操作条
    selecting: false,
    selected: {},
    selectedCount: 0,
    batchBusy: false
  },
  // 页面加载：初始化请求序号、快照时间与基础数据副本，创建防抖搜索，读取本地搜索历史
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
  // 页面每次显示：同步 tabBar，消费跳转意图与脏标记，再决定读快照还是重新拉列表
  onShow() {
    track('bills_view')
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
  // 让自定义 tabBar 选中「档案」并取消隐藏
  syncTabBar() {
    if (typeof this.getTabBar !== 'function') return
    const tabBar = this.getTabBar()
    if (tabBar) tabBar.setData({ selected: 1, hidden: false })
  },
  // 页面卸载：清掉搜索框失焦的延迟隐藏定时器
  onUnload() {
    if (this._hideTimer) {
      clearTimeout(this._hideTimer)
      this._hideTimer = null
    }
  },
  // 下拉刷新：重新拉第一页，请求结束无论成败都收起下拉动画
  onPullDownRefresh() {
    this.loadList().then(function () {
      wx.stopPullDownRefresh()
    }).catch(function () {
      wx.stopPullDownRefresh()
    })
  },
  // 触底：加载下一页
  onReachBottom() {
    this.loadMore()
  },
  /**
   * 把从首页或详情页带过来的筛选意图写进页面（视图、状态、批次、关键词），并刷新筛选标记
   * @param {object} intent store.takeIntent 取出的跳转意图
   */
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
  /**
   * 按当前视图/状态/批次/关键词/排序拼出列表接口参数
   * @param {number} page 页码
   * @returns {object} 接口参数对象
   */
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
  // 用影响结果的筛选维度拼出快照缓存键
  snapshotKey(params) {
    return SNAP_PREFIX + ':' + [params.view, params.state || '', params.batchId || '', params.sort, params.order].join('|')
  },
  /**
   * 用当前筛选对应的快照回填列表；正在搜索或没有快照时直接返回 false
   * @returns {boolean} 是否命中快照
   */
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
  /**
   * 把第一页结果写入快照缓存（搜索态不缓存），并更新快照时间
   * @param {Array} decorated 装饰后的展示列表
   * @param {Array} raw 接口原始列表
   * @param {number} total 记录总数
   * @param {string} sumText 合计金额文案
   * @param {boolean} hasMore 是否还有下一页
   */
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
  /**
   * 拉第一页列表：更新基础列表与快照；若请求期间关键词变了则退回本地过滤
   * @param {object} [options] 加载选项
   * @param {boolean} [options.background] 后台刷新，不显示骨架屏
   * @returns {Promise<void>} 本次请求结束（含失败）时 resolve
   */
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
  // 追加下一页：拼到当前列表尾部，并把基础列表与快照一起更新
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
  // 不发请求，用已缓存的基础列表按关键词本地过滤，并重算命中条数的合计金额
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
  /**
   * 判断档案的品牌/颜色/款式/材质/渠道/尺码/标签等文本是否命中关键词
   * @param {object} item 档案原始数据
   * @param {string} needle 已转小写的关键词
   * @returns {boolean} 是否命中
   */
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
  // 把接口返回的金额合计转成「合计 ¥x」文案，缺失时返回空串
  sumTextOf(sum) {
    if (!sum || typeof sum !== 'object') return ''
    if (typeof sum.amount !== 'number') return ''
    return '合计 ' + fmt.formatMoney(sum.amount)
  },
  // 把接口档案装饰成列表展示项（标题、状态色、待洗/损耗角标、价格、日期、首图）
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
  // 按当前视图、批次、关键词和状态给出列表空态文案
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
  // 重算筛选是否生效以及生效的筛选数，用于页面上的筛选提示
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
  // 清掉「同次购买」批次筛选并重新拉列表
  clearBatch() {
    this.setData({ batchId: '' })
    this.refreshFlag()
    this.loadList()
  },
  /**
   * 在当前已加载的列表里按 id 查找列表项
   * @param {string} id 档案 id
   * @returns {object|null} 找到的列表项，未找到为 null
   */
  findItem(id) {
    const list = this.data.list
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i]
    }
    return null
  },
  // 点卡片进入该档案的详情页；多选模式下改为勾选/取消
  onTapItem(e) {
    if (this.data.selecting) {
      this.toggleSelect(e.currentTarget.dataset.id)
      return
    }
    wx.navigateTo({ url: '/pages/detail/detail?id=' + e.currentTarget.dataset.id })
  },
  // 切换「在用 / 已报废 / 回收站」视图：重置分页与筛选后重新拉列表
  onViewTap(e) {
    const key = e.currentTarget.dataset.key
    if (key === this.data.view) return
    const patch = { view: key, page: 1, hasMore: true, historyVisible: false, batchId: '' }
    if (key !== 'active') patch.stateKey = ''
    this.setData(patch)
    this.refreshFlag()
    this.loadList()
  },
  // 切换状态筛选后重新拉列表
  onStateTap(e) {
    const key = e.currentTarget.dataset.key || ''
    if (key === this.data.stateKey) return
    this.setData({ stateKey: key, historyVisible: false })
    this.refreshFlag()
    this.loadList()
  },
  // 搜索框聚焦：有搜索历史时把历史浮层展示出来
  onSearchFocus() {
    if (this._hideTimer) {
      clearTimeout(this._hideTimer)
      this._hideTimer = null
    }
    this.setData({ historyVisible: this.data.history.length > 0 })
  },
  // 搜索框失焦：延迟 200ms 再收起历史，避免点历史词时被提前收起
  onSearchBlur() {
    const self = this
    if (this._hideTimer) clearTimeout(this._hideTimer)
    this._hideTimer = setTimeout(function () {
      self._hideTimer = null
      self.setData({ historyVisible: false })
    }, 200)
  },
  // 输入关键词：立刻本地过滤，并触发防抖的远端查询
  onSearchInput(e) {
    const value = e.detail.value || ''
    this.setData({ keyword: value })
    this.refreshFlag()
    this.applyLocalFilter(value)
    this.debouncedReload()
  },
  // 键盘「搜索」：把关键词写进历史、本地过滤并后台重新查询
  onSearchConfirm() {
    const keyword = (this.data.keyword || '').trim()
    this.setData({ keyword: keyword, historyVisible: false })
    this.pushHistory(keyword)
    this.refreshFlag()
    this.applyLocalFilter(keyword)
    this.loadList({ background: true })
  },
  // 点历史词：填入关键词、提到历史最前并重新查询
  onHistoryTap(e) {
    const keyword = e.currentTarget.dataset.keyword || ''
    this.setData({ keyword: keyword, historyVisible: false })
    this.pushHistory(keyword)
    this.refreshFlag()
    this.applyLocalFilter(keyword)
    this.loadList({ background: true })
  },
  // 清空搜索：重置关键词与历史浮层，恢复基础列表
  clearSearch() {
    this.setData({ keyword: '', historyVisible: false })
    this.refreshFlag()
    this.applyLocalFilter('')
    this.loadList({ background: true })
  },
  // 从本地缓存读取搜索历史（最多 8 条），过滤空串后写回页面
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
  // 把关键词去重后插到历史最前，截断到上限后写回本地缓存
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
  // 清空搜索历史并删除本地缓存
  clearHistory() {
    this.setData({ history: [], historyVisible: false })
    try {
      wx.removeStorageSync(HISTORY_KEY)
    } catch (err) {}
  },
  // 打开排序弹窗：把当前排序状态带进弹窗，并隐藏 tabBar
  openFilter() {
    this.setData({
      sortActive: true,
      historyVisible: false,
      dialogSortIndex: this.data.sortIndex,
      dialogOrder: this.data.order
    })
    tabbar.hide()
  },
  // 关闭排序弹窗并恢复 tabBar
  closeFilter() {
    this.setData({ sortActive: false })
    tabbar.show()
  },
  // 空函数，用来拦截弹窗内部的点击事件冒泡
  noop() {},
  // 排序弹窗里选排序字段（只改弹窗内的临时值，点「确定」才生效）
  onDialogSort(e) {
    const index = parseInt(e.currentTarget.dataset.index, 10) || 0
    this.setData({ dialogSortIndex: index })
  },
  // 排序弹窗里选正序/倒序（只改弹窗内的临时值，点「确定」才生效）
  onDialogOrder(e) {
    const order = e.currentTarget.dataset.order === 'asc' ? 'asc' : 'desc'
    this.setData({ dialogOrder: order })
  },
  // 确认排序：写回页面排序并重新拉第一页，同时恢复 tabBar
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
  // 把排序重置为默认（第一项 + 倒序）并重新拉列表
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
  // 一键清空视图、关键词、状态、批次和排序，然后重新拉列表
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
  // 长按档案弹出操作菜单：回收站给「查看/恢复/彻底删除」，其它给状态流转和删除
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
  /**
   * 执行长按菜单选中的动作，普通状态流转再转交 runAction
   * @param {string} action 动作标识：detail/remove/restore/force 或状态动作 key
   * @param {string} id 档案 id
   */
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
  /**
   * 弹确认框后调用对应的状态接口（洗好/报废等），成功后提示并刷新列表
   * @param {string} action 状态动作接口名
   * @param {string} id 档案 id
   */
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
  // 确认后把档案移入回收站，成功后刷新列表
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
  // 从回收站恢复档案，成功后刷新列表
  restoreItem(id) {
    const self = this
    cloudApi.stocking('restore', { id: id }).then(function () {
      ui.toast('已恢复', 'success')
      self.afterWrite()
    }).catch(function (err) {
      ui.errorToast(err)
    })
  },
  // 二次确认后彻底删除档案（连同穿着与清洗记录），成功后刷新列表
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
  // 写操作后的统一刷新：把所有页面标脏，再重新拉当前列表
  afterWrite() {
    store.markAllDirty()
    this.loadList()
  },
  /**
   * 勾选/取消勾选一件档案（多选模式）
   * @param {string} id 档案 id
   */
  toggleSelect(id) {
    if (!id) return
    const selected = Object.assign({}, this.data.selected)
    if (selected[id]) delete selected[id]
    else selected[id] = true
    this.setData({ selected: selected, selectedCount: Object.keys(selected).length })
    this.refreshBatch()
  },
  // 进入多选模式并清空已选
  enterSelect() {
    this.setData({ selecting: true, selected: {}, selectedCount: 0 })
    this.refreshBatch()
  },
  // 退出多选模式（底部操作条随之收起）
  exitSelect() {
    if (this.data.batchBusy) return
    this.setData({ selecting: false, selected: {}, selectedCount: 0 })
    this.refreshBatch()
  },
  // 全选/取消全选当前已加载的列表
  onSelectAll() {
    const list = this.data.list || []
    const selected = {}
    const allOn = this.data.selectedCount === list.length && list.length > 0
    if (!allOn) list.forEach(function (item) { selected[item.id] = true })
    this.setData({ selected: selected, selectedCount: allOn ? 0 : list.length })
    this.refreshBatch()
  },
  /**
   * 按已选档案的真实状态，算出每个批量动作能作用到几件（其余会跳过）
   * 状态机规则与云函数一致：穿一次仅「全新/可穿」，洗好了仅「待洗」，删除对所有在册档案都可用
   */
  refreshBatch() {
    const selected = this.data.selected || {}
    const stat = { wear: 0, wash: 0, remove: 0 }
    const brands = {}
    ;(this.data.list || []).forEach(function (item) {
      if (!selected[item.id]) return
      if (item.state === 'NEW' || item.state === 'IN_USE') stat.wear += 1
      if (item.state === 'NEED_WASH') stat.wash += 1
      stat.remove += 1
      const key = item.state || 'NEW'
      brands[key] = (brands[key] || 0) + 1
    })
    const skippedWear = stat.remove - stat.wear
    const skippedWash = stat.remove - stat.wash
    this.setData({
      batchWear: stat.wear,
      batchWash: stat.wash,
      batchRemove: stat.remove,
      batchWearSkip: skippedWear,
      batchWashSkip: skippedWash
    })
  },
  /**
   * 批量执行动作：只对状态允许的档案发起请求，其余跳过并说明原因
   * @param {string} action stocking 云函数动作：wash/wear/remove
   */
  runBatch(action) {
    const self = this
    const selected = this.data.selected || {}
    const ids = Object.keys(selected)
    if (!ids.length) {
      ui.toast('先勾选要处理的档案')
      return
    }
    if (this.data.batchBusy) return
    const stateMap = {}
    ;(this.data.list || []).forEach(function (item) { stateMap[item.id] = item.state || 'NEW' })
    const canWear = function (state) { return state === 'NEW' || state === 'IN_USE' }
    const canWash = function (state) { return state === 'NEED_WASH' }
    const targets = ids.filter(function (id) {
      const state = stateMap[id]
      if (action === 'wear') return canWear(state)
      if (action === 'wash') return canWash(state)
      return true
    })
    const skipped = ids.length - targets.length
    if (!targets.length) {
      ui.toast(action === 'wash' ? '勾选的档案都不是「待洗」状态' : '勾选的档案都不是「全新/可穿」状态')
      return
    }
    const labels = { wash: '标记为可穿', wear: '记为穿了一次', remove: '移到回收站' }
    const confirmText = action === 'remove' ? '移入回收站' : labels[action]
    let tip = action === 'remove'
      ? '这 ' + targets.length + ' 件会放进回收站，之后还能恢复。'
      : '将对勾选的 ' + targets.length + ' 件执行「' + labels[action] + '」。'
    if (skipped > 0) tip += '\n另有 ' + skipped + ' 件状态不符，会自动跳过。'
    ui.confirm(tip, { confirmText: confirmText }).then(function (ok) {
      if (!ok) return null
      self.setData({ batchBusy: true })
      let done = 0
      let failed = 0
      function runChunk(from) {
        const chunk = targets.slice(from, from + 3)
        if (!chunk.length) return Promise.resolve()
        return Promise.all(chunk.map(function (id) {
          return cloudApi.stocking(action, { id: id }).then(function () {
            done += 1
          }).catch(function () {
            failed += 1
          })
        })).then(function () {
          return runChunk(from + 3)
        })
      }
      return runChunk(0).then(function () {
        self.setData({ batchBusy: false, selecting: false, selected: {}, selectedCount: 0 })
        self.refreshBatch()
        const parts = ['已处理 ' + done + ' 件']
        if (skipped) parts.push(skipped + ' 件状态不符已跳过')
        if (failed) parts.push(failed + ' 件失败')
        ui.toast(parts.join('，'), failed ? 'none' : 'success')
        self.afterWrite()
      })
    }).catch(function (err) {
      self.setData({ batchBusy: false })
      ui.errorToast(err)
    })
  },
  // 跳转到「记一笔」新增档案页
  goRecord() {
    wx.navigateTo({ url: '/pages/record/record' })
  },
  // 列表加载失败时重试重新拉第一页
  retry() {
    this.loadList()
  }
})
