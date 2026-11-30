const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')
const config = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'))
const tabRoutes = new Set(config.tabBar.list.map(item => `/${item.pagePath}`))
const MODE_REQUEST = 'today-eat-what-home-mode-request-v1'
const SEARCH_REQUEST = 'today-eat-what-menu-search-request-v1'
const clone = value => JSON.parse(JSON.stringify(value))

function client() {
  const storage = new Map(), navigations = [], removals = []
  let failNavigation = false
  const wx = {
    getStorageSync: key => storage.has(key) ? storage.get(key) : '',
    setStorageSync: (key, value) => storage.set(key, clone(value)),
    removeStorageSync: key => { removals.push(key); storage.delete(key) },
    switchTab(options) { assert.ok(tabRoutes.has(options.url), `switchTab requires a tab page: ${options.url}`); navigations.push(options.url); if (failNavigation && options.fail) options.fail() },
    navigateTo(options) { assert.ok(!tabRoutes.has(options.url), `navigateTo cannot open a tab page: ${options.url}`); navigations.push(options.url) },
    showModal: options => options.success({ confirm: true }),
    showToast() {},
    request() { assert.fail('Old routes must not make network requests') }
  }
  function load(name) {
    let page
    const filename = path.join(root, `pages/${name}/${name}.js`)
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      wx,
      Page: definition => { page = definition },
      require(dependency) {
        if (dependency.endsWith('/backup.js')) return require('../utils/backup.js')
        if (dependency.endsWith('/api.js')) return { captureContext: () => ({ base: 'http://current', epoch: 0 }), assertContext() {}, forget() {}, getSession: () => null }
        if (dependency.endsWith('/recommendation-service.js')) return { SYNC_KEY: 'today-eat-what-recommendation-sync-v1' }
        if (dependency.endsWith('/storage.js')) return { KEYS: {}, readArray: () => [], readObject: () => ({}), getSettings: () => ({}) }
        if (dependency.endsWith('/recipe-catalog.js')) return {
          getRecipeCatalog: () => ({ foods: [
            { recipeId: 1, name: '番茄炒蛋', mealRole: '菜肴', ingredients: ['番茄', '鸡蛋'] },
            { recipeId: 2, name: '小米粥', mealRole: '主食', ingredients: ['小米'] }
          ], connected: true }),
          canRefreshAutomatically: () => false,
          clearAllRecipeCatalogCaches() {}
        }
        if (dependency.endsWith('/recommendation.js')) return { MEAL_TIME_OPTIONS: ['不限'] }
        if (dependency.endsWith('/statistics.js')) return {}
        assert.fail(`Unexpected dependency ${dependency}`)
      }
    }, { filename })
    page.data = clone(page.data)
    page.setData = patch => Object.assign(page.data, patch)
    return page
  }
  return { load, storage, navigations, removals, failNavigation: value => { failNavigation = value } }
}

test('家庭为底部主入口，推荐、菜单、记录、我的仍可直接访问', () => {
  assert.deepEqual(config.tabBar.list.map(item => item.pagePath), ['pages/family/family', 'pages/index/index', 'pages/menu/menu', 'pages/history/history', 'pages/settings/settings'])
  assert.ok(config.pages.includes('pages/recipes/recipes'))
  const c = client(), page = c.load('recipes')
  page.onLoad({})
  assert.deepEqual(c.navigations, ['/pages/index/index'])
  assert.equal(c.storage.get(MODE_REQUEST), 'preference')
  assert.equal(c.storage.has(SEARCH_REQUEST), false)
})

test('旧全部菜谱地址跳转菜单，搜索条件只消费一次且正常访问不重置搜索', async () => {
  const c = client(), legacy = c.load('recipes')
  legacy.onLoad({ mode: 'catalog', keyword: '番茄' })
  assert.deepEqual(c.navigations, ['/pages/menu/menu'])
  assert.equal(c.storage.has(MODE_REQUEST), false)
  const menu = c.load('menu')
  menu.setData({ activeTab: '甜品', searchText: '旧搜索', page: 4 })
  await menu.onShow()
  assert.equal(menu.data.activeTab, '全部')
  assert.equal(menu.data.searchText, '番茄')
  assert.equal(menu.data.page, 1)
  assert.equal(menu.data.items.length, 1)
  assert.equal(menu.data.items[0].name, '番茄炒蛋')
  assert.equal(c.storage.has(SEARCH_REQUEST), false)
  menu.onSearchInput({ detail: { value: '小米' } })
  await menu.onShow()
  assert.equal(menu.data.searchText, '小米')
  assert.equal(menu.data.items[0].name, '小米粥')
  assert.deepEqual(c.removals, [SEARCH_REQUEST])
})

test('旧浏览地址不带关键词也会清除旧筛选；关键词地址直接去菜单', async () => {
  const c = client(), legacy = c.load('recipes'), menu = c.load('menu')
  legacy.onLoad({ keyword: '小米' })
  await menu.onShow()
  assert.equal(menu.data.items.length, 1)
  legacy.onLoad({ mode: 'catalog' })
  await menu.onShow()
  assert.equal(menu.data.searchText, '')
  assert.equal(menu.data.items.length, 2)
  assert.deepEqual(c.navigations, ['/pages/menu/menu', '/pages/menu/menu'])
})

test('旧入口跳转失败可重试，不建立推荐列表或调用后台', () => {
  const c = client(), page = c.load('recipes')
  c.failNavigation(true)
  page.onLoad({ mode: 'recommend' })
  assert.equal(page.data.redirectError, true)
  c.failNavigation(false)
  page.onRetry()
  assert.equal(page.data.redirectError, false)
  assert.deepEqual(c.navigations, ['/pages/index/index', '/pages/index/index'])
  assert.equal(c.storage.get(MODE_REQUEST), 'preference')
})

test('我的快捷入口合法切换家庭与菜单，实验室使用普通页面导航', () => {
  const c = client(), page = c.load('settings')
  page.onFamily()
  page.onRecipes()
  page.onLab()
  assert.deepEqual(c.navigations, ['/pages/family/family', '/pages/menu/menu', '/pages/recommendation-lab/recommendation-lab'])
})

test('未登录打开家庭页显示登录入口，并可切到推荐浏览而不自动联网', async () => {
  const c = client(), page = c.load('family')
  page.setData({ dashboard: { household: { id: 99, name: '旧家庭' } }, recommendations: { items: [{ id: 1 }] } })
  await page.load()
  assert.equal(page.data.loading, false)
  assert.equal(page.data.loginRequired, true)
  assert.equal(page.data.dashboard.household, null)
  assert.equal(page.data.recommendations, null)
  page.onLoginEntry()
  page.onBrowseRecipes()
  assert.deepEqual(c.navigations, ['/pages/login/login', '/pages/index/index'])
})

test('清空全部本机数据同时移除账号反馈同步状态，不带入新连接', () => {
  const c = client(), page = c.load('settings'), syncKey = 'today-eat-what-recommendation-sync-v1'
  c.storage.set(syncKey, { scopes: { oldAccount: { pending: { '1:favorite': { value: 1 } } } } })
  c.storage.set('unrelated', 'keep')
  page.loadSettings = () => {}
  page.onClearAllData()
  assert.equal(c.storage.has(syncKey), false)
  assert.equal(c.storage.get('unrelated'), 'keep')
})
