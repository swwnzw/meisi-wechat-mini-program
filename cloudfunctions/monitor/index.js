// monitor/index.js — 巡检云函数：把各云函数上报的未预期异常聚合后推送到「企业微信群机器人」
// 触发方式：定时触发器（每 5 分钟）或小程序/控制台手动调用 action=check/test/status
// 说明：微信云开发 2026 起「告警群」已下线，平台告警只能看 We 分析；本函数提供自建告警通道。
const cloud = require('wx-server-sdk')
const https = require('https')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const COL_ERRORS = 'ops_errors'
const COL_STATE = 'ops_state'
const CHECK_WINDOW_MS = 15 * 60 * 1000 // 只看最近 15 分钟未发送的错误
const DEDUPE_WINDOW_MS = 30 * 60 * 1000 // 相同 fn+msg 30 分钟内只提醒一次
const KEEP_DAYS = 7 // ops_errors 保留 7 天
const MSG_MAX = 400
const ok = (data) => ({ code: 0, data })
const fail = (code, msg) => ({ code, msg })
// 机器人 webhook：优先读本地配置文件（已 gitignore，随云函数上传但不进公开仓库），其次读环境变量
function getWebhook() {
  let fromFile = ''
  try {
    fromFile = require('./config.local').webhook || ''
  } catch (err) {}
  return String(fromFile || process.env.WECOM_WEBHOOK || '').trim()
}
// 告警 token：HTTP 访问服务是公网地址，拉取（fetch/ack）必须带 token；
// 优先读 config.local.js 的 token，其次读环境变量 MONITOR_TOKEN；两者都没配时一律拒绝。
function getToken() {
  let fromFile = ''
  try {
    fromFile = require('./config.local').token || ''
  } catch (err) {}
  return String(fromFile || process.env.MONITOR_TOKEN || '').trim()
}
// 安全解析 JSON 字符串（失败返回空对象，绝不抛错）
function safeJson(raw) {
  try {
    return JSON.parse(typeof raw === 'string' ? raw : JSON.stringify(raw)) || {}
  } catch (err) {
    return {}
  }
}
// 从 query / header / body 任一处取 token（HTTP 访问服务走 query 或 header 最方便）
function readToken(input) {
  const query = input.queryStringParameters || {}
  const headers = input.headers || {}
  const body = input.body ? safeJson(input.body) : {}
  return String(query.token || headers['x-monitor-token'] || headers['X-Monitor-Token'] || body.token || input.token || '').trim()
}
// 鉴权：未配置 token 时视为不可用（避免公网裸奔）
function authorized(input) {
  const expect = getToken()
  if (!expect) return false
  return readToken(input) === expect
}
// 发送 markdown 消息到企业微信群机器人；返回 { ok, errcode, errmsg }
function postWecom(webhook, markdown) {
  return new Promise((resolve) => {
    let url
    try {
      url = new URL(webhook)
    } catch (err) {
      return resolve({ ok: false, errmsg: 'webhook 格式不正确' })
    }
    const body = JSON.stringify({ msgtype: 'markdown', markdown: { content: markdown } })
    const req = https.request({
      hostname: url.hostname,
      path: url.pathname + url.search,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      timeout: 8000
    }, (res) => {
      let raw = ''
      res.on('data', (chunk) => { raw += chunk })
      res.on('end', () => {
        let parsed = {}
        try { parsed = JSON.parse(raw) } catch (err) {}
        resolve({ ok: res.statusCode === 200 && parsed.errcode === 0, errcode: parsed.errcode, errmsg: parsed.errmsg || raw.slice(0, 120) })
      })
    })
    req.on('timeout', () => { req.destroy(new Error('timeout')) })
    req.on('error', (err) => resolve({ ok: false, errmsg: String(err && err.message || err) }))
    req.write(body)
    req.end()
  })
}
// 读取最近状态（上一次发送时间），集合不存在时返回空对象
async function readState() {
  try {
    const res = await db.collection(COL_STATE).doc('alert').get()
    return res.data || {}
  } catch (err) {
    return {}
  }
}
async function writeState(patch) {
  try {
    await db.collection(COL_STATE).doc('alert').set({ data: Object.assign({ updatedAt: Date.now() }, patch) })
  } catch (err) {
    try { await db.collection(COL_STATE).add({ data: Object.assign({ _id: 'alert', updatedAt: Date.now() }, patch) }) } catch (e) {}
  }
}
// 聚合未发送异常，生成一条 markdown；没有异常时返回空字符串
function buildMarkdown(list) {
  if (!list.length) return ''
  const groups = {}
  list.forEach((item) => {
    const key = item.fn + ' | ' + String(item.msg || '').slice(0, 80)
    if (!groups[key]) groups[key] = { fn: item.fn, action: item.action, msg: item.msg, count: 0, latest: item.at }
    groups[key].count += 1
    if (item.at > groups[key].latest) groups[key].latest = item.at
  })
  const rows = Object.keys(groups).sort((a, b) => groups[b].count - groups[a].count).slice(0, 8)
  const fmt = (ts) => {
    const d = new Date(new Date(ts).getTime() + 8 * 60 * 60 * 1000)
    return d.toISOString().replace('T', ' ').slice(0, 19)
  }
  let out = '## 丝物手记 · 云函数异常\n'
  out += '> 最近 15 分钟未处理异常，共 **' + list.length + '** 条（按类型聚合）\n'
  rows.forEach((key) => {
    const g = groups[key]
    out += '\n**' + g.fn + '** `' + String(g.action || '-') + '` × ' + g.count + '\n'
    out += '> ' + String(g.msg || '').replace(/\n/g, ' ').slice(0, 160) + '\n'
    out += '> 最近：' + fmt(g.latest) + '\n'
  })
  if (Object.keys(groups).length > rows.length) out += '\n其余类型已省略，请到云开发控制台 → ops_errors 查看。\n'
  return out
}
// 巡检主流程：查未发送异常 → 有则发群消息并标记已发送 → 顺带清理过期记录
async function check() {
  const webhook = getWebhook()
  const since = Date.now() - CHECK_WINDOW_MS
  let list = []
  try {
    const res = await db.collection(COL_ERRORS).where({ sent: false, at: db.command.gt(since) })
      .orderBy('at', 'desc').limit(50).get()
    list = res.data || []
  } catch (err) {
    return fail(500, '读取 ops_errors 失败（集合可能还未创建）: ' + String(err && err.message || err).slice(0, 120))
  }
  // 清理 7 天前的记录（best effort，每次最多删 50 条）
  try {
    const old = await db.collection(COL_ERRORS).where({ at: db.command.lt(Date.now() - KEEP_DAYS * 86400000) }).limit(50).get()
    for (const row of (old.data || [])) await db.collection(COL_ERRORS).doc(row._id).remove()
  } catch (err) {}
  if (!list.length) return ok({ sent: false, count: 0, reason: 'no-error' })
  if (!webhook) return fail(500, '未配置企业微信机器人 webhook：请在 cloudfunctions/monitor/config.local.js 写 { webhook: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..." } 或配置环境变量 WECOM_WEBHOOK')
  const state = await readState()
  const lastKey = state.lastKey || ''
  const signature = list.map((x) => x.fn + ':' + String(x.msg || '').slice(0, 40)).sort().join('|')
  if (lastKey === signature && Date.now() - (state.lastAt || 0) < DEDUPE_WINDOW_MS) {
    return ok({ sent: false, count: list.length, reason: 'dedupe' })
  }
  const markdown = buildMarkdown(list)
  const sent = await postWecom(webhook, markdown)
  if (!sent.ok) return fail(500, '企业微信发送失败: ' + String(sent.errmsg || '').slice(0, 120))
  for (const row of list) {
    try { await db.collection(COL_ERRORS).doc(row._id).update({ data: { sent: true, sentAt: Date.now() } }) } catch (err) {}
  }
  await writeState({ lastKey: signature, lastAt: Date.now(), lastCount: list.length })
  return ok({ sent: true, count: list.length })
}
// 手动测试：发一条固定内容，确认机器人可达
async function test() {
  const webhook = getWebhook()
  if (!webhook) return fail(500, '未配置企业微信机器人 webhook')
  const sent = await postWecom(webhook, '## 丝物手记 · 告警自检\n> 收到这条说明企业微信群机器人已接通。\n> 时间：' + new Date(Date.now() + 8 * 3600000).toISOString().replace('T', ' ').slice(0, 19) + '\n')
  if (!sent.ok) return fail(500, '企业微信发送失败: ' + String(sent.errmsg || '').slice(0, 120))
  return ok({ sent: true })
}
// 状态查询：给开发者后台/控制台用，不发送消息
async function status() {
  const webhook = getWebhook()
  let pending = 0
  let total = 0
  try {
    pending = (await db.collection(COL_ERRORS).where({ sent: false }).count()).total
    total = (await db.collection(COL_ERRORS).count()).total
  } catch (err) {}
  return ok({ configured: !!webhook, pending: pending, total: total, checkWindowMinutes: CHECK_WINDOW_MS / 60000 })
}
// 首次初始化：创建 ops_errors / ops_state 两个集合（已存在时忽略报错）
async function init() {
  const created = []
  for (const name of [COL_ERRORS, COL_STATE]) {
    try {
      await db.createCollection(name)
      created.push(name)
    } catch (err) {}
  }
  return ok({ created: created })
}
// 拉取模式：把未发送异常原样交给外部（本机 DSH 值守脚本 / 任意巡检查询方），不在这里发送
async function fetchAlerts(input) {
  if (!authorized(input)) return fail(401, 'token 不正确，或未配置 config.local.js 的 token / 环境变量 MONITOR_TOKEN')
  const since = Date.now() - CHECK_WINDOW_MS
  let list = []
  try {
    const res = await db.collection(COL_ERRORS).where({ sent: false, at: db.command.gt(since) })
      .orderBy('at', 'desc').limit(50).get()
    list = res.data || []
  } catch (err) {
    return fail(500, '读取 ops_errors 失败（集合可能还未创建）: ' + String(err && err.message || err).slice(0, 120))
  }
  return ok({
    pending: list.length,
    serverTime: Date.now(),
    windowMinutes: CHECK_WINDOW_MS / 60000,
    markdown: buildMarkdown(list),
    alerts: list.map((x) => ({
      id: x._id,
      fn: x.fn,
      action: String(x.action || ''),
      msg: String(x.msg || '').slice(0, 200),
      at: x.at
    }))
  })
}
// 确认送达：外部把告警投递成功后回执，避免重复提醒
async function ack(input) {
  if (!authorized(input)) return fail(401, 'token 不正确，或未配置 config.local.js 的 token / 环境变量 MONITOR_TOKEN')
  const body = input.body ? safeJson(input.body) : {}
  const ids = Array.isArray(input.ids) ? input.ids : (Array.isArray(body.ids) ? body.ids : [])
  let acked = 0
  for (const id of ids.slice(0, 50)) {
    try {
      await db.collection(COL_ERRORS).doc(String(id)).update({ data: { sent: true, sentAt: Date.now(), by: 'pull' } })
      acked += 1
    } catch (err) {}
  }
  return ok({ acked: acked, requested: ids.length })
}
/**
 * 自检用：造一条测试异常写入 ops_errors，并立即跑一次巡检，
 * 用于验证「写异常 → 聚合 → 推送企业微信」整条链路。
 * 只写 fn='monitor'、action='__selftest' 的记录，便于事后清理。
 */
async function fakeError() {
  const now = Date.now()
  await db.collection(COL_ERRORS).add({
    data: {
      _openid: 'system',
      fn: 'monitor',
      action: '__selftest',
      msg: 'SELF TEST：这是一条用于验证告警链路的测试异常，看到即说明机器人工作正常。',
      at: now,
      sent: false
    }
  })
  return check()
}

/**
 * 清理自检产生的测试异常记录（action = '__selftest'），避免污染巡检结果。
 */
async function clearTest() {
  const res = await db.collection(COL_ERRORS).where({ action: '__selftest' }).remove()
  const removed = (res && res.stats && res.stats.removed) || 0
  return { removed: removed }
}

const HANDLERS = { check: check, test: test, status: status, init: init, fetch: fetchAlerts, ack: ack, fakeError: fakeError, clearTest: clearTest }
/**
 * 云函数入口：定时触发直接巡检；手动调用按 action 分发
 * @param {object} event 定时器事件或 { action }
 * @returns {Promise<object>} 统一响应
 */
exports.main = async function (event) {
  const input = event || {}
  // HTTP 访问服务调用时，action/ids/token 可能只在 body 里（POST + JSON），补一层兜底
  if (input.body) {
    const parsed = safeJson(input.body)
    if (!input.action && parsed.action) input.action = parsed.action
    if (!input.ids && parsed.ids) input.ids = parsed.ids
    if (!input.token && parsed.token) input.token = parsed.token
  }
  const isTimer = input.Type === 'Timer' || input.TriggerName || input.type === 'timer'
  if (isTimer) return check()
  const action = String(input.action || 'check').slice(0, 20)
  const handler = Object.prototype.hasOwnProperty.call(HANDLERS, action) ? HANDLERS[action] : null
  if (!handler) return fail(400, '未知操作')
  try {
    return await handler()
  } catch (err) {
    console.error('[monitor] action=' + action + ' 执行失败 err=' + String(err && err.message || err))
    throw err
  }
}
