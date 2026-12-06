// cloudfunctions/achievement/index.js — 成就等级：同步本人等级 + 等级排行榜
// 设计目标：成就等级由客户端按 stats 快照本地计算（口径统一、省一次往返），
// 云端只负责把结果落库供排行榜读取；排行榜只回昵称 + 脱敏账号 + 等级，
// 不返回 openid 明文、不返回任何档案数据。
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

const COL_USERS = 'users'

// 等级上限：9 枚徽章 × 5 级（与 client/utils/achievements.js 的 MAX_LEVEL 保持一致）
const LEVEL_MAX = 45
// 排行榜长度、昵称兜底、单次扫描用户上限
const RANK_LIMIT = 20
const SCAN_LIMIT = 200
const NICKNAME_MAX = 12
const TITLE_MAX = 16

/**
 * 统一成功返回：业务码 0 + data 业务数据。
 * @param {object} data 返回给客户端的业务数据
 * @returns {{code:number, data:object}} 统一结构
 */
function ok(data) {
  return { code: 0, data: data || {} }
}

/**
 * 统一失败返回：业务码非 0 + 给用户看的提示文案。
 * @param {number} code 业务码（400 参数）
 * @param {string} msg 提示文案
 * @returns {{code:number, msg:string}} 统一结构
 */
function fail(code, msg) {
  return { code: code, msg: msg }
}

/**
 * 把 openid 脱敏成可展示的短标识（保留头 6 位与尾 4 位）。
 * @param {string} openid 微信 openid
 * @returns {string} 脱敏结果
 */
function maskOpenid(openid) {
  const raw = String(openid || '')
  if (!raw) return '匿名用户'
  if (raw.length <= 10) return raw.slice(0, 2) + '****'
  return raw.slice(0, 6) + '****' + raw.slice(-4)
}

/**
 * 把任意数值钳制到 0–LEVEL_MAX 的整数。
 * @param {*} value 任意入参
 * @returns {number} 合法等级
 */
function clampLevel(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return 0
  return Math.max(0, Math.min(LEVEL_MAX, Math.round(num)))
}

/**
 * 清洗昵称：去控制字符与首尾空白，超长截断。
 * @param {*} value 任意入参
 * @returns {string} 清洗后的昵称（可能为空串）
 */
function cleanText(value, max) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u0000-\u001F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

/**
 * 同步本人等级上榜：写入 users 集合的扁平字段。
 * 只更新已存在的用户档案（登录时由 login 云函数创建），不改昵称头像。
 * @param {object} event 入参 level / unlocked / title
 * @param {string} openid 调用者 openid
 * @returns {Promise<object>} 同步结果
 */
async function sync(event, openid) {
  const level = clampLevel(event && event.level)
  const unlocked = Math.max(0, Math.min(9, Math.round(Number(event && event.unlocked) || 0)))
  const title = cleanText(event && event.title, TITLE_MAX)
  const now = new Date().toISOString()

  const users = await db.collection(COL_USERS).where({ _openid: openid }).limit(1).get()
  if (!users.data || !users.data.length) {
    // 没登录过就没有档案，不凭空建用户；返回已接收，避免客户端反复重试
    return ok({ saved: false, level: level })
  }

  const patch = {
    achLevel: level,
    achUnlocked: unlocked,
    achTitle: title,
    achUpdatedAt: now
  }
  await db.collection(COL_USERS).doc(users.data[0]._id).update({ data: patch })
  return ok({ saved: true, level: level })
}

/**
 * 等级排行榜：按 achLevel 降序取前 N 名，并给出本人名次。
 * 并列时按 achUnlocked 降序、achUpdatedAt 升序（先达成的排前面）。
 * 说明：不依赖数据库排序/复合索引——一次性读回用户列表后在内存里排序，
 * 用户量级（几十到几百）足够，也避免索引没建时报错。
 * @param {object} event 入参 limit（可选，上限 RANK_LIMIT）
 * @param {string} openid 调用者 openid
 * @returns {Promise<object>} { list, myRank, total, me }
 */
async function rank(event, openid) {
  const limit = Math.max(1, Math.min(RANK_LIMIT, Math.round(Number(event && event.limit) || RANK_LIMIT)))
  const res = await db.collection(COL_USERS)
    .field({ _openid: true, nickname: true, achLevel: true, achUnlocked: true, achUpdatedAt: true })
    .limit(SCAN_LIMIT)
    .get()

  const rows = ((res && res.data) || []).filter(function (row) {
    return clampLevel(row.achLevel) > 0
  })
  rows.sort(function (a, b) {
    const la = clampLevel(a.achLevel)
    const lb = clampLevel(b.achLevel)
    if (la !== lb) return lb - la
    const ua = Number(a.achUnlocked) || 0
    const ub = Number(b.achUnlocked) || 0
    if (ua !== ub) return ub - ua
    return String(a.achUpdatedAt || '').localeCompare(String(b.achUpdatedAt || ''))
  })

  // 本人名次：在完整榜单里的下标 + 1；不在榜内则为 0
  let myRank = 0
  rows.forEach(function (row, index) {
    if (row._openid === openid) myRank = index + 1
  })

  const me = rows.filter(function (row) { return row._openid === openid })[0] || null
  const list = rows.slice(0, limit).map(function (row) {
    return {
      nickname: cleanText(row.nickname, NICKNAME_MAX) || '',
      maskedOpenid: maskOpenid(row._openid),
      level: clampLevel(row.achLevel),
      unlocked: Math.max(0, Math.min(9, Math.round(Number(row.achUnlocked) || 0))),
      mine: row._openid === openid
    }
  })

  return ok({
    list: list,
    myRank: myRank,
    total: rows.length,
    me: me ? { level: clampLevel(me.achLevel), unlocked: Number(me.achUnlocked) || 0 } : null
  })
}

// 动作白名单：用 hasOwnProperty 判断，避免原型链上的属性被当成 action
const HANDLERS = {
  sync: sync,
  rank: rank
}

/**
 * 云函数入口：校验 openid 后按 action 分发。
 * @param {object} event 小程序入参（含 action）
 * @returns {Promise<object>} 统一结构
 */
exports.main = async function (event) {
  const OPENID = (cloud.getWXContext() || {}).OPENID
  if (!OPENID) return fail(403, '请先登录后再查看成就')
  const action = String((event && event.action) || 'rank')
  if (!Object.prototype.hasOwnProperty.call(HANDLERS, action)) return fail(400, '不支持的操作类型')
  try {
    return await HANDLERS[action](event || {}, OPENID)
  } catch (err) {
    // 集合未创建等异常统一兜底，避免客户端 500 后反复重试
    return fail(500, (err && err.errMsg) || '成就服务暂时不可用')
  }
}
