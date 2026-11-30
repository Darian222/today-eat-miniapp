const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const clone = value => JSON.parse(JSON.stringify(value))
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const event = (id, people) => ({ currentTarget: { dataset: { id, people } } })
const analysis = name => ({ modeLabel: name, filters: { cuisine: name, people: 2, maxSpicy: 0, maxTime: 20, dietType: '不限' }, preference: { people: 1, maxSpicy: 2 } })
const recommendation = name => ({ answer: name, items: [{ id: 7, name, suggestedPeople: 2 }], modeLabel: name, algorithm: 'test', demoData: false })

function client(query = {}) {
  let base = 'http://server-a', epoch = 0, page
  const requests = [], navigations = [], notices = [], handlers = new Map()
  const api = {
    captureContext: () => ({ base, epoch }),
    assertContext(context) {
      if (context.base === base && context.epoch === epoch) return
      const error = new Error('服务地址已改变'); error.code = 'CLOUD_CONTEXT_CHANGED'; throw error
    },
    request(route, options) {
      requests.push({ route, options: options && clone(options), base })
      const handler = handlers.get(route)
      assert.ok(handler, `Unexpected request ${route}`)
      return Promise.resolve().then(() => handler(options))
    },
    showError: error => notices.push(error.message)
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../pages/assistant/assistant.js'), 'utf8'), {
    Page: definition => { page = definition },
    wx: { navigateTo: options => navigations.push(options.url) },
    require(name) {
      if (name.endsWith('/api.js')) return api
      if (name.endsWith('/recommendation-view.js')) return { algorithmNames: { test: '测试推荐' } }
      if (name.endsWith('/storage.js')) return { KEYS: { preferences: 'preferences' }, readObject: () => ({}) }
      if (name.endsWith('/ingredient-matching.js')) return require('../utils/ingredient-matching.js')
      assert.fail(`Unexpected dependency ${name}`)
    }
  }, { filename: 'pages/assistant/assistant.js' })
  page.data = clone(page.data)
  page.setData = patch => {
    for (const [key, value] of Object.entries(patch)) {
      const fields = key.split('.'); let target = page.data
      for (const field of fields.slice(0, -1)) target = target[field]
      target[fields.at(-1)] = value
    }
  }
  page.onLoad(query)
  return {
    page, requests, navigations, notices,
    respond: (route, handler) => handlers.set(route, handler),
    changeContext(nextBase) { base = nextBase; epoch++ }
  }
}

test('同一后台可正常确认需求、推荐、查看详情和问答历史', async () => {
  const c = client()
  c.respond('/api/ai/parse', () => analysis('川菜'))
  c.respond('/api/meta', () => ({ cuisines: ['川菜'] }))
  c.respond('/api/ai/recommend', () => recommendation('当前菜谱'))
  c.respond('/api/ai/messages', () => ({ items: [{ id: 1, content: '当前回答' }] }))
  c.page.onInput({ detail: { value: '两个人，清淡一点' } })
  await c.page.onAnalyze()
  assert.equal(c.page.data.draft.people, 2)
  await c.page.onSubmit()
  assert.equal(c.page.data.answer, '当前菜谱')
  assert.equal(c.requests.at(-1).options.data.confirmedFilters.cuisine, '川菜')
  c.page.onDetail(event(7, 2))
  assert.deepEqual(c.navigations, ['/pages/recipe-detail/recipe-detail?id=7&people=2'])
  await c.page.onHistory()
  assert.equal(c.page.data.messages[0].content, '当前回答')
})

test('返回助手时清空旧后台菜谱、识别条件、推荐和历史，保留手写需求', () => {
  const c = client({ recipeId: '7', name: encodeURIComponent('旧菜谱') })
  c.page.setData({ message: '怎么做？', analysis: analysis('川菜'), draft: { people: 9 }, answer: '旧答案', items: [{ id: 7 }], messages: [{ content: '旧问题' }], modeLabel: '旧模式', algorithmText: '旧算法', demoData: true })
  c.changeContext('http://server-b')
  c.page.onShow()
  assert.equal(c.page._recipeId, undefined)
  assert.equal(c.page.data.recipeName, '')
  assert.equal(c.page.data.analysis, null)
  assert.deepEqual(clone(c.page.data.draft), {})
  assert.equal(c.page.data.answer, '')
  assert.equal(c.page.data.items.length, 0)
  assert.equal(c.page.data.messages.length, 0)
  assert.equal(c.page.data.algorithmText, '')
  assert.equal(c.page.data.modeLabel, '')
  assert.equal(c.page.data.demoData, false)
  assert.equal(c.page.data.message, '怎么做？')
  c.page.onDetail(event(7))
  assert.deepEqual(c.navigations, [])
  assert.deepEqual(c.requests, [])
})

test('未触发显示生命周期也不能把旧菜谱编号或解析草稿发到新后台', async () => {
  for (const query of [{ recipeId: '7', name: '旧菜谱' }, {}]) {
    const c = client(query)
    c.page.setData({ message: '推荐一下', analysis: analysis('川菜'), draft: { people: 9 }, items: [{ id: 7 }] })
    c.changeContext('http://server-b')
    await c.page.onSubmit()
    assert.deepEqual(c.requests, [])
    assert.equal(c.page._recipeId, undefined)
    assert.equal(c.page.data.analysis, null)
    c.page.onDetail(event(7))
    assert.deepEqual(c.navigations, [])
    c.respond('/api/ai/parse', () => analysis('粤菜'))
    c.respond('/api/meta', () => ({ cuisines: ['粤菜'] }))
    await c.page.onSubmit()
    assert.deepEqual(c.requests.map(item => item.route), ['/api/ai/parse', '/api/meta'])
    assert.ok(c.requests.every(item => item.base === 'http://server-b'))
  }
})

test('旧后台的延迟解析不能覆盖新后台状态或提前结束新请求', async () => {
  const c = client(), old = deferred(), current = deferred()
  c.respond('/api/ai/parse', () => old.promise)
  c.respond('/api/meta', () => ({ cuisines: ['川菜', '粤菜'] }))
  c.page.setData({ message: '推荐菜谱' })
  const oldTask = c.page.onAnalyze()
  await Promise.resolve()
  c.changeContext('http://server-b')
  c.page.onShow()
  c.respond('/api/ai/parse', () => current.promise)
  const currentTask = c.page.onAnalyze()
  await Promise.resolve()
  old.resolve(analysis('川菜'))
  await oldTask
  assert.equal(c.page.data.analysis, null)
  assert.equal(c.page.data.busy, true)
  current.resolve(analysis('粤菜'))
  await currentTask
  assert.equal(c.page.data.analysis.modeLabel, '粤菜')
  assert.equal(c.page.data.busy, false)
})

test('旧后台的推荐和问答历史延迟返回均不会显示或跳转同号菜谱', async () => {
  const c = client({ recipeId: '7', name: '旧菜谱' }), oldAnswer = deferred(), oldHistory = deferred()
  c.respond('/api/ai/recommend', () => oldAnswer.promise)
  c.respond('/api/ai/messages', () => oldHistory.promise)
  c.page.setData({ message: '怎么做？' })
  const answerTask = c.page.onSubmit(), historyTask = c.page.onHistory()
  await Promise.resolve()
  c.changeContext('http://server-b')
  oldAnswer.resolve(recommendation('旧后台答案'))
  oldHistory.resolve({ items: [{ content: '旧后台问答' }] })
  await Promise.all([answerTask, historyTask])
  assert.equal(c.page.data.answer, '')
  assert.equal(c.page.data.items.length, 0)
  assert.equal(c.page.data.messages.length, 0)
  c.page.onDetail(event(7))
  assert.deepEqual(c.navigations, [])
  assert.deepEqual(c.notices, [])
})

test('切换离开再返回同一地址仍使旧页面的菜谱编号和请求失效', async () => {
  const c = client({ recipeId: '7', name: '旧菜谱' }), old = deferred()
  c.respond('/api/ai/recommend', () => old.promise)
  c.page.setData({ message: '怎么做？' })
  const pending = c.page.onSubmit()
  await Promise.resolve()
  c.changeContext('http://server-b')
  c.changeContext('http://server-a')
  old.reject(new Error('旧请求失败'))
  await pending
  assert.equal(c.page._recipeId, undefined)
  assert.equal(c.page.data.recipeName, '')
  assert.equal(c.page.data.answer, '')
  assert.match(c.page.data.error, /服务地址或登录状态已改变/)
  assert.deepEqual(c.notices, [])
})
