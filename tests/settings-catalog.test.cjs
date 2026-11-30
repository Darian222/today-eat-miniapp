const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const root = path.resolve(__dirname, '..')

function client() {
  const storage = new Map(), modules = new Map(), navigations = [], modals = [], notices = []
  let clipboard = ''
  const wx = {
    getStorageSync: key => storage.get(key) ?? '', setStorageSync: (key, value) => storage.set(key, value), removeStorageSync: key => storage.delete(key),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    showToast: options => notices.push(options.title),
    showModal: options => { modals.push(options); options.success?.({ confirm: true, content: '后台菜谱甲' }) },
    setClipboardData: options => { clipboard = options.data; options.success?.() },
    getClipboardData: options => options.success({ data: clipboard }),
    navigateTo: options => navigations.push(options.url), switchTab: options => navigations.push(options.url),
    request: () => assert.fail('Settings must only read the existing unified catalog cache')
  }
  function load(file) {
    const filename = path.resolve(root, file)
    if (filename === path.join(root, 'utils/service-config.js')) return { baseUrl: 'http://127.0.0.1:3000', allowDevelopmentOverride: true }
    if (modules.has(filename)) return modules.get(filename)
    const module = { exports: {} }; let page
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports, wx, Page: value => { page = value }, require: name => load(path.resolve(path.dirname(filename), name)) }, { filename })
    if (page) { page.data = JSON.parse(JSON.stringify(page.data)); page.setData = patch => Object.assign(page.data, patch) }
    modules.set(filename, page || module.exports)
    return page || module.exports
  }
  const keys = load('utils/storage.js').KEYS, api = load('utils/api.js'), base = api.getBaseUrl()
  const recipe = (id, name) => ({ id, name, enabled: true, description: '实际后台同步条目', ingredients: ['鸡蛋100克'], steps: ['备料', '蒸熟'], cuisine: '家常菜', servings: 1, dietType: '蛋奶素', spicyLevel: 0, tags: [], mealRole: '菜肴', nutrition: null })
  const cacheKey = `${keys.recipeCatalogCache}:${base}`
  storage.set(cacheKey, { base, cachedAt: Date.now(), items: [recipe(1, '后台菜谱甲'), recipe(2, '后台菜谱乙')], revision: 'test' })
  storage.set(keys.customFoods, [{ id: 'custom-old', name: '旧版私有菜单' }])
  storage.set(keys.builtInOverrides, { 1: { name: '旧版内置改名' } })
  storage.set(keys.excludedFoods, [1])
  return { load, wx, api, storage, keys, base, cacheKey, recipe, settings: load('pages/settings/settings.js'), navigations, modals, notices, clipboard: () => clipboard, setClipboard: value => { clipboard = value } }
}

function useOtherBackend(c) {
  const base = 'http://127.0.0.1:4000'
  c.api.setBaseUrl(base)
  c.storage.set(`${c.keys.recipeCatalogCache}:${base}`, { base, cachedAt: Date.now(), items: [c.recipe(1, '另一后台同号菜谱'), c.recipe(2, '另一后台菜谱乙')], revision: 'other' })
  return base
}

test('设置页菜谱、收藏与降权只查统一快照，旧100和自定义不再构成活动菜单', () => {
  const c = client()
  c.storage.set(c.keys.favorites, [1, 'custom-old', 'recipe:2'])
  c.storage.set(c.keys.dislikeCounts, { 1: 2, 'custom-old': 1, 'recipe:1': 3 })
  const legacyBefore = JSON.stringify([c.storage.get(c.keys.customFoods), c.storage.get(c.keys.builtInOverrides), c.storage.get(c.keys.excludedFoods)])
  c.settings.loadSettings()
  assert.equal(c.settings.data.summary.recipes, 2)
  assert.equal(c.settings.data.summary.favorites, 1)
  assert.equal(c.settings.data.summary.feedback, 1)
  const panel = c.settings.createDetailPanel('recipes')
  assert.equal(panel.items.length, 2)
  assert.equal(panel.items[0].title, '后台菜谱甲')
  assert.equal(c.settings.createDetailPanel('favorites').items[0].title, '后台菜谱乙')
  assert.equal(typeof c.settings.saveFood, 'undefined')
  assert.equal(typeof c.settings.promptSaveFood, 'undefined')
  assert.equal(legacyBefore, JSON.stringify([c.storage.get(c.keys.customFoods), c.storage.get(c.keys.builtInOverrides), c.storage.get(c.keys.excludedFoods)]))
})

test('菜谱摘要直接进入统一菜单；未缓存时设置页无示例菜谱', () => {
  const c = client()
  c.settings.onSummaryTap({ currentTarget: { dataset: { type: 'recipes' } } })
  assert.deepEqual(c.navigations, ['/pages/menu/menu'])
  assert.equal(c.settings.data.detailPanel.visible, false)
  c.storage.delete(c.cacheKey)
  c.settings.loadSettings()
  assert.equal(c.settings.data.summary.recipes, 0)
  assert.equal(c.settings.createDetailPanel('recipes').items.length, 0)
  c.settings.onSummaryTap({ currentTarget: { dataset: { type: 'recipes' } } })
  assert.deepEqual(c.navigations, ['/pages/menu/menu', '/pages/menu/menu'])
})

test('备份保留旧版自定义但不把缓存导入导出成第二菜谱来源', () => {
  const c = client(), before = JSON.stringify(c.storage.get(c.cacheKey))
  c.settings.onExportData()
  const backup = JSON.parse(c.clipboard())
  assert.equal(backup.data.customFoods[0].name, '旧版私有菜单')
  assert.ok(!Object.hasOwn(backup.data, 'recipeCatalogCache'))
  backup.data.recipeCatalogCache = { items: [{ id: 999, name: '不应恢复的缓存菜谱' }] }
  c.setClipboard(JSON.stringify(backup))
  c.settings.onImportData()
  assert.equal(JSON.stringify(c.storage.get(c.cacheKey)), before)
  assert.equal(c.storage.get(c.keys.customFoods)[0].name, '旧版私有菜单')
  assert.equal(c.settings.data.summary.recipes, 2)
})

test('新手账记录带服务地址，旧记录快照保留，清空本机数据清理真实缓存分块', () => {
  const c = client()
  c.storage.set(c.keys.history, [{ id: 'old', foodId: 1, name: '旧100项历史快照', category: '中餐', confirmedAt: new Date().toISOString() }])
  c.settings.promptAddHistory()
  assert.equal(c.storage.get(c.keys.history)[0].catalogBase, c.base)
  assert.equal(c.storage.get(c.keys.history)[0].foodId, 'recipe:1')
  assert.equal(c.storage.get(c.keys.history)[1].name, '旧100项历史快照')
  const manifest = `${c.keys.recipeCatalogCache}:http://127.0.0.1:4000`
  c.storage.set(manifest, { version: 2, base: 'http://127.0.0.1:4000', generation: 'abc', chunks: [`${manifest}:chunk:abc:0`], count: 0, cachedAt: Date.now() })
  c.storage.set(`${manifest}:chunk:abc:0`, { items: [] })
  c.storage.set('unrelated-key', 'keep')
  c.settings.onClearAllData()
  assert.equal(c.storage.has(c.cacheKey), false)
  assert.equal(c.storage.has(manifest), false)
  assert.equal(c.storage.has(`${manifest}:chunk:abc:0`), false)
  assert.equal(c.storage.get('unrelated-key'), 'keep')
  assert.equal(c.storage.get(`recipe-cloud:${c.base}:reconnect-required`), true)
})

test('生产页面不导入旧示例库，发布配置排除该测试数据目录', () => {
  for (const name of ['index', 'menu', 'settings']) {
    const source = fs.readFileSync(path.join(root, `pages/${name}/${name}.js`), 'utf8')
    assert.ok(!source.includes("require('../../data/foods.js')"), name)
  }
  const config = JSON.parse(fs.readFileSync(path.join(root, 'project.config.json'), 'utf8'))
  assert.ok(config.packOptions.ignore.some(item => item.type === 'folder' && item.value === 'data'))
})

test('切换前迁移旧收藏与降权到原后台，同号菜谱互不继承，切回后恢复', () => {
  const c = client(), feedback = c.load('utils/storage.js')
  c.storage.set(c.keys.favorites, ['recipe:1'])
  c.storage.set(c.keys.dislikeCounts, { 'recipe:2': 3 })
  useOtherBackend(c)
  c.settings.loadSettings()
  assert.equal(c.settings.data.summary.favorites, 0)
  assert.equal(c.settings.data.summary.feedback, 0)
  feedback.toggleFavorite('recipe:1')
  c.settings.promptAddDislike()
  // The modal fixture searches by backend A's name, so it cannot mark B.
  assert.equal(feedback.getDislikeCounts()['recipe:1'], undefined)
  feedback.addDislike('recipe:1')
  c.settings.loadSettings()
  assert.equal(c.settings.data.summary.favorites, 1)
  assert.equal(c.settings.data.summary.feedback, 1)
  c.api.setBaseUrl(c.base)
  c.settings.loadSettings()
  assert.deepEqual(Array.from(feedback.getFavorites()), ['recipe:1'])
  assert.equal(feedback.getDislikeCounts()['recipe:1'], undefined)
  assert.equal(feedback.getDislikeCounts()['recipe:2'], 3)
})

test('旧收藏面板和切换前打开的输入框不能修改新后台同号记录', () => {
  const c = client(), feedback = c.load('utils/storage.js')
  feedback.toggleFavorite('recipe:1')
  c.settings.onSummaryTap({ currentTarget: { dataset: { type: 'favorites' } } })
  useOtherBackend(c)
  feedback.toggleFavorite('recipe:1')
  c.settings.onDetailDelete({ currentTarget: { dataset: { id: 'recipe:1' } } })
  assert.equal(feedback.isFavorite('recipe:1'), true)
  assert.equal(c.settings.data.detailPanel.items[0].title, '另一后台同号菜谱')
  c.api.setBaseUrl(c.base)
  let modal
  c.wx.showModal = value => { modal = value }
  c.settings.promptAddDislike()
  useOtherBackend(c)
  modal.success({ confirm: true, content: '另一后台同号菜谱' })
  assert.equal(feedback.getDislikeCounts()['recipe:1'], undefined)
  c.api.setBaseUrl(c.base)
  assert.equal(feedback.isFavorite('recipe:1'), true)
})

test('新备份保留各后台归属，旧备份的无来源菜谱反馈不归入当前后台', () => {
  const c = client(), feedback = c.load('utils/storage.js')
  feedback.toggleFavorite('recipe:1')
  const other = useOtherBackend(c)
  feedback.addDislike('recipe:2')
  c.settings.onExportData()
  const backup = JSON.parse(c.clipboard())
  assert.deepEqual(backup.data.recipeFeedback.scopes[c.base].favorites, ['recipe:1'])
  assert.equal(backup.data.recipeFeedback.scopes[other].dislikeCounts['recipe:2'], 1)
  c.settings.onResetPreferences()
  assert.equal(feedback.getDislikeCounts()['recipe:2'], undefined)
  assert.equal(feedback.isFavorite('recipe:1', feedback.getFavorites(c.base)), true)
  c.settings.onImportData()
  assert.equal(feedback.getDislikeCounts()['recipe:2'], 1)
  assert.equal(feedback.isFavorite('recipe:1'), false)
  c.api.setBaseUrl(c.base)
  assert.equal(feedback.isFavorite('recipe:1'), true)
  c.setClipboard(JSON.stringify({ appId: 'today-eat-what', version: 1, data: { favorites: ['recipe:1', 17], dislikeCounts: { 'recipe:2': 4 } } }))
  c.settings.onImportData()
  assert.equal(c.settings.data.summary.favorites, 0)
  assert.equal(c.settings.data.summary.feedback, 0)
  assert.deepEqual(Array.from(feedback.getFavorites()), [17])
  const unassigned = c.storage.get(c.keys.recipeFeedback).unassigned
  assert.deepEqual(Array.from(unassigned.favorites), ['recipe:1'])
  assert.equal(unassigned.dislikeCounts['recipe:2'], 4)
  c.api.setBaseUrl(other)
  assert.equal(feedback.isFavorite('recipe:1'), false)
  assert.equal(feedback.getDislikeCounts()['recipe:2'], undefined)
})

test('全部清理移除所有服务的本机收藏降权；导入确认期间切换地址则取消导入', () => {
  const c = client(), feedback = c.load('utils/storage.js')
  feedback.toggleFavorite('recipe:1')
  useOtherBackend(c)
  feedback.addDislike('recipe:2')
  c.settings.onClearAllData()
  assert.equal(feedback.getDislikeCounts()['recipe:2'], undefined)
  c.api.setBaseUrl(c.base)
  assert.equal(feedback.isFavorite('recipe:1'), false)
  c.setClipboard(JSON.stringify({ appId: 'today-eat-what', version: 1, data: { settings: { defaultPeople: 9 } } }))
  let modal
  c.wx.showModal = value => { modal = value }
  c.settings.onImportData()
  useOtherBackend(c)
  modal.success({ confirm: true })
  assert.notEqual(feedback.getSettings().defaultPeople, 9)
})

const backupText = data => JSON.stringify({ appId: 'today-eat-what', version: 1, data })
const snapshotStorage = c => JSON.stringify([...c.storage.entries()].sort(([a], [b]) => a.localeCompare(b)))

for (const [label, data] of [
  ['空记录', { history: [null] }],
  ['无效时间', { history: [{ id: 'record', name: '饭', confirmedAt: 'invalid' }] }],
  ['负金额', { history: [{ id: 'record', name: '饭', confirmedAt: '2026-10-26T00:00:00Z', amount: -1 }] }],
  ['非法人数', { settings: { defaultPeople: 0 } }],
  ['错误偏好类型', { preferences: { excludeIngredients: '花生' } }],
  ['错误营养值', { nutritionRules: { maxEnergyKcal: -10 } }],
  ['错误身体资料类型', { bodyProfile: { weightKg: {} } }],
  ['错误数据容器', []]
]) {
  test(`备份导入先拒绝${label}，不弹确认或覆盖任何存储`, () => {
    const c = client(), before = snapshotStorage(c)
    c.setClipboard(backupText(data)); c.settings.onImportData()
    assert.equal(c.modals.length, 0)
    assert.equal(snapshotStorage(c), before)
    assert.equal(c.notices.at(-1), '剪贴板中没有有效备份')
  })
}

test('合法旧记录补齐日期且记录页可正常展示，原版导出可重新导入', () => {
  const c = client()
  c.setClipboard(backupText({ history: [{ id: 'record', name: '旧版饭', confirmedAt: '2026-10-26T00:00:00.000Z' }],
    preferences: { excludeIngredients: ['花生'] }, bodyProfile: { heightCm: '', weightKg: '60', age: '', sex: '' } }))
  c.settings.onImportData()
  assert.equal(c.notices.at(-1), '备份已导入')
  assert.match(c.storage.get(c.keys.history)[0].dateKey, /^2026-10-26$/)
  const history = c.load('pages/history/history.js'); history.onLoad(); history.loadHistory()
  assert.equal(history.data.history[0].name, '旧版饭')
  c.settings.onExportData(); c.settings.onImportData()
  assert.equal(c.notices.at(-1), '备份已导入')
})

for (const failure of ['write', 'remove', 'migration']) {
  test(`异步确认后${failure}失败恢复原存储，包含原先缺失的key与迁移数据`, () => {
    const c = client()
    c.storage.set(c.keys.history, [{ id: 'old', name: '旧记录', confirmedAt: '2026-10-26T00:00:00.000Z' }])
    c.storage.set(c.keys.favorites, ['recipe:1'])
    const before = snapshotStorage(c)
    c.setClipboard(backupText({ customFoods: [{ id: 'replacement', name: '新数据' }], history: [], favorites: ['recipe:2'] }))
    let modal
    c.wx.showModal = value => { modal = value }
    c.settings.onImportData()
    const originalSet = c.wx.setStorageSync, originalRemove = c.wx.removeStorageSync
    let failed = false
    c.wx.setStorageSync = (key, value) => {
      if (!failed && (failure === 'write' && key === c.keys.history || failure === 'migration' && key === c.keys.recipeFeedback)) {
        failed = true; throw new Error('storage full')
      }
      return originalSet(key, value)
    }
    c.wx.removeStorageSync = key => {
      if (!failed && failure === 'remove' && key === c.keys.builtInOverrides) { failed = true; throw new Error('remove failed') }
      return originalRemove(key)
    }
    assert.doesNotThrow(() => modal.success({ confirm: true }))
    assert.equal(failed, true)
    assert.equal(snapshotStorage(c), before)
    assert.match(c.notices.at(-1), /导入失败，已恢复原数据/)
    assert.ok(!c.notices.includes('备份已导入'))
  })
}

test('设置页重置和导入均清理当前服务旧待同步动作，导入失败保留队列', () => {
  const c = client(), service = c.load('utils/recommendation-service.js')
  const pending = { version:1, scopes:{ [c.base]: { owner:'guest:1', pending:{ '1:favorite':{recipeId:1,type:'favorite',value:1} }, revision:0 } } }
  c.storage.set(service.SYNC_KEY,JSON.parse(JSON.stringify(pending)))
  c.settings.onResetPreferences()
  assert.equal(Object.keys(c.storage.get(service.SYNC_KEY).scopes[c.base].pending).length,0)
  c.storage.set(service.SYNC_KEY,JSON.parse(JSON.stringify(pending)))
  c.setClipboard(backupText({ favorites:['recipe:2'] })); c.settings.onImportData()
  assert.equal(c.notices.at(-1),'备份已导入')
  assert.equal(Object.keys(c.storage.get(service.SYNC_KEY).scopes[c.base].pending).length,0)
  c.storage.set(service.SYNC_KEY,JSON.parse(JSON.stringify(pending)))
  c.setClipboard(backupText({ history:[null] })); c.settings.onImportData()
  assert.equal(Object.keys(c.storage.get(service.SYNC_KEY).scopes[c.base].pending).length,1)
})

for (const ids of [['same','same'], [7,'7']]) {
  test(`重复历史编号 ${JSON.stringify(ids)} 的备份在写入前被拒绝`, () => {
    const c = client(), before = snapshotStorage(c)
    c.setClipboard(backupText({history:ids.map((id,index)=>({id,name:'第'+index+'顿',confirmedAt:'2026-10-26T00:00:00.000Z'}))}))
    c.settings.onImportData()
    assert.equal(snapshotStorage(c),before)
    assert.equal(c.modals.length,0)
    assert.equal(c.notices.at(-1),'剪贴板中没有有效备份')
  })
}

test('合法不同编号记录保持独立，旧数字编号导入后可按页面字符串编号删除', () => {
  const c = client()
  c.setClipboard(backupText({history:[1,2].map(id=>({id,name:'第'+id+'顿',confirmedAt:'2026-10-26T00:00:00.000Z'}))}))
  c.settings.onImportData()
  assert.equal(c.notices.at(-1),'备份已导入')
  c.settings.deleteHistory('1')
  assert.equal(c.storage.get(c.keys.history).length,1)
  assert.equal(c.storage.get(c.keys.history)[0].id,'2')
})
