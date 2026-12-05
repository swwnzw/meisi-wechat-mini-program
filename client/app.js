// app.js — 小程序入口：初始化云环境与导航尺寸，负责静默登录/退出登录并缓存登录态
const config = require('./config')
const cloudApi = require('./utils/cloud')
const ui = require('./utils/ui')
const store = require('./utils/store')
const logger = require('./utils/logger')
const analytics = require('./utils/analytics.js')
const track = analytics.track
const flushTrack = analytics.flush
const PLACEHOLDER_ENV = '请填写你的云环境ID'
const LOGOUT_KEY = 'ms:logged-out'
const LAST_OPENID_KEY = 'ms:last-openid'
const LOGIN_ROUTE = 'pages/login/login'
// 归一化云环境 ID：空值或「请填写…」占位文案一律视为未配置，返回 undefined 交给默认环境
function resolveEnv(envId) {
  if (!envId) return undefined
  if (envId === PLACEHOLDER_ENV || envId.indexOf('请填写') === 0) return undefined
  return envId
}
App({
  globalData: {
    openid: '',
    user: null,
    envId: '',
    envConfigured: false,
    loginError: '',
    loginReady: null,
    loggedOut: false,
    navMetrics: null
  },
  // 启动钩子：先算导航尺寸、初始化云开发；本机已退出登录时不再自动登录，否则静默拉起登录
  // 切后台时尽量把埋点队列发出去（失败保留在 storage）
  onHide() {
    flushTrack()
  },

  onLaunch() {
    track('app_open')
    this.initNavMetrics()
    this.initCloud()
    this.initPrivacy()
    if (this.hasLoggedOut()) {
      this.globalData.loggedOut = true
      // 已退出登录时直接落到登录页，避免首页/统计页把「未登录」显示成「暂时连不上」
      setTimeout(function () { wx.reLaunch({ url: '/' + LOGIN_ROUTE }) }, 0)
      return
    }
    this.login().then(() => this.prefetchExtras()).catch((err) => {
      console.warn('[app] 登录失败：', ui.errorText(err))
    })
  },
  /**
   * 隐私授权说明：公众平台已声明「用户隐私保护指引」，代码侧只需在 app.json 开启
   * __usePrivacyCheck__，首次调用相册/摄像头/剪贴板/头像昵称等隐私接口时由框架自动
   * 拉起官方隐私弹窗。这里不再注册 onNeedPrivacyAuthorization 自定义弹窗，
   * 避免 resolve 了一个并不存在的按钮 id 反而让隐私接口无响应。
   */
  initPrivacy() {
    if (typeof wx.getPrivacySetting === 'function') {
      wx.getPrivacySetting({
        success: (res) => {
          logger.info('app', 'privacy', 'needAuthorization=' + (res && res.needAuthorization))
        },
        fail: () => {}
      })
    }
  },
  // 全局脚本错误与未捕获的 Promise 异常统一记入实时日志，便于上线后定位（不上报任何档案内容）
  onError(message) {
    logger.error('app', 'onError', message)
  },
  onUnhandledRejection(res) {
    const reason = res && (res.reason || res)
    logger.error('app', 'unhandledRejection', reason)
  },
  /**
   * 启动后的低优先级预取：统计快照与字典选项各一份，写入本地缓存，用户稍后切页时直接命中。
   * 延迟执行避免和首页首屏抢网络；失败静默，不影响任何功能。
   */
  prefetchExtras() {
    if (this._prefetchStarted || this.globalData.loggedOut) return
    this._prefetchStarted = true
    setTimeout(() => {
      if (this.globalData.loggedOut) return
      cloudApi.stats('snapshot', { dim: 'brand', period: 'all', months: 12, limit: 10 })
        .then((payload) => store.cacheSet('prefetch:stats', payload, 90 * 1000))
        .catch((err) => logger.warn('app', '预取统计快照失败', err))
      cloudApi.dict('list', {})
        .then((res) => {
          if (res && res.map) store.cacheSet('dict', { map: res.map }, 5 * 60 * 1000)
        })
        .catch((err) => logger.warn('app', '预取字典失败', err))
    }, 1200)
  },
  // 回到前台时若仍处于已退出状态，把任意非登录页重定向回登录页
  onShow() {
    if (!this.globalData.loggedOut) return
    const pages = getCurrentPages()
    const current = pages.length ? pages[pages.length - 1].route : ''
    if (current && current !== LOGIN_ROUTE) {
      setTimeout(() => {
        wx.reLaunch({ url: '/' + LOGIN_ROUTE })
      }, 0)
    }
  },
  // 自定义导航/毛玻璃底栏需要的尺寸：状态栏高度、导航条高度、胶囊位置
  initNavMetrics() {
    let statusBarHeight = 20
    let navBarHeight = 44
    try {
      const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
      if (win && win.statusBarHeight) statusBarHeight = win.statusBarHeight
      const rect = wx.getMenuButtonBoundingClientRect ? wx.getMenuButtonBoundingClientRect() : null
      if (rect && rect.height && rect.top >= statusBarHeight) {
        navBarHeight = (rect.top - statusBarHeight) * 2 + rect.height
      }
    } catch (err) {}
    if (!navBarHeight || navBarHeight < 32) navBarHeight = 44
    this.globalData.navMetrics = {
      statusBarHeight: statusBarHeight,
      navBarHeight: navBarHeight,
      totalHeight: statusBarHeight + navBarHeight
    }
  },
  // 初始化 wx.cloud：微信版本过低或环境未配置时写入 loginError，并记录环境是否真正配置
  initCloud() {
    if (!wx.cloud) {
      this.globalData.loginError = '当前微信版本过低，请升级微信后再试'
      return
    }
    const env = resolveEnv(config.ENV_ID)
    const configured = !!(config.ENV_ID && config.ENV_ID !== PLACEHOLDER_ENV && config.ENV_ID.indexOf('请填写') !== 0)
    try {
      wx.cloud.init({ env: env, traceUser: true })
      this.globalData.envId = env || '默认环境'
      this.globalData.envConfigured = configured
    } catch (err) {
      this.globalData.loginError = ui.errorText(err)
    }
  },
  // 判断本机是否点过「退出登录」：读 storage 失败时按未退出处理，避免卡在登录页
  hasLoggedOut() {
    try {
      return !!wx.getStorageSync(LOGOUT_KEY)
    } catch (err) {
      return false
    }
  },
  /**
   * 登录入口：带 extra 时直接走一次登录；否则复用进行中的登录 Promise，避免并发重复请求。
   * @param {Object} [extra] 需要一并提交的用户资料（昵称、头像 fileID 等）
   * @returns {Promise<Object>} 云函数返回的 openid 与 user 信息
   */
  login(extra) {
    if (extra) return this._doLogin(extra)
    if (this.globalData.loginReady) return this.globalData.loginReady
    const promise = this._doLogin({})
    this.globalData.loginReady = promise
    promise.catch(() => {
      this.globalData.loginReady = null
    })
    return promise
  },
  // 真正执行登录：刷新 globalData 里的 openid/user；发现换了微信号就清缓存并标记全部数据变脏
  _doLogin(extra) {
    return cloudApi.login(extra || {}).then((res) => {
      const nextOpenid = res.openid || ''
      let lastOpenid = ''
      try {
        lastOpenid = String(wx.getStorageSync(LAST_OPENID_KEY) || '')
      } catch (err) {}
      const prevOpenid = this.globalData.openid || lastOpenid
      this.globalData.openid = nextOpenid
      if (prevOpenid && nextOpenid && prevOpenid !== nextOpenid) {
        store.clearCache()
        store.markAllDirty()
      }
      try {
        if (nextOpenid) wx.setStorageSync(LAST_OPENID_KEY, nextOpenid)
      } catch (err) {}
      this.globalData.user = res.user || null
      this.globalData.loginError = ''
      return res
    }).catch((err) => {
      this.globalData.loginError = ui.errorText(err)
      throw err
    })
  },
  // 取当前登录态：已退出抛 NEED_LOGIN；已有 openid 直接返回，否则触发一次登录
  ensureLogin() {
    if (this.globalData.loggedOut) {
      const err = new Error('未登录')
      err.type = 'NEED_LOGIN'
      return Promise.reject(err)
    }
    if (this.globalData.openid) {
      return Promise.resolve({ openid: this.globalData.openid, user: this.globalData.user })
    }
    return this.login()
  },
  // 退出登录：清空本地 storage（保留上次 openid 供登录页展示），并重置内存登录态与缓存
  logout() {
    let lastOpenid = ''
    try {
      lastOpenid = String(wx.getStorageSync(LAST_OPENID_KEY) || '')
      wx.clearStorageSync()
      wx.setStorageSync(LOGOUT_KEY, 1)
      if (lastOpenid) wx.setStorageSync(LAST_OPENID_KEY, lastOpenid)
    } catch (err) {}
    store.clearCache()
    this.globalData.loggedOut = true
    this.globalData.openid = ''
    this.globalData.user = null
    this.globalData.loginReady = null
    this.globalData.loginError = ''
  },
  // 读取上次登录的 openid 并按「前4位 **** 后4位」脱敏，供登录页显示上次账号
  lastAccountMasked() {
    try {
      const id = String(wx.getStorageSync(LAST_OPENID_KEY) || '')
      if (!id) return ''
      if (id.length <= 10) return id
      return id.slice(0, 4) + ' **** ' + id.slice(-4)
    } catch (err) {
      return ''
    }
  },
  // 重新登录：清掉退出标记与缓存后再次走登录流程，由登录页按钮触发
  relogin() {
    try {
      wx.removeStorageSync(LOGOUT_KEY)
    } catch (err) {}
    store.clearCache()
    this.globalData.loggedOut = false
    this.globalData.loginReady = null
    return this.login({})
  }
})
