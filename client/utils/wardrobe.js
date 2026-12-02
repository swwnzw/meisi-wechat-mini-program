// utils/wardrobe.js — 衣橱条目轻量读取：随机推荐 / 衣橱体检 / 「穿一条」选择
const cloudApi = require('./cloud')

const PAGE_SIZE = 50
const MAX_PAGES = 4
const TTL = 20 * 1000
let cache = {}

function fetchAll(filter) {
  const query = filter || {}
  const key = JSON.stringify(query)
  const hit = cache[key]
  if (hit && Date.now() - hit.at < TTL) return Promise.resolve(hit.items)
  const items = []
  function step(page) {
    return cloudApi.stocking('list', Object.assign({ page: page, pageSize: PAGE_SIZE }, query)).then(function (res) {
      const rows = (res && res.list) || []
      for (let i = 0; i < rows.length; i += 1) items.push(rows[i])
      if (res && res.hasMore && rows.length && page < MAX_PAGES) return step(page + 1)
      cache[key] = { at: Date.now(), items: items }
      return items
    })
  }
  return step(1)
}

// 全部在用档案（不含已报废与回收站）
function activeItems() {
  return fetchAll({ view: 'active', state: '' })
}

// 当前可以穿的档案（全新 + 可穿；待洗/损耗需要先处理）
function wearableItems() {
  return fetchAll({ view: 'active', state: ['NEW', 'IN_USE'] })
}

function pickRandom(list) {
  if (!list || !list.length) return null
  return list[Math.floor(Math.random() * list.length)]
}

// 写入之后清缓存，避免「穿一条」后还推荐同一件
function invalidate() {
  cache = {}
}

module.exports = {
  activeItems: activeItems,
  wearableItems: wearableItems,
  pickRandom: pickRandom,
  invalidate: invalidate
}
