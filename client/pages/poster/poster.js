// 分享卡（海报）页：把一条档案画成一张 750×1200 的图，可保存到相册。
// 画布用 Canvas 2D 接口，按 dpr 放大保证真机清晰；无图/取数失败时降级为色块 + 品牌首字。
const cloudApi = require('../../utils/cloud')
const fmt = require('../../utils/format')
const ui = require('../../utils/ui')

const DESIGN_WIDTH = 750
const DESIGN_HEIGHT = 1200
const PADDING = 60

Page({
  data: {
    id: '',
    loading: true,
    failed: false,
    saving: false,
    errorText: ''
  },
  // 页面实例上的绘制上下文（不进 data，避免 setData 序列化 canvas 节点）
  item: null,
  canvas: null,
  ctx: null,
  dpr: 1,

  onLoad(options) {
    this.setData({ id: (options && options.id) || '' })
    if (!this.data.id) {
      this.setData({ loading: false, failed: true, errorText: '缺少档案 ID' })
      return
    }
    this.load()
  },
  // 取档案 → 画海报（用 detail 合并接口，一次拿到含 images 的完整档案）
  load() {
    const self = this
    cloudApi.stocking('detail', { id: this.data.id }).then(function (res) {
      self.item = (res && res.item) || null
      if (!self.item) throw new Error('empty')
      self.setData({ loading: false, failed: false })
      self.draw()
    }).catch(function (err) {
      const msg = (err && (err.message || err.errMsg)) || ''
      self.setData({
        loading: false,
        failed: true,
        errorText: msg ? '档案加载失败：' + msg : '档案加载失败，请重试'
      })
    })
  },
  // 获取 canvas 节点并初始化高清画布
  prepareCanvas() {
    const self = this
    return new Promise(function (resolve, reject) {
      wx.createSelectorQuery().in(self).select('#poster').fields({ node: true, size: true })
        .exec(function (res) {
          const node = res && res[0] && res[0].node
          if (!node) { reject(new Error('no canvas')); return }
          const dpr = wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : 2
          self.dpr = dpr || 2
          node.width = DESIGN_WIDTH * self.dpr
          node.height = DESIGN_HEIGHT * self.dpr
          const ctx = node.getContext('2d')
          ctx.scale(self.dpr, self.dpr)
          self.canvas = node
          self.ctx = ctx
          resolve()
        })
    })
  },
  // 云端图片下载成本地临时路径（失败返回空串，走兜底色块）
  downloadImage(fileID) {
    return new Promise(function (resolve) {
      if (!fileID) { resolve(''); return }
      wx.cloud.downloadFile({ fileID: fileID })
        .then(function (res) { resolve((res && res.tempFilePath) || '') })
        .catch(function () { resolve('') })
    })
  },
  // 画圆角矩形（Canvas 2D 的 roundRect 兼容性不稳，自己描边路径）
  roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.lineTo(x + w - r, y)
    ctx.arcTo(x + w, y, x + w, y + r, r)
    ctx.lineTo(x + w, y + h - r)
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r)
    ctx.lineTo(x + r, y + h)
    ctx.arcTo(x, y + h, x, y + h - r, r)
    ctx.lineTo(x, y + r)
    ctx.arcTo(x, y, x + r, y, r)
    ctx.closePath()
  },
  // 整张海报的绘制流程
  draw() {
    const self = this
    this.prepareCanvas().then(function () {
      const item = self.item
      const first = (item.images && item.images[0] && item.images[0].fileID) || ''
      return self.downloadImage(first).then(function (path) {
        self.paint(item, path)
      })
    }).catch(function () {
      self.setData({ failed: true, errorText: '海报绘制失败' })
    })
  },
  paint(item, imagePath) {
    const ctx = this.ctx
    const W = DESIGN_WIDTH
    const H = DESIGN_HEIGHT
    const pad = PADDING
    ctx.clearRect(0, 0, W, H)

    // 背景：自上而下的柔粉渐变
    const bg = ctx.createLinearGradient(0, 0, 0, H)
    bg.addColorStop(0, '#FBF1F3')
    bg.addColorStop(1, '#F3E0E6')
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, W, H)

    // 顶部品牌
    ctx.fillStyle = '#B0415F'
    ctx.font = '600 34px sans-serif'
    ctx.textAlign = 'left'
    ctx.fillText('丝物手记', pad, 110)
    ctx.fillStyle = '#B4A9AD'
    ctx.font = '24px sans-serif'
    ctx.fillText('SIWU SHOUJI', pad, 148)

    // 主卡片
    const cardX = pad
    const cardY = 190
    const cardW = W - pad * 2
    const cardH = H - cardY - 190
    ctx.save()
    ctx.shadowColor = 'rgba(176, 65, 95, 0.16)'
    ctx.shadowBlur = 40
    ctx.shadowOffsetY = 12
    ctx.fillStyle = '#FFFFFF'
    this.roundRect(ctx, cardX, cardY, cardW, cardH, 36)
    ctx.fill()
    ctx.restore()

    // 图片区域（方图裁切 + 圆角）
    const imgX = cardX + 48
    const imgY = cardY + 48
    const imgW = cardW - 96
    const imgH = 470
    ctx.save()
    this.roundRect(ctx, imgX, imgY, imgW, imgH, 28)
    ctx.clip()
    if (imagePath) {
      const img = this.canvas.createImage()
      const self = this
      img.onload = function () {
        // 按 cover 规则裁切，避免变形
        const scale = Math.max(imgW / img.width, imgH / img.height)
        const dw = img.width * scale
        const dh = img.height * scale
        ctx.drawImage(img, imgX + (imgW - dw) / 2, imgY + (imgH - dh) / 2, dw, dh)
        ctx.restore()
        self.paintText(item, cardX, cardY + 48 + imgH + 40, cardW)
      }
      img.onerror = function () {
        self.fillPlaceholder(ctx, item, imgX, imgY, imgW, imgH)
        ctx.restore()
        self.paintText(item, cardX, cardY + 48 + imgH + 40, cardW)
      }
      img.src = imagePath
    } else {
      this.fillPlaceholder(ctx, item, imgX, imgY, imgW, imgH)
      ctx.restore()
      this.paintText(item, cardX, cardY + 48 + imgH + 40, cardW)
    }
  },
  // 无图时的占位：品牌色块 + 品牌首字
  fillPlaceholder(ctx, item, x, y, w, h) {
    const grad = ctx.createLinearGradient(x, y, x + w, y + h)
    grad.addColorStop(0, '#EFC9D3')
    grad.addColorStop(1, '#D79FAE')
    ctx.fillStyle = grad
    ctx.fillRect(x, y, w, h)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)'
    ctx.font = '600 132px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText((item.brand || '丝').slice(0, 1), x + w / 2, y + h / 2)
    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
  },
  // 图片下方的文字区：标题 / 属性 / 价格
  paintText(item, cardX, startY, cardW) {
    const ctx = this.ctx
    const left = cardX + 48
    const right = cardX + cardW - 48
    let y = startY

    // 标题：品牌 · 款式（过长自动截断）
    ctx.fillStyle = '#2F2A2C'
    ctx.font = '600 46px sans-serif'
    ctx.textAlign = 'left'
    const title = this.clipText(ctx, fmt.itemTitle(item), right - left)
    ctx.fillText(title, left, y)
    y += 54

    // 副标题：颜色 / D数 / 材质
    ctx.fillStyle = '#9C8F94'
    ctx.font = '28px sans-serif'
    const sub = this.clipText(ctx, fmt.itemSubtitle(item), right - left)
    ctx.fillText(sub, left, y)
    y += 56

    // 分隔线
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.06)'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(left, y)
    ctx.lineTo(right, y)
    ctx.stroke()
    y += 62

    // 价格（右对齐）
    const money = fmt.formatMoney(fmt.toNumber(item.price, 0), true)
    ctx.fillStyle = '#B0415F'
    ctx.font = '600 64px sans-serif'
    ctx.textAlign = 'right'
    ctx.fillText(money, right, y)
    ctx.textAlign = 'left'

    // 左下角：已穿次数
    ctx.fillStyle = '#6B5E63'
    ctx.font = '28px sans-serif'
    const wears = fmt.toNumber(item.wearCount, 0)
    ctx.fillText(wears > 0 ? '已穿 ' + wears + ' 次' : '还没穿过', left, y)

    // 底部落款
    ctx.fillStyle = '#B4A9AD'
    ctx.font = '24px sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText('记录每一双 · 丝物手记', DESIGN_WIDTH / 2, DESIGN_HEIGHT - 110)
    ctx.fillStyle = '#C9BFC3'
    ctx.font = '20px sans-serif'
    ctx.fillText('长按识别小程序码，开始你的丝袜档案', DESIGN_WIDTH / 2, DESIGN_HEIGHT - 70)
    ctx.textAlign = 'left'
  },
  // 文本超宽时截断并补省略号
  clipText(ctx, text, maxWidth) {
    const str = String(text || '')
    if (ctx.measureText(str).width <= maxWidth) return str
    let out = str
    while (out.length > 1 && ctx.measureText(out + '…').width > maxWidth) out = out.slice(0, -1)
    return out + '…'
  },
  // 导出图片并保存到相册：隐私授权 → 相册权限 → 写入，各环节失败都给可操作提示
  save() {
    if (this.data.saving || this.data.failed || !this.canvas) return
    const self = this
    this.setData({ saving: true })
    this.exportImage().then(function (tempFilePath) {
      return self.persist(tempFilePath)
    }).then(function () {
      self.setData({ saving: false })
      ui.toast('已保存到相册', 'success')
    }).catch(function (err) {
      self.setData({ saving: false })
      self.handleSaveError(err)
    })
  },
  // 把画布导出成临时图片文件
  exportImage() {
    const self = this
    return new Promise(function (resolve, reject) {
      wx.canvasToTempFilePath({
        canvas: self.canvas,
        x: 0,
        y: 0,
        width: DESIGN_WIDTH * self.dpr,
        height: DESIGN_HEIGHT * self.dpr,
        destWidth: DESIGN_WIDTH,
        destHeight: DESIGN_HEIGHT,
        success(res) { resolve(res.tempFilePath) },
        fail(err) { reject(err) }
      })
    })
  },
  // 隐私弹窗授权（新基础库要求先声明后才能调用相册写入接口）
  ensurePrivacy() {
    return new Promise(function (resolve) {
      if (typeof wx.requirePrivacyAuthorize !== 'function') { resolve(); return }
      wx.requirePrivacyAuthorize({ success() { resolve() }, fail() { resolve() } })
    })
  },
  // 检查并申请「保存到相册」权限，再写入相册
  persist(tempFilePath) {
    return this.ensurePrivacy().then(function () {
      return new Promise(function (resolve, reject) {
        wx.getSetting({
          success(res) {
            const setting = (res && res.authSetting) || {}
            if (setting['scope.writePhotosAlbum'] === false) {
              const err = new Error('相册权限已关闭')
              err.needSetting = true
              reject(err)
              return
            }
            wx.authorize({
              scope: 'scope.writePhotosAlbum',
              success() { resolve() },
              fail() {
                const err = new Error('相册权限未授予')
                err.needSetting = true
                reject(err)
              }
            })
          },
          fail() { resolve() }
        })
      })
    }).then(function () {
      return new Promise(function (resolve, reject) {
        wx.saveImageToPhotosAlbum({
          filePath: tempFilePath,
          success() { resolve() },
          fail(err) { reject(err) }
        })
      })
    })
  },
  // 保存失败分诊：权限类引导去设置，隐私声明类提示后台配置，其余给通用提示
  handleSaveError(err) {
    const raw = String((err && (err.errMsg || err.message)) || '')
    const msg = raw.toLowerCase()
    console.error('[poster] 保存海报失败', raw)
    if ((err && err.needSetting) || msg.indexOf('auth deny') >= 0 || msg.indexOf('auth denied') >= 0 || msg.indexOf('authorize') >= 0) {
      wx.showModal({
        title: '需要相册权限',
        content: '保存海报需要「保存到相册」权限。去设置里打开后再试一次？',
        confirmText: '去设置',
        success(modal) {
          if (modal.confirm) wx.openSetting({})
        }
      })
      return
    }
    if (msg.indexOf('privacy') >= 0 || msg.indexOf('not declared') >= 0) {
      wx.showModal({
        title: '相册接口还未开通',
        content: '小程序还没在后台声明「相册（仅写入）」权限，暂时无法保存。可先用手机截图，或联系开发者开通后再试。',
        showCancel: false
      })
      return
    }
    if (msg.indexOf('cancel') >= 0) return
    ui.toast('保存失败，可截图或用「重试」再存一次')
  },
  // 失败态：重新加载
  retry() {
    this.setData({ loading: true, failed: false, errorText: '' })
    this.load()
  }
})
