// utils/cloud.js — 云函数与云存储统一封装：错误文案标准化、业务码透传、图片上传
const logger = require('./logger')
// 只读动作允许失败后重试一次，写动作（create/wear/feedback submit 等）绝不重试，避免重复写入
const READ_ACTIONS = {
  stats: ['overview', 'states', 'dimension', 'trend', 'cost', 'usage', 'todos', 'snapshot', 'home'],
  stocking: ['list', 'get', 'detail', 'events', 'damages', 'export'],
  dict: ['list'],
  admin: ['whoami', 'overview', 'feedbackList', 'dataAudit'],
  mediacheck: ['status']
}
// 并发去重窗口内相同只读请求复用同一个 Promise，避免页面 onShow 与预取同时发起两次相同调用
const inflight = {}
let inflightSeq = 0
/**
 * 判断一次调用是否为可安全重试/复用的只读动作。
 * @param {string} name 云函数名
 * @param {object} data 入参
 * @returns {boolean} true 表示只读
 */
function isReadAction(name, data) {
  const list = READ_ACTIONS[name]
  if (!list) return name === 'login'
  const action = String((data && data.action) || '')
  return list.indexOf(action) >= 0
}

/**
 * 构造带业务类型的错误，方便调用方按 err.type 区分处理。
 * @param {string} message 给用户看的错误文案
 * @param {string} [type] 错误类型，缺省 UNKNOWN
 * @returns {Error} 附带 type 字段的 Error 实例
 */
function makeError(message, type) {
  const err = new Error(message)
  err.type = type || 'UNKNOWN'
  return err
}
// 把云函数/网络错误翻译成用户可读的一句话：环境配置类异常只在控制台告警，不直接抛给用户
function friendlyError(err) {
  if (!err) return '网络不太稳定，请稍后重试'
  if (typeof err === 'string') return err
  if (err.code !== undefined && (typeof err.code === 'number' || String(err.type || '').indexOf('BIZ_') === 0)) {
    return err.message || '操作失败，请稍后重试'
  }
  const raw = String(err.errMsg || err.message || err)
  if (!raw) return '网络不太稳定，请稍后重试'
  if (raw.indexOf('timeout') >= 0 || raw.indexOf('超时') >= 0) {
    return '网络有点慢，请稍后重试'
  }
  if (
    raw.indexOf('-502005') >= 0 ||
    raw.indexOf('collection not exists') >= 0 ||
    raw.indexOf('-501000') >= 0 ||
    raw.indexOf('FunctionName') >= 0 ||
    raw.indexOf('function not found') >= 0 ||
    raw.indexOf('-504003') >= 0 ||
    (raw.indexOf('env') >= 0 && raw.indexOf('not exist') >= 0)
  ) {
    console.warn('[cloud] 环境配置异常：', raw)
    return '功能暂时不可用，请稍后重试'
  }
  console.warn('[cloud] 调用异常：', raw)
  return raw.replace(/^cloud\.callFunction:fail\s*/i, '') ? '暂时连不上，请稍后重试' : '网络不太稳定，请稍后重试'
}
/**
 * 执行一次真实的云函数调用（不含重试/去重），把 result.code !== 0 统一转成业务错误，成功时只返回 data。
 * @param {string} name 云函数名
 * @param {Object} data 入参
 * @returns {Promise<*>} 云函数业务数据
 */
function callOnce(name, data) {
  return new Promise(function (resolve, reject) {
    if (!wx.cloud) {
      reject(makeError('当前微信版本过低，请升级微信后再试'))
      return
    }
    wx.cloud.callFunction({
      name: name,
      data: data || {},
      success: function (res) {
        const result = res && res.result
        if (!result || typeof result !== 'object') {
          reject(makeError('数据读取失败，请稍后重试'))
          return
        }
        if (typeof result.code === 'number' && result.code !== 0) {
          const err = makeError(result.msg || '操作失败', 'BIZ_' + result.code)
          err.code = result.code
          reject(err)
          return
        }
        resolve(Object.prototype.hasOwnProperty.call(result, 'data') ? result.data : result)
      },
      fail: function (err) {
        reject(makeError(friendlyError(err), 'CALL_FAIL'))
      }
    })
  })
}
/**
 * 调用云函数：带耗时上报、只读请求并发去重与失败重试（仅网络类失败、最多一次）。
 * 写动作不重试，避免重复创建档案或重复提交反馈。
 * @param {string} name 云函数名
 * @param {Object} [data] 入参
 * @returns {Promise<*>} 云函数业务数据
 */
function callFunction(name, data) {
  const payload = data || {}
  const readOnly = isReadAction(name, payload)
  const key = readOnly ? name + ':' + JSON.stringify(payload) : ''
  if (key && inflight[key]) return inflight[key]
  const started = Date.now()
  const run = function (attempt) {
    const pending = callOnce(name, payload)
    // 只读请求最多等 12 秒再判超时：云函数冷启动首次调用可能要 3–10 秒，
    // 原来 5 秒会在冷启动时误判成「暂时连不上」；写请求不设超时，防止“已写入但客户端以为失败”
    const limited = readOnly ? Promise.race([pending, new Promise(function (resolve, reject) {
      setTimeout(function () {
        const err = makeError('网络有点慢，请稍后重试', 'TIMEOUT')
        err.code = 408
        reject(err)
      }, 12000)
    })]) : pending
    return limited.then(function (res) {
      logger.perf(name, payload.action, Date.now() - started, true)
      return res
    }).catch(function (err) {
      // 超时和网络失败都重试一次：首次调用常撞上云函数冷启动（几秒到十几秒），重试时实例已热
      const retryable = err && (err.type === 'CALL_FAIL' || err.type === 'TIMEOUT')
      if (attempt === 1 && readOnly && retryable) {
        logger.warn('cloud', '网络/超时，重试 ' + name + '.' + (payload.action || '-'))
        return new Promise(function (resolve) {
          setTimeout(resolve, 250)
        }).then(function () {
          return run(attempt + 1)
        })
      }
      logger.perf(name, payload.action, Date.now() - started, false)
      throw err
    })
  }
  const promise = run(1)
  if (key) {
    inflight[key] = promise
    const clear = function () {
      if (inflight[key] === promise) delete inflight[key]
    }
    promise.then(clear, clear)
  }
  return promise
}
/**
 * 调用 stocking 云函数（档案、穿着、清洗、导出等主业务）。
 * @param {string} action 业务动作名，如 list / wear / export
 * @param {Object} [payload] 其余参数
 * @returns {Promise<*>} 云函数返回的业务数据
 */
function stocking(action, payload) {
  return callFunction('stocking', Object.assign({ action: action }, payload || {}))
}
/**
 * 调用 stats 云函数（概览、趋势、成本、分类等统计）。
 * @param {string} action 统计动作名，如 snapshot / overview / dimension
 * @param {Object} [payload] 统计参数（维度、周期、月份数等）
 * @returns {Promise<*>} 统计数据
 */
function stats(action, payload) {
  return callFunction('stats', Object.assign({ action: action }, payload || {}))
}
/**
 * 调用 dict 云函数（品牌、颜色、款式等字典的增删查）。
 * @param {string} action 字典动作名
 * @param {Object} [payload] 其余参数
 * @returns {Promise<*>} 字典数据
 */
function dict(action, payload) {
  return callFunction('dict', Object.assign({ action: action }, payload || {}))
}
/**
 * 调用 feedback 云函数（意见反馈：提交/最近一条/清理）。
 * @param {string} action 业务动作名：submit / latest / removeMine
 * @param {Object} [payload] 其余参数（content、contact、version、device、page）
 * @returns {Promise<*>} 反馈业务数据
 */
function feedback(action, payload) {
  return callFunction('feedback', Object.assign({ action: action }, payload || {}))
}
/**
 * 调用 achievement 云函数（成就等级：同步本人等级 / 等级排行榜）。
 * @param {string} action 业务动作名：sync / rank
 * @param {Object} [payload] 其余参数（level、unlocked、title；rank 时可带 limit）
 * @returns {Promise<*>} 成就业务数据
 */
function achievement(action, payload) {
  return callFunction('achievement', Object.assign({ action: action }, payload || {}))
}
// 调用 login 云函数换取 openid 并同步用户资料，extra 会随请求一起提交
function login(extra) {
  return callFunction('login', extra || {})
}
// 调用 seed 云函数写入演示/初始数据，仅调试或首次体验时使用
function seed() {
  return callFunction('seed', {})
}
// 取文件扩展名（小写带点）；取不到时兜底 .jpg，保证云存储路径合法
function extName(filePath) {
  const match = /\.([a-zA-Z0-9]+)$/.exec(filePath || '')
  return match ? '.' + match[1].toLowerCase() : '.jpg'
}
// 生成不重复的云存储文件名：时间戳 36 进制 + 6 位随机串
function randomName() { return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) }
/**
 * 上传图片到云存储：按 dir 分目录，用随机名 + 原扩展名避免同名覆盖。
 * @param {string} filePath 本地临时文件路径
 * @param {string} [dir] 云存储目录，缺省 stockings
 * @returns {Promise<string>} 上传成功后的 fileID
 */
function uploadFile(filePath, dir) {
  return new Promise(function (resolve, reject) {
    if (!filePath) {
      reject(makeError('图片路径为空'))
      return
    }
    wx.cloud.uploadFile({
      cloudPath: (dir || 'stockings') + '/' + randomName() + extName(filePath),
      filePath: filePath,
      success: function (res) {
        if (res && res.fileID) {
          resolve(res.fileID)
        } else {
          reject(makeError('图片上传失败'))
        }
      },
      fail: function (err) {
        reject(makeError(friendlyError(err), 'UPLOAD_FAIL'))
      }
    })
  })
}
/**
 * 调用开发者后台云函数：所有动作由云函数内白名单校验，普通用户会被拒绝。
 * @param {string} action 动作名（whoami/overview/feedbackList/feedbackUpdate/feedbackRemove/dataAudit/cleanupTest）
 * @param {object} [payload] 动作参数
 * @returns {Promise<object>} 云函数返回的 data
 */
function admin(action, payload) {
  return callFunction('admin', Object.assign({ action: action }, payload || {}))
}
// 上传档案图片，统一放到 stockings 目录
function uploadImage(tempFilePath) { return uploadFile(tempFilePath, 'stockings') }
// 上传用户头像，统一放到 avatars 目录
function uploadAvatar(tempFilePath) { return uploadFile(tempFilePath, 'avatars') }
/**
 * 图片内容安全送检（异步）：把刚上传到云存储的图片交给 mediacheck 云函数逐张提交微信检测。
 * 检测结果是异步推送回来的（risky 时由云函数删文件并从档案里摘掉），这里只拿到待检数量。
 * @param {string[]} fileIDs 本环境 cloud:// 文件 ID（1–9 张）
 * @returns {Promise<object>} { pending, skipped }
 */
function mediaCheck(fileIDs) {
  return callFunction('mediacheck', { action: 'submit', fileIDs: fileIDs })
}
/**
 * 查询图片检测状态：用于详情页过滤违规/待检图片，避免展示已被删除的图片。
 * @param {string[]} [fileIDs] 限定查询的图片；缺省查本人最近 100 条
 * @returns {Promise<object>} { status: { fileID: 'pending'|'pass'|'review'|'risky' } }
 */
function mediaCheckStatus(fileIDs) {
  return callFunction('mediacheck', { action: 'status', fileIDs: fileIDs || [] })
}
/**
 * 注销账号：删除本人全部数据（档案/事件/字典/反馈/图片/头像/用户资料）。
 * @param {string} confirm 必须为 'DELETE-MY-ACCOUNT'；dryRun=true 时只统计不删除
 * @param {boolean} [dryRun] 是否试运行
 * @returns {Promise<object>} 删除条数统计
 */
function deleteAccount(confirm, dryRun) {
  return callFunction('login', { action: 'deleteAccount', confirm: confirm, dryRun: !!dryRun })
}
function analytics(action, payload) {
  return callFunction('analytics', Object.assign({ action: action }, payload || {}))
}

/** 订阅消息：保存授权 / 发送提醒 */
function subscribe(action, payload) {
  return callFunction('subscribe', Object.assign({ action: action }, payload || {}))
}

module.exports = {
  stocking: stocking,
  stats: stats,
  dict: dict,
  feedback: feedback,
  achievement: achievement,
  admin: admin,
  analytics: analytics,
  subscribe: subscribe,
  login: login,
  seed: seed,
  uploadImage: uploadImage,
  uploadAvatar: uploadAvatar,
  imageCheck: mediaCheck,
  mediaCheck: mediaCheck,
  mediaCheckStatus: mediaCheckStatus,
  deleteAccount: deleteAccount,
  friendlyError: friendlyError
}
