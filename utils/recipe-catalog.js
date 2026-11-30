const api = require('./api.js')
const { KEYS } = require('./storage.js')
const { enrichFood } = require('./food-profile.js')
const MAX_CHUNK_BYTES = 500 * 1024
const MAX_CATALOG_BYTES = 8 * 1024 * 1024

function cacheKey(base = api.getBaseUrl()) {
  return `${KEYS.recipeCatalogCache}:${base}`
}

function strings(value) {
  return Array.isArray(value) ? value.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim()) : []
}

function recipeMealRole(recipe) {
  const roles = ['主食', '菜肴', '汤品', '甜品', '饮品']
  if (roles.includes(recipe.mealRole)) return recipe.mealRole
  // Older teaching recipes have explicit role tags rather than mealRole.
  // Ambiguous source categories such as 早餐/汤粥 are not guessed from names.
  const categoryRole = { '主食': '主食', '甜品': '甜品', '饮品': '饮品' }[recipe.sourceCategory]
  if (categoryRole) return categoryRole
  const tags = strings(recipe.tags)
  for (const [role, labels] of [['主食', ['主食']], ['汤品', ['汤', '汤品']], ['甜品', ['甜品']], ['饮品', ['饮品', '饮料']]]) {
    if (labels.some(label => tags.includes(label))) return role
  }
  return '菜肴'
}

function utf8Bytes(value) {
  let size = 0
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 0x80) size++
    else if (code < 0x800) size += 2
    else if (code >= 0xd800 && code <= 0xdbff && value.charCodeAt(index + 1) >= 0xdc00 && value.charCodeAt(index + 1) <= 0xdfff) { size += 4; index++ }
    else size += 3
  }
  return size
}

function validChunkKeys(saved, base) {
  const prefix = `${cacheKey(base)}:chunk:`
  return saved && saved.version === 2 && saved.base === base && typeof saved.generation === 'string' && /^[a-z0-9-]+$/.test(saved.generation) &&
    Array.isArray(saved.chunks) && saved.chunks.every((name, index) => name === `${prefix}${saved.generation}:${index}`)
}

function writeSnapshot(snapshot, context) {
  const { base, items } = snapshot
  const manifestKey = cacheKey(base)
  const previous = wx.getStorageSync(manifestKey)
  const generation = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
  // Leave space for the envelope; UTF-8 size accounts for Chinese text and emoji.
  const overhead = utf8Bytes(JSON.stringify({ base, generation, index: 99999, items: [] }))
  const limit = MAX_CHUNK_BYTES - overhead - 4
  const batches = []
  let current = [], bytes = 2, totalBytes = 0
  for (const item of items) {
    const itemBytes = utf8Bytes(JSON.stringify(item))
    if (itemBytes + 2 > limit) throw new Error('单道菜谱过大，暂时无法保存离线缓存')
    if (current.length && bytes + itemBytes + 1 > limit) { batches.push(current); current = []; bytes = 2 }
    bytes += itemBytes + (current.length ? 1 : 0)
    current.push(item)
    totalBytes += itemBytes + 1
  }
  if (current.length) batches.push(current)
  if (totalBytes > MAX_CATALOG_BYTES) throw new Error('菜谱库过大，暂时无法完整保存离线缓存')
  const chunkKeys = batches.map((_, index) => `${manifestKey}:chunk:${generation}:${index}`)
  const written = []
  const manifest = { version: 2, base, generation, chunks: chunkKeys, count: items.length, revision: snapshot.revision, cachedAt: snapshot.cachedAt }
  const backup = []
  // Usually publish atomically. When two generations cannot fit, reclaim only
  // this catalog, keeping a memory backup for rollback. An interrupted process
  // may lose this disposable cache; never publish a partial snapshot.
  if (wx.getStorageInfoSync) {
    const info = wx.getStorageInfoSync()
    const needed = batches.reduce((sum, batch, index) => sum + utf8Bytes(JSON.stringify({ base, generation, index, items: batch })) + utf8Bytes(chunkKeys[index]), 0) + utf8Bytes(JSON.stringify(manifest)) + utf8Bytes(manifestKey) + 16384
    if (Number.isFinite(info.currentSize) && Number.isFinite(info.limitSize) && info.limitSize > 0 && needed > (info.limitSize - info.currentSize) * 1024) {
      const names = validChunkKeys(previous, base) ? [...previous.chunks, manifestKey] : previous && previous.base === base && Array.isArray(previous.items) ? [manifestKey] : []
      names.forEach(name => backup.push([name, wx.getStorageSync(name)]))
      const reclaimable = backup.reduce((sum, [name, value]) => sum + utf8Bytes(name) + utf8Bytes(JSON.stringify(value)), 0)
      if (needed > (info.limitSize - info.currentSize) * 1024 + reclaimable) throw new Error('本机存储空间不足，请清理空间后重试同步')
    }
  }
  try {
    api.assertContext(context)
    if (backup.length) {
      wx.removeStorageSync(manifestKey)
      backup.filter(([name]) => name !== manifestKey).forEach(([name]) => wx.removeStorageSync(name))
    }
    batches.forEach((batch, index) => {
      api.assertContext(context)
      const chunk = { base, generation, index, items: batch }
      if (utf8Bytes(JSON.stringify(chunk)) > MAX_CHUNK_BYTES) throw new Error('菜谱缓存分块过大')
      written.push(chunkKeys[index])
      wx.setStorageSync(chunkKeys[index], chunk)
    })
    api.assertContext(context)
    // Publish only complete snapshots. In low-space mode, caught write failures
    // restore the old generation from the memory backup.
    wx.setStorageSync(manifestKey, manifest)
  } catch (error) {
    written.forEach(name => { try { wx.removeStorageSync(name) } catch (_) {} })
    if (backup.length) {
      try {
        wx.removeStorageSync(manifestKey)
        backup.forEach(([name, value]) => wx.setStorageSync(name, value))
      } catch (_) {
        // If storage itself remains unavailable, leave no partial manifest.
        try { wx.removeStorageSync(manifestKey) } catch (_) {}
      }
    }
    throw error
  }
  if (validChunkKeys(previous, base)) previous.chunks.forEach(name => { try { wx.removeStorageSync(name) } catch (_) {} })
}

// Keep the backend's ingredient quantities and full steps. Missing nutrition is
// deliberately left missing; a recipe name is not a nutritional measurement.
function recipeToFood(recipe, base = api.getBaseUrl()) {
  if (!recipe || !Number.isInteger(recipe.id) || recipe.id <= 0 || typeof recipe.name !== 'string' || !recipe.name.trim()) {
    throw new Error('菜谱库数据格式不正确，请稍后重试')
  }
  const mealRole = recipeMealRole(recipe)
  const cuisineGroup = recipe.cuisineGroup === '其他菜谱' ? '其他菜谱' : '中华菜谱'
  const category = { '主食': '面食', '甜品': '甜品', '饮品': '饮料' }[mealRole] || (cuisineGroup === '其他菜谱' ? '其他' : '中餐')
  const ingredients = strings(recipe.ingredients)
  const ingredientNames = strings(recipe.ingredientNames).length ? strings(recipe.ingredientNames) : ingredients.map(value => value.replace(/[\d０-９].*$/, '').trim()).filter(Boolean)
  return enrichFood({
    ...recipe,
    id: `recipe:${recipe.id}`,
    recipeId: recipe.id,
    catalogBase: base,
    isCustom: false,
    category,
    cuisineGroup,
    originalDietType: recipe.dietType,
    dietType: ['纯素', '蛋奶素', '素食'].includes(recipe.dietType) ? '素食' : '荤食',
    emoji: recipe.emoji || '🍽️',
    desc: recipe.description || '',
    remark: recipe.source || '',
    tastes: strings(recipe.tastes),
    ingredients,
    ingredientNames,
    steps: strings(recipe.steps),
    mealRole,
    minPeople: 1,
    maxPeople: 20,
    portion: recipe.portion || null,
    nutrition: recipe.nutrition || null
  })
}

function readSnapshot(base = api.getBaseUrl()) {
  const saved = wx.getStorageSync(cacheKey(base))
  if (!saved || saved.base !== base || !Number.isFinite(saved.cachedAt)) return null
  try {
    let allItems
    if (saved.version === 2) {
      if (!validChunkKeys(saved, base) || saved.chunks.length > 64 || !Number.isInteger(saved.count) || saved.count < 0) return null
      allItems = []
      for (let index = 0; index < saved.chunks.length; index++) {
        const chunk = wx.getStorageSync(saved.chunks[index])
        if (!chunk || chunk.base !== base || chunk.generation !== saved.generation || chunk.index !== index || !Array.isArray(chunk.items)) return null
        allItems.push(...chunk.items)
      }
      if (allItems.length !== saved.count) return null
    } else {
      if (!Array.isArray(saved.items)) return null
      allItems = saved.items
    }
    const items = allItems.filter(recipe => recipe.enabled !== false)
    const foods = items.map(recipe => recipeToFood(recipe, base))
    if (new Set(foods.map(food => food.id)).size !== foods.length) return null
    return { ...saved, items, foods }
  } catch (_) { return null }
}

function clearRecipeCatalogCache(base = api.getBaseUrl()) {
  const manifestKey = cacheKey(base)
  const saved = wx.getStorageSync(manifestKey)
  wx.removeStorageSync(manifestKey)
  if (validChunkKeys(saved, base)) saved.chunks.forEach(name => wx.removeStorageSync(name))
}

function clearAllRecipeCatalogCaches() {
  if (!wx.getStorageInfoSync) { clearRecipeCatalogCache(); return }
  const prefix = `${KEYS.recipeCatalogCache}:`
  const keys = wx.getStorageInfoSync().keys || []
  keys.filter(name => {
    if (typeof name !== 'string' || !name.startsWith(prefix)) return false
    const parts = name.slice(prefix.length).split(':chunk:')
    return parts.length <= 2 && /^https?:\/\/[a-zA-Z0-9.-]+(?::\d+)?$/.test(parts[0]) &&
      (parts.length === 1 || /^[a-z0-9-]+:\d+$/.test(parts[1]))
  }).forEach(name => wx.removeStorageSync(name))
}

function getRecipeCatalog({ offline = false, fresh = false } = {}) {
  const snapshot = readSnapshot()
  if (snapshot) return {
    foods: snapshot.foods,
    sourceLabel: offline ? '统一菜谱库 · 离线可用' : fresh ? '统一菜谱库 · 已同步' : '统一菜谱库 · 已有同步副本',
    notice: offline
      ? '菜谱服务暂时无法连接，使用统一菜谱库上次同步的副本；离线期间无法获知后台下架变更。'
      : snapshot.foods.length ? fresh ? '首页与菜单共用已上架菜谱，三个推荐模式已同步。' : '使用统一菜谱库上次同步的副本；同步可获取新增、编辑和下架变更。' : '统一菜谱库暂无已上架菜谱，请先在后台上架，再同步。',
    connected: true,
    revision: snapshot.revision,
    cachedAt: snapshot.cachedAt
  }
  return {
    foods: [],
    sourceLabel: '统一菜谱库 · 尚未同步',
    notice: offline ? '菜谱服务暂时无法连接，当前设备没有可用的同步副本。请连接后同步已上架菜谱。' : '请先连接并同步菜谱库。首页与菜单共用后台已上架菜谱。',
    connected: false,
    revision: '',
    cachedAt: null
  }
}

function canRefreshAutomatically(context = api.captureContext()) {
  try { api.assertContext(context) } catch (_) { return false }
  const session = api.getSession()
  return Boolean(session && Date.parse(session.expiresAt) > Date.now() + 60000)
}

async function syncRecipeCatalog({ explicit = false, automatic = true } = {}) {
  const context = api.captureContext()
  if (!explicit && automatic && !canRefreshAutomatically(context)) return null
  if (explicit) await api.connect()
  api.assertContext(context)
  // This GET does not send local preferences, history, or body measurements.
  const result = await api.request('/api/recipe-catalog')
  api.assertContext(context)
  if (!result || !Array.isArray(result.items)) throw new Error('菜谱库数据格式不正确，请稍后重试')
  const items = result.items.filter(recipe => recipe && recipe.enabled !== false)
  const foods = items.map(recipe => recipeToFood(recipe, context.base))
  if (new Set(foods.map(food => food.id)).size !== foods.length) throw new Error('菜谱库编号重复，请稍后重试')
  const snapshot = { base: context.base, items, revision: result.revision || '', cachedAt: Date.now() }
  api.assertContext(context)
  writeSnapshot(snapshot, context)
  return getRecipeCatalog({ fresh: true })
}

module.exports = { cacheKey, recipeToFood, readSnapshot, getRecipeCatalog, canRefreshAutomatically, syncRecipeCatalog, clearRecipeCatalogCache, clearAllRecipeCatalogCaches }
