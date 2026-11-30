const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const KEYS = { customFoods: 'legacy-custom', builtInOverrides: 'legacy-overrides', excludedFoods: 'legacy-excluded' }
const clone = value => JSON.parse(JSON.stringify(value))
const event = value => ({ detail: { value }, currentTarget: { dataset: { value, id: value } } })

function food(id, extra = {}) {
  return { id: `recipe:${id}`, recipeId: id, name: `特色菜${id}`, cuisine: id % 2 ? '川菜' : '粤菜', ingredients: ['青菜 100g', '酱油 5ml'], ingredientNames: ['青菜', '酱油'], mealRole: ['菜肴', '主食', '汤品', '甜品', '饮品'][id % 5], cookingTime: 20, enabled: true, emoji: '🍲', desc: '真实配方介绍', nutrition: null, ...extra }
}

function client(options = {}) {
  let base = 'http://server-a', epoch = 0, authorized = Boolean(options.authorized), page, network = options.network, sessionError = options.sessionError
  const snapshots = new Map(), storage = new Map(), sizes = [], patches = [], calls = [], navigations = [], notices = [], clipboard = []
  if (options.foods) snapshots.set(base, options.foods)
  const api = {
    getSession() { if (sessionError) throw sessionError; return authorized ? { authMode: 'wechat', user: { id: 1 } } : null },
    captureContext: () => ({ base, epoch }),
    assertContext(context) { if (context.base !== base || context.epoch !== epoch) { const error = new Error('context changed'); error.code = 'CLOUD_CONTEXT_CHANGED'; throw error } },
    async connect() { assert.fail('Menu must route to the login page instead of initiating authentication') },
    request() { assert.fail('Menu must use catalog synchronization without sending local data') }
  }
  const helper = {
    getRecipeCatalog({ offline = false, fresh = false } = {}) {
      const foods = snapshots.get(base)
      return { foods: foods || [], connected: Boolean(foods), sourceLabel: `统一菜谱库 · ${!foods ? '待同步' : offline ? '离线可用' : fresh ? '已同步' : '已同步'}`, notice: offline ? '显示上次同步的菜谱；离线期间无法获知后台下架变更。' : '同步后台已上架菜谱。' }
    },
    canRefreshAutomatically(context) { api.assertContext(context); return authorized },
    async syncRecipeCatalog() {
      const context = api.captureContext()
      calls.push('sync')
      const result = network ? await network(context) : (snapshots.get(context.base) || [food(1)])
      api.assertContext(context)
      snapshots.set(context.base, result)
      return helper.getRecipeCatalog({ fresh: true })
    }
  }
  const wx = {
    getStorageSync: key => storage.get(key),
    setStorageSync() { assert.fail('Menu must never mutate legacy storage') },
    removeStorageSync() { assert.fail('Menu must never remove legacy storage') },
    navigateTo: options => navigations.push(options.url),
    showToast: options => notices.push(options.title),
    setClipboardData: options => { clipboard.push(options.data); options.success() },
    stopPullDownRefresh() { calls.push('stop-refresh') }
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../pages/menu/menu.js'), 'utf8'), {
    wx,
    Page: value => { page = value },
    require(name) {
      if (name.endsWith('/api.js')) return api
      if (name.endsWith('/recipe-catalog.js')) return helper
      if (name.endsWith('/storage.js')) return { KEYS, readArray: key => Array.isArray(storage.get(key)) ? storage.get(key) : [], readObject: key => storage.get(key) && !Array.isArray(storage.get(key)) ? storage.get(key) : {} }
      assert.fail(`Unexpected menu dependency ${name}`)
    }
  }, { filename: 'pages/menu/menu.js' })
  page.data = clone(page.data)
  page.setData = patch => {
    const bytes = Buffer.byteLength(JSON.stringify(patch), 'utf8')
    assert.ok(bytes < 64 * 1024, `Menu setData must stay compact; received ${bytes} bytes`)
    assert.ok(!Object.keys(patch).includes('allFoods'))
    sizes.push(bytes); patches.push(clone(patch)); Object.assign(page.data, patch)
  }
  return { page, storage, snapshots, calls, sizes, patches, navigations, notices, clipboard, setNetwork: value => { network = value }, setAuthorized: value => { authorized = value }, setSessionError: value => { sessionError = value }, changeContext(newBase, newEpoch = epoch + 1) { base = newBase; epoch = newEpoch; authorized = false } }
}

test('首次无缓存不混入本机菜，未登录点击同步仅进入微信登录页；登录后返回自动同步', async () => {
  const c = client(), custom = [{ id: 'custom-1', name: '旧本机菜' }]
  c.storage.set(KEYS.customFoods, custom)
  await c.page.onShow()
  assert.equal(c.page.data.totalCount, 0)
  assert.equal(c.page.data.connected, false)
  assert.equal(c.page.data.customCount, 1)
  assert.deepEqual(c.calls, [])
  assert.equal(c.page.data.items.length, 0)
  await c.page.onConnect()
  assert.deepEqual(c.calls, [])
  assert.deepEqual(c.navigations, ['/pages/login/login'])
  c.setAuthorized(true)
  await c.page.onShow()
  assert.deepEqual(c.calls, ['sync'])
  assert.equal(c.page.data.connected, true)
  assert.equal(c.page.data.totalCount, 1)
  assert.equal(c.page.data.items[0].recipeId, 1)
  assert.deepEqual(c.storage.get(KEYS.customFoods), custom)
})

test('500道以上完整原文留在私有快照，固定16条分页，名称食材菜系搜索和分类有效', async () => {
  const foods = Array.from({ length: 513 }, (_, index) => food(index + 1, { sourceText: '完整配方原文'.repeat(3000), steps: ['洗净', '完全做熟'], desc: '长简介'.repeat(300) }))
  foods[332].ingredients.push('独特香菇 200g')
  const c = client({ foods })
  await c.page.onShow()
  assert.equal(c.page.data.totalCount, 513)
  assert.equal(c.page.data.items.length, 16)
  assert.equal(c.page.data.pageCount, 33)
  assert.equal(c.page.data.items[0].sourceText, undefined)
  assert.equal(c.page.data.items[0].steps, undefined)
  c.page.onNextPage()
  assert.equal(c.page.data.items[0].recipeId, 17)
  c.page.filterFoods(33)
  assert.equal(c.page.data.items.length, 1)
  assert.equal(c.page.data.items[0].recipeId, 513)
  c.page.onSearchInput(event('独特香菇'))
  assert.equal(c.page.data.page, 1)
  assert.equal(c.page.data.matchedCount, 1)
  assert.equal(c.page.data.items[0].recipeId, 333)
  c.page.onSearchInput(event('特色菜513'))
  assert.equal(c.page.data.items[0].recipeId, 513)
  c.page.onSearchInput(event('粤菜'))
  assert.ok(c.page.data.matchedCount > 200)
  assert.ok(c.page.data.items.every(item => item.cuisine === '粤菜'))
  c.page.onClearSearch()
  c.page.onTabTap(event('汤品'))
  assert.ok(c.page.data.items.every(item => item.mealRole === '汤品'))
  assert.equal(c.page.data.matchedCount, foods.filter(item => item.mealRole === '汤品').length)
  assert.ok(Math.max(...c.sizes) < 20000)
})

test('已有有效授权自动刷新，后台新增编辑和下架完整替换菜单，详情只接受当前菜谱ID', async () => {
  const c = client({ authorized: true, foods: [food(1), food(2)] })
  c.setNetwork(async () => [food(1, { name: '后台已修改' }), food(2, { enabled: false }), food(3)])
  await c.page.onShow()
  assert.deepEqual(c.calls, ['sync'])
  assert.equal(c.page.data.totalCount, 2)
  assert.equal(c.page.data.items[0].name, '后台已修改')
  assert.ok(!c.page.data.items.some(item => item.recipeId === 2))
  c.page.onDetail(event(2))
  assert.equal(c.navigations.length, 0)
  c.page.onDetail(event(3))
  assert.deepEqual(c.navigations, ['/pages/recipe-detail/recipe-detail?id=3'])
  c.page.onLogin()
  assert.equal(c.navigations[1], '/pages/login/login')
})

test('同步失败使用已有快照并明示离线不能获知下架；首次失败仍为空', async () => {
  const fail = async () => { throw new Error('服务暂不可用') }
  const c = client({ foods: [food(1)], authorized: true, network: fail })
  await c.page.onShow()
  assert.equal(c.page.data.items[0].recipeId, 1)
  assert.match(c.page.data.sourceLabel, /离线可用/)
  assert.match(c.page.data.notice, /无法获知后台下架/)
  assert.equal(c.page.data.error, '服务暂不可用')
  const fresh = client({ network: fail, authorized: true })
  await fresh.page.onShow()
  await fresh.page.onConnect()
  assert.equal(fresh.page.data.totalCount, 0)
  assert.equal(fresh.page.data.connected, false)
})

test('切换地址或会话后不应用旧请求结果，不用旧页面ID打开其他服务', async () => {
  let finish
  const c = client({ foods: [food(1)], authorized: true, network: () => new Promise(resolve => { finish = resolve }) })
  const pending = c.page.onShow()
  c.changeContext('http://server-b')
  c.snapshots.set('http://server-b', [food(99, { name: '另一个后台' })])
  await c.page.onShow()
  finish([food(2, { name: '过期请求' })])
  await pending
  assert.equal(c.page.data.items[0].name, '另一个后台')
  assert.equal(c.page.data.totalCount, 1)
  assert.equal(c.page.data.loading, false)
  c.changeContext('http://server-c')
  c.page.onDetail(event(99))
  assert.equal(c.navigations.length, 0)
  assert.equal(c.page.data.totalCount, 0)
  assert.match(c.notices[0], /连接已改变/)
})

test('旧版记录不删除不上传；仅点击备份时读取原始JSON到剪贴板，不进入setData', async () => {
  const c = client()
  const legacy = { customFoods: [{ id: 'custom-x', name: '私人记录', sourceText: '原备注'.repeat(500) }], builtInOverrides: { 5: { name: '旧修改' } }, excludedFoods: [8, 'custom-old'] }
  c.storage.set(KEYS.customFoods, legacy.customFoods)
  c.storage.set(KEYS.builtInOverrides, legacy.builtInOverrides)
  c.storage.set(KEYS.excludedFoods, legacy.excludedFoods)
  const before = clone([...c.storage])
  await c.page.onShow()
  assert.equal(c.clipboard.length, 0)
  assert.equal(c.page.data.hasLegacyData, true)
  assert.equal(c.page.data.customCount, 1)
  assert.ok(!JSON.stringify(c.page.data).includes('私人记录'))
  c.page.onExportLegacy()
  const backup = JSON.parse(c.clipboard[0])
  for (const key of Object.keys(legacy)) assert.deepEqual(backup[key], legacy[key])
  assert.deepEqual(clone([...c.storage]), before)
  assert.deepEqual(c.calls, [])
  assert.ok(!JSON.stringify(c.patches).includes('私人记录'))
})

test('页面保留只读浏览、微信登录与备份入口，移除连接设置和旧本机编辑表单', () => {
  const source = fs.readFileSync(path.join(__dirname, '../pages/menu/menu.js'), 'utf8')
  const markup = fs.readFileSync(path.join(__dirname, '../pages/menu/menu.wxml'), 'utf8')
  assert.ok(!source.includes('data/foods.js'))
  for (const action of ['onSaveFood', 'onDeleteFood', 'onRestoreBuiltIn', 'onEditFood']) assert.ok(!source.includes(action))
  for (const action of ['onSearchInput', 'onTabTap', 'onNextPage', 'onPreviousPage', 'onExportLegacy', 'onConnect', 'onLogin']) assert.ok(markup.includes(action))
  assert.ok(!markup.includes('查看连接设置'))
  assert.ok(!source.includes('onSettings'))
})

test('登录状态读取失败可重试，页面与下拉刷新不崩溃且不发起网络或更改旧资料', async () => {
  const c = client({ sessionError: new Error('旧资料暂时无法安全保留，请重试') })
  c.storage.set(KEYS.customFoods, [{ id: 'custom-1', name: '原资料' }])
  const before = clone([...c.storage])
  await c.page.onShow()
  assert.match(c.page.data.error, /旧资料暂时无法安全保留/)
  await c.page.onRefresh()
  assert.equal(c.page.data.loading, false)
  assert.deepEqual(c.calls, [])
  assert.deepEqual(c.navigations, [])
  await c.page.onPullDownRefresh()
  assert.deepEqual(c.calls, ['stop-refresh'])
  assert.deepEqual(clone([...c.storage]), before)
  c.setSessionError(null)
  c.setAuthorized(true)
  await c.page.onShow()
  assert.equal(c.page.data.totalCount, 1)
  assert.equal(c.page.data.loggedIn, true)
})

test('中华与其他菜谱分组可叠加食材搜索，辅助配方独立浏览且清空恢复全部', async () => {
  const c = client({ foods: [food(1, { mealRole: '菜肴' }),
    food(2, { name: '意式面条', cuisine: '待确认', cuisineGroup: '其他菜谱', mealRole: '主食', metadataFlags: { cookingTimeUnknown: true } }),
    food(3, { name: '葱油', mealRole: '菜肴', metadataFlags: { browseOnly: true } })] })
  await c.page.onShow()
  c.page.onCuisineGroupTap(event('其他菜谱'))
  assert.equal(c.page.data.matchedCount, 1)
  assert.equal(c.page.data.items[0].cuisineGroup, '其他菜谱')
  assert.equal(c.page.data.items[0].timeLabel, '用时待核对')
  c.page.onSearchInput(event('意式'))
  assert.equal(c.page.data.matchedCount, 1)
  c.page.onCuisineGroupTap(event('中华菜谱'))
  assert.equal(c.page.data.matchedCount, 0)
  c.page.onClearSearch()
  assert.equal(c.page.data.matchedCount, 3)
  c.page.onTabTap(event('辅助配方'))
  assert.equal(c.page.data.items[0].name, '葱油')
  assert.equal(c.page.data.items[0].browseOnly, true)
  c.page.onTabTap(event('菜肴'))
  assert.equal(c.page.data.matchedCount, 1)
})
