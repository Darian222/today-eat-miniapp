const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const view = require('../utils/recommendation-view.js')

const A = 'http://server-a', B = 'http://server-b'
const clone = value => JSON.parse(JSON.stringify(value))
const event = (id = 7, extra = {}) => ({ currentTarget: { dataset: { id, ...extra } } })
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const recommendation = name => ({ items: [{ id: 7, name }], weights: {}, algorithm: 'Content-ColdStart', neighborCount: 0, notice: name, totalCandidates: 1, demoData: false })
const comparison = name => ({ limit: 5, columns: Array.from({ length: 4 }, (_, index) => ({ algorithm: `algorithm-${index}`, weights: {}, items: [{ id: 7, name, rank: 1 }] })) })

function client(name) {
  let base = A, epoch = 0, page, modalHandler = options => options.success({ confirm: true })
  let behaviorHandler = () => ({ ok: true })
  const requests = [], behaviors = [], navigations = [], notices = [], modals = [], handlers = new Map()
  const api = {
    captureContext: () => ({ base, epoch }),
    assertContext(context) {
      if (context.base === base && context.epoch === epoch) return
      const error = new Error('服务地址或登录状态已改变'); error.code = 'CLOUD_CONTEXT_CHANGED'; throw error
    },
    request(route, options) {
      requests.push({ base, route, options: options && clone(options) })
      const handler = handlers.get(route)
      assert.ok(handler, `Unexpected request ${route}`)
      return Promise.resolve().then(() => handler(options))
    },
    behavior(recipeId, type, value) {
      behaviors.push({ base, recipeId, type, value })
      return Promise.resolve().then(behaviorHandler)
    },
    showError: error => notices.push(error.message)
  }
  const filename = path.resolve(__dirname, `../pages/${name}/${name}.js`)
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page: definition => { page = definition },
    wx: {
      navigateTo: options => navigations.push(options.url),
      showToast: options => notices.push(options.title),
      showModal: options => { modals.push(options); modalHandler(options) },
      stopPullDownRefresh() {}
    },
    require(dependency) {
      if (dependency.endsWith('/api.js')) return api
      if (dependency.endsWith('/recommendation-view.js')) return view
      assert.fail(`Unexpected dependency ${dependency}`)
    }
  }, { filename })
  page.data = clone(page.data)
  page.setData = patch => Object.assign(page.data, patch)
  handlers.set('/api/meta', () => ({ cuisines: ['家常菜'] }))
  handlers.set('/api/recommendations', () => recommendation(base))
  handlers.set('/api/recommendations/compare', () => comparison(base))
  return {
    page, requests, behaviors, navigations, notices, modals,
    respond: (route, handler) => handlers.set(route, handler),
    changeContext(nextBase) { base = nextBase; epoch++ },
    handleModal: handler => { modalHandler = handler },
    handleBehavior: handler => { behaviorHandler = handler }
  }
}

// The removed standalone recipe list is covered by unified-navigation tests.
// Home online-result isolation is covered by home-recommendation tests.
test('同源实验室真实反馈确认后正常提交，再展示同源比较结果', async () => {
  const c = client('recommendation-lab')
  c.page.setData({ source: 'real' })
  await c.page.load()
  await c.page.onFeedback(event(7, { type: 'favorite' }))
  assert.equal(c.modals.length, 1)
  assert.deepEqual(c.behaviors, [{ base: A, recipeId: 7, type: 'favorite', value: 1 }])
  assert.equal(c.page.data.current.items[0].name, A)
  assert.match(c.page.data.feedbackNote, /已保存/)
})

test('实验室旧真实报告在 B 不显示确认框，也不把同号反馈提交给 B', async () => {
  const c = client('recommendation-lab')
  c.page.setData({ source: 'real' })
  await c.page.load()
  c.changeContext(B)
  await c.page.onFeedback(event(7, { type: 'dislike' }))
  assert.deepEqual(c.behaviors, [])
  assert.equal(c.modals.length, 0)
  assert.equal(c.page.data.report, null)
  assert.equal(c.page.data.current, null)
  assert.ok(c.requests.every(item => item.base === A))
})

test('真实反馈确认框等待期间切换源，确认后仍不会提交给新后台', async () => {
  const c = client('recommendation-lab')
  c.page.setData({ source: 'real' })
  await c.page.load()
  let modal
  c.handleModal(options => { modal = options })
  const pending = c.page.onFeedback(event(7, { type: 'rate' }))
  assert.ok(modal)
  c.changeContext(B)
  modal.success({ confirm: true })
  await pending
  assert.deepEqual(c.behaviors, [])
  assert.ok(c.requests.every(item => item.base === A))
  assert.equal(c.page.data.busy, false)
  assert.equal(c.page.data.feedbackNote, '')
})

test('真实反馈已经发到 A 后切换源，延迟回执不能继续向 B 请求对比', async () => {
  const c = client('recommendation-lab'), old = deferred(), started = deferred()
  c.page.setData({ source: 'real' })
  await c.page.load()
  c.handleBehavior(() => { started.resolve(); return old.promise })
  const pending = c.page.onFeedback(event(7, { type: 'favorite' }))
  await started.promise
  assert.equal(c.behaviors.length, 1)
  c.changeContext(B)
  old.resolve({ ok: true })
  await pending
  assert.equal(c.page.data.feedbackNote, '')
  assert.ok(c.requests.every(item => item.base === A))
})

test('实验室旧 meta 延迟返回不能继续向新后台发送旧沙盒反馈', async () => {
  const c = client('recommendation-lab'), old = deferred()
  c.respond('/api/meta', () => old.promise)
  const pending = c.page.load()
  await Promise.resolve()
  c.changeContext(B)
  old.resolve({ cuisines: ['旧源菜系'] })
  await pending
  assert.deepEqual(c.requests.map(item => item.route), ['/api/meta'])
  assert.deepEqual(clone(c.page.data.cuisines), ['全部菜系'])
  assert.equal(c.page.data.report, null)
})

test('实验室旧对比延迟返回不显示旧报告，也不能反馈同号菜谱', async () => {
  const c = client('recommendation-lab'), old = deferred(), started = deferred()
  c.respond('/api/recommendations/compare', () => { started.resolve(); return old.promise })
  const pending = c.page.load()
  await started.promise
  assert.ok(c.requests.some(item => item.route === '/api/recommendations/compare'))
  c.changeContext(B)
  old.resolve(comparison('旧报告'))
  await pending
  assert.equal(c.page.data.report, null)
  assert.equal(c.page.data.current, null)
  await c.page.onFeedback(event(7, { type: 'favorite' }))
  assert.deepEqual(c.behaviors, [])
  assert.equal(c.modals.length, 0)
})

test('切换源后沙盒不继承反馈和排名差异，同源模拟反馈仍可正常更新', async () => {
  const c = client('recommendation-lab')
  await c.page.load()
  await c.page.onFeedback(event(7, { type: 'favorite' }))
  assert.equal(c.page.data.feedback.length, 1)
  assert.deepEqual(c.behaviors, [])
  assert.equal(c.requests.at(-1).options.data.feedback[0].recipeId, 7)
  const before = c.page.data.columns
  c.changeContext(B)
  await c.page.load(before)
  assert.deepEqual(c.requests.at(-1).options.data.feedback, [])
  assert.equal(c.requests.at(-1).base, B)
  assert.equal(c.page.data.feedback.length, 0)
  assert.equal(c.page.data.previous, null)
  assert.deepEqual(clone(c.page.data.differences), [])
  assert.equal(c.page.data.feedbackNote, '')
  assert.equal(c.page.data.current.items[0].name, B)
})

test('实验室真实反馈取消确认与未显示菜谱都不会写入任何后台', async () => {
  const c = client('recommendation-lab')
  c.page.setData({ source: 'real' })
  await c.page.load()
  await c.page.onFeedback(event(99, { type: 'favorite' }))
  assert.equal(c.modals.length, 0)
  c.handleModal(options => options.success({ confirm: false }))
  await c.page.onFeedback(event(7, { type: 'favorite' }))
  assert.deepEqual(c.behaviors, [])
  assert.equal(c.page.data.busy, false)
})
