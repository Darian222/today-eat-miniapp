const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.resolve(__dirname, '..')
const CLOUD = 'https://admin.darianhome.cn'
const LOCAL = 'http://127.0.0.1:3000'
const BASE_KEY = 'recipe-api-base-v1'
const MIGRATION_KEY = 'today-eat-what-fixed-service-v1'
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
const session = (authMode = 'wechat') => ({ authMode, token: 'fixture-session', user: { id: 12 }, expiresAt: new Date(Date.now() + 3600000).toISOString() })
function client(initial = []) {
  const values = new Map(initial.map(([key, value]) => [key, clone(value)])), modules = new Map()
  const calls = { requests: [], logins: 0, modals: [], routes: [] }
  let failingKey = '', handler
  const wx = {
    getStorageSync: key => clone(values.get(key)) ?? '',
    setStorageSync(key, value) { if (key === failingKey) throw new Error('fixture quota'); values.set(key, clone(value)) },
    removeStorageSync: key => values.delete(key),
    login(options) { calls.logins++; options.success({ code: 'fixture-login-code' }) },
    showModal(options) { calls.modals.push(options.title); options.success({ confirm: true }) },
    switchTab(options) { calls.routes.push(options.url) },
    navigateTo(options) { calls.routes.push(options.url) },
    navigateBack() { assert.fail('Root login should enter the homepage') },
    request(options) { calls.requests.push(options); assert.ok(handler, 'No network request is allowed before explicit login'); handler(options) },
    showToast() {}
  }
  function load(relative) {
    const filename = path.resolve(ROOT, relative)
    if (modules.has(filename)) return modules.get(filename)
    const module = { exports: {} }
    let page
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, exports: module.exports, wx, Date, setTimeout, clearTimeout,
      Page: value => { page = value }, getCurrentPages: () => [{}],
      require: dependency => load(path.resolve(path.dirname(filename), dependency))
    }, { filename })
    if (page) {
      page.data = clone(page.data)
      page.setData = update => {
        for (const [key, value] of Object.entries(update)) {
          const parts = key.split('.'); let target = page.data
          for (const part of parts.slice(0, -1)) target = target[part]
          target[parts.at(-1)] = value
        }
      }
    }
    const result = page || module.exports
    modules.set(filename, result)
    return result
  }
  return { values, calls, wx, load, fail: key => { failingKey = key }, handle: value => { handler = value } }
}

test('新用户固定使用线上服务且不能通过保存地址或公开API改到其他服务器', () => {
  const c = client(), api = c.load('utils/api.js'), storage = c.load('utils/storage.js')
  assert.equal(api.getBaseUrl(), CLOUD)
  assert.equal(storage.getFeedbackScope(), CLOUD)
  assert.equal(c.values.get(BASE_KEY), CLOUD)
  assert.throws(() => api.setBaseUrl(LOCAL), /统一配置/)
  c.values.set(BASE_KEY, 'http://another-server.test')
  assert.equal(api.getBaseUrl(), CLOUD)
  assert.equal(c.calls.requests.length, 0)
})

for (const previous of [undefined, LOCAL, 'http://192.168.1.8:3000', 'https://old-server.test', 'invalid-server']) {
  test(`旧地址 ${previous || '未保存'} 自动切换且旧菜谱收藏不归属云端`, () => {
    const c = client(previous === undefined ? [] : [[BASE_KEY, previous]])
    const storage = c.load('utils/storage.js'), keys = storage.KEYS
    c.values.set(keys.favorites, ['recipe:7', 2, 'custom-local'])
    c.values.set(keys.dislikeCounts, { 'recipe:7': 4, 2: 1 })
    assert.equal(storage.getFeedbackScope(), CLOUD)
    assert.deepEqual(clone(storage.getFavorites()), [2, 'custom-local'])
    assert.deepEqual(clone(storage.getDislikeCounts()), { 2: 1 })
    const snapshot = c.values.get(keys.recipeFeedback)
    const previousFeedback = previous === 'invalid-server' ? snapshot.unassigned : snapshot.scopes[previous || LOCAL]
    assert.deepEqual(previousFeedback, { favorites: ['recipe:7'], dislikeCounts: { 'recipe:7': 4 } })
    assert.equal(snapshot.scopes[CLOUD], undefined)
    assert.equal(c.values.get(BASE_KEY), CLOUD)
    assert.equal(c.calls.requests.length, 0)
  })
}

test('旧服务会话、授权、离线菜谱和待同步队列原样保留，不复制到云端', () => {
  const keys = [
    `recipe-cloud:${LOCAL}:session`, `recipe-cloud:${LOCAL}:consent-wechat-v3`,
    `today-eat-what-recipe-catalog-v1:${LOCAL}`
  ]
  const seeded = [session(), true, { base: LOCAL, items: [{ id: 7 }] }]
  const sync = { version: 1, scopes: { [LOCAL]: {
    owner: 'wechat:12', sessionExpiresAt: session().expiresAt, revision: 0,
    remoteFavorites: [], remoteDislikes: {}, localFavorites: ['recipe:7'], localDislikes: {},
    pending: { 'favorite-7': { recipeId: 7, type: 'favorite', value: 1, eventId: 'fixture-event' } }
  } } }
  const syncKey = 'today-eat-what-recommendation-sync-v1'
  const c = client([[BASE_KEY, LOCAL], [syncKey, sync], ...keys.map((key, index) => [key, seeded[index]])])
  const api = c.load('utils/api.js')
  assert.equal(api.getBaseUrl(), CLOUD)
  assert.equal(api.getSession(), null)
  keys.forEach((key, index) => {
    assert.deepEqual(c.values.get(key), seeded[index])
    assert.equal(c.values.has(key.replace(LOCAL, CLOUD)), false)
  })
  const recommendation = c.load('utils/recommendation-service.js')
  assert.equal(recommendation.canUseOnline(), false)
  assert.deepEqual(c.values.get(syncKey), sync)
  assert.equal(c.values.get(syncKey).scopes[CLOUD], undefined)
  assert.equal(c.calls.logins, 0)
})

test('已有云端微信会话和收藏可复用，切换默认不要求重新授权或重建身份', async () => {
  const saved = session()
  const c = client([[BASE_KEY, CLOUD], [`recipe-cloud:${CLOUD}:session`, saved], [`recipe-cloud:${CLOUD}:consent-wechat-v3`, true]])
  const storage = c.load('utils/storage.js')
  c.values.set(storage.KEYS.favorites, ['recipe:9'])
  const api = c.load('utils/api.js')
  assert.deepEqual(clone(api.getSession()), saved)
  assert.deepEqual(clone(await api.connect()), saved)
  assert.deepEqual(clone(storage.getFavorites()), ['recipe:9'])
  assert.equal(c.calls.requests.length, 0)
  assert.equal(c.calls.modals.length, 0)
  assert.equal(c.calls.logins, 0)
})

test('生产服务不复用历史访客会话', () => {
  const c = client([[BASE_KEY, CLOUD], [`recipe-cloud:${CLOUD}:session`, session('guest')], [`recipe-cloud:${CLOUD}:consent-guest-v3`, true]])
  assert.equal(c.load('utils/api.js').getSession(), null)
  assert.equal(c.calls.requests.length, 0)
})

test('在线推荐和账号资料读取也不复用历史访客会话', async () => {
  const c = client([[BASE_KEY, CLOUD], [`recipe-cloud:${CLOUD}:session`, session('guest')], [`recipe-cloud:${CLOUD}:consent-guest-v3`, true]])
  const service = c.load('utils/recommendation-service.js')
  assert.equal(service.canUseOnline(), false)
  assert.equal(service.accountConstraintState().usable, false)
  assert.equal(await service.loadOnlineSignals(), null)
  assert.equal(await service.requestRecommendation({ candidateIds: [7] }), null)
  assert.equal(c.calls.requests.length, 0)
})

test('首次显式读取或修改云端反馈也先认领旧服务，不能绕过迁移', () => {
  for (const previous of [LOCAL, 'invalid-server']) {
    for (const entry of ['getFavorites', 'getDislikeCounts', 'migrateLegacyFeedback', 'toggleFavorite']) {
      const c = client([[BASE_KEY, previous]]), storage = c.load('utils/storage.js')
      c.values.set(storage.KEYS.favorites, ['recipe:7'])
      c.values.set(storage.KEYS.dislikeCounts, { 'recipe:7': 3 })
      if (entry === 'toggleFavorite') storage.toggleFavorite('recipe:8', CLOUD)
      else storage[entry](CLOUD)
      assert.deepEqual(clone(storage.getFavorites(CLOUD)), entry === 'toggleFavorite' ? ['recipe:8'] : [])
      assert.deepEqual(clone(storage.getDislikeCounts(CLOUD)), {})
      const snapshot = c.values.get(storage.KEYS.recipeFeedback)
      const oldFeedback = previous === LOCAL ? snapshot.scopes[LOCAL] : snapshot.unassigned
      assert.deepEqual(oldFeedback, { favorites: ['recipe:7'], dislikeCounts: { 'recipe:7': 3 } })
    }
  }
})

for (const keyName of ['recipeFeedback', 'favorites', 'dislikeCounts', 'base', 'marker']) {
  test(`迁移写入 ${keyName} 失败时不联网，重试可恢复旧资料归属`, async () => {
    const c = client([[BASE_KEY, LOCAL]]), storage = c.load('utils/storage.js'), keys = storage.KEYS
    c.values.set(keys.favorites, ['recipe:7'])
    c.values.set(keys.dislikeCounts, { 'recipe:7': 3 })
    c.fail(keyName === 'base' ? BASE_KEY : keyName === 'marker' ? MIGRATION_KEY : keys[keyName])
    await assert.rejects(c.load('utils/api.js').connect(), /quota/)
    assert.equal(c.calls.requests.length, 0)
    c.fail('')
    assert.equal(storage.getFeedbackScope(), CLOUD)
    assert.deepEqual(clone(storage.getFavorites()), [])
    assert.deepEqual(clone(storage.getFavorites(LOCAL)), ['recipe:7'])
    assert.deepEqual(clone(storage.getDislikeCounts(LOCAL)), { 'recipe:7': 3 })
  })
}

test('用户点击微信登录后直连固定云端并进入家庭，菜谱同步无需输入服务器地址', async () => {
  const c = client([[BASE_KEY, LOCAL]])
  const recipe = { id: 1, name: '云端菜谱', enabled: true, cuisine: '家常菜', ingredients: ['青菜 200克'], steps: ['清洗青菜', '炒熟装盘'] }
  c.handle(options => {
    assert.equal(new URL(options.url).origin, CLOUD)
    const route = new URL(options.url).pathname
    const body = route === '/api/health' ? { ok: true, authMode: 'wechat', loginReady: true }
      : route === '/api/auth/wechat' ? session()
      : route === '/api/recipe-catalog' ? { revision: 'fixture-v1', items: [recipe] }
      : assert.fail(`Unexpected request: ${route}`)
    options.success({ statusCode: 200, data: body })
  })
  const page = c.load('pages/login/login.js')
  page.onShow()
  assert.equal(c.calls.requests.length, 0)
  page.onConsent({ detail: { value: ['agree'] } })
  await page.onLogin()
  assert.deepEqual(c.calls.routes, ['/pages/family/family'])
  assert.equal(c.calls.logins, 1)
  const catalog = c.load('utils/recipe-catalog.js')
  const synced = await catalog.syncRecipeCatalog()
  assert.equal(synced.foods[0].catalogBase, CLOUD)
  assert.equal(synced.foods[0].name, '云端菜谱')
  assert.equal(c.calls.logins, 1)
  assert.equal(c.values.get(BASE_KEY), CLOUD)
  assert.ok(c.calls.requests.some(options => options.url === `${CLOUD}/api/recipe-catalog`))
})
