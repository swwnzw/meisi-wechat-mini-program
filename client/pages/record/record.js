const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')
const C = require('../../utils/constants')
const store = require('../../utils/store')
const PLACEHOLDER = '未选择'
const DICT_CACHE_KEY = 'dict'
const DICT_CACHE_TTL = 5 * 60 * 1000
const MAX_IMAGES = 9, MAX_CONCURRENCY = 3, MAX_PRICE = 99999, MAX_NOTE = 500, MAX_TAGS = 12
const BASIC_KEYS = ['brand', 'color', 'style', 'material']
const FALLBACK_DICT = { size: C.SIZES, season: C.SEASONS, scenario: C.SCENARIOS }
function findOptionIndex(options, label) {
  for (let i = 0; i < options.length; i++) {
    if (options[i].label === label) return i
  }
  return -1
}
function countDict(map) {
  return C.DICT_CATEGORIES.reduce(function (sum, cat) {
    const list = map && map[cat.key]
    return sum + (Array.isArray(list) ? list.length : 0)
  }, 0)
}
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
    sheetVisible: false, sheetTitle: '', sheetOptions: [], sheetValue: -1,
    totalText: '¥0.00',
    dictLoading: true, dictReady: false, dictError: '', dictFromCache: false,
    pendingImages: [], uploading: false, uploadRemaining: 0, uploadFailed: 0, submitting: false
  },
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
  onUnload() {
    this._destroyed = true
    if (this._uploadLoading) this._uploadLoading.hide()
    if (typeof wx.disableAlertBeforeUnload === 'function') wx.disableAlertBeforeUnload()
  },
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
  retryLoad() { this.loadAll() },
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
  openFieldSheet(e) {
    const key = e.currentTarget.dataset.key
    const field = this.findField(key)
    if (!field) return
    this._sheetKey = key
    this.setData({
      sheetVisible: true, sheetTitle: field.label, sheetOptions: field.options,
      sheetValue: field.index >= 0 ? field.index : -1
    })
  },
  closeFieldSheet() {
    this._sheetKey = ''
    this.setData({ sheetVisible: false })
  },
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
  onInput(e) {
    const field = e.currentTarget.dataset.field
    const form = Object.assign({}, this.data.form)
    form[field] = e.detail.value
    this.setData({ form: form })
    if (field === 'price' || field === 'quantity') this.refreshTotal(form)
    this.markDirtyForm()
  },
  refreshTotal(form) {
    const price = fmt.toNumber(form.price, 0)
    const quantity = this.data.mode === 'edit' ? 1 : parseInt(form.quantity, 10) || 1
    this.setData({ totalText: fmt.formatMoney(price * quantity) })
  },
  onDateChange(e) {
    const form = Object.assign({}, this.data.form)
    form.purchaseDate = e.detail.value
    this.setData({ form: form })
    this.markDirtyForm()
  },
  toggleMore() {
    this.setData({ moreOpen: !this.data.moreOpen })
  },
  markDirtyForm() {
    if (this._dirty) return
    this._dirty = true
    if (typeof wx.enableAlertBeforeUnload === 'function') {
      wx.enableAlertBeforeUnload({ message: '有未保存的内容，确定离开吗？' })
    }
  },
  imageSlotsUsed() { return (this.data.form.images || []).length + (this._tasks || []).length },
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
  pump() {
    if (this._destroyed) return
    const tasks = this._tasks || []
    const uploading = tasks.filter(function (task) { return task.status === 'uploading' }).length
    const pending = tasks.filter(function (task) { return task.status === 'pending' })
    const room = MAX_CONCURRENCY - uploading
    for (let i = 0; i < room && i < pending.length; i++) this.startTask(pending[i])
    if (!this.hasActiveUploads()) this.onUploadDrained()
  },
  hasActiveUploads() {
    return (this._tasks || []).some(function (task) {
      return task.status === 'pending' || task.status === 'uploading'
    })
  },
  hasFailedUploads() {
    return (this._tasks || []).some(function (task) { return task.status === 'failed' })
  },
  findTask(id) {
    return (this._tasks || []).filter(function (item) { return item.id === id })[0] || null
  },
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
    }).catch(function (err) {
      if (self._destroyed) return
      task.status = 'failed'
      task.error = ui.errorText(err)
      self.syncUploadState()
      self.pump()
    })
  },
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
  onUploadDrained() {
    const callback = this._afterUpload
    if (!callback) return
    this._afterUpload = null
    this._waitingUpload = false
    callback()
  },
  retryUpload(e) {
    const task = this.findTask(e.currentTarget.dataset.id)
    if (!task || task.status === 'uploading' || task.status === 'pending') return
    task.status = 'pending'
    task.error = ''
    this.syncUploadState()
    this.pump()
  },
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
  previewImage(e) {
    const urls = (this.data.form.images || []).map(function (img) { return fmt.imageSrc(img) })
      .filter(function (src) { return !!src })
    if (!urls.length) return
    wx.previewImage({ current: urls[e.currentTarget.dataset.index] || urls[0], urls: urls })
  },
  previewPending(e) {
    const target = this.findTask(e.currentTarget.dataset.id)
    const urls = (this._tasks || []).map(function (item) { return item.path })
      .filter(function (path) { return !!path })
    if (!urls.length) return
    wx.previewImage({ current: target ? target.path : urls[0], urls: urls })
  },
  removeImage(e) {
    const index = e.currentTarget.dataset.index
    const form = Object.assign({}, this.data.form)
    form.images = form.images.filter(function (img, i) { return i !== index })
    this.setData({ form: form })
    this.markDirtyForm()
  },
  addBrand() {
    const self = this
    ui.prompt('新增品牌', '例如：浪莎').then(function (value) {
      if (!value) return
      return cloudApi.dict('add', { category: 'brand', value: value }).then(function () {
        const form = Object.assign({}, self.data.form)
        form.brand = value
        self.setData({ form: form })
        const map = self._dictMap || self.mergeDict({})
        if (map.brand.indexOf(value) < 0) map.brand.push(value)
        self._dictMap = map
        store.cacheSet(DICT_CACHE_KEY, { map: map }, DICT_CACHE_TTL)
        self.applyDict(map)
        self.markDirtyForm()
        ui.toast('已添加品牌')
      })
    }).catch(function (err) {
      ui.errorToast(err)
    })
  },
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
  retryDict() {
    store.cacheRemove(DICT_CACHE_KEY)
    this.loadDict()
  },
  goBack() { wx.navigateBack() }
})
