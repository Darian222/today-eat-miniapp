const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.resolve(__dirname, '..')
const HOME = '/pages/family/family'
const BROWSE = '/pages/index/index'
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'))
const tabRoutes = new Set(config.tabBar.list.map(item => `/${item.pagePath}`))
const session = (authMode = 'wechat') => ({ authMode, token: 'test-session', user: { id: 1 }, expiresAt: new Date(Date.now() + 3600000).toISOString() })
function deferred() {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function loginClient(options = {}) {
  let page, saved = options.session || null, epoch = 0
  const calls = { health: [], connect: [], updates: [], tabs: [], backs: [], routes: [], modals: [], wxLogin: 0 }
  const api = {
    getSession: () => saved,
    captureContext: () => ({ epoch }),
    assertContext(context) {
      if (context.epoch === epoch) return
      const error = new Error('登录状态或服务地址已改变，请重新操作')
      error.code = 'CLOUD_CONTEXT_CHANGED'
      throw error
    },
    raw(url, settings) {
      calls.health.push({ url, settings })
      return options.health ? options.health() : Promise.resolve({ authMode: 'wechat', loginReady: true })
    },
    connect(force) {
      calls.connect.push(force)
      return options.connect ? options.connect(force) : Promise.resolve(session())
    }
  }
  const wx = {
    switchTab(settings) { assert.ok(tabRoutes.has(settings.url), `switchTab requires a tab page: ${settings.url}`); calls.tabs.push(settings); if (options.failTab) settings.fail() },
    navigateBack(settings) { calls.backs.push(settings); if (options.failBack) settings.fail() },
    navigateTo(settings) { assert.ok(!tabRoutes.has(settings.url), `navigateTo cannot open a tab page: ${settings.url}`); calls.routes.push(settings) },
    showModal(settings) { calls.modals.push(settings) },
    login() { calls.wxLogin++; assert.fail('The page must delegate identity login to the API client') }
  }
  const filename = path.join(ROOT, 'pages/login/login.js')
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page: definition => { page = definition }, wx,
    getCurrentPages: () => Array.from({ length: options.depth || 1 }, () => ({})),
    require(dependency) { assert.equal(dependency, '../../utils/api.js'); return api }
  }, { filename })
  page.data = JSON.parse(JSON.stringify(page.data))
  page.setData = update => { calls.updates.push(JSON.parse(JSON.stringify(update))); Object.assign(page.data, update) }
  return { page, calls, setSession(value) { saved = value }, changeContext() { epoch++ } }
}

test('正常启动进入微信登录页，登录后的主入口为底部家庭页', () => {
  assert.equal(config.entryPagePath, 'pages/login/login')
  assert.ok(config.pages.includes(config.entryPagePath))
  assert.equal(config.pages[0], HOME.slice(1))
  assert.equal(config.tabBar.list[0].pagePath, HOME.slice(1))
})

test('已有有效微信会话直接进入首页，不请求服务或重复登录', () => {
  const c = loginClient({ session: session() })
  c.page.onShow()
  assert.deepEqual(c.calls.tabs.map(item => item.url), [HOME])
  assert.equal(c.calls.health.length, 0)
  assert.equal(c.calls.connect.length, 0)
  assert.equal(c.calls.wxLogin, 0)
  c.page.onShow()
  assert.equal(c.calls.tabs.length, 1)
})

test('无会话或访客会话停留在登录页，不自动发起身份登录', () => {
  for (const saved of [null, session('guest')]) {
    const c = loginClient({ session: saved })
    c.page.onShow()
    assert.equal(c.page.data.checkingSession, false)
    assert.equal(c.calls.tabs.length, 0)
    assert.equal(c.calls.backs.length, 0)
    assert.equal(c.calls.health.length, 0)
    assert.equal(c.calls.connect.length, 0)
  }
})

test('未同意协议不能联网，已同意点击后完成微信登录并进入首页', async () => {
  const c = loginClient()
  c.page.onShow()
  await c.page.onLogin()
  assert.match(c.page.data.error, /同意/)
  assert.equal(c.calls.health.length, 0)
  assert.equal(c.calls.connect.length, 0)
  c.page.onConsent({ detail: { value: ['agree'] } })
  await c.page.onLogin()
  assert.equal(c.page.data.agreed, true)
  assert.equal(c.calls.health[0].url, '/api/health')
  assert.equal(c.calls.health[0].settings.context.epoch, 0)
  assert.deepEqual(c.calls.connect, [false])
  assert.deepEqual(c.calls.tabs.map(item => item.url), [HOME])
  assert.equal(c.page.data.busy, false)
  assert.equal(c.page.data.error, '')
})

test('访客缓存必须强制建立微信会话，不能把访客身份当作登录成功', async () => {
  const c = loginClient({ session: session('guest') })
  c.page.onShow()
  c.page.onConsent({ detail: { value: ['agree'] } })
  await c.page.onLogin()
  assert.deepEqual(c.calls.connect, [true])
  assert.deepEqual(c.calls.tabs.map(item => item.url), [HOME])
  const bad = loginClient({ connect: () => Promise.resolve(session('guest')) })
  bad.page.onShow()
  bad.page.onConsent({ detail: { value: ['agree'] } })
  await bad.page.onLogin()
  assert.match(bad.page.data.error, /微信登录未完成/)
  assert.equal(bad.calls.tabs.length, 0)
  assert.equal(bad.page.data.busy, false)
})

test('后端为访客模式时显示配置错误，不调用登录或跳转', async () => {
  const c = loginClient({ health: () => Promise.resolve({ authMode: 'guest' }) })
  c.page.onShow()
  c.page.onConsent({ detail: { value: ['agree'] } })
  await c.page.onLogin()
  assert.match(c.page.data.error, /微信登录暂不可用/)
  assert.equal(c.calls.connect.length, 0)
  assert.equal(c.calls.tabs.length, 0)
  assert.equal(c.page.data.busy, false)
})

test('健康检查和身份登录出错均显示原因并解除忙态，用户可重试', async () => {
  for (const stage of ['health', 'connect']) {
    let failed = true
    const c = loginClient({ [stage]: () => failed ? Promise.reject(new Error('测试网络失败')) : Promise.resolve(stage === 'health' ? { authMode: 'wechat' } : session()) })
    c.page.onShow()
    c.page.onConsent({ detail: { value: ['agree'] } })
    await c.page.onLogin()
    assert.equal(c.page.data.error, '测试网络失败')
    assert.equal(c.page.data.busy, false)
    assert.equal(c.calls.tabs.length, 0)
    failed = false
    await c.page.onLogin()
    assert.deepEqual(c.calls.tabs.map(item => item.url), [HOME])
  }
})

test('登录过程中重复点击不会发起重复请求或直接跳过登录', async () => {
  const health = deferred(), c = loginClient({ health: () => health.promise })
  c.page.onShow()
  c.page.onConsent({ detail: { value: ['agree'] } })
  const pending = c.page.onLogin()
  await c.page.onLogin()
  c.page.onBrowse()
  c.page.onConsent({ detail: { value: [] } })
  assert.equal(c.calls.health.length, 1)
  assert.equal(c.page.data.agreed, true)
  assert.equal(c.calls.tabs.length, 0)
  health.resolve({ authMode: 'wechat' })
  await pending
  assert.equal(c.calls.connect.length, 1)
  assert.equal(c.calls.tabs.length, 1)
})

test('从我的页进入登录成功后返回原页，返回失败则进入首页', async () => {
  for (const failBack of [false, true]) {
    const c = loginClient({ depth: 2, failBack })
    c.page.onShow()
    c.page.onConsent({ detail: { value: ['agree'] } })
    await c.page.onLogin()
    assert.equal(c.calls.backs.length, 1)
    assert.equal(c.calls.backs[0].delta, 1)
    assert.deepEqual(c.calls.tabs.map(item => item.url), failBack ? [HOME] : [])
  }
})

test('暂不登录可直接浏览推荐，无需同意协议或建立账号', () => {
  const c = loginClient({ depth: 2 })
  c.page.onShow()
  c.page.onBrowse()
  assert.deepEqual(c.calls.tabs.map(item => item.url), [BROWSE])
  assert.equal(c.calls.backs.length, 0)
  assert.equal(c.calls.health.length, 0)
  assert.equal(c.calls.connect.length, 0)
  assert.equal(c.page.data.agreed, false)
})

test('导航失败重新显示可操作的登录页，可以重试浏览', () => {
  const options = { session: session(), failTab: true }, c = loginClient(options)
  c.page.onShow()
  assert.equal(c.page.data.checkingSession, false)
  assert.match(c.page.data.error, /页面打开失败/)
  assert.equal(c.page._navigating, false)
  options.failTab = false
  c.page.onBrowse()
  assert.deepEqual(c.calls.tabs.map(item => item.url), [HOME, BROWSE])
})

test('登录途中服务地址或会话改变时停止旧登录，不导航到首页', async () => {
  for (const stage of ['health', 'connect']) {
    const response = deferred(), c = loginClient({ [stage]: () => response.promise })
    c.page.onShow()
    c.page.onConsent({ detail: { value: ['agree'] } })
    const pending = c.page.onLogin()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(c.calls[stage].length, 1)
    c.changeContext()
    response.resolve(stage === 'health' ? { authMode: 'wechat' } : session())
    await pending
    assert.equal(c.calls.tabs.length, 0)
    assert.match(c.page.data.error, /登录状态或服务地址已改变/)
    assert.equal(c.page.data.busy, false)
    if (stage === 'health') assert.equal(c.calls.connect.length, 0)
  }
})

test('隐藏页面不被迟到结果导航或提示错误，卸载页面不再更新', async () => {
  for (const lifecycle of ['onHide', 'onUnload']) {
    for (const stage of ['health', 'connect']) {
      for (const rejected of [false, true]) {
        const response = deferred(), c = loginClient({ [stage]: () => response.promise })
        c.page.onShow()
        c.page.onConsent({ detail: { value: ['agree'] } })
        const pending = c.page.onLogin()
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(c.calls[stage].length, 1)
        c.page[lifecycle]()
        const updates = c.calls.updates.length
        if (rejected) response.reject(new Error('迟到错误'))
        else response.resolve(stage === 'health' ? { authMode: 'wechat' } : session())
        await pending
        assert.equal(c.calls.tabs.length, 0, `${lifecycle}/${stage}/${rejected}`)
        assert.equal(c.calls.backs.length, 0, `${lifecycle}/${stage}/${rejected}`)
        if (lifecycle === 'onUnload') assert.equal(c.calls.updates.length, updates, `${lifecycle}/${stage}/${rejected} must not update a disposed page`)
        else {
          assert.equal(c.page.data.error, '')
          assert.equal(c.page.data.busy, false)
        }
        if (stage === 'health') assert.equal(c.calls.connect.length, 0)
      }
    }
  }
})

test('登录期间离开再返回，结束后的页面仍可继续操作', async () => {
  const health = deferred(), c = loginClient({ health: () => health.promise })
  c.page.onShow()
  c.page.onConsent({ detail: { value: ['agree'] } })
  const pending = c.page.onLogin()
  c.page.onHide()
  health.resolve({ authMode: 'wechat' })
  await pending
  c.page.onShow()
  assert.equal(c.page.data.checkingSession, false)
  assert.equal(c.page.data.busy, false)
  c.page.onBrowse()
  assert.deepEqual(c.calls.tabs.map(item => item.url), [BROWSE])
})

test('协议和隐私说明可查看，登录页没有服务器设置入口', () => {
  const c = loginClient()
  c.page.onShow()
  c.page.onTerms()
  c.page.onPrivacy()
  assert.deepEqual(c.calls.modals.map(item => item.title), ['用户协议', '隐私政策'])
  assert.match(c.calls.modals[1].content, /不获取手机号/)
  assert.equal(typeof c.page.onSettings, 'undefined')
  assert.equal(c.calls.routes.length, 0)
  const markup = fs.readFileSync(path.join(ROOT, 'pages/login/login.wxml'), 'utf8')
  assert.doesNotMatch(markup, /onSettings|服务连接设置|服务器地址|baseUrl/)
})

function realApiClient() {
  const base = 'https://test-login.example', values = new Map([['recipe-api-base-v1', base]])
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'utils/api.js'), 'utf8'), {
    module, exports: module.exports, Date,
    require(dependency) {
      if (dependency === './service-config.js') return { baseUrl: base, allowDevelopmentOverride: true }
      assert.equal(dependency, './storage.js')
      return {
        migrateLegacyFeedback() {},
        getServiceBase: () => values.get('recipe-api-base-v1') || base,
        setDevelopmentServiceBase(next) {
          const normalized = next.trim().replace(/\/+$/, '')
          values.set('recipe-api-base-v1', normalized)
          return normalized
        }
      }
    },
    wx: {
      getStorageSync: key => values.get(key) || '',
      setStorageSync: (key, value) => values.set(key, value),
      removeStorageSync: key => values.delete(key),
      request() { assert.fail('Valid cached identity should not make a request') },
      login() { assert.fail('Valid cached identity should not call wx.login') }
    }
  })
  const key = name => `recipe-cloud:${base}:${name}`
  return { api: module.exports, values, key }
}

test('真实会话读取拒绝过期、损坏、撤销和未同意说明的缓存', () => {
  const cases = [
    { label: 'expired', patch: { expiresAt: '2000-01-01T00:00:00.000Z' } },
    { label: 'invalid expiry', patch: { expiresAt: 'invalid' } },
    { label: 'missing token', patch: { token: '' } },
    { label: 'blank token', patch: { token: '  ' } },
    { label: 'invalid user', patch: { user: { id: 0 } } },
    { label: 'missing user', patch: { user: null } },
    { label: 'invalid mode', patch: { authMode: 'unknown' } },
    { label: 'old consent', oldConsent: true },
    { label: 'revoked', revoked: true }
  ]
  for (const item of cases) {
    const c = realApiClient()
    c.values.set(c.key('session'), { ...session(), ...item.patch })
    c.values.set(c.key(item.oldConsent ? 'consent-wechat-v2' : 'consent-wechat-v3'), true)
    if (item.revoked) c.values.set(c.key('reconnect-required'), true)
    assert.equal(c.api.getSession(), null, item.label)
  }
})

test('真实有效微信缓存可直接复用且只属于原服务地址', async () => {
  const c = realApiClient(), saved = session()
  c.values.set(c.key('session'), saved)
  c.values.set(c.key('consent-wechat-v3'), true)
  assert.equal(c.api.getSession(), saved)
  assert.equal(await c.api.connect(), saved)
  c.api.setBaseUrl('https://another-login.example')
  assert.equal(c.api.getSession(), null)
})
