// 云函数：subscribe —— 订阅消息授权保存 + 定时提醒发送
// 依赖：云开发订阅消息（openapi.subscribeMessage.send），需在小程序后台申请模板并把模板 ID 配到环境变量。
const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const COL_SUBSCRIPTIONS = 'subscriptions'
const COL_QUOTA = 'subscribe_sent'
const COL_STOCKINGS = 'stockings'

/** 每种提醒对应的模板 ID（在云开发控制台 → 云函数 subscribe → 环境变量里配置） */
function templateOf(kind) {
  const map = {
    wash: process.env.TEMPLATE_WASH || '',
    idle: process.env.TEMPLATE_IDLE || '',
    feedback: process.env.TEMPLATE_FEEDBACK || ''
  }
  return map[kind] || ''
}

function nowIso() {
  return new Date().toISOString()
}

function todayKey() {
  const now = new Date(Date.now() + 8 * 3600 * 1000)
  return now.toISOString().slice(0, 10)
}

/** 保存用户授权：同一个人只保留一条，授权列表全量覆盖 */
async function save(openid, event) {
  const tmplIds = Array.isArray(event.tmplIds) ? event.tmplIds.filter(Boolean).slice(0, 8) : []
  const granted = event.granted && typeof event.granted === 'object' ? event.granted : {}
  if (!tmplIds.length) throw new Error('缺少模板 ID')
  const doc = {
    _openid: openid,
    tmplIds: tmplIds,
    granted: granted,
    scene: String(event.scene || '').slice(0, 40),
    updatedAt: nowIso()
  }
  const existed = await db.collection(COL_SUBSCRIPTIONS).where({ _openid: openid }).limit(1).get()
  if (existed.data.length) {
    await db.collection(COL_SUBSCRIPTIONS).doc(existed.data[0]._id).update({ data: doc })
    return { updated: true }
  }
  await db.collection(COL_SUBSCRIPTIONS).add({ data: doc })
  return { created: true }
}

/** 当天是否已给该 openid 发过这类提醒（每天最多一条） */
async function sentToday(openid, kind, dateKey) {
  const res = await db
    .collection(COL_QUOTA)
    .where({ _openid: openid, kind: kind, date: dateKey })
    .limit(1)
    .get()
  return res.data.length > 0
}

async function markSent(openid, kind, dateKey, ok, err) {
  await db.collection(COL_QUOTA).add({
    data: {
      _openid: openid,
      kind: kind,
      date: dateKey,
      ok: !!ok,
      err: String(err || '').slice(0, 120),
      createdAt: nowIso()
    }
  })
}

/** 发一条订阅消息：data 直接透传给微信，按模板字段填好即可 */
async function send(openid, kind, event) {
  const templateId = templateOf(kind)
  if (!templateId) return { skipped: 'template-missing', kind: kind }
  const dateKey = todayKey()
  if (await sentToday(openid, kind, dateKey)) return { skipped: 'already-sent-today', kind: kind }
  try {
    await cloud.openapi.subscribeMessage.send({
      touser: openid,
      templateId: templateId,
      page: String(event.page || 'pages/index/index').slice(0, 100),
      miniprogramState: event.miniprogramState || 'formal',
      lang: 'zh_CN',
      data: event.data || {}
    })
    await markSent(openid, kind, dateKey, true)
    return { sent: true, kind: kind }
  } catch (err) {
    const code = String((err && err.errCode) || (err && err.errCode === 0 ? 0 : '') || (err && err.errMsg) || err)
    await markSent(openid, kind, dateKey, false, code)
    return { sent: false, kind: kind, error: code.slice(0, 120) }
  }
}

/** 待洗提醒目标：有 NEED_WASH 档案的用户 */
async function washTargets() {
  const res = await db
    .collection(COL_STOCKINGS)
    .where({ deleted: _.neq(true), state: 'NEED_WASH' })
    .field({ _openid: true, brand: true, color: true })
    .limit(1000)
    .get()
  const map = {}
  res.data.forEach(function (row) {
    if (!row._openid) return
    if (!map[row._openid]) map[row._openid] = { count: 0, sample: '' }
    map[row._openid].count += 1
    if (!map[row._openid].sample) map[row._openid].sample = (row.brand || '') + '·' + (row.color || '')
  })
  return map
}

/** 久未穿目标：IN_USE 且 lastWorn 超过 n 天（或从未穿过） */
async function idleTargets(days) {
  const limitIso = new Date(Date.now() - days * 86400000).toISOString()
  const res = await db
    .collection(COL_STOCKINGS)
    .where({ deleted: _.neq(true), state: 'IN_USE' })
    .field({ _openid: true, brand: true, color: true, lastWorn: true })
    .limit(1000)
    .get()
  const map = {}
  res.data.forEach(function (row) {
    if (!row._openid) return
    const last = String(row.lastWorn || '')
    if (last && last > limitIso) return
    if (!map[row._openid]) map[row._openid] = { count: 0, sample: '' }
    map[row._openid].count += 1
    if (!map[row._openid].sample) map[row._openid].sample = (row.brand || '') + '·' + (row.color || '')
  })
  return map
}

/** 定时任务入口：给每个符合条件的用户发提醒（每人每天每条最多一次） */
async function remind(event) {
  const days = Math.max(7, Math.min(365, Number(event.days) || 60))
  const result = { wash: [], idle: [] }
  const wash = await washTargets()
  for (const openid of Object.keys(wash)) {
    const info = wash[openid]
    result.wash.push(
      await send(openid, 'wash', {
        page: 'pages/bills/bills?state=NEED_WASH',
        data: {
          thing1: { value: '待洗 ' + info.count + ' 条' },
          thing2: { value: info.sample.slice(0, 20) || '衣橱里的丝袜' },
          thing3: { value: '洗完记得标记哦' }
        }
      })
    )
  }
  const idle = await idleTargets(days)
  for (const openid of Object.keys(idle)) {
    const info = idle[openid]
    result.idle.push(
      await send(openid, 'idle', {
        page: 'pages/bills/bills',
        data: {
          thing1: { value: days + ' 天没穿 ' + info.count + ' 条' },
          thing2: { value: info.sample.slice(0, 20) || '衣橱里的丝袜' },
          thing3: { value: '今天换一条？' }
        }
      })
    )
  }
  return result
}

const HANDLERS = { save: save, send: send, remind: remind }

exports.main = async function (event) {
  const wxContext = cloud.getWXContext()
  const openid = wxContext.OPENID || ''
  const action = String((event && event.action) || '')
  const handler = Object.prototype.hasOwnProperty.call(HANDLERS, action) ? HANDLERS[action] : null
  if (!handler) return { code: 400, msg: '未知 action：' + action }
  try {
    let data
    if (action === 'save') {
      if (!openid) return { code: 401, msg: '缺少用户身份' }
      data = await save(openid, event)
    } else if (action === 'send') {
      // 只允许给自己发；批量/定时走 remind
      if (!openid) return { code: 401, msg: '缺少用户身份' }
      data = await send(openid, String(event.kind || ''), event)
    } else {
      data = await remind(event)
    }
    return { code: 0, data: data }
  } catch (err) {
    return { code: 500, msg: String((err && err.message) || err) }
  }
}
