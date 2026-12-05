/**
 * 订阅消息：客户端授权 + 上报授权结果。
 *
 * 用法：在设置页点「开启提醒」时调用 request()。
 * 微信会在本次订阅后给用户一次（或多次，视模板而定）推送机会，
 * 所以每次进入设置页点一次是合理频率；不要每次启动都弹。
 */
const cloudApi = require('./cloud')
const ui = require('./ui')
const templates = require('./subscribe-templates')

/** 当前已配置的模板 ID 列表（空字符串会被过滤） */
function tmplIds() {
  const all = [templates.WASH, templates.IDLE, templates.FEEDBACK]
  return all.filter(function (id) {
    return typeof id === 'string' && id.length > 0
  })
}

/** 是否已申请模板；没申请时按钮给出提示而不是报错 */
function configured() {
  return tmplIds().length > 0
}

/** 弹系统订阅面板；用户拒绝也返回成功（只是 granted 为 reject） */
function request() {
  const ids = tmplIds()
  if (!ids.length) {
    ui.alertModal(
      '提醒暂未开放',
      '需要先在小程序后台申请订阅消息模板（待洗 / 久未穿 / 反馈处理完成），\n配置好之后这里就能开启。'
    )
    return Promise.resolve({ ok: false, reason: 'template-missing' })
  }
  return new Promise(function (resolve) {
    wx.requestSubscribeMessage({
      tmplIds: ids,
      success: function (res) {
        const granted = {}
        let anyOk = false
        ids.forEach(function (id) {
          const state = res[id]
          granted[id] = state || 'unknown'
          if (state === 'accept') anyOk = true
        })
        cloudApi
          .subscribe('save', { tmplIds: ids, granted: granted, scene: 'prefs' })
          .then(function () {
            ui.toast(anyOk ? '已开启，晚上会提醒你' : '这次没开，随时可以再来')
            resolve({ ok: anyOk, granted: granted })
          })
          .catch(function () {
            ui.toast('已记下你的选择')
            resolve({ ok: anyOk, granted: granted })
          })
      },
      fail: function (err) {
        const msg = String((err && err.errMsg) || '')
        if (msg.indexOf('cancel') >= 0) {
          resolve({ ok: false, reason: 'cancel' })
          return
        }
        ui.toast('订阅面板没打开，稍后再试')
        resolve({ ok: false, reason: 'fail', error: msg })
      }
    })
  })
}

/** 查询剩余可推送次数（一次性订阅：每点一次授权加一条额度） */
function quota() {
  return cloudApi
    .subscribe('quota', {})
    .then(function (res) {
      const data = (res && res.data) || {}
      return {
        ok: true,
        hasPool: !!data.hasPool,
        remaining: data.hasPool ? Number(data.remaining) || 0 : null,
        totalGranted: Number(data.totalGranted) || 0,
        totalUsed: Number(data.totalUsed) || 0
      }
    })
    .catch(function () {
      return { ok: false, hasPool: false, remaining: null, totalGranted: 0, totalUsed: 0 }
    })
}

/** 把剩余次数写成一句人话 */
function quotaText(info) {
  if (!info || !info.ok) return '点一下开启，晚上提醒待洗和久未穿'
  if (!info.hasPool) return '还没开过提醒，可以发 0 条'
  if (info.remaining <= 0) return '额度用完了，再点一次可以继续提醒'
  return '还能收到 ' + info.remaining + ' 条提醒（每点一次授权加 1 条）'
}

module.exports = {
  configured: configured,
  tmplIds: tmplIds,
  request: request,
  quota: quota,
  quotaText: quotaText
}
