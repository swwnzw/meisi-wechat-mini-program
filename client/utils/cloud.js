function makeError(message, type) {
  const err = new Error(message)
  err.type = type || 'UNKNOWN'
  return err
}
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
function callFunction(name, data) {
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
function stocking(action, payload) {
  return callFunction('stocking', Object.assign({ action: action }, payload || {}))
}
function stats(action, payload) {
  return callFunction('stats', Object.assign({ action: action }, payload || {}))
}
function dict(action, payload) {
  return callFunction('dict', Object.assign({ action: action }, payload || {}))
}
function login(extra) {
  return callFunction('login', extra || {})
}
function seed() {
  return callFunction('seed', {})
}
function extName(filePath) {
  const match = /\.([a-zA-Z0-9]+)$/.exec(filePath || '')
  return match ? '.' + match[1].toLowerCase() : '.jpg'
}
function randomName() { return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) }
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
function uploadImage(tempFilePath) { return uploadFile(tempFilePath, 'stockings') }
function uploadAvatar(tempFilePath) { return uploadFile(tempFilePath, 'avatars') }
module.exports = {
  stocking: stocking,
  stats: stats,
  dict: dict,
  login: login,
  seed: seed,
  uploadImage: uploadImage,
  uploadAvatar: uploadAvatar,
  friendlyError: friendlyError
}
