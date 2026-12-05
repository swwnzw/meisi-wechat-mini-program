// 档案详情页：展示单条档案的完整信息、状态动作和图片，并分页展示穿着/清洗事件与损耗记录，支持改状态、复制信息和同批次跳转
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const C = require('../../utils/constants')
const store = require('../../utils/store')
const track = require('../../utils/analytics.js').track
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
  // 页面加载：校验路由参数里的档案 id，缺 id 直接报错，否则拉取详情
  onLoad(options) {
    track('detail_view')
    const id = options && options.id ? options.id : ''
    if (!id) {
      this.setData({ loading: false, error: '没找到要打开的档案，请返回衣橱重新点一次' })
      return
    }
    this.setData({ id: id })
    store.consumeDirty('detail')
    this.loadDetail()
  },
  // 页面显示：详情数据被标脏（如刚编辑过）就重新拉一次
  onShow() {
    if (!this.data.id) return
    if (store.consumeDirty('detail')) this.loadDetail()
  },
  // 下拉刷新：重新拉详情与记录，结束无论成败都收起下拉动画
  onPullDownRefresh() {
    if (!this.data.id) {
      wx.stopPullDownRefresh()
      return
    }
    return this.loadDetail().then(function () { wx.stopPullDownRefresh() })
      .catch(function () { wx.stopPullDownRefresh() })
  },
  /**
   * 拉档案详情：优先用合并接口 detail（一次拿到档案 + 首页事件 + 首页损耗记录），
   * 旧版云函数返回 400（没有 detail 动作）时自动退回 get + 两组记录接口。
   * @returns {Promise<void>} 详情与记录加载结束后 resolve
   */
  loadDetail() {
    const self = this
    this.setData({ loading: true, error: '' })
    return cloudApi.stocking('detail', { id: this.data.id, pageSize: RECORD_PAGE_SIZE }).then(function (res) {
      if (!res || !res.item) throw new Error('档案不存在或已被删除')
      self.applyItem(res.item)
      const ev = res.events || {}
      const dm = res.damages || {}
      self.setData({
        events: self.buildEvents(ev.list || []),
        eventTotal: ev.total || 0,
        eventPage: 1,
        eventHasMore: !!ev.hasMore,
        damages: self.buildDamages(dm.list || []),
        damageTotal: dm.total || 0,
        damagePage: 1,
        damageHasMore: !!dm.hasMore,
        recordError: ''
      })
    }).catch(function (err) {
      if (err && err.code === 400) return self.loadDetailLegacy()
      self.setData({ error: ui.plainError(err) })
    }).then(function () { self.setData({ loading: false }) })
  },
  // 把档案本体写入页面（详情、视图文案、图片、可执行动作、生命周期提示）
  applyItem(item) {
    this.setData({
      item: item, view: this.buildView(item), images: fmt.imageList(item),
      actions: this.buildActions(item), lifecycleHint: this.buildLifecycleHint(item)
    })
    this.filterCheckedImages(item)
  },
  /**
   * 过滤内容安全未通过的图片：异步检测命中违规后云函数会删除文件并把状态记为 risky，
   * 这里把 risky 的图片从展示列表里摘掉（pending/review 仍展示，避免刚上传的图突然消失）。
   * 检测集合不存在或接口失败时保持原样，不影响详情页正常打开。
   * @param {object} item 档案对象（含 images）
   */
  filterCheckedImages(item) {
    const self = this
    const fileIDs = ((item && item.images) || []).map(function (img) { return img && img.fileID })
      .filter(function (id) { return typeof id === 'string' && id.indexOf('cloud://') === 0 })
    if (!fileIDs.length) return
    cloudApi.mediaCheckStatus(fileIDs).then(function (res) {
      if (self.data.item !== item) return
      const status = (res && res.status) || {}
      const kept = (item.images || []).filter(function (img) { return !(img && status[img.fileID] === 'risky') })
      if (kept.length === (item.images || []).length) return
      self.setData({ images: fmt.imageList({ images: kept }) })
    }).catch(function () {})
  },
  // 兼容旧版云函数：先 get 档案，再并发拉两组记录
  loadDetailLegacy() {
    const self = this
    return cloudApi.stocking('get', { id: this.data.id }).then(function (res) {
      const item = res && res.item
      if (!item) throw new Error('档案不存在或已被删除')
      self.applyItem(item)
      return self.loadRecords()
    }).catch(function (err) {
      self.setData({ error: ui.plainError(err) })
    })
  },
  /**
   * 并发拉取第一页事件记录与损耗记录，任一失败都不影响另一个
   * @returns {Promise<void>} 两条记录流都处理完后 resolve
   */
  loadRecords() {
    const self = this
    // 拉取一类记录（全部事件 / 损耗事件），失败时返回 null 由调用方降级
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
  // 记录加载失败后重试
  retryRecords() { this.loadRecords() },
  // 按档案状态算出可执行的状态动作按钮；已在回收站的档案不给操作
  buildActions(item) {
    if (item.deleted) return []
    return C.actionsOf(item.state).map(function (action) {
      return { key: action.key, label: action.label, theme: action.theme }
    })
  },
  // 生成生命周期提示文案：说明当前状态可做什么、或为什么不能再记录
  buildLifecycleHint(item) {
    if (item.deleted) return '档案在回收站，恢复后才能继续记录'
    const actions = C.actionsOf(item.state)
    if (!actions.length) return '已结束使用（' + C.stateMeta(item.state).label + '），不能再记录穿着或清洗了'
    return '当前「' + C.stateMeta(item.state).label + '」，可用操作：' +
      actions.map(function (action) { return action.label }).join(' / ')
  },
  // 把档案组装成详情页展示模型：字段行、状态样式、统计数、标签与备注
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
  /**
   * 把事件记录转成时间线展示项（含状态流转、损耗明细与备注）
   * @param {Array} list 事件记录原始列表
   * @returns {Array} 时间线展示项
   */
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
  /**
   * 把损耗记录转成展示项（类型/程度/部位 + 备注与时间）
   * @param {Array} list 损耗记录原始列表
   * @returns {Array} 损耗展示项
   */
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
  // 切换「全部记录 / 损耗记录」标签页
  switchRecordTab(e) {
    const tab = e.currentTarget.dataset.tab === 'damage' ? 'damage' : 'all'
    if (tab === this.data.recordTab) return
    this.setData({ recordTab: tab })
  },
  // 全屏预览档案图片，从点的那张开始
  previewImage(e) {
    const urls = this.data.images
    if (!urls.length) return
    wx.previewImage({ current: e.currentTarget.dataset.src || urls[0], urls: urls })
  },
  /**
   * 通用状态操作：确认后调用接口，成功则标脏、提示，再按需返回或刷新详情
   * @param {string} key 接口动作名，如 wear/wash/retire
   * @param {string} content 确认框文案
   * @param {string} toastText 成功后的提示文案
   * @param {object} [options] 附加选项
   * @param {boolean} [options.hideMore] 是否同时收起「更多」菜单
   * @param {object} [options.confirm] 透传给确认框的按钮配置
   * @param {boolean} [options.back] 成功后返回上一页（默认留在详情页刷新）
   * @returns {Promise<void>} 操作流程结束后 resolve
   */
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
  // 点状态动作按钮：损耗走登记弹窗，其余走通用状态操作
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
  // 打开登记损耗弹窗
  openDamage() {
    this.setData({ showDamage: true })
  },
  // 关闭登记损耗弹窗，连同类型/程度/部位选择浮层一起收起
  closeDamage() {
    this._damageSheetKey = ''
    this.setData({ showDamage: false, damageSheetVisible: false })
  },
  // 空函数，用来拦截弹窗内部的点击事件冒泡
  noop() {},
  // 打开损耗类型/程度/部位的选择浮层，并把当前选中项回填成浮层位置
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
  // 关闭选择浮层并清掉当前正在编辑的字段标记
  closeDamageSheet() {
    this._damageSheetKey = ''
    this.setData({ damageSheetVisible: false })
  },
  // 选择浮层选中一项后，写回损耗表单对应字段并收起浮层
  onDamageSelect(e) {
    const formField = DAMAGE_FIELD_MAP[this._damageSheetKey]
    if (!formField) return
    const index = parseInt(e.detail && e.detail.index, 10)
    const form = Object.assign({}, this.data.damageForm)
    form[formField] = isNaN(index) || index < 0 ? 0 : index
    this._damageSheetKey = ''
    this.setData({ damageForm: form, damageSheetVisible: false })
  },
  // 损耗备注输入写回表单
  onDamageRemarkInput(e) {
    const form = Object.assign({}, this.data.damageForm)
    form.remark = e.detail.value
    this.setData({ damageForm: form })
  },
  // 提交损耗登记：忙碌时防重复提交，成功后关闭弹窗并刷新详情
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
  // 打开右上角「更多」菜单
  openMore() {
    this.setData({ showMore: true })
  },
  // 关闭「更多」菜单
  closeMore() {
    this.setData({ showMore: false })
  },
  // 打开编辑页：回收站里的档案和缺数据的档案不允许编辑
  goEdit() {
    if (!this.data.id || !this.data.item || this.data.item.deleted) return
    this.setData({ showMore: false })
    wx.navigateTo({ url: '/pages/record/record?id=' + this.data.id })
  },
  // 生成分享卡（海报）页
  goPoster() {
    if (!this.data.id || !this.data.item) return
    this.setData({ showMore: false })
    wx.navigateTo({ url: '/pages/poster/poster?id=' + this.data.id })
  },
  // 把档案信息拼成文本复制到剪贴板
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
  /**
   * 拼出复制用的多行档案文本（状态、字段、价格、统计、标签备注、建档时间）
   * @param {object} item 档案原始数据
   * @param {object} view buildView 产出的展示模型
   * @returns {string} 可直接粘贴的多行文本
   */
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
  // 跳到档案列表并只看同一次购买的档案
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
  // 更多菜单里：确认后把档案移入回收站
  removeFromMore() {
    this.runAction('remove', '删除后会放进回收站，之后还能恢复。', '已移入回收站', {
      hideMore: true,
      confirm: { confirmText: '删除' }
    })
  },
  // 更多菜单里：确认后从回收站恢复档案
  restoreFromMore() {
    this.runAction('restore', '确认将档案从回收站恢复？', '已恢复档案', {
      hideMore: true,
      confirm: { confirmText: '恢复' }
    })
  },
  // 详情页主体按钮：确认后从回收站恢复档案
  restoreItem() { this.runAction('restore', '确认将档案从回收站恢复？', '已恢复档案', { confirm: { confirmText: '恢复' } }) },
  // 二次确认后彻底删除档案，成功后返回上一页
  forceDelete() {
    this.runAction('force', '彻底删除后不能恢复，这件的穿着和清洗记录也会一起删掉。', '已彻底删除', {
      confirm: { confirmText: '彻底删除', confirmColor: '#B3453B' },
      back: true
    })
  },
  /**
   * 通用「加载更多」：按字段名拼请求与 setData，事件记录和损耗记录共用
   * @param {string} action 接口动作名（events / damages）
   * @param {string} listKey 列表在 data 里的字段名
   * @param {string} pageKey 页码在 data 里的字段名
   * @param {string} hasMoreKey 是否还有更多在 data 里的字段名
   * @param {string} loadingKey 加载中标记在 data 里的字段名
   * @param {function(Array): Array} builder 把原始列表转成展示列表的函数
   */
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
  // 加载更多事件记录
  loadMoreEvents() { this.loadMore('events', 'events', 'eventPage', 'eventHasMore', 'loadingMoreEvents', this.buildEvents) },
  // 加载更多损耗记录
  loadMoreDamages() { this.loadMore('damages', 'damages', 'damagePage', 'damageHasMore', 'loadingMoreDamages', this.buildDamages) },
  // 返回上一页
  goBack() { wx.navigateBack() }
})
