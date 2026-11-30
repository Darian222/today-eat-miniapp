const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function client() {
  const root = path.resolve(__dirname, '..'), storage = new Map(), requests = [], modules = new Map()
  let handler = options => options.fail()
  const wx = {
    getStorageSync: key => storage.get(key) || '',
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    request: options => { requests.push(options); handler(options) },
    showModal() { assert.fail('Background catalog refresh must not request login consent') }
  }
  function load(filename) {
    const full = path.resolve(root, filename)
    if (full === path.join(root, 'utils/service-config.js')) return { baseUrl: 'http://127.0.0.1:3000', allowDevelopmentOverride: true }
    if (modules.has(full)) return modules.get(full)
    const module = { exports: {} }
    vm.runInNewContext(fs.readFileSync(full, 'utf8'), { module, wx, require: name => load(path.resolve(path.dirname(full), name)) }, { filename: full })
    modules.set(full, module.exports)
    return module.exports
  }
  const api = load('utils/api.js'), catalog = load('utils/recipe-catalog.js')
  function authorize(base = api.getBaseUrl()) {
    const prefix = `recipe-cloud:${base}:`
    storage.set(`${prefix}session`, { user: { id: 1 }, authMode: 'guest', token: 'test-token', expiresAt: new Date(Date.now() + 3600000).toISOString() })
    storage.set(`${prefix}consent-guest-v3`, true)
  }
  return { wx, storage, requests, api, catalog, authorize, handle: fn => { handler = fn } }
}

function recipe(id = 1, extra = {}) {
  return { id, name: '菌菇鸡肉饭', cuisine: '家常菜', spicyLevel: 0, dietType: '荤食', mealRole: '主食', enabled: true,
    ingredients: ['鸡胸肉200克', '鲜香菇100克', '米饭300克'], steps: ['鸡肉切块，配菜洗净切片。', '将鸡肉完全加热熟透，加入香菇及米饭炒匀。'],
    servings: 2, tastes: ['清淡'], description: '完整菜谱', ...extra }
}

function respond(c, items, revision = 'revision-a') {
  c.handle(options => options.success({ statusCode: 200, data: { items, revision, source: 'backend' } }))
}

test('没有有效会话和当前版本同意时不自动发请求、弹登录或发送本地身体资料', async () => {
  const c = client()
  assert.equal(await c.catalog.syncRecipeCatalog(), null)
  assert.equal(c.requests.length, 0)
  assert.equal(c.catalog.getRecipeCatalog().sourceLabel, '统一菜谱库 · 尚未同步')
  assert.equal(c.catalog.getRecipeCatalog().foods.length, 0)
  assert.match(c.catalog.getRecipeCatalog().notice, /请先连接并同步/)
  c.authorize()
  const consent = `recipe-cloud:${c.api.getBaseUrl()}:consent-guest-v3`
  c.storage.delete(consent)
  assert.equal(await c.catalog.syncRecipeCatalog(), null)
  c.authorize()
  c.storage.set(`recipe-cloud:${c.api.getBaseUrl()}:reconnect-required`, true)
  assert.equal(await c.catalog.syncRecipeCatalog(), null)
  assert.equal(c.requests.length, 0)
})

test('损坏或已要求重连的会话不用于后台同步，也不弹出登录说明', async () => {
  const c = client(), sessionKey = `recipe-cloud:${c.api.getBaseUrl()}:session`
  for (const patch of [{ user: null }, { user: { id: 0 } }, { token: '' }, { authMode: 'unknown' }, { expiresAt: 'invalid' }]) {
    c.authorize()
    c.storage.set(sessionKey, { ...c.storage.get(sessionKey), ...patch })
    assert.equal(c.api.getSession(), null)
    assert.equal(await c.catalog.syncRecipeCatalog(), null)
  }
  assert.equal(c.requests.length, 0)
})

test('已同意会话只GET已上架库，完整用量和步骤保留且不推算缺失营养', async () => {
  const c = client()
  c.authorize()
  respond(c, [recipe(), recipe(2, { dietType: '纯素', ingredients: ['豆腐300克'], mealRole: '菜肴' }), recipe(3, { enabled: false })])
  const state = await c.catalog.syncRecipeCatalog()
  assert.equal(c.requests.length, 1)
  assert.match(c.requests[0].url, /\/api\/recipe-catalog$/)
  assert.equal(c.requests[0].method, 'GET')
  assert.equal(c.requests[0].data, undefined)
  assert.equal(state.foods.length, 2)
  assert.equal(state.foods[0].id, 'recipe:1')
  assert.equal(state.foods[0].recipeId, 1)
  assert.equal(state.foods[0].category, '面食')
  assert.equal(state.foods[0].ingredients[0], '鸡胸肉200克')
  assert.equal(state.foods[0].ingredientNames[0], '鸡胸肉')
  assert.equal(state.foods[0].steps.length, 2)
  assert.equal(state.foods[0].nutrition, null)
  assert.equal(state.foods[0].portion, null)
  assert.equal(state.foods[1].dietType, '素食')
  assert.equal(state.foods[1].originalDietType, '纯素')
  assert.equal(c.catalog.readSnapshot().items[0].id, 1)
  assert.equal(state.sourceLabel, '统一菜谱库 · 已同步')
  assert.match(c.catalog.getRecipeCatalog().sourceLabel, /同步副本/)
})

test('刷新覆盖已下架内容，统一菜谱库空快照保持空候选', async () => {
  const c = client()
  c.authorize()
  respond(c, [recipe(1), recipe(2)])
  await c.catalog.syncRecipeCatalog()
  respond(c, [recipe(2)], 'revision-b')
  assert.deepEqual(Array.from((await c.catalog.syncRecipeCatalog()).foods, item => item.id), ['recipe:2'])
  respond(c, [], 'revision-empty')
  await c.catalog.syncRecipeCatalog()
  const state = c.catalog.getRecipeCatalog()
  assert.equal(state.foods.length, 0)
  assert.equal(state.connected, true)
  assert.match(state.notice, /暂无已上架/)
  assert.equal(state.revision, 'revision-empty')
})

test('缓存按服务地址隔离，网络失败读取上次成功快照并声明离线下架边界', async () => {
  const c = client()
  c.authorize()
  respond(c, [recipe()])
  await c.catalog.syncRecipeCatalog()
  const originalBase = c.api.getBaseUrl()
  c.api.setBaseUrl('http://127.0.0.1:3100')
  assert.equal(c.catalog.readSnapshot(), null)
  assert.equal(c.catalog.getRecipeCatalog().foods.length, 0)
  assert.equal(c.catalog.getRecipeCatalog().connected, false)
  c.api.setBaseUrl(originalBase)
  c.handle(options => options.fail())
  await assert.rejects(c.catalog.syncRecipeCatalog(), /无法连接菜谱服务/)
  const state = c.catalog.getRecipeCatalog({ offline: true })
  assert.equal(state.foods[0].id, 'recipe:1')
  assert.match(state.sourceLabel, /统一菜谱库 · 离线可用/)
  assert.match(state.notice, /无法获知后台下架/)
})

for (const change of ['base', 'forget']) {
  test(`请求途中${change === 'base' ? '切换地址' : '退出并删除在线会话'}不能把迟到的响应写入缓存`, async () => {
    const c = client()
    c.authorize()
    let deliver, started
    const ready = new Promise(resolve => { started = resolve })
    c.handle(options => { deliver = options; started() })
    const pending = c.catalog.syncRecipeCatalog()
    await ready
    const before = c.api.getBaseUrl()
    if (change === 'base') c.api.setBaseUrl('http://127.0.0.1:3100')
    else c.api.forget()
    deliver.success({ statusCode: 200, data: { items: [recipe()], revision: 'late' } })
    await assert.rejects(pending, /登录状态或服务地址已改变/)
    assert.equal(c.storage.has(c.catalog.cacheKey(before)), false)
    assert.equal(c.catalog.readSnapshot(), null)
  })
}

test('错误数据或重复ID不覆盖上次成功缓存，已有营养保留实际份量计算口径', async () => {
  const c = client()
  c.authorize()
  const portion = { grams: 700, servings: 2, label: '整份' }
  const nutrition = { energyKcal: 800, proteinG: 50, fatG: 20, carbsG: 90, fiberG: 8, sodiumMg: 1000, estimated: true, source: '配方估算' }
  respond(c, [recipe(1, { portion, nutrition })])
  const success = await c.catalog.syncRecipeCatalog()
  assert.equal(success.foods[0].portion.servings, 2)
  assert.equal(success.foods[0].nutrition.energyKcal, 800)
  respond(c, [recipe(2), recipe(2)])
  await assert.rejects(c.catalog.syncRecipeCatalog(), /编号重复/)
  assert.equal(c.catalog.readSnapshot().items[0].id, 1)
  c.handle(options => options.success({ statusCode: 200, data: { items: {} } }))
  await assert.rejects(c.catalog.syncRecipeCatalog(), /数据格式/)
  assert.equal(c.catalog.readSnapshot().revision, 'revision-a')
})

test('大中华菜谱库按UTF8大小分块、manifest最后发布，替换后只清理同地址旧分块', async () => {
  const c = client()
  c.authorize()
  const large = Array.from({ length: 4 }, (_, index) => recipe(index + 1, { description: '中华菜谱详细制作说明。'.repeat(10000) }))
  respond(c, large)
  await c.catalog.syncRecipeCatalog()
  const first = c.storage.get(c.catalog.cacheKey())
  assert.equal(first.version, 2)
  assert.ok(first.chunks.length > 1)
  for (const key of first.chunks) assert.ok(Buffer.byteLength(JSON.stringify(c.storage.get(key)), 'utf8') <= 500 * 1024)
  assert.equal(c.catalog.readSnapshot().items.length, 4)
  const unrelated = 'recipe-cloud:another-base:private-data'
  c.storage.set(unrelated, { keep: true })
  respond(c, [recipe(7)], 'small-replacement')
  await c.catalog.syncRecipeCatalog()
  assert.equal(c.catalog.readSnapshot().items[0].id, 7)
  for (const key of first.chunks) assert.equal(c.storage.has(key), false)
  assert.equal(c.storage.get(unrelated).keep, true)
  respond(c, [], 'empty')
  await c.catalog.syncRecipeCatalog()
  assert.equal(c.storage.get(c.catalog.cacheKey()).chunks.length, 0)
  assert.equal(c.catalog.readSnapshot().items.length, 0)
})

test('分块写入失败保留旧快照，清理未发布分块；缺块或串块不能拼成另一份菜库', async () => {
  const c = client()
  c.authorize()
  respond(c, [recipe(1)])
  await c.catalog.syncRecipeCatalog()
  const beforeKeys = [...c.storage.keys()]
  const originalSet = c.storage.set.bind(c.storage)
  let writes = 0
  c.storage.set = (key, value) => {
    if (key.includes(':chunk:') && ++writes === 2) throw new Error('storage quota exceeded')
    return originalSet(key, value)
  }
  respond(c, Array.from({ length: 3 }, (_, index) => recipe(index + 10, { description: '中华菜谱详细制作说明。'.repeat(10000) })))
  await assert.rejects(c.catalog.syncRecipeCatalog(), /quota/)
  c.storage.set = originalSet
  assert.deepEqual([...c.storage.keys()], beforeKeys)
  assert.equal(c.catalog.readSnapshot().items[0].id, 1)
  const saved = c.storage.get(c.catalog.cacheKey())
  const chunk = c.storage.get(saved.chunks[0])
  c.storage.delete(saved.chunks[0])
  assert.equal(c.catalog.readSnapshot(), null)
  c.storage.set(saved.chunks[0], { ...chunk, generation: 'another-generation' })
  assert.equal(c.catalog.readSnapshot(), null)
  c.storage.set(saved.chunks[0], chunk)
  assert.equal(c.catalog.readSnapshot().items[0].id, 1)
})

test('早期单快照缓存仍可读取；损坏manifest不会删除其他缓存key', async () => {
  const c = client(), base = c.api.getBaseUrl()
  c.storage.set(c.catalog.cacheKey(), { base, items: [recipe()], revision: 'legacy', cachedAt: Date.now() })
  assert.equal(c.catalog.readSnapshot().revision, 'legacy')
  c.storage.set('unrelated-key', 'keep')
  c.storage.set(c.catalog.cacheKey(), { version: 2, base, generation: 'unsafe', chunks: ['unrelated-key'], count: 1, cachedAt: Date.now() })
  assert.equal(c.catalog.readSnapshot(), null)
  c.authorize()
  respond(c, [])
  await c.catalog.syncRecipeCatalog()
  assert.equal(c.storage.get('unrelated-key'), 'keep')
})

test('旧32道教学菜谱的明确主食与汤标签兼容，无角色时不从早餐或菜名猜测', async () => {
  const c = client()
  const { seedRecipes } = await import('../server/src/seed-recipes.js')
  const rice = c.catalog.recipeToFood(seedRecipes.find(item => item.name === '扬州炒饭'))
  assert.equal(rice.mealRole, '主食')
  assert.equal(rice.category, '面食')
  for (const name of ['冬瓜虾仁汤', '西红柿菌菇汤', '紫菜蛋花汤']) {
    assert.equal(c.catalog.recipeToFood(seedRecipes.find(item => item.name === name)).mealRole, '汤品')
  }
  assert.equal(c.catalog.recipeToFood(recipe(20, { mealRole: undefined, sourceCategory: '饮品' })).category, '饮料')
  assert.equal(c.catalog.recipeToFood(recipe(21, { mealRole: undefined, sourceCategory: '甜品' })).category, '甜品')
  assert.equal(c.catalog.recipeToFood(recipe(22, { name: '早餐饮品', mealRole: undefined, sourceCategory: '早餐' })).mealRole, '菜肴')
  assert.equal(c.catalog.recipeToFood(recipe(23, { name: '粥', mealRole: undefined, sourceCategory: '汤粥' })).mealRole, '菜肴')
  assert.equal(c.catalog.recipeToFood(recipe(24, { mealRole: '汤品', tags: ['主食'], sourceCategory: '主食' })).mealRole, '汤品')
  assert.equal(rice.nutrition, null)
})

test('删除当前地址快照只清理其合法分块，旧单快照兼容，不删除其他个人数据', async () => {
  const c = client(), firstBase = c.api.getBaseUrl()
  c.authorize()
  respond(c, [recipe()])
  await c.catalog.syncRecipeCatalog()
  const manifest = c.storage.get(c.catalog.cacheKey())
  const otherBase = 'http://127.0.0.1:3100'
  c.storage.set(c.catalog.cacheKey(otherBase), { base: otherBase, items: [recipe(9)], cachedAt: Date.now() })
  c.storage.set('today-eat-what-body-profile-v1', { heightCm: 170 })
  c.catalog.clearRecipeCatalogCache()
  assert.equal(c.catalog.readSnapshot(firstBase), null)
  for (const name of manifest.chunks) assert.equal(c.storage.has(name), false)
  assert.equal(c.catalog.readSnapshot(otherBase).items[0].id, 9)
  assert.equal(c.storage.get('today-eat-what-body-profile-v1').heightCm, 170)
  c.catalog.clearRecipeCatalogCache(otherBase)
  assert.equal(c.catalog.readSnapshot(otherBase), null)
  c.storage.set(c.catalog.cacheKey(firstBase), { version: 2, base: firstBase, generation: 'unsafe', chunks: ['today-eat-what-body-profile-v1'], count: 1, cachedAt: Date.now() })
  c.catalog.clearRecipeCatalogCache()
  assert.equal(c.storage.get('today-eat-what-body-profile-v1').heightCm, 170)
})

test('清理全部菜谱同步副本仅操作保留命名空间内合法地址和分块，不清用户资料', () => {
  const c = client(), base = c.api.getBaseUrl(), key = c.catalog.cacheKey(base)
  const other = c.catalog.cacheKey('http://127.0.0.1:3100')
  for (const name of [key, `${key}:chunk:valid-generation:0`, other, `${other}:chunk:valid-other:1`]) c.storage.set(name, {})
  const unrelated = ['today-eat-what-favorites', 'today-eat-what-body-profile-v1', `${key}:chunk:unsafe/value:0`, `${key}:not-a-cache-key`, 'other-recipe-catalog:http://127.0.0.1:3000']
  for (const name of unrelated) c.storage.set(name, 'keep')
  c.catalog.clearAllRecipeCatalogCaches()
  assert.equal(c.storage.has(key), false)
  assert.equal(c.storage.has(`${key}:chunk:valid-generation:0`), false)
  assert.equal(c.storage.has(other), false)
  assert.equal(c.storage.has(`${other}:chunk:valid-other:1`), false)
  for (const name of unrelated) assert.equal(c.storage.get(name), 'keep', name)
})

function limitStorage(c, limitBytes) {
  const set = c.storage.set.bind(c.storage)
  const size = (key, value) => Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value))
  const used = () => [...c.storage].reduce((sum, [key, value]) => sum + size(key, value), 0)
  c.storage.set = (key, value) => {
    const previous = c.storage.has(key) ? size(key, c.storage.get(key)) : 0
    if (used() - previous + size(key, value) > limitBytes) throw new Error('quota exceeded')
    return set(key, value)
  }
  // Expose the same capacity information used by the production wx API.
  return () => ({ keys: [...c.storage.keys()], currentSize: used() / 1024, limitSize: limitBytes / 1024 })
}

test('容量不足以容纳两代菜谱时回收当前副本后同步，保留其他本机资料', async () => {
  const c = client(); c.authorize()
  c.wx.getStorageInfoSync = limitStorage(c, 10 * 1024 * 1024)
  c.storage.set('personal-data', { keep: true })
  const items = Array.from({ length: 300 }, (_, i) => recipe(i + 1, { description: 'x'.repeat(20000) }))
  respond(c, items, 'first'); await c.catalog.syncRecipeCatalog()
  respond(c, items.map(item => ({ ...item, name: item.name + '更新' })), 'second')
  await c.catalog.syncRecipeCatalog()
  assert.equal(c.catalog.readSnapshot().revision, 'second')
  assert.equal(c.storage.get('personal-data').keep, true)
  const keys = [...c.storage.keys()]
  const set = c.storage.set.bind(c.storage); let failed = false
  c.storage.set = (key, value) => {
    if (!failed && key.includes(':chunk:')) { failed = true; throw new Error('temporary write failure') }
    return set(key, value)
  }
  respond(c, items, 'third')
  await assert.rejects(c.catalog.syncRecipeCatalog(), /temporary write failure/)
  assert.equal(c.catalog.readSnapshot().revision, 'second')
  assert.deepEqual([...c.storage.keys()].sort(), keys.sort())
})

test('回收当前菜谱仍放不下新版本时提前拒绝，不删除旧缓存和个人资料', async () => {
  const c = client(); c.authorize()
  c.wx.getStorageInfoSync = limitStorage(c, 1024 * 1024)
  c.storage.set('personal-data', 'x'.repeat(600000))
  respond(c, [recipe()], 'old'); await c.catalog.syncRecipeCatalog()
  const before = [...c.storage.keys()]
  respond(c, [recipe(2, { description: 'x'.repeat(480000) })], 'too-large')
  await assert.rejects(c.catalog.syncRecipeCatalog(), /存储空间不足/)
  assert.equal(c.catalog.readSnapshot().revision, 'old')
  assert.deepEqual([...c.storage.keys()], before)
  assert.equal(c.storage.get('personal-data').length, 600000)
})
