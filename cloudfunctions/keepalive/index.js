// keepalive/index.js —— 云托管后台「保活 + 探活」云函数
// 背景：云托管服务在空闲时会把实例缩容到 0（控制台显示「已暂停」），
//       首个请求要等 20~30 秒冷启动，用户看到的就是「暂时连不上」。
//       本函数每 2 分钟请求一次健康检查接口，既让实例保持热态，也在真的不可用时报警。
// 触发：定时触发器（每 2 分钟）或手动调用 { action: 'check' }
const cloud = require('wx-server-sdk')
const https = require('https')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const COL_ERRORS = 'ops_errors'
// 保活目标：默认用云托管默认域名；接入自定义域名后可用环境变量 ADMIN_HEALTH_URL 覆盖
const BASE = String(process.env.ADMIN_HEALTH_URL || 'https://yuntuoguan-359581-14-1322777083.sh.run.tcloudbase.com').replace(/\/+$/, '')
const PATHS = ['/healthz', '/login']
// 冷启动可能要 20 秒以上，单次给 20 秒；失败再重试一次，两次都失败才认为真的挂了
const TIMEOUT_MS = 20000
const RETRY_DELAY_MS = 2000
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const ok = (data) => ({ code: 0, data })
/** 发一个 GET，只看状态码是否 2xx/3xx，读完即丢弃响应体 */
function probe(url, timeoutMs) {
  return new Promise((resolve) => {
    const req = https.get(url, { timeout: timeoutMs }, (res) => {
      const passed = res.statusCode >= 200 && res.statusCode < 400
      res.resume()
      resolve({ ok: passed, status: res.statusCode })
    })
    req.on('timeout', () => { req.destroy(new Error('timeout')) })
    req.on('error', (err) => resolve({ ok: false, status: 0, error: String((err && err.message) || err) }))
  })
}
/** 探活失败时写一条异常，交给 monitor 推送；同一次故障只写一条，避免刷屏 */
async function reportFailure(detail) {
  try {
    await db.collection(COL_ERRORS).add({
      data: {
        _openid: 'system',
        fn: 'keepalive',
        action: 'healthz',
        msg: '管理后台不可用：' + detail + '（云托管实例可能没被拉起，请到控制台看服务状态/重新部署）',
        at: Date.now(),
        sent: false
      }
    })
  } catch (err) {
    // ops_errors 尚未创建时忽略，不影响探活本身
  }
}
/** 探测单个路径：第一次失败等 2 秒重试一次（覆盖冷启动抖动） */
async function probeWithRetry(path) {
  let res = await probe(BASE + path, TIMEOUT_MS)
  if (res.ok) return { path: path, ok: true, status: res.status, tries: 1 }
  await sleep(RETRY_DELAY_MS)
  const retry = await probe(BASE + path, TIMEOUT_MS)
  return {
    path: path,
    ok: retry.ok,
    status: retry.status || res.status || 0,
    error: retry.ok ? '' : (retry.error || res.error || ''),
    tries: 2
  }
}
/** 依次探测各路径，全部通过才视为健康 */
async function check() {
  const results = []
  for (const path of PATHS) results.push(await probeWithRetry(path))
  const broken = results.filter((x) => !x.ok)
  if (broken.length) {
    await reportFailure(broken.map((x) => x.path + '=' + (x.status || x.error)).join(', '))
  }
  return ok({
    target: BASE,
    healthy: broken.length === 0,
    checkedAt: Date.now(),
    results: results
  })
}
exports.main = async function (event) {
  const input = event || {}
  const action = String(input.action || 'check').slice(0, 20)
  if (action !== 'check') return { code: 400, msg: '未知操作' }
  return check()
}
