const app = getApp()
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const store = require('../../utils/store')
const C = require('../../utils/constants')
const SNAP_KEY = 'stats'
const SNAP_TTL = 60 * 1000
const TREND_MAX_HEIGHT = 168
const BAR_MIN_HEIGHT = 8
const BAR_BASE_HEIGHT = 6
const TABS = [
  { key: 'overview', label: '概览' },
  { key: 'trend', label: '趋势' },
  { key: 'cost', label: '成本' },
  { key: 'dim', label: '分类' }
]
function plainError(err) {
  const raw = String(ui.errorText(err) || '')
  if (!raw || /云|环境|集合|部署|字典|身份|基础库|超时|网络|fail|collection|env/i.test(raw)) {
    return '暂时连不上，检查网络后点「重新加载」，或下拉刷新'
  }
  return raw
}
function guard(promise) {
  return promise.then(function (data) {
    return { ok: true, data: data || {} }
  }).catch(function (err) {
    return { ok: false, error: ui.errorText(err) }
  })
}
Page({
  data: {
    tab: 'overview',
    tabs: TABS,
    hasData: false,
    loading: true,
    refreshing: false,
    error: '',
    partialError: '',
    overview: {
      total: 0,
      totalAmountText: '¥0.00',
      monthAmountText: '¥0.00',
      monthNew: 0,
      wears: 0
    },
    overviewExtra: '',
    states: [],
    stateSegments: [],
    stateTotal: 0,
    trend: [],
    trendMaxText: '¥0.00',
    trendAllZero: false,
    cost: {
      totalAmountText: '¥0.00',
      totalWears: 0,
      avgCostText: '¥0.00',
      neverWorn: 0,
      highest: [],
      lowest: []
    },
    dimensions: C.STATS_DIMENSIONS,
    periods: C.PERIODS,
    dimKey: 'brand',
    periodKey: 'all',
    dimensionList: [],
    dimLoading: false,
    dimError: ''
  },
  onLoad() {
    this._seq = 0
    this._inflight = null
    this._snapAt = 0
    this.restoreSnapshot()
  },
  onShow() {
    this.syncTabBar()
    const dirty = store.consumeDirty('stats')
    if (dirty) {
      store.snapshotRemove(SNAP_KEY)
      this._snapAt = 0
    }
    const restored = this.restoreSnapshot()
    if (!restored && !this.data.hasData) {
      this.loadAll()
      return
    }
    if (dirty || Date.now() - (this._snapAt || 0) >= SNAP_TTL) {
      this.loadAll({ background: true })
    }
  },
  syncTabBar() {
    if (typeof this.getTabBar !== 'function') return
    const tabBar = this.getTabBar()
    if (tabBar) tabBar.setData({ selected: 2, hidden: false })
  },
  onPullDownRefresh() {
    const done = function () {
      wx.stopPullDownRefresh()
    }
    store.snapshotRemove(SNAP_KEY)
    this.loadAll().then(done, done)
  },
  restoreSnapshot() {
    const entry = store.snapshotGet(SNAP_KEY)
    if (!entry || !entry.value) return false
    this._snapAt = entry.savedAt || 0
    this.applySnapshot(entry.value)
    return true
  },
  applySnapshot(snapshot) {
    const patch = {}
    if (snapshot.overview) patch.overview = snapshot.overview
    if (typeof snapshot.overviewExtra === 'string') patch.overviewExtra = snapshot.overviewExtra
    if (snapshot.states) patch.states = snapshot.states
    if (snapshot.stateSegments) patch.stateSegments = snapshot.stateSegments
    if (typeof snapshot.stateTotal === 'number') patch.stateTotal = snapshot.stateTotal
    if (snapshot.trend) patch.trend = snapshot.trend
    if (snapshot.trendMaxText) patch.trendMaxText = snapshot.trendMaxText
    if (typeof snapshot.trendAllZero === 'boolean') patch.trendAllZero = snapshot.trendAllZero
    if (snapshot.cost) patch.cost = snapshot.cost
    if (snapshot.dimensionList) patch.dimensionList = snapshot.dimensionList
    if (snapshot.dimKey) patch.dimKey = snapshot.dimKey
    if (snapshot.periodKey) patch.periodKey = snapshot.periodKey
    patch.hasData = true
    patch.loading = false
    this.setData(patch)
  },
  saveSnapshot() {
    store.snapshotSet(SNAP_KEY, {
      overview: this.data.overview,
      overviewExtra: this.data.overviewExtra,
      states: this.data.states,
      stateSegments: this.data.stateSegments,
      stateTotal: this.data.stateTotal,
      trend: this.data.trend,
      trendMaxText: this.data.trendMaxText,
      trendAllZero: this.data.trendAllZero,
      cost: this.data.cost,
      dimensionList: this.data.dimensionList,
      dimKey: this.data.dimKey,
      periodKey: this.data.periodKey
    })
  },
  loadAll(options) {
    const opts = options || {}
    const background = !!opts.background
    if (this._inflight) return this._inflight
    const self = this
    const seq = ++this._seq
    const dimKey = this.data.dimKey
    const periodKey = this.data.periodKey
    if (!background) {
      this.setData(this.data.hasData
        ? { refreshing: true, error: '', partialError: '' }
        : { loading: true, error: '', partialError: '' })
    } else {
      this.setData({ error: '', partialError: '' })
    }
    this._inflight = app.ensureLogin().then(function () {
      return cloudApi.stats('snapshot', { dim: dimKey, period: periodKey, months: 12, limit: 10 })
    }).catch(function (err) {
      if (err && err.code === 400) return self.loadAllLegacy(dimKey, periodKey)
      throw err
    }).then(function (res) {
      self._inflight = null
      if (seq !== self._seq) return
      const payload = res || {}
      if (payload.legacy) {
        self.applyLegacyParts(payload.parts)
        return
      }
      const patch = {}
      Object.assign(patch, self.buildOverview(payload.overview || {}))
      Object.assign(patch, self.buildStates(payload.states || {}))
      Object.assign(patch, self.buildTrend(payload.trend || {}))
      Object.assign(patch, self.buildCost(payload.cost || {}))
      Object.assign(patch, self.buildDimension(payload.dimension || {}))
      patch.hasData = true
      patch.loading = false
      patch.refreshing = false
      patch.dimLoading = false
      patch.dimError = ''
      patch.partialError = ''
      self.setData(patch)
      self.saveSnapshot()
      self._snapAt = Date.now()
    }).catch(function (err) {
      self._inflight = null
      if (seq !== self._seq) return
      if (self.data.hasData) {
        self.setData({ refreshing: false, partialError: '部分数据没加载出来，点右侧「重试」' })
      } else {
        self.setData({ error: plainError(err && err.__first ? err.__first : err), loading: false, refreshing: false })
      }
    })
    return this._inflight
  },
  loadAllLegacy(dimKey, periodKey) {
    const self = this
    return Promise.all([
      guard(cloudApi.stats('overview')),
      guard(cloudApi.stats('states')),
      guard(cloudApi.stats('trend', { months: 12 })),
      guard(cloudApi.stats('cost')),
      guard(cloudApi.stats('dimension', { dim: dimKey, period: periodKey, limit: 10 }))
    ]).then(function (results) {
      const failed = results.filter(function (row) {
        return !row.ok
      })
      if (failed.length === results.length) {
        const err = new Error('暂时连不上')
        err.__first = failed[0].error
        throw err
      }
      return { legacy: true, parts: results }
    })
  },
  applyLegacyParts(parts) {
    const self = this
    const patch = {}
    if (parts[0].ok) Object.assign(patch, self.buildOverview(parts[0].data))
    if (parts[1].ok) Object.assign(patch, self.buildStates(parts[1].data))
    if (parts[2].ok) Object.assign(patch, self.buildTrend(parts[2].data))
    if (parts[3].ok) Object.assign(patch, self.buildCost(parts[3].data))
    if (parts[4].ok) Object.assign(patch, self.buildDimension(parts[4].data))
    patch.hasData = true
    patch.loading = false
    patch.refreshing = false
    patch.dimLoading = false
    patch.dimError = parts[4].ok ? '' : '分类数据没加载出来'
    const failed = parts.filter(function (row) {
      return !row.ok
    })
    patch.partialError = failed.length ? '部分数据没加载出来，点右侧「重试」' : ''
    this.setData(patch)
    this.saveSnapshot()
    this._snapAt = Date.now()
  },
  buildOverview(overview) {
    const data = overview || {}
    const parts = []
    if (typeof data.totalAll === 'number') parts.push('全部 ' + data.totalAll + ' 件')
    if (typeof data.retired === 'number') parts.push('报废 ' + data.retired)
    if (typeof data.trashed === 'number') parts.push('回收站 ' + data.trashed)
    return {
      overview: {
        total: fmt.toNumber(data.total, 0),
        totalAmountText: fmt.formatMoney(typeof data.totalAmountAll === 'number' ? data.totalAmountAll : (data.totalAmount || 0)),
        monthAmountText: fmt.formatMoney(data.monthAmount || 0),
        monthNew: fmt.toNumber(data.monthNew, 0),
        wears: fmt.toNumber(data.wears, 0)
      },
      overviewExtra: parts.join(' · ')
    }
  },
  buildStates(states) {
    const list = (states && states.list) || []
    const countMap = {}
    list.forEach(function (row) {
      if (!row || !row.state) return
      countMap[row.state] = fmt.toNumber(row.count, 0)
    })
    const rows = C.STATES.map(function (item) {
      return {
        key: item.key,
        label: item.label,
        color: item.color,
        count: countMap[item.key] || 0,
        pct: 0
      }
    })
    let total = 0
    rows.forEach(function (row) {
      total += row.count
    })
    rows.forEach(function (row) {
      row.pct = total > 0 ? Math.round((row.count / total) * 100) : 0
    })
    return {
      states: rows,
      stateSegments: rows.filter(function (row) {
        return row.count > 0
      }),
      stateTotal: total
    }
  },
  buildTrend(trend) {
    const list = (trend && trend.list) || []
    let maxAmount = 0
    list.forEach(function (row) {
      const amount = fmt.toNumber(row && row.amount, 0)
      if (amount > maxAmount) maxAmount = amount
    })
    let allZero = true
    const rows = list.map(function (row, index) {
      const amount = fmt.toNumber(row && row.amount, 0)
      const count = fmt.toNumber(row && row.count, 0)
      if (amount > 0 || count > 0) allZero = false
      const ratio = maxAmount > 0 ? amount / maxAmount : 0
      return {
        month: (row && row.month) || 'm' + index,
        label: (row && row.label) || fmt.monthLabel(row && row.month),
        count: count,
        amountText: fmt.formatMoney(amount),
        zero: amount <= 0,
        h: amount > 0 ? Math.max(BAR_MIN_HEIGHT, Math.round(ratio * TREND_MAX_HEIGHT)) : BAR_BASE_HEIGHT
      }
    })
    return {
      trend: rows,
      trendMaxText: fmt.formatMoney(maxAmount),
      trendAllZero: list.length ? allZero : true
    }
  },
  buildCost(cost) {
    const data = cost || {}
    function mapItem(item) {
      const wearCount = fmt.toNumber(item && item.wearCount, 0)
      return {
        id: (item && item._id) || '',
        title: (item && item.title) || fmt.itemTitle(item),
        priceText: fmt.formatMoney((item && item.price) || 0),
        wearCount: wearCount,
        costText: wearCount > 0 ? fmt.formatMoney((item && item.cost) || 0) : '未穿'
      }
    }
    return {
      cost: {
        totalAmountText: fmt.formatMoney(typeof data.totalAmountAll === 'number' ? data.totalAmountAll : (data.totalAmount || 0)),
        totalWears: fmt.toNumber(data.totalWears, 0),
        avgCostText: fmt.formatMoney(data.avgCost || 0),
        neverWorn: fmt.toNumber(data.neverWorn, 0),
        highest: (data.highest || []).map(mapItem),
        lowest: (data.lowest || []).map(mapItem)
      }
    }
  },
  buildDimension(res) {
    const list = (res && res.list) || []
    let max = 0
    list.forEach(function (row) {
      const count = fmt.toNumber(row && row.count, 0)
      if (count > max) max = count
    })
    const rows = list.map(function (row, index) {
      const count = fmt.toNumber(row && row.count, 0)
      return {
        key: 'dim-' + index,
        value: (row && row.value) || '',
        label: (row && row.value) || '未填写',
        count: count,
        amountText: fmt.formatMoney((row && row.amount) || 0),
        pct: max > 0 ? Math.round((count / max) * 100) : 0
      }
    })
    return { dimensionList: rows }
  },
  loadDimension() {
    const self = this
    const dimKey = this.data.dimKey
    const periodKey = this.data.periodKey
    this.setData({ dimLoading: true, dimError: '' })
    return cloudApi.stats('dimension', {
      dim: dimKey,
      period: periodKey,
      limit: 10
    }).then(function (res) {
      if (dimKey !== self.data.dimKey || periodKey !== self.data.periodKey) return
      const patch = self.buildDimension(res)
      patch.dimLoading = false
      self.setData(patch)
      self.saveSnapshot()
    }).catch(function (err) {
      if (dimKey !== self.data.dimKey || periodKey !== self.data.periodKey) return
      self.setData({ dimLoading: false, dimError: '分类数据没加载出来' })
    })
  },
  onTabTap(e) {
    const key = e.currentTarget.dataset.key
    if (!key || key === this.data.tab) return
    this.setData({ tab: key })
  },
  onDimTap(e) {
    const key = e.currentTarget.dataset.key
    if (!key || key === this.data.dimKey) return
    this.setData({ dimKey: key, dimensionList: [] })
    this.loadDimension()
  },
  onPeriodTap(e) {
    const key = e.currentTarget.dataset.key
    if (!key || key === this.data.periodKey) return
    this.setData({ periodKey: key })
    this.loadDimension()
  },
  onBarTap(e) {
    const index = parseInt(e.currentTarget.dataset.index, 10)
    const row = this.data.trend[index]
    if (!row) return
    ui.toast(row.label + '：' + row.count + ' 件 · ' + row.amountText)
  },
  goDetail(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.navigateTo({ url: '/pages/detail/detail?id=' + id })
  },
  goRecord() {
    wx.navigateTo({ url: '/pages/record/record' })
  },
  retry() {
    this.loadAll()
  },
  retryDimension() {
    this.loadDimension()
  }
})
