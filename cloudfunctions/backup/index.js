/**
 * backup 云函数：每天把在册/报废档案导成 CSV 存进云存储「backups/」，并保留最近 30 份。
 *
 * 动作：
 *   run    —— 立即跑一次备份（管理员/测试用），返回 {fileID, cloudPath, size, rows, removed}
 *   list   —— 列出云存储里最近的备份（含大小与更新时间）
 *   clear  —— 删除全部备份（需 confirm: 'CLEAR-BACKUP'）
 * 定时触发器：config.json 里每天 03:00 自动 run 一次。
 */
const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const COL = 'stockings'
const PREFIX = 'backups/'
const KEEP = 30
const PAGE = 100

function nowMs() {
  return Date.now()
}

/** 东八区日期，用作文件名与 docId */
function todayKey(ms) {
  const stamp = new Date((ms || nowMs()) + 8 * 3600 * 1000).toISOString()
  return stamp.slice(0, 10)
}

function traceId() {
  return nowMs().toString(36) + Math.random().toString(36).slice(2, 8)
}

/** CSV 单元格转义：逗号/引号/换行都按 RFC4180 处理 */
function cell(value) {
  const text = value === null || value === undefined ? '' : String(value)
  if (!/[",\n\r]/.test(text)) return text
  return '"' + text.replace(/"/g, '""') + '"'
}

const HEADERS = [
  '档案ID',
  '品牌',
  '颜色',
  '款式',
  'D数',
  '价格',
  '状态',
  '穿着次数',
  '清洗次数',
  '损耗次数',
  '最后穿着',
  '最后清洗',
  '报废时间',
  '购买日期',
  '创建时间',
  '是否已删除'
]

/** 拉全部档案（含回收站），每页 100 */
async function fetchAll() {
  const rows = []
  for (let page = 0; page < 60; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await db
      .collection(COL)
      .orderBy('createdAt', 'asc')
      .skip(page * PAGE)
      .limit(PAGE)
      .get()
    const list = (res && res.data) || []
    for (let i = 0; i < list.length; i += 1) rows.push(list[i])
    if (list.length < PAGE) break
  }
  return rows
}

function toCsv(rows) {
  const lines = [HEADERS.join(',')]
  rows.forEach((row) => {
    lines.push(
      [
        row._id,
        row.brand,
        row.color,
        row.style,
        row.denier,
        row.price,
        row.state,
        row.wearCount,
        row.washCount,
        row.damageCount,
        row.lastWorn,
        row.lastWashed,
        row.retiredAt,
        row.purchaseDate,
        row.createdAt,
        row.deleted ? '是' : '否'
      ]
        .map(cell)
        .join(',')
    )
  })
  // BOM 让 Excel 直接按 UTF-8 打开中文不乱码
  return Buffer.from('\ufeff' + lines.join('\r\n'), 'utf8')
}

/** 列云存储里已有的备份（按文件名倒序，最多 60 个） */
async function listFiles() {
  const res = await cloud.getTempFileURL({ fileList: [] }).catch(() => null)
  void res
  // 云开发没有直接列目录的 SDK，这里用数据库索引代替：每次 run 写一条 backups 记录
  const idx = await db.collection('backups').orderBy('date', 'desc').limit(60).get()
  return ((idx && idx.data) || []).map((row) => ({
    date: row.date,
    cloudPath: row.cloudPath,
    fileID: row.fileID,
    size: row.size,
    rows: row.rows,
    createdAt: row.createdAt
  }))
}

async function run() {
  const rows = await fetchAll()
  const date = todayKey()
  const cloudPath = PREFIX + 'stockings-' + date + '.csv'
  const content = toCsv(rows)
  const uploaded = await cloud.uploadFile({ cloudPath: cloudPath, fileContent: content })
  const fileID = uploaded && uploaded.fileID ? uploaded.fileID : ''

  // 索引记录：同一天重跑覆盖
  const idxCol = db.collection('backups')
  let existed = null
  try {
    existed = await idxCol.where({ date: date }).limit(1).get()
  } catch (err) {
    try {
      await db.createCollection('backups')
    } catch (e2) {
      /* 已存在则忽略 */
    }
    existed = await idxCol.where({ date: date }).limit(1).get()
  }
  const doc = {
    date: date,
    cloudPath: cloudPath,
    fileID: fileID,
    size: content.length,
    rows: rows.length,
    createdAt: nowMs()
  }
  if (existed.data.length) {
    await idxCol.doc(existed.data[0]._id).update({ data: doc })
  } else {
    await idxCol.add({ data: doc })
  }

  // 只保留最近 KEEP 份
  const all = await listFiles()
  const stale = all.slice(KEEP)
  let removed = 0
  if (stale.length) {
    const ids = stale.map((item) => item.fileID).filter(Boolean)
    if (ids.length) {
      await cloud.deleteFile({ fileList: ids }).catch(() => null)
    }
    for (let i = 0; i < stale.length; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const one = await idxCol.where({ date: stale[i].date }).limit(1).get()
      if (one.data.length) {
        // eslint-disable-next-line no-await-in-loop
        await idxCol.doc(one.data[0]._id).remove()
        removed += 1
      }
    }
  }

  return {
    date: date,
    fileID: fileID,
    cloudPath: cloudPath,
    size: content.length,
    rows: rows.length,
    removed: removed
  }
}

async function clear(event) {
  if (!event || event.confirm !== 'CLEAR-BACKUP') {
    const err = new Error('需要二次确认：confirm = CLEAR-BACKUP')
    err.statusCode = 400
    throw err
  }
  const all = await listFiles()
  const ids = all.map((item) => item.fileID).filter(Boolean)
  if (ids.length) await cloud.deleteFile({ fileList: ids }).catch(() => null)
  const idxCol = db.collection('backups')
  for (let i = 0; i < all.length; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const one = await idxCol.where({ date: all[i].date }).limit(1).get()
    if (one.data.length) {
      // eslint-disable-next-line no-await-in-loop
      await idxCol.doc(one.data[0]._id).remove()
    }
  }
  return { removed: all.length }
}

exports.main = async (event) => {
  const isTimer = !!event && (event.Type === 'Timer' || event.type === 'Timer' || !!event.triggerName)
  const action = String((event && event.action) || (isTimer ? 'run' : ''))
  const tid = traceId()
  try {
    if (action === 'run') {
      const data = await run()
      return { code: 0, data: data, traceId: tid }
    }
    if (action === 'list') {
      const list = await listFiles()
      return { code: 0, data: { list: list, keep: KEEP, prefix: PREFIX }, traceId: tid }
    }
    if (action === 'clear') {
      const data = await clear(event)
      return { code: 0, data: data, traceId: tid }
    }
    return { code: 400, msg: '未知动作', traceId: tid }
  } catch (err) {
    console.error('[backup] 失败', action, tid, err)
    return {
      code: err && err.statusCode ? err.statusCode : 500,
      msg: (err && err.message) || '备份失败',
      traceId: tid
    }
  }
}
