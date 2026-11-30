const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')
const copy = value => JSON.parse(JSON.stringify(value))
const pause = () => new Promise(resolve => setImmediate(resolve))
const field = (name, value) => ({ currentTarget: { dataset: { field: name, value } }, detail: { value } })

function recipe(id) {
  return { id, name: `合成测试菜谱${id}`, cuisine: '家常菜', spicyLevel: 0, dietType: '荤食', mealRole: '菜肴',
    ingredients: ['鸡肉200克', '西兰花200克'], tastes: ['清淡'], steps: ['充分加热至熟透'], enabled: true,
    mealTimes: ['早餐', '午餐', '晚餐'], portion: { label: '一人份', grams: 400, servings: 1 },
    nutrition: { energyKcal: 400, proteinG: 30, fatG: 8, carbsG: 40, fiberG: 6, sodiumMg: 400, estimated: true, source: '合成测试，仅用于回归' } }
}

function client(options = {}) {
  const saved = new Map(), modules = new Map(), calls = [], modals = [], notices = []
  const wx = {
    getStorageSync: key => saved.has(key) ? copy(saved.get(key)) : '',
    setStorageSync: (key, value) => saved.set(key, copy(value)), removeStorageSync: key => saved.delete(key),
    showModal: value => { modals.push(value); value.success({ confirm: options.consent !== false }) },
    showToast: value => notices.push(value.title), showShareMenu() {},
    request(value) {
      const route = new URL(value.url).pathname, call = { route, data: value.data && copy(value.data), request: value }
      calls.push(call)
      if (route === '/api/me') return value.success({ statusCode: 200, data: { authMode: 'guest', user: { id: 1 }, preference: { allergies: [], maxSpicy: 3, dietType: '不限' } } })
      if (route === '/api/me/library') return value.success({ statusCode: 200, data: { favorites: [], dislikes: [] } })
      if (options.request) return options.request(call)
      assert.fail(`Unexpected route ${route}`)
    }
  }
  function load(file) {
    const filename = path.resolve(root, file)
    if (filename === path.join(root, 'utils/service-config.js')) return { baseUrl: 'http://127.0.0.1:3000', allowDevelopmentOverride: true }
    if (modules.has(filename)) return modules.get(filename)
    const module = { exports: {} }; let page
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, wx, Page: value => { page = value },
      require: name => load(path.resolve(path.dirname(filename), name)), setTimeout, clearTimeout, setInterval, clearInterval }, { filename })
    if (page) { page.data = copy(page.data); page.setData = patch => Object.assign(page.data, copy(patch)) }
    modules.set(filename, page || module.exports)
    return page || module.exports
  }
  const api = load('utils/api.js'), base = api.getBaseUrl()
  const sessionKey = `recipe-cloud:${base}:session`
  saved.set(sessionKey, { authMode: 'guest', user: { id: 1 }, token: 'synthetic-private-token', expiresAt: new Date(Date.now() + 3600000).toISOString() })
  saved.set(`recipe-cloud:${base}:consent-guest-v3`, true)
  saved.set(load('utils/recipe-catalog.js').cacheKey(), { base, items: [recipe(1), recipe(2), recipe(3), recipe(4)], revision: 'synthetic', cachedAt: Date.now() })
  const home = load('pages/index/index.js'); home._pageVisible = true; home.loadLocalState()
  function body() {
    for (const [key, value] of Object.entries({ heightCm: '170', weightKg: '70', age: '28', targetWeightKg: '65' })) home.onBodyInput(field(key, value))
    for (const [key, value] of Object.entries({ sex: 'male', activityLevel: 'light', goal: 'gentle-loss', specialStatus: 'none' })) home.onBodyOption(field(key, value))
    home.onSaveBodyProfile()
  }
  return { home, api, base, saved, sessionKey, calls, modals, notices, load, body }
}

function send(call, data) { call.request.success({ statusCode: 200, data }) }
const parsed = (mode = 'model', updates = { weightKg: '68' }) => ({ mode, preview: { updates } })
function explained(call, mode = 'model') {
  send(call, { mode, explanation: '按菜谱份量核对后，这份计划仍需关注蔬菜与主食的搭配。',
    preview: { kind: call.data.kind, targets: call.data.targets, meals: call.data.meals, totals: {} } })
}

test('身体描述逐次确认；取消、空输入、过长输入都不发送网络', async () => {
  const c = client({ consent: false }), home = c.home
  home.onGoalChatInput({ detail: { value: '我体重68公斤，想温和减脂' } })
  await home.onAnalyzeGoalChatWithAI()
  await home.onAnalyzeGoalChatWithAI()
  assert.equal(c.modals.length, 2)
  assert.match(c.modals[0].content, /百炼|这一次描述/)
  assert.match(c.modals[0].content, /服务端不保存/)
  assert.equal(c.calls.length, 0)
  assert.equal(home.data.nutritionAiBusy, false)
  assert.match(home.data.nutritionAiNotice, /未发送/)
  for (const value of ['', '字'.repeat(801)]) {
    home.onGoalChatInput({ detail: { value } }); await home.onAnalyzeGoalChatWithAI()
  }
  assert.equal(c.modals.length, 2)
  assert.equal(c.calls.length, 0)
})

test('确认后只发送当次描述，AI预览必须填入并保存才改变身体档案', async () => {
  const c = client({ request: call => send(call, parsed()) }), home = c.home, keys = c.load('utils/storage.js').KEYS
  c.body()
  home.onGoalChatInput({ detail: { value: '现在体重68公斤' } })
  await home.onAnalyzeGoalChatWithAI()
  assert.deepEqual(c.calls[0].data, { operation: 'parseProfile', message: '现在体重68公斤', consent: true })
  assert.equal(home.data.goalChatPreview.updates.weightKg, '68')
  assert.equal(home.data.goalChatPreview.requiresConfirmation, true)
  assert.equal(home.data.bodyInputs.weightKg, '70')
  assert.equal(c.saved.get(keys.bodyProfile).weightKg, '70')
  assert.match(home.data.nutritionAiNotice, /AI 识别完成/)
  home.onApplyGoalChat()
  assert.equal(home.data.bodyInputs.weightKg, '68')
  assert.equal(home.data.bodyProfileDirty, true)
  assert.equal(c.saved.get(keys.bodyProfile).weightKg, '70')
  home.onSaveBodyProfile()
  assert.equal(c.saved.get(keys.bodyProfile).weightKg, '68')
  assert.ok(!JSON.stringify(c.calls[0].data).includes('heightCm'))
  assert.ok(!JSON.stringify(c.calls[0].data).includes('targetWeightKg'))
})

test('身体识别的迟到响应不能回填已变更输入、身体资料、页面或账号', async () => {
  for (const change of ['message', 'body', 'page', 'account', 'service']) {
    let pending
    const c = client({ request: call => { pending = call } }), home = c.home
    home.onGoalChatInput({ detail: { value: '现在体重68公斤' } })
    const task = home.onAnalyzeGoalChatWithAI(); await pause()
    assert.ok(pending)
    if (change === 'message') { home.onGoalChatInput({ detail: { value: '新的输入' } }); home.onGoalChatInput({ detail: { value: '现在体重68公斤' } }) }
    if (change === 'body') home.onBodyInput(field('weightKg', '72'))
    if (change === 'page') home.onHide()
    if (change === 'account') c.saved.set(c.sessionKey, { ...c.saved.get(c.sessionKey), user: { id: 2 } })
    if (change === 'service') { c.api.setBaseUrl('http://another-service.test'); c.api.setBaseUrl(c.base) }
    send(pending, parsed()); await task
    assert.equal(home.data.goalChatPreview, null, change)
    assert.equal(home.data.nutritionAiBusy, false, change)
  }
})

test('网络失败、规则回退及无效身体字段均不冒充AI或自动保存', async () => {
  for (const mode of ['network', 'fallback', 'rules', 'invalid']) {
    const c = client({ request: call => mode === 'network' ? call.request.fail() : send(call, parsed(mode === 'invalid' ? 'model' : mode, mode === 'invalid' ? { weightKg: '-3' } : { weightKg: '68' })) }), home = c.home
    c.body(); const original = copy(c.saved.get(c.load('utils/storage.js').KEYS.bodyProfile))
    home.onGoalChatInput({ detail: { value: '体重68公斤' } }); await home.onAnalyzeGoalChatWithAI()
    assert.equal(home.data.nutritionAiBusy, false)
    assert.deepEqual(c.saved.get(c.load('utils/storage.js').KEYS.bodyProfile), original)
    if (['network', 'invalid'].includes(mode)) { assert.equal(home.data.goalChatPreview, null); assert.match(home.data.nutritionAiNotice, /未完成/) }
    else { assert.equal(home.data.goalChatPreview.source, 'local-rules'); assert.match(home.data.nutritionAiNotice, /规则识别/); assert.ok(!home.data.nutritionAiNotice.includes('AI 识别完成')) }
  }
})

test('AI仅解释有效本机计划，上传菜谱引用和四项目标，不上传身体档案或整份菜谱', async () => {
  const c = client({ request: call => explained(call) }), home = c.home
  await home.refreshOnlineSignals(); c.body()
  home.onPreferenceInput(field('excludeIngredients', '花生')); home.onSavePreferences()
  home.onBuildMealSuggestion(); home.onBuildDayPlan()
  const original = JSON.stringify([home.data.nutritionMealSuggestion, home.data.nutritionDayPlan])
  await home.onExplainMealWithAI(); await home.onExplainDayWithAI()
  const requests = c.calls.filter(call => call.route === '/api/ai/nutrition')
  assert.equal(requests.length, 2)
  assert.deepEqual(requests.map(call => call.data.kind), ['meal', 'day'])
  for (const request of requests) {
    assert.deepEqual(Object.keys(request.data).sort(), ['operation', 'kind', 'meals', 'targets', 'localExcludeIngredients'].sort())
    assert.deepEqual(Object.keys(request.data.targets).sort(), ['dailyEnergyKcal', 'dailyProteinG', 'dailyFiberG', 'dailySodiumMg'].sort())
    assert.deepEqual(request.data.localExcludeIngredients, ['花生'])
    for (const row of request.data.meals) for (const item of row.items) assert.deepEqual(Object.keys(item).sort(), ['portionScale', 'recipeId'])
    for (const field of ['heightCm', 'weightKg', 'age', 'sex', 'bodyProfile', 'ingredients', 'nutrition', 'source', 'synthetic-private-token']) assert.ok(!JSON.stringify(request.data).includes(`"${field}"`), field)
  }
  assert.equal(JSON.stringify([home.data.nutritionMealSuggestion, home.data.nutritionDayPlan]), original)
  assert.ok(home.data.aiMealExplanation)
  assert.ok(home.data.aiDayExplanation)
  assert.match(home.data.nutritionAiNotice, /AI 仅解释/)
})

test('没有计划、空计划、陌生来源或未核对账号限制时不调用AI解释', async () => {
  for (const invalid of ['missing', 'empty', 'foreign', 'blocked']) {
    const c = client(), home = c.home
    await home.refreshOnlineSignals(); c.body()
    if (invalid !== 'missing') home.onBuildMealSuggestion()
    if (invalid === 'empty') home.data.nutritionMealSuggestion.items = []
    if (invalid === 'foreign') home.data.nutritionMealSuggestion.items[0].catalogBase = 'http://foreign.test'
    if (invalid === 'blocked') home._onlineSignals = null
    const before = c.calls.length
    await home.onExplainMealWithAI()
    assert.equal(c.calls.length, before, invalid)
    assert.equal(home.data.aiMealExplanation, '')
    assert.ok(home.data.nutritionAiNotice)
  }
})

test('计划或忌口变化后解释失效，迟到解释不能覆盖新计划；后端错配也不能展示', async () => {
  for (const change of ['plan', 'exclusions', 'body', 'mismatch']) {
    let pending
    const c = client({ request: call => { pending = call } }), home = c.home
    await home.refreshOnlineSignals(); c.body(); home.onBuildMealSuggestion()
    const task = home.onExplainMealWithAI(); await pause()
    if (change === 'plan') home.onBuildMealSuggestion()
    if (change === 'exclusions') home.onPreferenceInput(field('excludeIngredients', '鸡肉'))
    if (change === 'body') home.onBodyInput(field('weightKg', '74'))
    if (change === 'mismatch') pending.data.meals[0].items[0].recipeId = 999
    explained(pending); await task
    assert.equal(home.data.aiMealExplanation, '', change)
    assert.equal(home.data.nutritionAiBusy, false)
    if (change === 'mismatch') assert.match(home.data.nutritionAiNotice, /未完成/)
  }
})

test('已显示的AI预览和解释在后续编辑或重新生成时清除', async () => {
  const c = client({ request: call => call.data.operation === 'parseProfile' ? send(call, parsed()) : explained(call) }), home = c.home
  await home.refreshOnlineSignals(); c.body(); home.onBuildMealSuggestion()
  await home.onExplainMealWithAI(); assert.ok(home.data.aiMealExplanation)
  home.onBuildMealSuggestion(); assert.equal(home.data.aiMealExplanation, '')
  home.onGoalChatInput({ detail: { value: '体重68公斤' } }); await home.onAnalyzeGoalChatWithAI()
  assert.ok(home.data.goalChatPreview)
  home.onBodyInput(field('heightCm', '172'))
  assert.equal(home.data.goalChatPreview, null)
})
