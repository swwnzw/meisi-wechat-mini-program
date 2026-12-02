const app = getApp()
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const C = require('../../utils/constants')
const store = require('../../utils/store')
const wardrobe = require('../../utils/wardrobe')
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const SNAP_KEY = 'index'
const SNAP_TTL = 30 * 1000
function plainError(err) {
  const raw = String(ui.errorText(err) || '')
  if (!raw || /云|环境|集合|部署|字典|身份|基础库|超时|网络|fail|collection|env/i.test(raw)) {
    return '检查网络后点右侧「重试」，或下拉刷新'
  }
  return raw
}
const CELL_INTENTS = {
  all: { view: 'active', state: '' },
  active: { view: 'active', state: '' },
  wash: { view: 'active', state: 'NEED_WASH' },
  damaged: { view: 'active', state: 'DAMAGED' },
  retired: { view: 'retired', state: '' },
  trash: { view: 'trash', state: '' }
}
Page({
  data: {
    greeting: '你好',
    nickname: '',
    dateText: '',
    period: 'morning',
    overview: {
      total: 0,
      totalAmountText: '¥0.00',
      monthAmountText: '¥0.00',
      monthNew: 0,
      wears: 0
    },
    overviewCells: [],
    totalAll: 0,
    todoCount: 0,
    todoGroups: [],
    recent: [],
    loginError: '',
    hasData: false,
    loading: true,
    skeleton: true,
    busy: false,
    skeletonCells: [1, 2, 3, 4, 5, 6],
    wearBusy: false,
    wearVisible: false,
    wearTitle: '今天穿哪一条？',
    wearOptions: [],
    wearValue: -1
  },
  onLoad() {
    this._snapAt = 0
    this._loading = null
    this.refreshHeader()
    this.restoreSnapshot()
  },
  onShow() {
    this.syncTabBar()
    this.refreshHeader()
    const dirty = store.consumeDirty('index')
    if (dirty) {
      store.snapshotRemove(SNAP_KEY)
      this._snapAt = 0
    }
    const restored = this.restoreSnapshot()
    if (restored && !dirty && Date.now() - (this._snapAt || 0) < SNAP_TTL) return
    this.loadAll({ background: restored })
  },
  onPullDownRefresh() {
    this.removeSnapshot()
    this.loadAll({ force: true }).then(function () {
      wx.stopPullDownRefresh()
    }).catch(function () {
      wx.stopPullDownRefresh()
    })
  },
  onShareAppMessage() {
    return {
      title: '丝物手记 · 记录我的丝袜',
      path: '/pages/index/index'
    }
  },
  refreshHeader() {
    const now = new Date()
    const hour = now.getHours()
    let greeting = '晚上好'
    let period = 'evening'
    if (hour < 6) { greeting = '夜深了'; period = 'night' }
    else if (hour < 11) { greeting = '早上好'; period = 'morning' }
    else if (hour < 14) { greeting = '中午好'; period = 'noon' }
    else if (hour < 18) { greeting = '下午好'; period = 'afternoon' }
    const dateText = (now.getMonth() + 1) + '月' + now.getDate() + '日 ' + WEEKDAYS[now.getDay()]
    this.setData({ greeting: greeting, dateText: dateText, period: period })
  },
  syncTabBar() {
    if (typeof this.getTabBar !== 'function') return
    const tabBar = this.getTabBar()
    if (tabBar) tabBar.setData({ selected: 0, hidden: false })
  },
  removeSnapshot() {
    store.snapshotRemove(SNAP_KEY)
    this._snapAt = 0
  },
  restoreSnapshot() {
    const entry = store.snapshotGet(SNAP_KEY)
    if (!entry || !entry.value) return false
    this._snapAt = entry.savedAt || 0
    this.applySnapshot(entry.value)
    return true
  },
  loadAll(options) {
    const opts = options || {}
    const force = !!opts.force
    const background = !!opts.background
    if (this._loading) return this._loading
    const self = this
    if (!background) {
      this.setData({ loading: !this.data.hasData, skeleton: !this.data.hasData, loginError: '' })
    }
    this._loading = app.ensureLogin().then(function () {
      return cloudApi.stats('home')
    }).catch(function (err) {
      if (err && err.code === 400) return self.loadHomeLegacy()
      throw err
    }).then(function (home) {
      const res = home || {}
      const user = app.globalData.user || {}
      const snapshot = self.buildSnapshot({
        overview: res.overview || {},
        states: res.states || {},
        todos: res.todos || {},
        recentList: res.recent || [],
        nickname: user.nickname || ''
      })
      store.consumeDirty('index')
      store.snapshotSet(SNAP_KEY, snapshot)
      self._snapAt = Date.now()
      self.applySnapshot(snapshot)
      if (!snapshot.trashedKnown) self.loadTrashCount()
    }).catch(function (err) {
      if (!self.data.hasData) self.setData({ loginError: plainError(err) })
    }).then(function () {
      self._loading = null
      const patch = { loading: false }
      if (!self.data.hasData) patch.skeleton = false
      self.setData(patch)
    })
    return this._loading
  },
  loadHomeLegacy() {
    return Promise.all([
      cloudApi.stats('overview'),
      cloudApi.stats('todos'),
      cloudApi.stats('states'),
      cloudApi.stocking('list', { page: 1, pageSize: 3, sort: 'createdAt', order: 'desc' })
    ]).then(function (res) {
      return {
        overview: res[0] || {},
        todos: res[1] || {},
        states: res[2] || {},
        recent: (res[3] || {}).list || []
      }
    })
  },
  applySnapshot(snapshot) {
    this._loadedAt = snapshot.loadedAt || Date.now()
    this.setData({
      nickname: snapshot.nickname || '',
      overview: snapshot.overview || { total: 0, totalAmountText: '¥0.00', monthAmountText: '¥0.00', monthNew: 0, wears: 0 },
      overviewCells: snapshot.overviewCells || [],
      totalAll: snapshot.totalAll || 0,
      todoCount: snapshot.todoCount || 0,
      todoGroups: snapshot.todoGroups || [],
      recent: snapshot.recent || [],
      hasData: true,
      loading: false,
      skeleton: false,
      loginError: ''
    })
  },
  buildSnapshot(payload) {
    const overviewRes = payload.overview || {}
    const statesRes = payload.states || {}
    const counts = {}
    ;(statesRes.list || []).forEach(function (row) {
      counts[row.state] = row.count || 0
    })
    const totalAll = typeof statesRes.total === 'number'
      ? statesRes.total
      : (typeof overviewRes.totalAll === 'number' ? overviewRes.totalAll : 0)
    const retired = typeof overviewRes.retired === 'number' ? overviewRes.retired : (counts.RETIRED || 0)
    const trashedKnown = typeof overviewRes.trashed === 'number'
    const trashed = trashedKnown ? overviewRes.trashed : 0
    const todoGroups = this.buildTodos(payload.todos || {})
    let todoCount = 0
    todoGroups.forEach(function (group) {
      todoCount += group.count || 0
    })
    return {
      loadedAt: Date.now(),
      nickname: payload.nickname || '',
      overview: {
        total: overviewRes.total || 0,
        totalAmountText: fmt.formatMoney(typeof overviewRes.totalAmountAll === 'number' ? overviewRes.totalAmountAll : (overviewRes.totalAmount || 0)),
        monthAmountText: fmt.formatMoney(overviewRes.monthAmount || 0),
        monthNew: overviewRes.monthNew || 0,
        wears: overviewRes.wears || 0
      },
      overviewCells: [
        { key: 'all', label: '全部', color: '#2E2A2B', count: totalAll, line: true },
        { key: 'active', label: '在用', color: '#B0415F', count: overviewRes.total || 0, line: true },
        { key: 'wash', label: '待洗', color: '#A06A18', count: counts.NEED_WASH || 0, line: true },
        { key: 'damaged', label: '损耗', color: '#B3453B', count: counts.DAMAGED || 0, line: false },
        { key: 'retired', label: '已报废', color: '#8A8A90', count: retired, line: false },
        { key: 'trash', label: '回收站', color: '#6E6367', count: trashed, line: false }
      ],
      totalAll: totalAll,
      todoCount: todoCount,
      todoGroups: todoGroups,
      recent: this.buildRecent(payload.recentList || []),
      trashedKnown: trashedKnown
    }
  },
  buildRecent(list) {
    return (list || []).map(function (item, index) {
      const meta = C.stateMeta(item.state)
      return {
        id: item._id,
        title: fmt.itemTitle(item),
        stateLabel: meta.label,
        stateColor: meta.color,
        stateBg: meta.bg,
        priceText: fmt.formatMoney(item.price || 0),
        dateText: fmt.relativeTime(item.createdAt || item.purchaseDate),
        thumb: fmt.imageList(item)[0] || '',
        line: index > 0
      }
    })
  },
  buildTodos(todos) {
    const self = this
    const sources = [
      {
        key: 'wash',
        label: '待洗',
        color: '#A06A18',
        actionLabel: '洗好了',
        intent: { view: 'active', state: 'NEED_WASH' },
        data: todos.wash
      },
      {
        key: 'damage',
        label: '损耗待处理',
        color: '#B3453B',
        actionLabel: '去处理',
        intent: { view: 'active', state: 'DAMAGED' },
        data: todos.damage
      },
      {
        key: 'idle',
        label: '闲置 90 天以上',
        color: '#8A8A90',
        actionLabel: '去处理',
        intent: { view: 'active', state: '' },
        data: todos.idle
      }
    ]
    const groups = []
    sources.forEach(function (group) {
      const data = group.data || {}
      const count = data.count || 0
      if (!count) return
      groups.push({
        key: group.key,
        label: group.label,
        color: group.color,
        actionLabel: group.actionLabel,
        intent: group.intent,
        count: count,
        items: (data.list || []).slice(0, 3).map(function (item) {
          return self.buildTodoItem(group.key, item)
        })
      })
    })
    return groups
  },
  buildTodoItem(key, item) {
    let meta = ''
    if (key === 'wash') {
      meta = item.lastWorn ? '最后穿着 ' + fmt.formatDate(item.lastWorn) : '尚未记录穿着时间'
    } else if (key === 'damage') {
      meta = item.damageCount ? '累计损耗 ' + item.damageCount + ' 次' : '有待处理的损耗'
    } else {
      meta = '闲置 ' + fmt.daysText(item.days || 0) + (item.wearCount ? ' · 穿过 ' + item.wearCount + ' 次' : '')
    }
    return {
      id: item._id,
      title: fmt.itemTitle(item),
      meta: meta
    }
  },
  loadTrashCount() {
    if (this._trashLoading) return
    const self = this
    this._trashLoading = true
    cloudApi.stocking('list', { view: 'trash', page: 1, pageSize: 1 }).then(function (res) {
      const total = (res && res.total) || 0
      self.patchCellCount('trash', total)
      const entry = store.snapshotGet(SNAP_KEY)
      const cached = entry && entry.value
      if (cached && cached.overviewCells) {
        cached.overviewCells = cached.overviewCells.map(function (cell) {
          if (cell.key !== 'trash') return cell
          return Object.assign({}, cell, { count: total })
        })
        cached.trashedKnown = true
        store.snapshotSet(SNAP_KEY, cached)
      }
    }).catch(function () {
    }).then(function () {
      self._trashLoading = false
    })
  },
  patchCellCount(key, count) {
    const cells = this.data.overviewCells.map(function (cell) {
      if (cell.key !== key) return cell
      return Object.assign({}, cell, { count: count })
    })
    this.setData({ overviewCells: cells })
  },
  onRetry() {
    this.removeSnapshot()
    this.loadAll({ force: true })
  },
  onOverviewTap(e) {
    const key = e.currentTarget.dataset.key
    const intent = CELL_INTENTS[key]
    if (!intent) return
    store.setIntent({ view: intent.view, state: intent.state })
    wx.switchTab({ url: '/pages/bills/bills' })
  },
  onTodoMore(e) {
    const index = parseInt(e.currentTarget.dataset.index, 10) || 0
    const group = this.data.todoGroups[index]
    if (!group || !group.intent) return
    store.setIntent({ view: group.intent.view, state: group.intent.state })
    wx.switchTab({ url: '/pages/bills/bills' })
  },
  onTodoAction(e) {
    const dataset = e.currentTarget.dataset
    if (dataset.action === 'wash') {
      this.doWash(dataset.id)
      return
    }
    wx.navigateTo({ url: '/pages/detail/detail?id=' + dataset.id })
  },
  doWash(id) {
    const self = this
    ui.confirm('确认清洗完成？状态将变为「可穿」').then(function (ok) {
      if (!ok) return
      return cloudApi.stocking('wash', { id: id }).then(function () {
        ui.toast('已清洗', 'success')
        self.afterWrite()
      })
    }).catch(function (err) {
      ui.errorToast(err)
    })
  },
  goRecord() {
    wx.navigateTo({ url: '/pages/record/record' })
  },
  // 「穿一条」：列出当前可穿的档案，选一条直接记一次穿着
  onWearOne() {
    if (this.data.wearBusy) return
    const self = this
    this.setData({ wearBusy: true })
    app.ensureLogin().then(function () {
      return wardrobe.wearableItems()
    }).then(function (items) {
      self.setData({ wearBusy: false })
      const list = (items || []).slice(0, 20)
      if (!list.length) {
        ui.toast('还没有可穿的档案，先记一笔吧')
        return
      }
      self._wearChoices = list
      self.setData({
        wearOptions: list.map(function (item) {
          return {
            label: fmt.itemTitle(item),
            hint: fmt.formatMoney(item.price || 0) + (item.wearCount ? ' · 穿过 ' + item.wearCount + ' 次' : ' · 还没穿过')
          }
        }),
        wearValue: -1,
        wearVisible: true
      })
    }).catch(function (err) {
      self.setData({ wearBusy: false })
      ui.errorToast(err)
    })
  },
  closeWear() {
    this.setData({ wearVisible: false, wearValue: -1 })
    this._wearChoices = null
  },
  onWearSelect(e) {
    const index = e && e.detail ? e.detail.index : -1
    const item = (this._wearChoices || [])[index]
    this.setData({ wearVisible: false, wearValue: -1 })
    this._wearChoices = null
    if (!item) return
    const self = this
    cloudApi.stocking('wear', { id: item._id }).then(function () {
      wardrobe.invalidate()
      ui.toast('已记录穿着 · ' + fmt.itemTitle(item), 'success')
      self.afterWrite()
    }).catch(function (err) {
      ui.errorToast(err)
    })
  },
  // 写入后统一刷新：清快照 + 标记脏数据 + 重新拉首页
  afterWrite() {
    store.markAllDirty()
    this.removeSnapshot()
    return this.loadAll({ force: true })
  },
  goAllBills() {
    store.setIntent({ view: 'active', state: '' })
    wx.switchTab({ url: '/pages/bills/bills' })
  },
  goDetail(e) {
    wx.navigateTo({ url: '/pages/detail/detail?id=' + e.currentTarget.dataset.id })
  },
  goGallery() {
    wx.navigateTo({ url: '/pages/gallery/gallery' })
  }
})
