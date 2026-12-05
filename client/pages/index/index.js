// 首页：展示问候语、档案总量六宫格、待办分组和最近档案，并借助本地快照减少重复请求
const app = getApp()
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const C = require('../../utils/constants')
const store = require('../../utils/store')
const wardrobe = require('../../utils/wardrobe')
const track = require('../../utils/analytics.js').track
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const SNAP_KEY = 'index'
const SNAP_TTL = 30 * 1000
/**
 * 把底层报错转成一句能直接给用户看的提示：云端/网络等无法理解的错误统一引导重试，其余原样返回
 * @param {*} err 接口或运行时抛出的原始错误
 * @returns {string} 展示给用户的错误文案
 */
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
  // 页面加载：初始化快照时间与加载标记，先刷新问候语，再尝试用快照先把首页画出来
  onLoad() {
    this._snapAt = 0
    this._loading = null
    this.refreshHeader()
    this.restoreSnapshot()
  },
  // 页面每次显示：同步 tabBar 与问候语；有脏数据就丢掉快照重新拉，快照未过期则直接用缓存
  onShow() {
    track('home_view')
    this.syncTabBar()
    this.refreshHeader()
    const dirty = store.consumeDirty('index')
    if (dirty) {
      store.snapshotRemove(SNAP_KEY)
      this._snapAt = 0
    }
    const restored = this.restoreSnapshot()
    this.maybeWelcome()
    if (restored && !dirty && Date.now() - (this._snapAt || 0) < SNAP_TTL) return
    this.loadAll({ background: restored })
  },
  /**
   * 首次进入时说明账号与数据归属：小程序按当前微信自动建号，数据只存在本人云环境里。
   * 只弹一次，storage 里记下标记；不阻塞加载，也不做任何授权操作。
   * @returns {void}
   */
  maybeWelcome() {
    const KEY = 'ms:welcome'
    try {
      if (wx.getStorageSync(KEY)) return
      wx.setStorageSync(KEY, '1')
    } catch (e) {
      return
    }
    wx.showModal({
      title: '欢迎使用丝物手记',
      content: '小程序按当前登录的微信自动建号，档案只属于这个微信号，不会出现在别的账号里。\n\n所有记录保存在你自己的云环境，可随时在「设置 → 数据管理」导出备份。',
      confirmText: '开始使用',
      showCancel: false
    })
  },
  // 下拉刷新：清掉快照后强制重新拉首页，请求结束无论成败都收起下拉动画
  onPullDownRefresh() {
    this.removeSnapshot()
    this.loadAll({ force: true }).then(function () {
      wx.stopPullDownRefresh()
    }).catch(function () {
      wx.stopPullDownRefresh()
    })
  },
  /**
   * 生成右上角分享卡片的内容
   * @returns {{title: string, path: string}} 分享标题与落地页路径
   */
  onShareAppMessage() {
    return {
      title: '丝物手记 · 记录我的丝袜',
      path: '/pages/index/index'
    }
  },
  // 按当前时间算出问候语、时段和日期文案并写进页面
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
  // 让自定义 tabBar 选中「首页」并保证它是显示状态
  syncTabBar() {
    if (typeof this.getTabBar !== 'function') return
    const tabBar = this.getTabBar()
    if (tabBar) tabBar.setData({ selected: 0, hidden: false })
  },
  // 删除首页快照并清零快照时间戳，使下次进入必然重新请求
  removeSnapshot() {
    store.snapshotRemove(SNAP_KEY)
    this._snapAt = 0
  },
  /**
   * 用本地缓存的首页快照回填页面
   * @returns {boolean} 是否命中快照；未命中时页面保持原样
   */
  restoreSnapshot() {
    const entry = store.snapshotGet(SNAP_KEY)
    if (!entry || !entry.value) return false
    this._snapAt = entry.savedAt || 0
    this.applySnapshot(entry.value)
    return true
  },
  /**
   * 拉取首页聚合数据：登录后请求 home 统计，整理成快照并渲染；接口不存在时退回逐项拉取
   * 请求进行中重复调用会复用同一次请求，结束后关闭骨架屏
   * @param {object} [options] 加载选项
   * @param {boolean} [options.force] 是否强制刷新（目前仅作标记）
   * @param {boolean} [options.background] 后台刷新：不显示骨架屏
   * @returns {Promise<void>} 本次加载结束时 resolve
   */
  loadAll(options) {
    const opts = options || {}
    const force = !!opts.force
    const background = !!opts.background
    if (this._loading) return this._loading
    const self = this
    if (!background) {
      this.setData({ loading: !this.data.hasData, skeleton: !this.data.hasData, loginError: '' })
    }
    this._loading = new Promise(function (resolve) {
      // 未登录/主动退出时直接失败，避免无意义的云调用；否则不等登录结果，让首页请求与登录请求并行
      if (app.globalData.loggedOut) {
        const err = new Error('尚未登录')
        err.type = 'NEED_LOGIN'
        throw err
      }
      resolve(cloudApi.stats('home'))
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
      // 未登录不是网络故障：直接去登录页，别让首页显示「暂时连不上」
      if (err && err.type === 'NEED_LOGIN') {
        wx.reLaunch({ url: '/pages/login/login' })
        return
      }
      if (!self.data.hasData) self.setData({ loginError: plainError(err) })
    }).then(function () {
      self._loading = null
      const patch = { loading: false }
      if (!self.data.hasData) patch.skeleton = false
      self.setData(patch)
    })
    return this._loading
  },
  /**
   * 兼容兜底：home 聚合接口不存在（400）时，并发拉总览/待办/状态和最近 3 条档案
   * @returns {Promise<object>} 结构对齐 home 聚合接口的对象
   */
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
  // 把快照数据整体写进页面：标记已有内容，并关闭骨架屏与错误态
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
  /**
   * 把接口原始返回整理成可缓存的首页快照：概览数字、六宫格、待办分组和最近档案
   * @param {object} payload 各接口原始返回的拼装体
   * @returns {object} 可直接 setData 并写入缓存的对象
   */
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
  /**
   * 把最近档案列表转成首页时间线的展示项（标题、状态标签、金额、相对时间和首图）
   * @param {Array} list 档案原始列表
   * @returns {Array} 时间线展示项
   */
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
  /**
   * 按「待洗 / 损耗待处理 / 闲置 90 天以上」三类构造待办分组，每组最多带 3 条明细
   * @param {object} todos 待办接口原始数据（含 wash/damage/idle 三组）
   * @returns {Array} 只保留有数据的待办分组
   */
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
  /**
   * 为某类待办里的单条档案生成副标题文案（最后穿着时间 / 损耗次数 / 闲置天数）
   * @param {string} key 待办类型：wash/damage/idle
   * @param {object} item 档案原始数据
   * @returns {object} 待办条目展示项
   */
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
  // 单独查一次回收站总数，补上首页「回收站」格子，并同步改写快照
  loadTrashCount() {
    if (this._trashLoading) return
    const self = this
    this._trashLoading = true
    cloudApi.stocking('list', { view: 'trash', page: 1, pageSize: 1, needSum: false }).then(function (res) {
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
  /**
   * 只改六宫格里指定格子的数字并刷新页面
   * @param {string} key 格子标识，如 trash/wash
   * @param {number} count 新的数量
   */
  patchCellCount(key, count) {
    const cells = this.data.overviewCells.map(function (cell) {
      if (cell.key !== key) return cell
      return Object.assign({}, cell, { count: count })
    })
    this.setData({ overviewCells: cells })
  },
  // 错误态「重试」：丢掉快照后重新拉首页
  onRetry() {
    this.removeSnapshot()
    this.loadAll({ force: true })
  },
  // 点六宫格：把格子对应的筛选意图存进 store，再切到档案列表 tab
  onOverviewTap(e) {
    const key = e.currentTarget.dataset.key
    const intent = CELL_INTENTS[key]
    if (!intent) return
    store.setIntent({ view: intent.view, state: intent.state })
    wx.switchTab({ url: '/pages/bills/bills' })
  },
  // 点待办分组「查看全部」：带上该组的筛选意图跳到档案列表
  onTodoMore(e) {
    const index = parseInt(e.currentTarget.dataset.index, 10) || 0
    const group = this.data.todoGroups[index]
    if (!group || !group.intent) return
    store.setIntent({ view: group.intent.view, state: group.intent.state })
    wx.switchTab({ url: '/pages/bills/bills' })
  },
  // 点待办条目上的操作：待洗的直接记一次清洗完成，其余跳到档案详情
  onTodoAction(e) {
    const dataset = e.currentTarget.dataset
    if (dataset.action === 'wash') {
      this.doWash(dataset.id)
      return
    }
    wx.navigateTo({ url: '/pages/detail/detail?id=' + dataset.id })
  },
  // 二次确认后把档案标记为清洗完成，成功后刷新首页数据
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
  // 跳转到「记一笔」新增档案页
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
  // 关闭「穿一条」选择器并清掉候选缓存
  closeWear() {
    this.setData({ wearVisible: false, wearValue: -1 })
    this._wearChoices = null
  },
  // 「穿一条」选中某件：记录一次穿着、让衣橱缓存失效并刷新首页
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
  // 首页「全部档案」入口：清空筛选意图后切到档案列表 tab
  goAllBills() {
    store.setIntent({ view: 'active', state: '' })
    wx.switchTab({ url: '/pages/bills/bills' })
  },
  // 打开该档案的详情页
  goDetail(e) {
    wx.navigateTo({ url: '/pages/detail/detail?id=' + e.currentTarget.dataset.id })
  },
  // 打开图片墙页面
  goGallery() {
    wx.navigateTo({ url: '/pages/gallery/gallery' })
  }
})
