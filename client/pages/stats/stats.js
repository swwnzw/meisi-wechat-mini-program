// pages/stats/stats.js — 统计页：概览/使用/趋势/成本/分类五个 Tab，组合云函数快照数据，并做快照缓存与旧接口降级
const app = getApp()
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const store = require('../../utils/store')
const C = require('../../utils/constants')
const track = require('../../utils/analytics.js').track
const SNAP_KEY = 'stats'
const SNAP_TTL = 60 * 1000
const TREND_MAX_HEIGHT = 168
const BAR_MIN_HEIGHT = 8
const BAR_BASE_HEIGHT = 6
const TABS = [
  { key: 'overview', label: '概览' },
  { key: 'usage', label: '使用' },
  { key: 'trend', label: '趋势' },
  { key: 'cost', label: '成本' },
  { key: 'dim', label: '分类' }
]
// 统一错误文案：环境/网络类错误提示重新加载，其余原样展示
function plainError(err) {
  const raw = String(ui.errorText(err) || '')
  if (!raw || /云|环境|集合|部署|字典|身份|基础库|超时|网络|fail|collection|env/i.test(raw)) {
    return '暂时连不上，检查网络后点「重新加载」，或下拉刷新'
  }
  return raw
}
// 包一层 Promise：成功转 {ok:true,data}，失败转 {ok:false,error}，供多接口并行降级用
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
    usage: {
      total: 0,
      totalWears: 0,
      avgWears: 0,
      avgWearsText: '0',
      neverWorn: 0,
      wornCount: 0,
      topWorn: [],
      damaged: { count: 0, list: [] }
    },
    checkins: {
      streak: 0,
      streakText: '今天还没穿',
      totalDays: 0,
      wornDays30: 0,
      lastWornText: '—',
      cells: [],
      weekLabels: ['一', '二', '三', '四', '五', '六', '日']
    },
    costCurve: [],
    dimensions: C.STATS_DIMENSIONS,
    periods: C.PERIODS,
    dimKey: 'brand',
    periodKey: 'all',
    dimensionList: [],
    radar: [],
    radarSummary: '',
    dimLoading: false,
    dimError: ''
  },
  // 初始化请求序号、并发锁和快照时间戳，并尝试用快照先渲染
  onLoad() {
    this._seq = 0
    this._inflight = null
    this._snapAt = 0
    this.restoreSnapshot()
  },
  // 每次显示：同步底栏、检查数据是否变脏，必要时后台静默刷新统计
  onShow() {
    track('stats_view')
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
  // 把自定义底栏选中项高亮到「统计」并确保可见
  syncTabBar() {
    if (typeof this.getTabBar !== 'function') return
    const tabBar = this.getTabBar()
    if (tabBar) tabBar.setData({ selected: 2, hidden: false })
  },
  // 下拉刷新：丢弃快照后整页重新加载，结束后收起刷新动画
  onPullDownRefresh() {
    // 结束下拉刷新动画（成功、失败都会调用）
    const done = function () {
      wx.stopPullDownRefresh()
    }
    store.snapshotRemove(SNAP_KEY)
    this.loadAll().then(done, done)
  },
  // 恢复上次的统计快照；没有可用快照返回 false，由调用方决定是否重新拉取
  restoreSnapshot() {
    const entry = store.snapshotGet(SNAP_KEY)
    if (!entry || !entry.value) return false
    this._snapAt = entry.savedAt || 0
    this.applySnapshot(entry.value)
    return true
  },
  // 把快照数据合并成一次 setData，减少渲染次数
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
    if (snapshot.costCurve) patch.costCurve = snapshot.costCurve
    if (snapshot.usage) patch.usage = snapshot.usage
    if (snapshot.checkins) patch.checkins = snapshot.checkins
    if (snapshot.dimensionList) patch.dimensionList = snapshot.dimensionList
    if (snapshot.radar) patch.radar = snapshot.radar
    if (snapshot.radarSummary) patch.radarSummary = snapshot.radarSummary
    if (snapshot.dimKey) patch.dimKey = snapshot.dimKey
    if (snapshot.periodKey) patch.periodKey = snapshot.periodKey
    patch.hasData = true
    patch.loading = false
    this.setData(patch)
  },
  // 把当前页面的统计结果写入快照，供下次进入时秒开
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
      costCurve: this.data.costCurve,
      usage: this.data.usage,
      checkins: this.data.checkins,
      dimensionList: this.data.dimensionList,
      radar: this.data.radar,
      radarSummary: this.data.radarSummary,
      dimKey: this.data.dimKey,
      periodKey: this.data.periodKey
    })
  },
  /**
   * 把 snapshot 接口（或预取缓存）返回的数据一次性写入页面：概览/状态/趋势/成本/使用/分类 + 保存快照。
   * @param {object} payload snapshot 接口返回体；payload.legacy 为降级结构
   */
  applySnapshotPayload(payload) {
    const data = payload || {}
    if (data.legacy) {
      this.applyLegacyParts(data.parts)
      return
    }
    const patch = {}
    Object.assign(patch, this.buildOverview(data.overview || {}))
    Object.assign(patch, this.buildStates(data.states || {}))
    Object.assign(patch, this.buildTrend(data.trend || {}))
    Object.assign(patch, this.buildCost(data.cost || {}))
    Object.assign(patch, this.buildAmortization(data.cost || {}))
    Object.assign(patch, this.buildUsage(data.usage || {}))
    Object.assign(patch, this.buildCheckins(data.checkins || {}))
    Object.assign(patch, this.buildDimension(data.dimension || {}))
    if (data.radar) Object.assign(patch, this.buildRadarMap(data.radar))
    patch.hasData = true
    patch.loading = false
    patch.refreshing = false
    patch.dimLoading = false
    patch.dimError = ''
    patch.partialError = ''
    this.setData(patch)
    this.saveSnapshot()
    this._snapAt = Date.now()
  },
  /**
   * 首次进入时尝试用启动预取的统计快照秒开，命中后立即触发一次后台静默刷新。
   * 只在默认维度（品牌/全部周期）下生效，避免维度不一致时闪错数据。
   * @param {string} dimKey 当前分类维度
   * @param {string} periodKey 当前统计周期
   * @returns {boolean} 是否已用预取数据渲染
   */
  applyPrefetch(dimKey, periodKey) {
    if (this._prefetchDone || dimKey !== 'brand' || periodKey !== 'all') return false
    const payload = store.cacheGet('prefetch:stats', 90 * 1000)
    if (!payload || !payload.overview) return false
    this._prefetchDone = true
    store.cacheRemove('prefetch:stats')
    this.applySnapshotPayload(payload)
    const self = this
    setTimeout(function () {
      if (!self._inflight) self.loadAll({ background: true })
    }, 40)
    return true
  },
  /**
   * 一次性拉取统计快照（overview/states/trend/cost/dimension）；旧接口不支持时自动降级为并行分批请求。
   * @param {Object} [options] background=true 表示后台静默刷新，不切 loading 态
   * @returns {Promise<void>} 请求完成即 resolve
   */
  loadAll(options) {
    const opts = options || {}
    const background = !!opts.background
    if (this._inflight) return this._inflight
    const self = this
    const seq = ++this._seq
    const dimKey = this.data.dimKey
    const periodKey = this.data.periodKey
    // 命中启动预取：先秒开，再后台刷新最新数据
    if (!background && this.applyPrefetch(dimKey, periodKey)) return Promise.resolve()
    if (!background) {
      this.setData(this.data.hasData
        ? { refreshing: true, error: '', partialError: '' }
        : { loading: true, error: '', partialError: '' })
    } else {
      this.setData({ error: '', partialError: '' })
    }
    this._inflight = new Promise(function (resolve) {
      // 与登录请求并行：只有明确退出登录时才跳过请求
      if (app.globalData.loggedOut) {
        const err = new Error('尚未登录')
        err.type = 'NEED_LOGIN'
        throw err
      }
      resolve(cloudApi.stats('snapshot', { dim: dimKey, period: periodKey, months: 12, limit: 10 }))
    }).catch(function (err) {
      if (err && err.code === 400) return self.loadAllLegacy(dimKey, periodKey)
      throw err
    }).then(function (res) {
      self._inflight = null
      if (seq !== self._seq) return
      self.applySnapshotPayload(res || {})
      // 旧快照/旧云函数没带偏好画像时补一次请求（不阻塞主流程）
      if (!self.data.radar.length) self.loadRadar()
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
  /**
   * 降级加载：旧版云函数没有 snapshot 接口时，把五个统计接口并行请求再合并。
   * @param {string} dimKey 分类维度
   * @param {string} periodKey 统计周期
   * @returns {Promise<Object>} { legacy: true, parts }，全部失败时抛错
   */
  loadAllLegacy(dimKey, periodKey) {
    const self = this
    return Promise.all([
      guard(cloudApi.stats('overview')),
      guard(cloudApi.stats('states')),
      guard(cloudApi.stats('trend', { months: 12 })),
      guard(cloudApi.stats('cost')),
      guard(cloudApi.stats('usage')),
      guard(cloudApi.stats('dimension', { dim: dimKey, period: periodKey, limit: 10 })),
      guard(cloudApi.stats('checkins'))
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
  // 把降级加载的分段结果分别转成页面数据，失败的分块只提示部分数据缺失
  applyLegacyParts(parts) {
    const self = this
    const patch = {}
    if (parts[0].ok) Object.assign(patch, self.buildOverview(parts[0].data))
    if (parts[1].ok) Object.assign(patch, self.buildStates(parts[1].data))
    if (parts[2].ok) Object.assign(patch, self.buildTrend(parts[2].data))
    if (parts[3].ok) Object.assign(patch, self.buildCost(parts[3].data))
    if (parts[3].ok) Object.assign(patch, self.buildAmortization(parts[3].data))
    if (parts[4].ok) Object.assign(patch, self.buildUsage(parts[4].data))
    if (parts[5].ok) Object.assign(patch, self.buildDimension(parts[5].data))
    if (parts[6] && parts[6].ok) Object.assign(patch, self.buildCheckins(parts[6].data))
    patch.hasData = true
    patch.loading = false
    patch.refreshing = false
    patch.dimLoading = false
    patch.dimError = parts[5].ok ? '' : '分类数据没加载出来'
    const failed = parts.filter(function (row) {
      return !row.ok
    })
    patch.partialError = failed.length ? '部分数据没加载出来，点右侧「重试」' : ''
    this.setData(patch)
    this.saveSnapshot()
    this._snapAt = Date.now()
  },
  // 把云函数概览数据转成页面用的数量/金额文案与补充说明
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
  // 按内置状态顺序补齐各状态数量并算出占比，供状态条渲染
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
  // 生成近 12 个月趋势柱：按最大金额换算柱高，并处理全零月份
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
  // 整理成本数据：总花费、总穿着次数、单次成本以及最贵/最便宜榜
  buildCost(cost) {
    const data = cost || {}
    // 把单条档案的成本数据转成列表可渲染结构，没穿过显示「未穿」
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
  // 生成成本摊销曲线：把「累计花费」摊到不同穿着次数上，看单次成本能降到多少
  buildAmortization(cost) {
    const data = cost || {}
    const totalAmount = typeof data.totalAmountAll === 'number' ? data.totalAmountAll : (data.totalAmount || 0)
    const wears = fmt.toNumber(data.totalWears, 0)
    const base = Math.max(wears, 1)
    const targets = [base]
    const factors = [1.5, 2, 3]
    factors.forEach(function (k) {
      const value = Math.round(base * k)
      if (value > base && targets.indexOf(value) < 0) targets.push(value)
    })
    const rows = targets.map(function (target, index) {
      const perWear = totalAmount > 0 ? totalAmount / target : 0
      return {
        key: 'amort-' + index,
        label: index === 0 ? '现在 · ' + wears + ' 次' : '穿到 ' + target + ' 次',
        cost: perWear,
        costText: fmt.formatMoney(perWear),
        current: index === 0
      }
    })
    let max = 0
    rows.forEach(function (row) {
      if (row.cost > max) max = row.cost
    })
    rows.forEach(function (row) {
      row.h = max > 0 ? Math.max(12, Math.round((row.cost / max) * 100)) : 12
    })
    return { costCurve: rows }
  },
  // 整理使用情况：累计/平均穿着、从未穿过、穿得最多 TOP5 与待报废清单
  buildUsage(usage) {    const data = usage || {}
    // 把单条档案的穿着/损耗数据转成列表可渲染结构
    function mapItem(item) {
      return {
        id: (item && item._id) || '',
        title: (item && item.title) || fmt.itemTitle(item),
        wearCount: fmt.toNumber(item && item.wearCount, 0),
        damageCount: fmt.toNumber(item && item.damageCount, 0),
        lastWornText: item && item.lastWorn ? fmt.formatDate(item.lastWorn) : '—'
      }
    }
    const damaged = data.damaged || {}
    return {
      usage: {
        total: fmt.toNumber(data.total, 0),
        totalWears: fmt.toNumber(data.totalWears, 0),
        avgWears: fmt.toNumber(data.avgWears, 0),
        avgWearsText: String(fmt.round(data.avgWears || 0, 1)),
        neverWorn: fmt.toNumber(data.neverWorn, 0),
        wornCount: fmt.toNumber(data.wornCount, 0),
        topWorn: (data.topWorn || []).map(mapItem),
        damaged: {
          count: fmt.toNumber(damaged.count, 0),
          list: (damaged.list || []).slice(0, 20).map(mapItem)
        }
      }
    }
  },
  // 整理签到数据：连续天数、累计天数与近 30 天日历（首日按周一对齐）
  buildCheckins(checkins) {
    const data = checkins || {}
    const calendar = (data.calendar || []).slice(-30)
    const cells = []
    const firstDate = calendar[0] && calendar[0].date ? new Date(calendar[0].date + 'T00:00:00') : null
    const pad = firstDate && !isNaN(firstDate.getTime()) ? (firstDate.getDay() + 6) % 7 : 0
    let wornDays30 = 0
    for (let i = 0; i < pad; i += 1) cells.push({ key: 'pad-' + i, empty: true })
    calendar.forEach(function (row) {
      if (row && row.worn) wornDays30 += 1
      cells.push({
        key: (row && row.date) || ('cell-' + cells.length),
        day: row && row.date ? String(row.date).slice(8) : '',
        worn: !!(row && row.worn)
      })
    })
    const streak = fmt.toNumber(data.streak, 0)
    return {
      checkins: {
        streak: streak,
        streakText: streak > 0 ? '连续 ' + streak + ' 天' : '今天还没穿',
        totalDays: fmt.toNumber(data.totalDays, 0),
        wornDays30: wornDays30,
        lastWornText: data.lastWornDate ? fmt.formatDate(data.lastWornDate) : '—',
        cells: cells,
        weekLabels: ['一', '二', '三', '四', '五', '六', '日']
      }
    }
  },
  // 把分类统计结果转成带占比的列表，占比以最高项为 100%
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
  // 单独刷新分类维度数据；返回前校验维度/周期没被切走，防止旧响应覆盖新选择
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
  // 切换顶部 Tab（概览/使用/趋势/成本/分类）
  onTabTap(e) {
    const key = e.currentTarget.dataset.key
    if (!key || key === this.data.tab) return
    this.setData({ tab: key })
  },
  // 切换分类维度（品牌/颜色/款式等）并重新加载对应排行
  onDimTap(e) {
    const key = e.currentTarget.dataset.key
    if (!key || key === this.data.dimKey) return
    this.setData({ dimKey: key, dimensionList: [] })
    this.loadDimension()
  },
  // 切换统计周期（全部/本月/今年/近90天）并重新加载分类排行
  onPeriodTap(e) {
    const key = e.currentTarget.dataset.key
    if (!key || key === this.data.periodKey) return
    this.setData({ periodKey: key })
    this.loadDimension()
  },
  // 点趋势柱后用 toast 展示该月的件数与金额
  onBarTap(e) {
    const index = parseInt(e.currentTarget.dataset.index, 10)
    const row = this.data.trend[index]
    if (!row) return
    ui.toast(row.label + '：' + row.count + ' 件 · ' + row.amountText)
  },
  // 跳转到对应档案详情页
  goDetail(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.navigateTo({ url: '/pages/detail/detail?id=' + id })
  },
  // 跳转到记一笔页面
  goRecord() {
    wx.navigateTo({ url: '/pages/record/record' })
  },
  /**
   * 把云函数 radar 结果映射为页面渲染用的行：百分比文案 + 进度条宽度 + 一句话摘要。
   * @param {object} res 云函数返回 { total, list:[{key,label,value,count,share}] }
   * @returns {object} { radar, radarSummary }
   */
  buildRadarMap(res) {
    const list = (res && res.list) || []
    const rows = list.map(function (row) {
      const share = fmt.toNumber(row && row.share, 0)
      const value = (row && row.value) || '未填写'
      return {
        key: (row && row.key) || '',
        label: (row && row.label) || '',
        value: value,
        count: fmt.toNumber(row && row.count, 0),
        pct: Math.max(2, Math.round(share)),
        shareText: share + '%'
      }
    })
    let summary = ''
    if (rows.length) {
      const top = rows[0]
      summary = '你最常选的是' + top.label + '「' + top.value + '」，' +
        top.count + ' 件在册（' + top.shareText + '）'
      if (rows.length > 1) summary += '；其次是' + rows[1].label + '「' + rows[1].value + '」'
    }
    return { radar: rows, radarSummary: summary }
  },
  // 单独拉取偏好画像（旧快照里没有时调用；失败静默，不影响其它统计）
  loadRadar() {
    const self = this
    return cloudApi.stats('radar').then(function (res) {
      self.setData(self.buildRadarMap(res))
      self.saveSnapshot()
    }).catch(function () {})
  },
  // 整页重新加载（错误态里的「重新加载」按钮）
  retry() {
    this.loadAll()
  },
  // 只重新加载分类排行（分类区块错误时的「重试」按钮）
  retryDimension() {
    this.loadDimension()
  }
})
