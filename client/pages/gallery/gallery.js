// pages/gallery/gallery.js — 图片墙：按状态筛选、双列瀑布流布局，配合快照缓存与分页加载
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const store = require('../../utils/store')
const C = require('../../utils/constants')
const track = require('../../utils/analytics.js').track
const PAGE_SIZE = C.PAGE_SIZE || 20
const SNAP_PREFIX = 'gallery'
const SNAP_TTL = 30 * 1000
const COLUMN_WIDTH = 342
const BODY_HEIGHT = 148
const MIN_IMAGE_HEIGHT = 200
const MAX_IMAGE_HEIGHT = 640
const DEFAULT_RATIO = 1.3
// 统一错误文案：技术类错误换成「暂时连不上」，其余原样提示
function plainError(err) {
  const raw = String(ui.errorText(err) || '')
  if (!raw || /云|环境|集合|部署|字典|身份|基础库|超时|网络|fail|collection|env/i.test(raw)) {
    return '暂时连不上，检查网络后点「重新加载」，或下拉刷新'
  }
  return raw
}
Page({
  data: {
    left: [],
    right: [],
    urls: [],
    total: 0,
    page: 1,
    hasMore: true,
    loading: false,
    loaded: false,
    error: '',
    stateKey: '',
    stateFilters: [{ key: '', label: '全部' }].concat(C.STATES.map(function (item) {
      return { key: item.key, label: item.label }
    })),
    emptyTitle: '还没有图片档案',
    emptyDesc: '记一笔时添加图片，就会出现在这里',
    skeletonHeights: [220, 300]
  },
  // 初始化双列高度、请求序号和快照时间；列表数据放在实例上，避免大数组进 data
  onLoad() {
    this._seq = 0
    this._leftHeight = 0
    this._rightHeight = 0
    this._snapAt = 0
    this._items = []
  },
  // 每次显示：数据脏了先清快照；无数据时优先用快照秒开，过期再后台刷新
  onShow() {
    track('gallery_view')
    const dirty = store.consumeDirty('gallery')
    if (dirty) {
      this.clearSnapshot()
    }
    if (!this.data.loaded) {
      if (this.restoreSnapshot()) {
        if (Date.now() - (this._snapAt || 0) >= SNAP_TTL) this.reload({ background: true })
        return
      }
    }
    if (dirty || !this.data.loaded) this.reload()
  },
  // 下拉刷新：整页重载第一页，结束后收起刷新动画
  onPullDownRefresh() {
    // 结束下拉刷新动画（成功、失败都会调用）
    const done = function () {
      wx.stopPullDownRefresh()
    }
    this.reload().then(done, done)
  },
  // 触底自动加载下一页
  onReachBottom() {
    this.loadMore()
  },
  // 组装列表请求参数：已报废走 retired 视图，其余走在用视图并按状态过滤
  buildParams(page) {
    const stateKey = this.data.stateKey
    const isRetired = stateKey === 'RETIRED'
    return {
      page: page,
      pageSize: PAGE_SIZE,
      view: isRetired ? 'retired' : 'active',
      hasImage: true,
      state: stateKey && !isRetired ? stateKey : undefined,
      sort: 'createdAt',
      order: 'desc',
      needSum: false
    }
  },
  // 快照按当前状态筛选分开存，切换筛选不会串数据
  snapshotKey() {
    const stateKey = this.data.stateKey
    return SNAP_PREFIX + ':' + (stateKey === 'RETIRED' ? 'retired' : (stateKey || 'all'))
  },
  // 清掉当前筛选下的快照并重置快照时间戳
  clearSnapshot() {
    store.snapshotRemove(this.snapshotKey())
    this._snapAt = 0
  },
  // 用快照恢复图片墙；没有可用快照返回 false
  restoreSnapshot() {
    const entry = store.snapshotGet(this.snapshotKey())
    if (!entry || !entry.value) return false
    const snap = entry.value
    this._snapAt = entry.savedAt || 0
    this._items = snap.items || []
    this._leftHeight = 0
    this._rightHeight = 0
    const empty = this.emptyText()
    this.setData({
      left: [],
      right: [],
      urls: [],
      total: snap.total || 0,
      page: 1,
      hasMore: !!snap.hasMore,
      loading: false,
      loaded: true,
      error: '',
      emptyTitle: empty.title,
      emptyDesc: empty.desc
    })
    this.appendItems(this._items)
    return true
  },
  /**
   * 保存当前图片墙快照，用于下次进入时免请求直接渲染。
   * @param {Array} items 已加载的档案列表
   * @param {number} total 总条数
   * @param {boolean} hasMore 是否还有下一页
   */
  saveSnapshot(items, total, hasMore) {
    store.snapshotSet(this.snapshotKey(), {
      items: items,
      total: total,
      hasMore: hasMore
    })
    this._snapAt = Date.now()
  },
  /**
   * 生成空态文案：未筛选时提示去记一笔，按状态筛选时带上状态名。
   * @returns {{title: string, desc: string}} 空态标题与说明
   */
  emptyText() {
    const stateKey = this.data.stateKey
    if (!stateKey) {
      return {
        title: '还没有图片档案',
        desc: '记一笔时添加图片，就会出现在这里'
      }
    }
    const meta = C.stateMeta(stateKey)
    return {
      title: '「' + meta.label + '」下还没有图片',
      desc: '换个状态筛选，或记一笔时添加图片'
    }
  },
  /**
   * 重新加载第一页：清空双列高度重新排布；background=true 时静默刷新，不闪骨架屏。
   * @param {Object} [options] background=true 表示后台刷新
   * @returns {Promise<void>} 加载结束即 resolve
   */
  reload(options) {
    const opts = options || {}
    const background = !!opts.background
    const self = this
    const seq = ++this._seq
    const empty = this.emptyText()
    if (!background) {
      this._leftHeight = 0
      this._rightHeight = 0
      this._items = []
      this.setData({
        loading: true,
        error: '',
        loaded: false,
        left: [],
        right: [],
        urls: [],
        total: 0,
        page: 1,
        hasMore: true,
        emptyTitle: empty.title,
        emptyDesc: empty.desc
      })
    } else {
      this.setData({ loading: true, error: '', emptyTitle: empty.title, emptyDesc: empty.desc })
    }
    return cloudApi.stocking('list', this.buildParams(1)).then(function (res) {
      if (seq !== self._seq) return
      const rows = (res && res.list) || []
      const total = (res && res.total) || 0
      const hasMore = !!(res && res.hasMore)
      self._items = rows
      self._leftHeight = 0
      self._rightHeight = 0
      self.setData({ left: [], right: [], urls: [] })
      self.appendItems(rows)
      self.setData({
        total: total,
        page: 1,
        hasMore: hasMore,
        loaded: true
      })
      self.saveSnapshot(rows, total, hasMore)
    }).catch(function (err) {
      if (seq !== self._seq) return
      self.setData({ error: plainError(err), loaded: true, loading: false })
    }).then(function () {
      if (seq === self._seq) self.setData({ loading: false })
    })
  },
  // 加载下一页并追加到双列末尾；加载中、没有更多或首屏未完成时直接忽略
  loadMore() {
    if (this.data.loading || !this.data.hasMore || !this.data.loaded) return
    const self = this
    const seq = this._seq
    const nextPage = this.data.page + 1
    this.setData({ loading: true })
    cloudApi.stocking('list', this.buildParams(nextPage)).then(function (res) {
      if (seq !== self._seq) return
      const rows = (res && res.list) || []
      self._items = self._items.concat(rows)
      self.appendItems(rows)
      self.setData({
        page: nextPage,
        hasMore: !!(res && res.hasMore),
        total: (res && res.total) || self.data.total
      })
    }).catch(function (err) {
      if (seq !== self._seq) return
      ui.errorToast(err)
    }).then(function () {
      if (seq === self._seq) self.setData({ loading: false })
    })
  },
  // 瀑布流排布：每张图按比例算高后放进较矮的一列，并同步图片预览地址列表
  appendItems(items) {
    const left = this.data.left.slice()
    const right = this.data.right.slice()
    const urls = this.data.urls.slice()
    let leftHeight = this._leftHeight
    let rightHeight = this._rightHeight
    items.forEach(function (item) {
      if (!item) return
      const meta = C.stateMeta(item.state)
      const title = fmt.itemTitle(item)
      const dateText = fmt.formatDate(item.purchaseDate || item.createdAt)
      const images = item.images || []
      images.forEach(function (img, imgIndex) {
        const src = fmt.imageSrc(img)
        if (!src) return
        const width = fmt.toNumber(img && img.width, 0)
        const height = fmt.toNumber(img && img.height, 0)
        const ratio = width > 0 && height > 0 ? height / width : DEFAULT_RATIO
        const imageHeight = Math.max(
          MIN_IMAGE_HEIGHT,
          Math.min(MAX_IMAGE_HEIGHT, Math.round(COLUMN_WIDTH * ratio))
        )
        const card = {
          key: item._id + '_' + imgIndex,
          id: item._id,
          src: src,
          imageHeight: imageHeight,
          title: title,
          stateLabel: meta.label,
          stateColor: meta.color,
          stateBg: meta.bg,
          dateText: dateText,
          broken: false
        }
        if (leftHeight <= rightHeight) {
          left.push(card)
          leftHeight += imageHeight + BODY_HEIGHT
        } else {
          right.push(card)
          rightHeight += imageHeight + BODY_HEIGHT
        }
        urls.push(src)
      })
    })
    this._leftHeight = leftHeight
    this._rightHeight = rightHeight
    this.setData({ left: left, right: right, urls: urls })
  },
  // 图片加载失败时把对应卡片标记 broken，显示占位而不是坏图
  onImageError(e) {
    const dataset = e.currentTarget.dataset
    const col = dataset.col === 'right' ? 'right' : 'left'
    const index = parseInt(dataset.index, 10)
    if (isNaN(index)) return
    const patch = {}
    patch[col + '[' + index + '].broken'] = true
    this.setData(patch)
  },
  // 全屏预览图片，支持左右滑动切换
  preview(e) {
    const src = e.currentTarget.dataset.src
    const urls = this.data.urls
    if (!urls.length) return
    wx.previewImage({ current: src, urls: urls })
  },
  // 跳转档案详情页
  goDetail(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.navigateTo({ url: '/pages/detail/detail?id=' + id })
  },
  // 切换状态筛选并重新加载列表
  onStateTap(e) {
    const key = e.currentTarget.dataset.key
    if (key === this.data.stateKey) return
    this.setData({ stateKey: key })
    this.reload()
  },
  // 空态按钮：切到衣橱页
  goBills() {
    wx.switchTab({ url: '/pages/bills/bills' })
  },
  // 空态按钮：跳转记一笔页面
  goRecord() {
    wx.navigateTo({ url: '/pages/record/record' })
  }
})
