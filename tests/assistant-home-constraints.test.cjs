const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const root = path.resolve(__dirname, '..')
const clone = value => JSON.parse(JSON.stringify(value))
function deferred() { let resolve; const promise = new Promise(yes => { resolve = yes }); return { resolve, promise } }

function client(query = {}) {
  const storage = new Map(), modules = new Map(), handlers = new Map(), requests = []
  const context = { base: 'http://test-backend', epoch: 0 }
  const api = { captureContext: () => context, assertContext() {},
    request(route, options) {
      requests.push({ route, options: options ? clone(options) : undefined })
      const handler = handlers.get(route)
      assert.ok(handler, `Unexpected request ${route}`)
      return Promise.resolve().then(() => handler(options))
    }, showError: error => { throw error } }
  const wx = { getStorageSync: key => storage.has(key) ? clone(storage.get(key)) : '',
    setStorageSync: (key, value) => storage.set(key, clone(value)), removeStorageSync: key => storage.delete(key) }
  function load(file) {
    const filename = path.resolve(root, file)
    if (filename === path.join(root, 'utils/service-config.js')) return { baseUrl: 'http://127.0.0.1:3000', allowDevelopmentOverride: true }
    if (filename === path.join(root, 'utils/api.js')) return api
    if (filename === path.join(root, 'utils/recommendation-view.js')) return { algorithmNames: { hybrid: '混合推荐' }, explainItem: () => ({ scoreRows: [] }) }
    if (modules.has(filename)) return modules.get(filename)
    const module = { exports: {} }; let page
    modules.set(filename, module.exports)
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports, wx, Page: definition => { page = definition },
      require: name => load(path.resolve(path.dirname(filename), name)) }, { filename })
    if (page) {
      page.data = clone(page.data)
      page.setData = patch => {
        for (const [key, value] of Object.entries(patch)) {
          const fields = key.split('.'); let target = page.data
          for (const field of fields.slice(0, -1)) target = target[field]
          target[fields.at(-1)] = value
        }
      }
    }
    modules.set(filename, page || module.exports)
    return page || module.exports
  }
  const storageHelpers = load('utils/storage.js')
  const page = load('pages/assistant/assistant.js')
  page.onLoad(query)
  return { page, requests, storage, keys: storageHelpers.KEYS,
    preferences: value => storageHelpers.writeStorage(storageHelpers.KEYS.preferences, value),
    respond: (route, handler) => handlers.set(route, handler) }
}
const parsed = excludes => ({ filters: { people: 2, maxSpicy: 0, excludeIngredients: excludes }, preference: { people: 1, maxSpicy: 3 }, modeLabel: '测试识别' })
const result = items => ({ answer: '这些菜都适合你：花生鸡丁、番茄炒蛋', items, modeLabel: '测试推荐', algorithm: 'hybrid' })
function prepare(c, excludes = []) {
  c.respond('/api/ai/parse', () => parsed(excludes))
  c.respond('/api/meta', () => ({ cuisines: ['川菜'] }))
  c.page.onInput({ detail: { value: '两个人，推荐一道家常菜' } })
}

test('助手首次解析便合并首页已存忌口，并在确认草稿中显示', async () => {
  const c = client()
  c.preferences({ excludeIngredients: [' 花生 ', '虾', '花生'], tastes: ['清淡'] })
  c.storage.set(c.keys.bodyProfile, { heightCm: 170, weightKg: 80, age: 35 })
  prepare(c, ['鱼', '虾'])
  await c.page.onSubmit()
  assert.deepEqual(clone(c.page.data.analysis.filters.excludeIngredients), ['鱼', '虾', '花生'])
  assert.equal(c.page.data.draft.excludeIngredientsText, '鱼、虾、花生')
  assert.deepEqual(c.requests.map(request => request.route), ['/api/ai/parse', '/api/meta'])
  assert.deepEqual(c.requests[0].options.data, { message: '两个人，推荐一道家常菜' })
})
test('清空草稿不能绕过首页长期忌口，提交还会读取最新本机设置', async () => {
  const c = client()
  c.preferences({ excludeIngredients: ['花生'] })
  prepare(c)
  await c.page.onAnalyze()
  c.page.onDraftInput({ currentTarget: { dataset: { field: 'excludeIngredientsText' } }, detail: { value: '虾、虾' } })
  c.preferences({ excludeIngredients: ['花生', '乳制品'] })
  c.respond('/api/ai/recommend', () => result([{ id: 1, name: '番茄炒蛋', ingredients: ['鸡蛋2个', '番茄100克'] }]))
  await c.page.onSubmit()
  const request = c.requests.at(-1)
  assert.equal(request.route, '/api/ai/recommend')
  assert.deepEqual(request.options.data.confirmedFilters.excludeIngredients, ['虾', '花生', '乳制品'])
  assert.equal(c.page.data.items.length, 1)
  c.page.onDraftInput({ currentTarget: { dataset: { field: 'excludeIngredientsText' } }, detail: { value: '' } })
  assert.deepEqual(clone(c.page.confirmedFilters().excludeIngredients), ['花生', '乳制品'])
})
test('解析等待期间修改首页忌口，返回草稿仍保留最新设置', async () => {
  const c = client(), pending = deferred()
  c.preferences({ excludeIngredients: ['花生'] })
  prepare(c, ['虾'])
  c.respond('/api/ai/parse', () => pending.promise)
  const task = c.page.onAnalyze()
  await Promise.resolve()
  c.preferences({ excludeIngredients: ['花生', '鱼'] })
  pending.resolve(parsed(['虾']))
  await task
  assert.deepEqual(clone(c.page.data.analysis.filters.excludeIngredients), ['虾', '花生', '鱼'])
})
test('推荐等待期间更新忌口，隐藏禁食菜且不展示仍推荐该菜的旧回答', async () => {
  const c = client(), pending = deferred()
  c.preferences({ excludeIngredients: [] })
  prepare(c)
  await c.page.onAnalyze()
  c.respond('/api/ai/recommend', () => pending.promise)
  const task = c.page.onSubmit()
  await Promise.resolve()
  c.preferences({ excludeIngredients: ['花生'] })
  pending.resolve(result([{ id: 1, name: '花生鸡丁', ingredients: ['花生30克', '鸡肉200克'] },
    { id: 2, name: '番茄炒蛋', ingredients: ['番茄100克', '鸡蛋2个'] }]))
  await task
  assert.deepEqual(clone(c.page.data.items.map(item => item.id)), [2])
  assert.match(c.page.data.answer, /已隐藏不符合当前忌口/)
  assert.doesNotMatch(c.page.data.answer, /花生鸡丁/)
  assert.equal(c.page.data.recommendation, null)
})
test('已确认的本次忌口也不能被不合格推荐绕过', async () => {
  const c = client()
  c.preferences({ excludeIngredients: [] })
  prepare(c, ['虾'])
  await c.page.onAnalyze()
  c.respond('/api/ai/recommend', () => result([{ id: 1, name: '虾仁炒蛋', ingredients: ['虾仁200克', '鸡蛋2个'] }]))
  await c.page.onSubmit()
  assert.equal(c.requests.at(-1).options.data.confirmedFilters.excludeIngredients[0], '虾')
  assert.equal(c.page.data.items.length, 0)
  assert.match(c.page.data.answer, /已隐藏不符合当前忌口/)
})
test('离开助手后修改首页忌口，返回即更新草稿并隐藏旧禁食推荐', async () => {
  const c = client()
  c.preferences({ excludeIngredients: [] })
  prepare(c)
  await c.page.onAnalyze()
  c.respond('/api/ai/recommend', () => result([{ id: 1, name: '花生鸡丁', ingredients: ['花生30克'] }]))
  await c.page.onSubmit()
  assert.equal(c.page.data.items.length, 1)
  c.preferences({ excludeIngredients: ['花生'] })
  c.page.onShow()
  assert.equal(c.page.data.items.length, 0)
  assert.equal(c.page.data.draft.excludeIngredientsText, '花生')
  assert.match(c.page.data.answer, /已隐藏不符合当前忌口/)
})
test('指定菜谱做法问答保持可查看，只发送消息与菜谱编号，不发送身体资料', async () => {
  const c = client({ recipeId: '7', name: '花生鸡丁' })
  c.preferences({ excludeIngredients: ['花生'] })
  c.storage.set(c.keys.bodyProfile, { heightCm: 170, weightKg: 80, age: 35 })
  c.page.onInput({ detail: { value: '怎么做？' } })
  c.respond('/api/ai/recommend', () => ({ ...result([{ id: 7, name: '花生鸡丁', ingredients: ['花生30克'] }]), answer: '当前菜谱的做法' }))
  await c.page.onSubmit()
  assert.deepEqual(c.requests[0].options.data, { message: '怎么做？', recipeId: 7 })
  assert.equal(c.page.data.items[0].id, 7)
  assert.equal(c.page.data.answer, '当前菜谱的做法')
})
