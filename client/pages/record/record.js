// 新增/编辑档案页：加载品牌等字典选项、维护表单与图片上传队列，校验通过后创建或更新档案
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const C = require('../../utils/constants')
const store = require('../../utils/store')
const logger = require('../../utils/logger')
const quickparse = require('../../utils/quickparse')
const track = require('../../utils/analytics.js').track
const PLACEHOLDER = '未选择'
const DICT_CACHE_KEY = 'dict'
const DICT_CACHE_TTL = 5 * 60 * 1000
const MAX_IMAGES = 9, MAX_CONCURRENCY = 3, MAX_PRICE = 99999, MAX_NOTE = 500, MAX_TAGS = 12
const BASIC_KEYS = ['brand', 'color', 'style', 'material']
const FALLBACK_DICT = { size: C.SIZES, season: C.SEASONS, scenario: C.SCENARIOS }
/**
 * 在选项数组里按文案查找下标
 * @param {Array} options 选项列表（每项含 label）
 * @param {string} label 要匹配的文案
 * @returns {number} 下标，没找到返回 -1
 */
function findOptionIndex(options, label) {
  for (let i = 0; i < options.length; i++) {
    if (options[i].label === label) return i
  }
  return -1
}
/**
 * 统计字典各分类的选项总数，用来判断云端字典是否为空（需要播种）
 * @param {object} map 分类到选项数组的字典映射
 * @returns {number} 选项总数
 */
function countDict(map) {
  return C.DICT_CATEGORIES.reduce(function (sum, cat) {
    const list = map && map[cat.key]
    return sum + (Array.isArray(list) ? list.length : 0)
  }, 0)
}
/**
 * 把页面表单整理成创建/更新档案的提交数据（金额取两位小数、图片转成对象）
 * @param {object} form 页面表单
 * @returns {object} 接口提交数据
 */
function buildPayload(form) {
  const images = (form.images || []).map(function (img) {
    if (typeof img === 'string') return { fileID: img, width: 0, height: 0 }
    return { fileID: img.fileID, width: img.width || 0, height: img.height || 0 }
  }).filter(function (img) {
    return !!img.fileID
  })
  return {
    brand: (form.brand || '').trim(), color: form.color || '', style: form.style || '',
    material: form.material || '', channel: form.channel || '',
    price: Math.round(fmt.toNumber(form.price, 0) * 100) / 100,
    quantity: parseInt(form.quantity, 10) || 1, purchaseDate: form.purchaseDate || '',
    size: form.size || '', season: form.season || '',
    denier: form.denier ? parseInt(form.denier, 10) : 0,
    scenario: form.scenario || '', tags: fmt.parseTags(form.tags),
    note: (form.note || '').trim(), images: images
  }
}
Page({
  data: {
    mode: 'create', // create 新增 / edit 编辑
    id: '',
    pageLoading: false,
    loadError: '',
    groups: [],
    moreOpen: false,
    form: { brand: '', color: '', style: '', material: '', channel: '', price: '', quantity: '1', purchaseDate: fmt.today(), size: '', season: '', denier: '', scenario: '', tags: '', note: '', images: [] },
    today: fmt.today(),
    sheetVisible: false, sheetTitle: '', sheetOptions: [], sheetValue: -1, sheetExtraText: '',
    totalText: '¥0.00',
    dictLoading: true, dictReady: false, dictError: '', dictFromCache: false,
    pendingImages: [], uploading: false, uploadRemaining: 0, uploadFailed: 0, submitting: false
  },
  // 页面加载：初始化上传队列与脏标记等内部状态；编辑模式写入 id 和标题，然后加载字典/详情
  onLoad(options) {
    const id = options && options.id ? options.id : ''
    this._tasks = []
    this._taskSeq = 0
    this._destroyed = false
    this._dirty = false
    this._afterUpload = null
    this._waitingUpload = false
    this._dictMap = null
    if (id) {
      this.setData({ mode: 'edit', id: id })
      wx.setNavigationBarTitle({ title: '编辑档案' })
    }
    this.loadAll()
  },
  // 页面卸载：标记已销毁、收起上传 loading、关闭「离开确认」
  onUnload() {
    this._destroyed = true
    if (this._uploadLoading) this._uploadLoading.hide()
    if (typeof wx.disableAlertBeforeUnload === 'function') wx.disableAlertBeforeUnload()
  },
  /**
   * 加载字典；编辑模式下再拉一次档案详情回填表单
   * @returns {Promise<void>} 数据加载结束后 resolve
   */
  loadAll() {
    const self = this
    const dictPromise = this.loadDict()
    if (this.data.mode !== 'edit') return dictPromise
    this.setData({ pageLoading: true, loadError: '' })
    return Promise.all([dictPromise, cloudApi.stocking('get', { id: this.data.id })]).then(function (res) {
      const item = res[1] && res[1].item
      if (!item) {
        self.setData({ pageLoading: false, loadError: '档案不存在或已被删除' })
        return
      }
      self.fillForm(item)
      self.applyDict(self._dictMap || {})
      self.setData({ pageLoading: false })
    }).catch(function (err) { self.setData({ pageLoading: false, loadError: ui.plainError(err) }) })
  },
  // 加载失败后重试整个加载流程
  retryLoad() { this.loadAll() },
  /**
   * 读取字典选项：优先命中 5 分钟缓存；云端为空时先播种再读，失败则退回内置选项
   * @returns {Promise<object>} 合并后的字典映射
   */
  loadDict() {
    const self = this
    const cached = store.cacheGet(DICT_CACHE_KEY, DICT_CACHE_TTL)
    if (cached && cached.map) {
      this._dictMap = this.mergeDict(cached.map)
      this.applyDict(this._dictMap)
      this.setData({ dictLoading: false, dictError: '', dictFromCache: true })
      return Promise.resolve(this._dictMap)
    }
    this.setData({ dictLoading: true })
    return cloudApi.dict('list', {}).then(function (res) {
      const map = (res && res.map) || {}
      if (countDict(map) > 0) return map
      return cloudApi.seed()
        .then(function () { return cloudApi.dict('list', {}) })
        .then(function (res2) { return (res2 && res2.map) || {} })
    }).then(function (map) {
      const merged = self.mergeDict(map)
      self._dictMap = merged
      store.cacheSet(DICT_CACHE_KEY, { map: merged }, DICT_CACHE_TTL)
      self.applyDict(merged)
      self.setData({ dictLoading: false, dictError: '', dictFromCache: false })
      return merged
    }).catch(function () {
      const merged = self.mergeDict({})
      self._dictMap = merged
      self.applyDict(merged)
      self.setData({ dictLoading: false, dictError: '选项没加载出来', dictFromCache: false })
      return merged
    })
  // 把接口字典和内置兜底选项合并成各分类的完整列表（云端没有的分类用内置项）
  },  mergeDict(map) {
    const src = map || {}
    const out = {}
    C.DICT_CATEGORIES.forEach(function (cat) {
      let values = Array.isArray(src[cat.key]) ? src[cat.key].slice() : []
      if (!values.length && FALLBACK_DICT[cat.key]) values = FALLBACK_DICT[cat.key].slice()
      out[cat.key] = values
    })
    return out
  },
  // 用字典生成「基本信息 / 选购信息」两组表单字段，并把已选值回填成字段当前值
  applyDict(map) {
    const form = this.data.form
    const groups = [
      { key: 'basic', title: '基本信息', desc: '品牌为必填', fields: [] },
      { key: 'buy', title: '选购信息', desc: '选填，用于统计与筛选', fields: [] }
    ]
    C.DICT_CATEGORIES.forEach(function (cat) {
      const options = ui.optionList((map && map[cat.key]) || [])
      const current = form[cat.key] || ''
      let index = current ? findOptionIndex(options, current) : -1
      if (current && index < 0) {
        options.unshift({ label: current })
        index = 0
      }
      const field = {
        key: cat.key, label: cat.label, placeholder: cat.key === 'brand' ? '请选择品牌' : PLACEHOLDER,
        value: index >= 0 ? options[index].label : '', options: options, index: index, required: cat.key === 'brand'
      }
      if (BASIC_KEYS.indexOf(cat.key) >= 0) groups[0].fields.push(field)
      else groups[1].fields.push(field)
    })
    this.setData({ groups: groups, dictReady: true, dictLoading: false })
  },
  // 编辑模式把档案各字段回填到表单，并算出合计金额
  fillForm(item) {
    const form = Object.assign({}, this.data.form)
    const keys = ['brand', 'color', 'style', 'material', 'channel', 'size', 'season', 'scenario', 'note']
    keys.forEach(function (key) {
      form[key] = item[key] || ''
    })
    form.price = item.price === undefined || item.price === null ? '' : String(item.price)
    form.quantity = '1'
    form.purchaseDate = item.purchaseDate || ''
    form.denier = item.denier ? String(item.denier) : ''
    form.tags = Array.isArray(item.tags) ? item.tags.join(', ') : ''
    form.images = Array.isArray(item.images) ? item.images.slice() : []
    this.setData({ form: form, totalText: fmt.formatMoney(fmt.toNumber(form.price, 0)) })
  },
  // 按字段 key 在两组字段里找到字段配置
  findField(key) {
    const groups = this.data.groups
    for (let i = 0; i < groups.length; i++) {
      const fields = groups[i].fields
      for (let j = 0; j < fields.length; j++) {
        if (fields[j].key === key) return fields[j]
      }
    }
    return null
  },
  // 按字段 key 找回对应的字典分类；非字典字段（价格/日期/D 数等）返回 null
  dictCategory(key) {
    const list = C.DICT_CATEGORIES.filter(function (cat) { return cat.key === key })
    return list.length ? list[0] : null
  },
  // 打开字段选择浮层：标题取字段名，并把当前选中项回填成浮层位置；
  // 字典类字段（品牌/颜色/款式…）在弹层底部给一个「＋ 新增」入口
  openFieldSheet(e) {
    const key = e.currentTarget.dataset.key
    const field = this.findField(key)
    if (!field) return
    const category = this.dictCategory(key)
    this._sheetKey = key
    this.setData({
      sheetVisible: true, sheetTitle: field.label, sheetOptions: field.options,
      sheetValue: field.index >= 0 ? field.index : -1,
      sheetExtraText: this.data.dictReady && category ? '＋ 新增' + category.label : ''
    })
  },
  // 关闭字段选择浮层并清掉当前字段标记
  closeFieldSheet() {
    this._sheetKey = ''
    this.setData({ sheetVisible: false })
  },
  // 选择浮层选中后写回表单与字段显示值，并标记表单已改动
  onFieldSelect(e) {
    const key = this._sheetKey
    if (!key) return
    const index = parseInt(e.detail && e.detail.index, 10)
    const form = Object.assign({}, this.data.form)
    const groups = this.data.groups.map(function (group) {
      const fields = group.fields.map(function (field) {
        if (field.key !== key) return field
        const picked = !isNaN(index) && index >= 0 && field.options[index] ? field.options[index].label : ''
        form[key] = picked
        return Object.assign({}, field, { index: picked ? index : -1, value: picked })
      })
      return Object.assign({}, group, { fields: fields })
    })
    this._sheetKey = ''
    this.setData({ groups: groups, form: form, sheetVisible: false })
    this.markDirtyForm()
  },
  // 文本输入回写表单；价格或数量变化时重算合计金额
  onInput(e) {
    const field = e.currentTarget.dataset.field
    const form = Object.assign({}, this.data.form)
    form[field] = e.detail.value
    this.setData({ form: form })
    if (field === 'price' || field === 'quantity') this.refreshTotal(form)
    this.markDirtyForm()
  },
  // 按单价和数量刷新合计金额（编辑模式数量固定按 1 算）
  refreshTotal(form) {
    const price = fmt.toNumber(form.price, 0)
    const quantity = this.data.mode === 'edit' ? 1 : parseInt(form.quantity, 10) || 1
    this.setData({ totalText: fmt.formatMoney(price * quantity) })
  },
  // 选择购买日期后写回表单并标记已改动
  onDateChange(e) {
    const form = Object.assign({}, this.data.form)
    form.purchaseDate = e.detail.value
    this.setData({ form: form })
    this.markDirtyForm()
  },
  // 展开/收起「更多信息」区域
  toggleMore() {
    this.setData({ moreOpen: !this.data.moreOpen })
  },
  // 首次改动表单时置脏，并开启离开前的二次确认
  markDirtyForm() {
    if (this._dirty) return
    this._dirty = true
    if (typeof wx.enableAlertBeforeUnload === 'function') {
      wx.enableAlertBeforeUnload({ message: '有未保存的内容，确定离开吗？' })
    }
  },
  // 当前已占用的图片位：已上传数量 + 排队中的任务数
  imageSlotsUsed() { return (this.data.form.images || []).length + (this._tasks || []).length },
  // 选择图片：按剩余图片位限制张数，把选中的图加入上传队列
  chooseImages() {
    const self = this
    const remain = MAX_IMAGES - this.imageSlotsUsed()
    if (remain <= 0) {
      ui.toast('最多上传 ' + MAX_IMAGES + ' 张图片')
      return
    }
    wx.chooseMedia({
      count: remain, mediaType: ['image'], sizeType: ['compressed'], sourceType: ['album', 'camera'],
      success: function (res) {
        self.addUploads(res.tempFiles || [])
      },
      fail: function (err) {
        if (err && err.errMsg && err.errMsg.indexOf('cancel') >= 0) return
        ui.errorToast(err)
      }
    })
  },
  // 把选中的临时文件包装成上传任务入队，然后同步状态并启动调度
  addUploads(files) {
    const self = this
    let added = 0
    files.forEach(function (file) {
      const path = file.tempFilePath || file.path || ''
      if (!path) return
      self._taskSeq++
      self._tasks.push({ id: 'u' + Date.now().toString(36) + '-' + self._taskSeq, path: path, status: 'pending', error: '' })
      added++
    })
    if (!added) return
    this.markDirtyForm()
    this.syncUploadState()
    this.pump()
  },
  // 把上传队列的进度（剩余数、失败数、是否上传中）同步给页面
  syncUploadState() {
    if (this._destroyed) return
    const tasks = this._tasks || []
    let active = 0
    let failed = 0
    tasks.forEach(function (task) {
      if (task.status === 'pending' || task.status === 'uploading') active += 1
      else if (task.status === 'failed') failed += 1
    })
    this.setData({ pendingImages: tasks.slice(), uploading: active > 0, uploadRemaining: active, uploadFailed: failed })
  },
  // 上传调度：补满并发槽位继续上传，队列空闲时触发等待中的回调
  pump() {
    if (this._destroyed) return
    const tasks = this._tasks || []
    const uploading = tasks.filter(function (task) { return task.status === 'uploading' }).length
    const pending = tasks.filter(function (task) { return task.status === 'pending' })
    const room = MAX_CONCURRENCY - uploading
    for (let i = 0; i < room && i < pending.length; i++) this.startTask(pending[i])
    if (!this.hasActiveUploads()) this.onUploadDrained()
  },
  // 是否还有排队或上传中的图片
  hasActiveUploads() {
    return (this._tasks || []).some(function (task) {
      return task.status === 'pending' || task.status === 'uploading'
    })
  },
  // 是否有上传失败的图片
  hasFailedUploads() {
    return (this._tasks || []).some(function (task) { return task.status === 'failed' })
  },
  // 按任务 id 找到对应的上传任务
  findTask(id) {
    return (this._tasks || []).filter(function (item) { return item.id === id })[0] || null
  },
  // 开始上传一个任务：成功则追加到表单图片，失败标记失败并继续调度其它任务
  startTask(task) {
    const self = this
    task.status = 'uploading'
    task.error = ''
    this.syncUploadState()
    this.runTask(task).then(function (image) {
      if (self._destroyed) return
      const form = Object.assign({}, self.data.form)
      form.images = form.images.concat([image]).slice(0, MAX_IMAGES)
      self._tasks = (self._tasks || []).filter(function (item) { return item.id !== task.id })
      self.setData({ form: form })
      self.syncUploadState()
      self.pump()
      // 新上传的图片立刻送内容安全检测（异步结果由云函数推送处理，失败不影响保存）
      self.submitImageCheck(image.fileID)
    }).catch(function (err) {
      if (self._destroyed) return
      task.status = 'failed'
      task.error = ui.errorText(err)
      self.syncUploadState()
      self.pump()
    })
  },
  // 压缩图片：不支持压缩或压缩失败时直接返回原图
  compressImage(path) {
    return new Promise(function (resolve) {
      if (typeof wx.compressImage !== 'function') {
        resolve(path)
        return
      }
      wx.compressImage({
        src: path, quality: 70, compressedWidth: 1080,
        success: function (res) {
          resolve((res && res.tempFilePath) || path)
        },
        fail: function () { resolve(path) }
      })
    })
  },
  // 读取图片宽高，失败时返回 0×0
  measure(path) {
    return new Promise(function (resolve) {
      wx.getImageInfo({
        src: path,
        success: function (res) {
          resolve({ width: res.width || 0, height: res.height || 0 })
        },
        fail: function () { resolve({ width: 0, height: 0 }) }
      })
    })
  },
  // 单个任务的上传流程：压缩 -> 量宽高 -> 上传，最终产出图片对象
  runTask(task) {
    const self = this
    return self.compressImage(task.path).then(function (path) {
      return self.measure(path).then(function (size) {
        return cloudApi.uploadImage(path).then(function (fileID) {
          return { fileID: fileID, width: size.width, height: size.height }
        })
      })
    })
  },
  // 单张图片送内容安全检测：只送新上传的 fileID，去重避免同一张重复提交；失败静默（不阻塞填表）
  submitImageCheck(fileID) {
    if (!fileID) return
    this._checkedFiles = this._checkedFiles || {}
    if (this._checkedFiles[fileID]) return
    this._checkedFiles[fileID] = true
    cloudApi.mediaCheck([fileID]).catch(function (err) {
      logger.warn('[record] 图片送检失败：' + ui.errorText(err))
    })
  },
  // 上传队列清空后，执行等待中的「传完再提交」回调
  onUploadDrained() {
    const callback = this._afterUpload
    if (!callback) return
    this._afterUpload = null
    this._waitingUpload = false
    callback()
  },
  // 重试一张上传失败的图片，把它放回队列继续调度
  retryUpload(e) {
    const task = this.findTask(e.currentTarget.dataset.id)
    if (!task || task.status === 'uploading' || task.status === 'pending') return
    task.status = 'pending'
    task.error = ''
    this.syncUploadState()
    this.pump()
  },
  // 从队列里删掉一张待上传的图片（上传中的不允许删）
  removePending(e) {
    const id = e.currentTarget.dataset.id
    const task = this.findTask(id)
    if (!task || task.status === 'uploading') {
      ui.toast('图片正在上传，请稍候')
      return
    }
    this._tasks = (this._tasks || []).filter(function (item) { return item.id !== id })
    this.syncUploadState()
  },
  // 全屏预览已上传的图片，从点的那张开始
  previewImage(e) {
    const urls = (this.data.form.images || []).map(function (img) { return fmt.imageSrc(img) })
      .filter(function (src) { return !!src })
    if (!urls.length) return
    wx.previewImage({ current: urls[e.currentTarget.dataset.index] || urls[0], urls: urls })
  },
  // 全屏预览上传队列里的本地图片，从点的那张开始
  previewPending(e) {
    const target = this.findTask(e.currentTarget.dataset.id)
    const urls = (this._tasks || []).map(function (item) { return item.path })
      .filter(function (path) { return !!path })
    if (!urls.length) return
    wx.previewImage({ current: target ? target.path : urls[0], urls: urls })
  },
  // 删除表单里已上传的一张图片并标记已改动
  removeImage(e) {
    const index = e.currentTarget.dataset.index
    const form = Object.assign({}, this.data.form)
    form.images = form.images.filter(function (img, i) { return i !== index })
    this.setData({ form: form })
    this.markDirtyForm()
  },
  // 长按已上传图片：预览 / 设封面 / 前移 / 后移 / 删除（数组顺序即展示顺序，第一张为封面）
  onImageLongPress(e) {
    const self = this
    const index = Number(e.currentTarget.dataset.index)
    const list = this.data.form.images || []
    if (!list[index]) return
    const options = [
      { label: '预览大图', action: 'preview' },
      { label: index === 0 ? '已是封面' : '设为封面', action: 'cover' },
      { label: '向前移一位', action: 'left' },
      { label: '向后移一位', action: 'right' },
      { label: '删除这张', action: 'remove' }
    ]
    ui.actionSheet(options.map(function (option) { return option.label }), '第 ' + (index + 1) + ' 张图')
      .then(function (picked) {
        if (picked < 0 || !options[picked]) return
        self.runImageAction(options[picked].action, index)
      })
  },
  // 执行图片操作：只改本地顺序/内容，保存时随 update 一次性提交
  runImageAction(action, index) {
    const list = (this.data.form.images || []).slice()
    if (!list[index]) return
    if (action === 'preview') {
      const urls = list.map(function (img) { return fmt.imageSrc(img) }).filter(function (src) { return !!src })
      if (urls.length) wx.previewImage({ current: urls[index] || urls[0], urls: urls })
      return
    }
    if (action === 'remove') {
      this.removeImage({ currentTarget: { dataset: { index: index } } })
      return
    }
    if (action === 'cover') {
      if (index === 0) return
      const picked = list.splice(index, 1)[0]
      list.unshift(picked)
    } else if (action === 'left') {
      if (index <= 0) return
      const tmp = list[index - 1]
      list[index - 1] = list[index]
      list[index] = tmp
    } else if (action === 'right') {
      if (index >= list.length - 1) return
      const tmp = list[index + 1]
      list[index + 1] = list[index]
      list[index] = tmp
    } else {
      return
    }
    const form = Object.assign({}, this.data.form)
    form.images = list
    this.setData({ form: form })
    this.markDirtyForm()
  },
  // 从剪贴板读取商品描述，自动拆成档案字段（只填空着的项，已有值不覆盖）
  pasteFill() {
    const self = this
    wx.getClipboardData({
      success: function (res) {
        const text = String((res && res.data) || '').trim()
        if (!text) {
          ui.toast('剪贴板是空的，先复制商品标题再来')
          return
        }
        const parsed = quickparse.parseText(text, self._dictMap || {})
        const found = parsed.fields || {}
        const labels = C.DICT_CATEGORIES.reduce(function (map, cat) {
          map[cat.key] = cat.label
          return map
        }, {})
        labels.denier = 'D 数'
        labels.price = '价格'
        labels.quantity = '数量'
        const form = Object.assign({}, self.data.form)
        const filled = []
        Object.keys(found).forEach(function (key) {
          if (!found[key]) return
          // 已有内容的字段保持用户自己的选择
          if (form[key] && String(form[key]).trim()) return
          form[key] = found[key]
          filled.push(labels[key] + ' ' + found[key])
        })
        if (!filled.length) {
          ui.toast('这段文字里没认出档案字段，可以手动填')
          return
        }
        self.setData({ form: form })
        self.applyDict(self._dictMap || {})
        self.markDirtyForm()
        ui.toast('已填入：' + filled.join('、'))
      },
      fail: function () {
        ui.toast('读取剪贴板失败，请手动粘贴')
      }
    })
  },
  /**
   * 弹框新增字典选项（品牌/颜色/款式/材质/渠道/尺码/季节/场景通用）
   * 写入云端字典后刷新本页选项，并把新值直接选中，省得再点一次
   * @param {object} e 事件对象，data-key 为字典分类
   * @returns {Promise<string>} 新增（或已存在）的取值，取消时为空串
   */
  addDictOption(e) {
    const key = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.key) || 'brand'
    return this.promptAddDict(key)
  },
  /**
   * 弹层底部「＋ 新增」：复用同一套新增流程，成功后把弹层选项与新值一起刷新
   * @returns {Promise<void>}
   */
  addDictFromSheet() {
    const self = this
    const key = this._sheetKey
    if (!key) return Promise.resolve()
    return this.promptAddDict(key).then(function (saved) {
      if (!saved) return
      const field = self.findField(key)
      if (!field) return
      self.setData({
        sheetOptions: field.options,
        sheetValue: field.index >= 0 ? field.index : -1
      })
    })
  },
  /**
   * 新增字典项的真实流程：弹输入框 → 写云端 → 刷新缓存与选项 → 回填表单
   * @param {string} key 字典分类
   * @returns {Promise<string>} 保存后的取值，取消返回空串
   */
  promptAddDict(key) {
    const self = this
    const category = this.dictCategory(key)
    if (!category) return Promise.resolve('')
    return ui.prompt('新增' + category.label, '输入' + category.label + '名称').then(function (value) {
      if (!value) return ''
      return cloudApi.dict('add', { category: key, value: value }).then(function (res) {
        const saved = (res && res.item && res.item.value) || value
        const form = Object.assign({}, self.data.form)
        form[key] = saved
        self.setData({ form: form })
        const map = self._dictMap || self.mergeDict({})
        if (!Array.isArray(map[key])) map[key] = []
        if (map[key].indexOf(saved) < 0) map[key].push(saved)
        self._dictMap = map
        store.cacheSet(DICT_CACHE_KEY, { map: map }, DICT_CACHE_TTL)
        self.applyDict(map)
        self.markDirtyForm()
        const dup = res && res.duplicated
        ui.toast(dup ? '字典里已有「' + saved + '」，已帮你选上' : '已添加' + category.label)
        return saved
      })
    }).catch(function (err) {
      ui.errorToast(err)
      return ''
    })
  },
  // 兼容旧入口（外部探针用过 addBrand）：等价于新增品牌
  addBrand() {
    this.addDictOption({ currentTarget: { dataset: { key: 'brand' } } })
  },
  // 提交入口：等图片传完、校验表单，通过后保存
  submit() {
    if (this.data.submitting) return
    if (this.data.mode === 'edit' && this.data.pageLoading) return
    if (this.hasActiveUploads()) {
      this.waitForUploads()
      return
    }
    if (this.hasFailedUploads()) {
      ui.toast('请先处理上传失败的图片，点图上的「重试」或「删」')
      return
    }
    const payload = buildPayload(this.data.form)
    const error = this.validatePayload(payload)
    if (error) {
      ui.toast(error)
      return
    }
    this.doSave(payload)
  },
  // 挂起等待图片上传完成，队列空闲后自动重新走一遍提交
  waitForUploads() {
    if (this._waitingUpload) return
    const self = this
    const loading = ui.loading('图片上传中…')
    this._uploadLoading = loading
    this._waitingUpload = true
    this._afterUpload = function () {
      loading.hide()
      self._uploadLoading = null
      if (self.hasFailedUploads()) {
        ui.toast('请先处理上传失败的图片，点图上的「重试」或「删」')
        return
      }
      self.submit()
    }
  },
  // 校验表单数据，返回第一条错误文案（空字符串表示通过）
  validatePayload(payload) {
    if (!payload.brand) return '请选择品牌（或新增品牌）'
    const raw = this.data.form.price === undefined || this.data.form.price === null ? '' : this.data.form.price
    const priceRaw = String(raw).trim()
    if (!priceRaw) return '请填写购买价格'
    const price = parseFloat(priceRaw)
    if (isNaN(price) || price < 0 || price > MAX_PRICE) return '价格需在 0 到 99999 之间'
    if (payload.purchaseDate && !/^\d{4}-\d{2}-\d{2}$/.test(payload.purchaseDate)) return '购买日期格式不正确'
    if (payload.purchaseDate && payload.purchaseDate > fmt.today()) return '购买日期不能晚于今天'
    if ((this.data.form.note || '').length > MAX_NOTE) return '备注不能超过 ' + MAX_NOTE + ' 字'
    if (payload.tags.length > MAX_TAGS) return '标签最多 ' + MAX_TAGS + ' 个'
    if (this.data.mode !== 'edit' && (payload.quantity < 1 || payload.quantity > 20)) return '数量需在 1-20 之间'
    return ''
  },
  // 调用创建/更新接口保存档案，成功后标脏、提示并返回上一页
  doSave(payload) {
    const self = this
    const isEdit = this.data.mode === 'edit'
    const loading = ui.loading('保存中…')
    this.setData({ submitting: true })
    const request = isEdit
      ? cloudApi.stocking('update', { id: this.data.id, data: payload })
      : cloudApi.stocking('create', { data: payload })
    request.then(function (res) {
      loading.hide()
      store.markAllDirty()
      store.markDirty('detail')
      self._dirty = false
      if (typeof wx.disableAlertBeforeUnload === 'function') wx.disableAlertBeforeUnload()
      track('record_submit', { edit: isEdit ? 1 : 0, qty: payload.quantity || 1 })
      if (isEdit) {
        ui.toast('已保存修改', 'success', 1200)
      } else {
        const count = (res && res.count) || payload.quantity
        ui.toast(count > 1 ? '已拆分为 ' + count + ' 件档案' : '已保存', 'success', 1200)
      }
      setTimeout(function () { wx.navigateBack() }, 800)
    }).catch(function (err) {
      loading.hide()
      self.setData({ submitting: false })
      ui.errorToast(err)
    })
  },
  // 清掉字典缓存后重新拉取
  retryDict() {
    store.cacheRemove(DICT_CACHE_KEY)
    this.loadDict()
  },
  // 返回上一页
  goBack() { wx.navigateBack() }
})
