const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function homeClient(options = {}) {
  const root = path.resolve(__dirname, '..'), storage = new Map(), notices = [], cache = new Map(), requests = [], navigations = [], scrolls = [], setDataSizes = []
  const wx = {
    getStorageSync: key => storage.get(key) || '',
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    showToast: options => notices.push(options.title),
    showModal: options => options.success && options.success({ confirm: true }),
    showShareMenu() {},
    navigateTo: options => navigations.push(options.url),
    pageScrollTo: options => scrolls.push(options),
    request(requestOptions) {
      requests.push(requestOptions)
      if (options.request) return options.request(requestOptions)
      assert.fail('Local recommendations must work without networking')
    }
  }
  function load(filename) {
    const full = path.resolve(root, filename)
    if (full === path.join(root, 'utils/service-config.js')) return { baseUrl: 'http://127.0.0.1:3000', allowDevelopmentOverride: true }
    if (cache.has(full)) return cache.get(full)
    const module = { exports: {} }
    let page
    vm.runInNewContext(fs.readFileSync(full, 'utf8'), {
      module, wx, Page: value => { page = value },
      setTimeout, clearTimeout, setInterval, clearInterval,
      require: name => load(path.resolve(path.dirname(full), name))
    }, { filename: full })
    if (page) {
      page.data = JSON.parse(JSON.stringify(page.data))
      page.setData = patch => {
        const bytes = Buffer.byteLength(JSON.stringify(patch), 'utf8')
        setDataSizes.push(bytes)
        assert.ok(bytes < 900 * 1024, `WeChat setData payload must stay below 900 KiB; received ${bytes} bytes`)
        Object.assign(page.data, patch)
      }
    }
    cache.set(full, page || module.exports)
    return page || module.exports
  }
  return { load, wx, storage, notices, requests, navigations, scrolls, setDataSizes }
}
const event = (field, value) => ({ currentTarget: { dataset: { field, value } }, detail: { value } })
function saveBodyProfile(home, overrides = {}) {
  const profile = { heightCm: '170', weightKg: '70', age: '25', sex: 'male', activityLevel: 'light', goal: 'gentle-loss', targetWeightKg: '65', specialStatus: 'none', ...overrides }
  for (const [field, value] of Object.entries(profile)) {
    if (['heightCm', 'weightKg', 'age', 'targetWeightKg'].includes(field)) home.onBodyInput(event(field, value))
    else home.onBodyOption(event(field, value))
  }
  home.onSaveBodyProfile()
}

function fixtureRecipes() {
  return [
    backendFood(301),
    backendFood(302, { cuisine: '粤菜', ingredients: ['豆腐250克', '番茄150克'], dietType: '纯素' }),
    backendFood(303, { mealRole: '主食', ingredients: ['米饭200克', '鸡肉100克', '青菜100克'] }),
    backendFood(304, { cuisine: '粤菜', ingredients: ['鱼肉200克', '西兰花200克'] }),
    backendFood(305, { mealRole: '主食', ingredients: ['面条200克', '鸡蛋100克', '番茄100克'] }),
    backendFood(306, { tastes: ['香辣'], ingredients: ['鸡肉200克', '花生50克', '青菜150克'] })
  ].map(item => ({ ...item, mealTimes: ['早餐', '午餐', '晚餐'] }))
}

function cacheCatalog(c, items = fixtureRecipes(), revision = 'synthetic-backend-cache') {
  const api = c.load('utils/api.js'), catalog = c.load('utils/recipe-catalog.js')
  c.storage.set(catalog.cacheKey(), { base: api.getBaseUrl(), items, revision, cachedAt: Date.now() })
}

function cachedClient(options = {}) {
  const c = homeClient(options)
  cacheCatalog(c)
  return c
}

test('统一菜谱库已同步后可离线推荐，偏好生效，换菜和制作记录保留推荐信息', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js'), { KEYS } = c.load('utils/storage.js')
  home.onLoad()
  assert.equal(home._allFoods.length, fixtureRecipes().length)
  assert.ok(home.data.candidateCount > 0)
  home.beginCountdown = function(candidates, target) {
    this.setData({ currentFood: target, decisionStage: 'result' })
  }
  home.onStartDecision()
  assert.equal(home.data.currentFood.recommendation.mode, 'random')
  home.onModeTap(event('', 'preference'))
  home.onPreferenceInput(event('ingredients', '鸡肉、番茄'))
  home.onPreferenceInput(event('tastes', '清淡，清淡'))
  home.onPreferenceInput(event('cuisines', '粤菜'))
  home.onPreferenceInput(event('excludeIngredients', '花生'))
  assert.equal(home.data.preferences.ingredients.length, 0)
  home.onSavePreferences()
  assert.deepEqual(Array.from(home.data.preferences.tastes), ['清淡'])
  home.onStartDecision()
  assert.equal(home.data.currentFood.recommendation.mode, 'preference')
  assert.ok(!home._selectedFood.ingredients.some(value => value.includes('花生')))
  assert.ok(home.data.currentFood.recommendation.scoreRows.length)
  const first = home.data.currentFood.id
  home.onStartDecision()
  assert.notEqual(home.data.currentFood.id, first)
  home.onConfirmEat()
  const history = c.storage.get(KEYS.history)
  assert.equal(history.length, 1)
  assert.equal(history[0].recommendationMode, 'preference')
  assert.equal(history[0].catalogBase, c.load('utils/api.js').getBaseUrl())
  assert.ok(history[0].portion.grams > 0)
  assert.ok(history[0].nutrition.energyKcal >= 0)
  home.onConfirmEat()
  assert.equal(c.storage.get(KEYS.history).length, 1)
  home.onModeTap(event('', 'fat-loss'))
  assert.equal(home.data.candidateCount, 0)
  saveBodyProfile(home)
  assert.ok(home.data.candidateCount > 0)
  home.onStartDecision()
  const food = home.data.currentFood
  const n = c.load('utils/recommendation.js').getPerServingNutrition(food)
  assert.equal(food.recommendation.mode, 'fat-loss')
  assert.ok(n.energyKcal <= home.data.nutritionRules.maxEnergyKcal)
  assert.ok(n.proteinG >= home.data.nutritionRules.minProteinG)
  assert.ok(n.fiberG >= home.data.nutritionRules.minFiberG)
  assert.ok(n.sodiumMg <= home.data.nutritionRules.maxSodiumMg)
  home.onHide()
  home.onShow()
  assert.equal(home.data.filters.mode, 'fat-loss')
  assert.equal(home.data.preferences.cuisines[0], '粤菜')
})

test('减脂需有效身体资料，未保存或无效输入不会使用旧规则继续推荐', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js'), { KEYS } = c.load('utils/storage.js')
  home.onLoad()
  home.onModeTap(event('', 'fat-loss'))
  assert.equal(home.data.candidateCount, 0)
  home.onStartDecision()
  assert.equal(home.data.currentFood, null)
  assert.equal(home.data.decisionStage, 'idle')
  assert.ok(!c.storage.has(KEYS.bodyProfile))
  saveBodyProfile(home)
  assert.ok(home.data.candidateCount > 0)
  const saved = c.storage.get(KEYS.bodyProfile)
  home.onBodyInput(event('heightCm', '0'))
  home.onSaveBodyProfile()
  assert.equal(c.storage.get(KEYS.bodyProfile), saved)
  assert.equal(home.data.candidateCount, 0)
  assert.ok(home.data.bodyInputError)
  home.onCancelBodyEdit()
  assert.ok(home.data.candidateCount > 0)
})

test('减脂主操作展开并定位身体资料，不保存资料也不发起推荐', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js'), { KEYS } = c.load('utils/storage.js')
  home.loadLocalState()
  home.applyFilters({ mode: 'fat-loss' })
  home.setData({ bodyProfileEditing: false })
  assert.equal(home.data.decisionView.action, 'body')
  home.onPrimaryAction()
  assert.equal(home.data.bodyProfileExpanded, true)
  assert.equal(home.data.bodyProfileEditing, true)
  assert.equal(c.scrolls.at(-1).selector, '#body-profile')
  assert.equal(home.data.currentFood, null)
  assert.equal(home.data.candidateCount, 0)
  assert.equal(c.storage.has(KEYS.bodyProfile), false)
  assert.equal(c.requests.length, 0)
})

test('身体资料默认收起，已保存资料展开收起不改变推荐结果、目标或登录状态', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js'), { KEYS } = c.load('utils/storage.js')
  assert.equal(home.data.bodyProfileExpanded, false)
  home.loadLocalState()
  home.onModeTap(event('', 'fat-loss'))
  assert.equal(home.data.bodyProfileExpanded, false)
  saveBodyProfile(home)
  home.onStartDecision()
  const saved = JSON.stringify(c.storage.get(KEYS.bodyProfile))
  const snapshot = JSON.stringify({
    profile: home.data.bodyProfile, inputs: home.data.bodyInputs,
    editing: home.data.bodyProfileEditing, dirty: home.data.bodyProfileDirty,
    plan: home.data.bodyPlan, rules: home.data.nutritionRules,
    ready: home.data.isPersonalNutritionReady, count: home.data.candidateCount,
    food: home.data.currentFood, decision: home.data.decisionView
  })
  home.setData({ bodyProfileExpanded: false })
  for (const expanded of [true, false, true]) {
    home.onToggleBodyProfile()
    assert.equal(home.data.bodyProfileExpanded, expanded)
    assert.equal(JSON.stringify({
      profile: home.data.bodyProfile, inputs: home.data.bodyInputs,
      editing: home.data.bodyProfileEditing, dirty: home.data.bodyProfileDirty,
      plan: home.data.bodyPlan, rules: home.data.nutritionRules,
      ready: home.data.isPersonalNutritionReady, count: home.data.candidateCount,
      food: home.data.currentFood, decision: home.data.decisionView
    }), snapshot)
    assert.equal(JSON.stringify(c.storage.get(KEYS.bodyProfile)), saved)
  }
  assert.equal(c.requests.length, 0)
  assert.equal(c.navigations.length, 0)
})

test('身体资料草稿收起再展开仍保留，折叠不能绕过未保存资料的减脂限制', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js'), { KEYS } = c.load('utils/storage.js')
  home.loadLocalState()
  home.onModeTap(event('', 'fat-loss'))
  saveBodyProfile(home)
  const saved = JSON.stringify(c.storage.get(KEYS.bodyProfile))
  home.onEditBodyProfile()
  assert.equal(home.data.bodyProfileExpanded, true)
  home.onBodyInput(event('weightKg', '76'))
  home.onToggleBodyProfile()
  assert.equal(home.data.bodyProfileExpanded, false)
  assert.equal(home.data.bodyInputs.weightKg, '76')
  assert.equal(home.data.bodyProfileEditing, true)
  assert.equal(home.data.bodyProfileDirty, true)
  assert.equal(home.data.isPersonalNutritionReady, false)
  assert.equal(home.data.candidateCount, 0)
  home.onToggleBodyProfile()
  assert.equal(home.data.bodyProfileExpanded, true)
  assert.equal(home.data.bodyInputs.weightKg, '76')
  assert.equal(JSON.stringify(c.storage.get(KEYS.bodyProfile)), saved)
  home.onCancelBodyEdit()
  assert.equal(home.data.bodyInputs.weightKg, '70')
  assert.equal(home.data.isPersonalNutritionReady, true)
  assert.ok(home.data.candidateCount > 0)
  home.onEditBodyProfile()
  home.onBodyInput(event('weightKg', '76'))
  home.onToggleBodyProfile()
  home.onStartDecision()
  assert.equal(home.data.currentFood, null)
  assert.equal(home.data.bodyProfileExpanded, true)
  assert.equal(home.data.bodyInputs.weightKg, '76')
  home.onSaveBodyProfile()
  assert.equal(c.storage.get(KEYS.bodyProfile).weightKg, '76')
  assert.equal(home.data.isPersonalNutritionReady, true)
  assert.ok(home.data.candidateCount > 0)
  assert.equal(c.requests.length, 0)
})

test('明确填入 AI 身体资料时展开核对，尚未保存不改存档或启用减脂推荐', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js'), { KEYS } = c.load('utils/storage.js')
  home.loadLocalState()
  home.onModeTap(event('', 'fat-loss'))
  saveBodyProfile(home)
  const saved = JSON.stringify(c.storage.get(KEYS.bodyProfile))
  home.setData({ bodyProfileExpanded: false, goalChatPreview: {
    updates: { weightKg: '75' }, requiresConfirmation: true,
    changes: ['体重调整为 75 kg']
  } })
  home.onApplyGoalChat()
  assert.equal(home.data.bodyProfileExpanded, true)
  assert.equal(home.data.bodyInputs.weightKg, '75')
  assert.equal(home.data.bodyProfileEditing, true)
  assert.equal(home.data.bodyProfileDirty, true)
  assert.equal(home.data.isPersonalNutritionReady, false)
  assert.equal(home.data.candidateCount, 0)
  assert.equal(JSON.stringify(c.storage.get(KEYS.bodyProfile)), saved)
  assert.equal(c.requests.length, 0)
})

test('切换推荐模式或返回首页时身体资料恢复收起，已保存资料与个人目标保留', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js'), { KEYS } = c.load('utils/storage.js')
  home.onLoad()
  home.onModeTap(event('', 'fat-loss'))
  saveBodyProfile(home)
  const saved = JSON.stringify(c.storage.get(KEYS.bodyProfile))
  const energy = home.data.bodyPlan.dailyEnergyKcal
  home.setData({ bodyProfileExpanded: true })
  home.onModeTap(event('', 'preference'))
  assert.equal(home.data.bodyProfileExpanded, false)
  home.onModeTap(event('', 'fat-loss'))
  assert.equal(home.data.bodyProfileExpanded, false)
  assert.equal(home.data.isPersonalNutritionReady, true)
  assert.equal(home.data.bodyPlan.dailyEnergyKcal, energy)
  home.onToggleBodyProfile()
  home.onHide()
  home.onShow()
  assert.equal(home.data.bodyProfileExpanded, false)
  assert.equal(home.data.isPersonalNutritionReady, true)
  assert.equal(home.data.bodyPlan.dailyEnergyKcal, energy)
  assert.equal(JSON.stringify(c.storage.get(KEYS.bodyProfile)), saved)
  assert.equal(c.requests.length, 0)
})

test('身体资料已有未保存输入时，主操作只引导定位，不丢弃当前草稿', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js'), { KEYS } = c.load('utils/storage.js')
  home.loadLocalState()
  home.applyFilters({ mode: 'fat-loss' })
  saveBodyProfile(home)
  const saved = JSON.stringify(c.storage.get(KEYS.bodyProfile))
  home.onEditBodyProfile()
  home.onBodyInput(event('weightKg', '76'))
  assert.equal(home.data.bodyProfileDirty, true)
  home.onPrimaryAction()
  assert.equal(home.data.bodyInputs.weightKg, '76')
  assert.equal(home.data.bodyProfileDirty, true)
  assert.equal(JSON.stringify(c.storage.get(KEYS.bodyProfile)), saved)
  assert.equal(c.scrolls.at(-1).selector, '#body-profile')
  assert.equal(home.data.candidateCount, 0)
  assert.equal(c.requests.length, 0)
})

test('无合适菜谱时主操作展开用餐条件，不清除忌口或自动放宽筛选', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js')
  home.loadLocalState()
  home.onPreferenceInput(event('excludeIngredients', '花生'))
  home.onSavePreferences()
  home.applyFilters({ category: '饮料' })
  const filters = JSON.stringify(home.data.filters), preferences = JSON.stringify(home.data.preferences)
  assert.equal(home.data.candidateCount, 0)
  assert.equal(home.data.decisionView.action, 'filters')
  home.onPrimaryAction()
  assert.equal(home.data.filtersExpanded, true)
  assert.equal(c.scrolls.at(-1).selector, '#meal-filters')
  assert.equal(JSON.stringify(home.data.filters), filters)
  assert.equal(JSON.stringify(home.data.preferences), preferences)
  assert.equal(home.data.currentFood, null)
  assert.equal(c.requests.length, 0)
})

test('展开收起推荐说明只改变显示，不登录、不请求推荐或修改筛选', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js')
  home.loadLocalState()
  const count = home.data.candidateCount, filters = JSON.stringify(home.data.filters)
  assert.equal(home.data.recommendationInfoExpanded, false)
  home.onToggleRecommendationInfo()
  assert.equal(home.data.recommendationInfoExpanded, true)
  home.onToggleRecommendationInfo()
  assert.equal(home.data.recommendationInfoExpanded, false)
  assert.equal(home.data.candidateCount, count)
  assert.equal(JSON.stringify(home.data.filters), filters)
  assert.equal(home.data.currentFood, null)
  assert.equal(c.requests.length, 0)
  assert.equal(c.navigations.length, 0)
})

test('推荐结果的做法和推荐原因分别默认折叠，展开仅使用当前菜谱原文且不请求网络', async () => {
  const c = cachedClient()
  const items = fixtureRecipes().map(item => ({ ...item,
    preparations: [`${item.id}：备齐当前菜谱食材。`], notes: [`${item.id}：保留来源中的注意事项。`],
    sourceText: `${item.id}：不应传入详情面板的整篇来源内容。` }))
  cacheCatalog(c, items)
  const home = c.load('pages/index/index.js')
  home.onLoad()
  home.onModeTap(event('', 'preference'))
  await home.onStartDecision()
  assert.equal(home.data.decisionStage, 'result')
  assert.equal(home.data.showRecipeDetails, false)
  assert.equal(home.data.recipeDetails, null)
  assert.equal(home.data.showRecommendationDetails, false)
  const selected = home._selectedFood, requests = c.requests.length, navigations = c.navigations.length
  const originalCard = JSON.stringify(home.data.currentFood), filters = JSON.stringify(home.data.filters)
  home.onToggleRecommendationDetails()
  assert.equal(home.data.showRecommendationDetails, true)
  assert.equal(home.data.showRecipeDetails, false)
  assert.equal(home.data.recipeDetails, null)
  home.onToggleRecipeDetails()
  assert.equal(home.data.showRecipeDetails, true)
  assert.equal(home.data.showRecommendationDetails, true)
  assert.deepEqual(Object.keys(home.data.recipeDetails).sort(), ['ingredients', 'notes', 'preparations', 'steps'])
  for (const field of ['ingredients', 'steps', 'preparations', 'notes']) {
    assert.deepEqual(Array.from(home.data.recipeDetails[field]), Array.from(selected[field]), `Only the selected recipe supplies ${field}`)
  }
  assert.ok(!JSON.stringify(home.data.recipeDetails).includes('整篇来源内容'))
  assert.ok(home.data.recipeDetails.steps.length > 0)
  assert.equal(Object.hasOwn(home.data.currentFood, 'steps'), false)
  home.onToggleRecommendationDetails()
  assert.equal(home.data.showRecommendationDetails, false)
  assert.equal(home.data.showRecipeDetails, true)
  home.onToggleRecipeDetails()
  assert.equal(home.data.showRecipeDetails, false)
  assert.equal(home.data.recipeDetails, null)
  assert.equal(JSON.stringify(home.data.currentFood), originalCard)
  assert.equal(JSON.stringify(home.data.filters), filters)
  assert.equal(c.requests.length, requests)
  assert.equal(c.navigations.length, navigations)
})

test('换一道和切换推荐模式会收起旧详情，新做法属于新选中的菜谱', async () => {
  const c = cachedClient(), home = c.load('pages/index/index.js')
  home.onLoad()
  home.onModeTap(event('', 'preference'))
  await home.onStartDecision()
  const first = home.data.currentFood.id
  home.onToggleRecipeDetails()
  home.onToggleRecommendationDetails()
  await home.onStartDecision()
  assert.notEqual(home.data.currentFood.id, first)
  assert.equal(home.data.showRecipeDetails, false)
  assert.equal(home.data.recipeDetails, null)
  assert.equal(home.data.showRecommendationDetails, false)
  home.onToggleRecipeDetails()
  assert.deepEqual(Array.from(home.data.recipeDetails.ingredients), Array.from(home._selectedFood.ingredients))
  home.onToggleRecommendationDetails()
  home.onModeTap(event('', 'random'))
  assert.equal(home.data.currentFood, null)
  assert.equal(home.data.showRecipeDetails, false)
  assert.equal(home.data.recipeDetails, null)
  assert.equal(home.data.showRecommendationDetails, false)
})

test('返回首页或取消重新抽选时不沿用已展开的结果详情', async () => {
  const c = cachedClient(), home = c.load('pages/index/index.js')
  home.onLoad()
  home.onModeTap(event('', 'preference'))
  await home.onStartDecision()
  home.onToggleRecipeDetails()
  home.onToggleRecommendationDetails()
  home.onHide()
  home.onShow()
  assert.equal(home.data.showRecipeDetails, false)
  assert.equal(home.data.recipeDetails, null)
  assert.equal(home.data.showRecommendationDetails, false)
  await home.onStartDecision()
  home.onToggleRecipeDetails()
  home.onToggleRecommendationDetails()
  home.beginCountdown([home._selectedFood], home._selectedFood)
  home.onCancelDecision()
  assert.equal(home.data.decisionStage, 'idle')
  assert.equal(home.data.currentFood, null)
  assert.equal(home.data.showRecipeDetails, false)
  assert.equal(home.data.recipeDetails, null)
  assert.equal(home.data.showRecommendationDetails, false)
})

test('服务来源改变后无法点开上一服务的食材做法，也不会带到同号新菜谱', async () => {
  const c = cachedClient(), home = c.load('pages/index/index.js'), api = c.load('utils/api.js')
  home.onLoad()
  home.onModeTap(event('', 'preference'))
  await home.onStartDecision()
  const oldId = home.data.currentFood.recipeId, requests = c.requests.length
  api.setBaseUrl('http://127.0.0.1:4200')
  cacheCatalog(c, [backendFood(oldId, { ingredients: ['另一服务专用食材100克'], steps: ['另一服务的做法。'] })])
  home.onToggleRecipeDetails()
  assert.equal(home.data.currentFood, null)
  assert.equal(home.data.showRecipeDetails, false)
  assert.equal(home.data.recipeDetails, null)
  assert.equal(home.data.showRecommendationDetails, false)
  assert.match(c.notices.at(-1), /服务地址已改变/)
  await home.onStartDecision()
  home.onToggleRecipeDetails()
  assert.equal(home.data.currentFood.recipeId, oldId)
  assert.deepEqual(Array.from(home.data.recipeDetails.ingredients), ['另一服务专用食材100克'])
  assert.deepEqual(Array.from(home.data.recipeDetails.steps), ['另一服务的做法。'])
  assert.equal(c.requests.length, requests)
})

test('旧本机菜单原样保留且不参与推荐；后台缺营养不进入减脂，重置偏好不删除个人身体资料', () => {
  const c = cachedClient(), { KEYS } = c.load('utils/storage.js')
  c.storage.set(KEYS.filters, { category: '全部', people: 1, budget: 25 })
  c.storage.set(KEYS.customFoods, [{ id: 'custom-old', name: '旧菜单', category: '中餐', emoji: '🍽️' }])
  c.storage.set(KEYS.builtInOverrides, { 1: { name: '旧覆盖' } })
  c.storage.set(KEYS.excludedFoods, [1, 'unknown-old-id'])
  const retained = [KEYS.customFoods, KEYS.builtInOverrides, KEYS.excludedFoods].map(key => [key, JSON.stringify(c.storage.get(key))])
  cacheCatalog(c, [...fixtureRecipes(), backendFood(399, { ingredients: ['豆腐200克'], nutrition: null, portion: null })])
  const home = c.load('pages/index/index.js')
  home.onLoad()
  assert.equal(home.data.filters.mode, 'random')
  assert.ok(!Object.prototype.hasOwnProperty.call(home.data.filters, 'budget'))
  assert.ok(!home._allFoods.some(food => food.id === 'custom-old' || food.name === '旧覆盖'))
  assert.equal(home._allFoods.find(food => food.id === 'recipe:399').nutrition, null)
  home.onPreferenceInput(event('excludeIngredients', '鸡肉'))
  home.onSavePreferences()
  saveBodyProfile(home)
  home.onModeTap(event('', 'fat-loss'))
  assert.ok(home.data.nutritionMissingCount > 0)
  for (const [key, value] of retained) assert.equal(JSON.stringify(c.storage.get(key)), value)
  c.storage.set(KEYS.nutritionRules, { maxEnergyKcal: 450 })
  const settings = c.load('pages/settings/settings.js')
  settings.onResetPreferences()
  assert.ok(!c.storage.has(KEYS.preferences))
  assert.ok(!c.storage.has(KEYS.nutritionRules))
  assert.ok(c.storage.has(KEYS.customFoods))
  assert.ok(c.storage.has(KEYS.bodyProfile))
})

test('后台菜品资料同步变化后首页清除旧推荐依据，防止展示旧营养评分', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js')
  home.onLoad()
  home.beginCountdown = function(candidates, target) { this.setData({ currentFood: target, decisionStage: 'result' }) }
  home.onStartDecision()
  const id = home.data.currentFood.id
  cacheCatalog(c, fixtureRecipes().map(item => `recipe:${item.id}` === id ? { ...item, tastes: ['改变的口味'] } : item), 'changed')
  home.onShow()
  assert.equal(home.data.currentFood, null)
  assert.equal(home.data.decisionStage, 'idle')
})

test('关闭随机反馈权重后返回首页清除旧加权解释', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js'), { KEYS } = c.load('utils/storage.js')
  home.onLoad()
  home.beginCountdown = function(candidates, target) { this.setData({ currentFood: target, decisionStage: 'result' }) }
  home.onStartDecision()
  c.storage.set(KEYS.settings, { weightedFeedback: false })
  home.onShow()
  assert.equal(home.data.weightedFeedback, false)
  assert.equal(home.data.currentFood, null)
  home.onStartDecision()
  assert.match(home.data.currentFood.recommendation.reason, /等概率/)
  assert.equal(home.data.currentFood.recommendation.scoreRows[0].value, 1)
})

test('不同身体资料生成不同用餐预算，喜好立即推荐，减脂需档案且使用个人份量', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js')
  home.onLoad()
  home.beginCountdown = () => assert.fail('Preference and nutrition modes do not need a draw animation')
  home.onModeTap(event('', 'preference'))
  home.onStartDecision()
  assert.equal(home.data.decisionStage, 'result')
  home.onModeTap(event('', 'fat-loss'))
  saveBodyProfile(home)
  const firstBudget = home.data.nutritionRules.maxEnergyKcal
  assert.equal(home.data.personalizedMeal.mealTime, '午餐')
  saveBodyProfile(home, { weightKg: '85' })
  assert.ok(home.data.nutritionRules.maxEnergyKcal > firstBudget)
  home.onStartDecision()
  assert.equal(home.data.decisionStage, 'result')
  assert.match(home.data.currentFood.recommendation.reason, /你的午餐预算/)
  assert.equal(home.data.filters.people, 1)
  home.onMealTimeTap(event('', '早餐'))
  assert.equal(home.data.personalizedMeal.mealTime, '早餐')
  const breakfastBudget = home.data.nutritionRules.maxEnergyKcal
  home.onMealTimeTap(event('', '午餐'))
  assert.ok(home.data.nutritionRules.maxEnergyKcal > breakfastBudget)
})

test('聊天识别先预览后填草稿，保存才更新资料；搭配和每日计划不追加用餐历史', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js'), { KEYS } = c.load('utils/storage.js')
  home.onLoad()
  home.onModeTap(event('', 'fat-loss'))
  saveBodyProfile(home)
  const saved = c.storage.get(KEYS.bodyProfile)
  home.onBuildMealSuggestion()
  home.onBuildDayPlan()
  assert.ok(home.data.nutritionMealSuggestion.items.length > 0)
  assert.equal(home.data.nutritionDayPlan.meals.length, 3)
  assert.ok(!c.storage.has(KEYS.history))
  home.onGoalChatInput({ detail: { value: '我的体重现在75公斤，想维持体重' } })
  home.onAnalyzeGoalChat()
  assert.equal(c.storage.get(KEYS.bodyProfile), saved)
  assert.ok(home.data.goalChatPreview.changes.length)
  home.onApplyGoalChat()
  assert.equal(home.data.bodyInputs.weightKg, '75')
  assert.equal(home.data.bodyProfileDirty, true)
  assert.equal(home.data.isPersonalNutritionReady, false)
  assert.equal(c.storage.get(KEYS.bodyProfile), saved)
  home.onSaveBodyProfile()
  assert.equal(c.storage.get(KEYS.bodyProfile).weightKg, '75')
  assert.equal(home.data.bodyProfile.goal, 'maintain')
  assert.equal(home.data.bodyPlan.deficitKcal, 0)
  home.onClearBodyProfile()
  assert.ok(!c.storage.has(KEYS.bodyProfile))
  assert.equal(home.data.candidateCount, 0)
  assert.equal(home.data.nutritionMealSuggestion, null)
  assert.equal(home.data.nutritionDayPlan, null)
  assert.equal(home.data.goalChatMessage, '')
})

test('减脂配餐及日计划共用账号过敏和不喜欢限制，旧已选菜不能绕过', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js'), api = c.load('utils/api.js')
  home.onLoad()
  home.onModeTap(event('', 'fat-loss'))
  saveBodyProfile(home)
  home.onPreferenceInput(event('excludeIngredients', '鸡蛋'))
  home.onSavePreferences()
  home._onlineSignalContext = api.captureContext()
  home._onlineSignals = {
    preferences: { allergies: ['花生', '鱼类'], cuisines: ['粤菜'], maxSpicy: 0, dietType: '不限' },
    dislikeCounts: { 'recipe:301': 1, 'recipe:303': 1 }
  }
  // This formerly selected dish now conflicts with the account peanut allergy.
  home.setData({ currentFood: home._allFoods.find(food => food.recipeId === 306) })
  const context = home.nutritionWorkflowContext()
  assert.deepEqual(Array.from(context.foods, food => food.recipeId), [302, 305])
  assert.ok(context.preferences.excludeIngredients.includes('花生'))
  assert.ok(context.preferences.excludeIngredients.includes('鱼'))
  assert.ok(context.preferences.excludeIngredients.includes('鸡蛋'))
  home.onBuildMealSuggestion()
  home.onBuildDayPlan()
  assert.ok(home.data.nutritionMealSuggestion.items.length > 0)
  assert.ok(home.data.nutritionMealSuggestion.items.every(food => food.recipeId === 302))
  assert.match(home.data.nutritionMealSuggestion.notice, /当前菜品不符合/)
  const planned = home.data.nutritionDayPlan.meals.flatMap(meal => meal.items)
  assert.ok(planned.length > 0)
  assert.ok(planned.every(food => food.recipeId === 302))
  assert.equal(c.requests.length, 0, 'These local nutrition workflows must not upload body measurements')
})

test('修改身体资料期间暂停推荐，取消可恢复；换一道后旧搭配依据失效', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js')
  home.onLoad()
  home.onModeTap(event('', 'fat-loss'))
  saveBodyProfile(home)
  home.onStartDecision()
  const first = home.data.currentFood.id
  home.onBuildMealSuggestion()
  assert.ok(home.data.nutritionMealSuggestion.items.some(item => item.id === first))
  home.onStartDecision()
  assert.notEqual(home.data.currentFood.id, first)
  assert.equal(home.data.nutritionMealSuggestion, null)
  home.onEditBodyProfile()
  assert.equal(home.data.isPersonalNutritionReady, false)
  assert.equal(home.data.candidateCount, 0)
  assert.equal(home.data.currentFood, null)
  home.onCancelBodyEdit()
  assert.equal(home.data.isPersonalNutritionReady, true)
  assert.ok(home.data.candidateCount > 0)
})

function backendFood(id = 301, overrides = {}) {
  return { id, name: `后台菜谱${id}`, cuisine: '家常菜', spicyLevel: 0, dietType: '荤食', mealRole: '菜肴',
    ingredients: ['鸡肉200克', '香菇100克', '青菜100克'], steps: ['食材洗净切块，鸡肉单独处理。', '充分加热至鸡肉熟透，调味盛出。'],
    tastes: ['清淡'], enabled: true, portion: { label: '一人份', grams: 400, servings: 1 },
    nutrition: { energyKcal: 400, proteinG: 30, fatG: 8, carbsG: 40, fiberG: 6, sodiumMg: 500, estimated: true, source: '合成测试配方；仅用于算法验证' }, ...overrides }
}

function authorize(c) {
  const base = c.load('utils/api.js').getBaseUrl(), prefix = `recipe-cloud:${base}:`
  c.storage.set(`${prefix}session`, { authMode: 'guest', user: { id: 1 }, token: 'catalog-test', expiresAt: new Date(Date.now() + 3600000).toISOString() })
  c.storage.set(`${prefix}consent-guest-v3`, true)
  const catalogRequest = c.wx.request
  c.wx.request = options => {
    const route = new URL(options.url).pathname
    if (route === '/api/me' || route === '/api/me/library' || route === '/api/recommendations/unified') {
      c.requests.push(options)
      if (route === '/api/recommendations/unified') return options.fail()
      return options.success({ statusCode: 200, data: route === '/api/me'
        ? { authMode: 'guest', user: { id: 1 }, preference: { allergies: [], dietType: '不限', maxSpicy: 3 } }
        : { favorites: [], dislikes: [] } })
    }
    return catalogRequest(options)
  }
}

test('未同步时没有菜品，三推荐仅使用统一已上架菜谱且保留旧本机资料', async () => {
  let items = [backendFood(), backendFood(302, { nutrition: null, portion: null, tastes: ['香辣'] })]
  const c = homeClient({ request: options => options.success({ statusCode: 200, data: { items, revision: 'backend-revision' } }) })
  const { KEYS } = c.load('utils/storage.js')
  c.storage.set(KEYS.customFoods, [{ id: 'custom-only', name: '私有自定义', category: '中餐' }])
  const home = c.load('pages/index/index.js')
  home.onLoad()
  await home.refreshRecipeCatalog()
  assert.equal(c.requests.length, 0)
  assert.equal(home.data.catalogSourceLabel, '统一菜谱库 · 尚未同步')
  assert.equal(home._allFoods.length, 0)
  assert.equal(home.data.candidateCount, 0)
  home.onStartDecision()
  assert.equal(home.data.currentFood, null)
  assert.match(c.notices.at(-1), /请先连接并同步/)
  authorize(c)
  await home.onConnectRecipeCatalog()
  assert.equal(home.data.catalogConnected, true)
  assert.equal(home._allFoods.length, 2)
  assert.ok(home._allFoods.every(food => String(food.id).startsWith('recipe:')))
  assert.equal(c.storage.get(KEYS.customFoods)[0].name, '私有自定义')
  assert.equal(home.data.catalogLoading, false)
  home.beginCountdown = function(candidates, target) { this.setData({ currentFood: target, decisionStage: 'result' }) }
  await home.onStartDecision()
  assert.ok([301, 302].includes(home.data.currentFood.recipeId))
  home.onModeTap(event('', 'preference'))
  home.onPreferenceInput(event('tastes', '清淡'))
  home.onSavePreferences()
  await home.onStartDecision()
  assert.equal(home.data.currentFood.recipeId, 301)
  home.onOpenRecommendedRecipe()
  assert.match(c.navigations[0], /recipe-detail\?id=301&people=1$/)
  home.onModeTap(event('', 'fat-loss'))
  saveBodyProfile(home)
  assert.equal(home.data.candidateCount, 1)
  await home.onStartDecision()
  assert.equal(home.data.currentFood.recipeId, 301)
  for (const request of c.requests) {
    assert.match(request.url, /\/api\/(recipe-catalog|me|me\/library|recommendations\/unified)$/)
    if (request.url.endsWith('/api/recipe-catalog')) assert.equal(request.data, undefined)
  }
  items = [backendFood(302, { nutrition: null, portion: null })]
  await home.onRefreshRecipeCatalog()
  assert.equal(home.data.currentFood, null)
  assert.equal(home.data.candidateCount, 0)
  assert.equal(home._allFoods.length, 1)
  assert.equal(home.data.nutritionExcludedCount, 1)
  items = []
  await home.onRefreshRecipeCatalog()
  assert.equal(home._allFoods.length, 0)
  assert.equal(home.data.catalogConnected, true)
  assert.match(home.data.catalogNotice, /暂无已上架/)
})

test('后台刷新保留用户正在填写的身体资料草稿；断网使用后台缓存', async () => {
  let offline = false
  const c = homeClient({ request: options => offline ? options.fail() : options.success({ statusCode: 200, data: { items: [backendFood()], revision: 'first' } }) })
  authorize(c)
  const home = c.load('pages/index/index.js')
  home.onLoad()
  await home.refreshRecipeCatalog()
  home.onBodyInput(event('heightCm', '179'))
  home.onBodyInput(event('weightKg', '78'))
  assert.equal(home.data.bodyProfileDirty, true)
  await home.onRefreshRecipeCatalog()
  assert.equal(home.data.bodyInputs.heightCm, '179')
  assert.equal(home.data.bodyInputs.weightKg, '78')
  assert.equal(home.data.bodyProfileDirty, true)
  offline = true
  await home.onRefreshRecipeCatalog()
  assert.equal(home._allFoods.length, 1)
  assert.equal(home._allFoods[0].id, 'recipe:301')
  assert.match(home.data.catalogSourceLabel, /统一菜谱库 · 离线可用/)
  assert.match(home.data.catalogNotice, /无法获知后台下架/)
})

test('近期回避只使用当前地址明确标记的历史，旧记录保留且新记录附菜谱地址', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js'), api = c.load('utils/api.js'), { KEYS } = c.load('utils/storage.js')
  const base = api.getBaseUrl(), now = new Date().toISOString()
  const history = [
    { id: 'different-service', foodId: 'recipe:301', catalogBase: 'http://127.0.0.1:3100', confirmedAt: now },
    { id: 'legacy-without-base', foodId: 'recipe:302', confirmedAt: now },
    { id: 'same-service', foodId: 'recipe:303', catalogBase: base, confirmedAt: now }
  ]
  c.storage.set(KEYS.history, history)
  home.onLoad()
  assert.equal(home.data.candidateCount, fixtureRecipes().length - 1)
  assert.deepEqual(Array.from(home.nutritionWorkflowContext().history, item => item.id), ['same-service'])
  assert.equal(c.storage.get(KEYS.history), history)
  home.beginCountdown = function(candidates, target) { this.setData({ currentFood: target, decisionStage: 'result' }) }
  home.onStartDecision()
  assert.notEqual(home.data.currentFood.id, 'recipe:303')
  home.onConfirmEat()
  const recorded = c.storage.get(KEYS.history)
  assert.equal(recorded[0].catalogBase, base)
  assert.equal(recorded.length, history.length + 1)
  assert.equal(recorded.find(item => item.id === 'legacy-without-base').catalogBase, undefined)
  api.setBaseUrl('http://127.0.0.1:3100')
  home.onShow()
  assert.equal(home._allFoods.length, 0)
  assert.equal(home.data.currentFood, null)
  assert.equal(home.data.candidateCount, 0)
  assert.equal(c.storage.get(KEYS.history), recorded)
})

test('尚未返回首页刷新时旧结果不能收藏或降权到新后台，同号菜谱分别保存反馈', () => {
  const c = cachedClient(), home = c.load('pages/index/index.js'), api = c.load('utils/api.js'), feedback = c.load('utils/storage.js')
  const original = api.getBaseUrl()
  home.loadLocalState()
  const oldFood = home._allFoods[0]
  home.setData({ currentFood: oldFood, decisionStage: 'result' })
  home.onFavoriteTap()
  home.onDislikeTap()
  home.stopDecision(false)
  assert.equal(feedback.isFavorite(oldFood.id), true)
  api.setBaseUrl('http://127.0.0.1:3100')
  cacheCatalog(c, [backendFood(oldFood.recipeId, { name: '另一后台同号菜谱' })])
  home.onFavoriteTap()
  assert.equal(feedback.isFavorite(oldFood.id), false)
  home.setData({ currentFood: oldFood, decisionStage: 'result' })
  home.onDislikeTap()
  assert.equal(feedback.getDislikeCounts()[oldFood.id], undefined)
  assert.equal(home.data.currentFood, null)
  const newFood = home._allFoods[0]
  home.setData({ currentFood: newFood, decisionStage: 'result' })
  home.onFavoriteTap()
  assert.equal(feedback.isFavorite(oldFood.id), true)
  api.setBaseUrl(original)
  assert.equal(feedback.isFavorite(oldFood.id), true)
  assert.equal(feedback.getDislikeCounts()[oldFood.id], 1)
  home.stopDecision(false)
})

test('真实中华菜谱全库保存在实例，加载、三模式与结果每次setData均低于900KiB', async t => {
  const file = path.resolve(__dirname, '../server/catalog/howtocook/recipes.json')
  const imported = JSON.parse(fs.readFileSync(file, 'utf8')).items
  assert.ok(imported.length > 250, 'Exercise the actual imported catalog rather than a small fixture')
  const items = imported.map(({ sourceText, ...item }, index) => ({ ...item, id: 1000 + index, enabled: true }))
  const c = homeClient({ request: options => options.success({ statusCode: 200, data: { items, revision: 'real-complete-catalog' } }) })
  authorize(c)
  const home = c.load('pages/index/index.js')
  home.onLoad()
  await home.refreshRecipeCatalog()
  assert.equal(home._allFoods.length, items.length)
  assert.equal(Object.hasOwn(home.data, 'allFoods'), false)
  assert.ok(Buffer.byteLength(JSON.stringify(home._allFoods), 'utf8') > 900 * 1024)
  let randomTarget
  home.beginCountdown = function(candidates, target) { randomTarget = target }
  await home.onStartDecision()
  assert.ok(randomTarget && randomTarget.recipeId >= 1000)
  home.beginRolling([randomTarget], randomTarget)
  assert.equal(Object.hasOwn(home.data.currentFood, 'steps'), false)
  home.onCancelDecision()
  home.onModeTap(event('', 'preference'))
  home.onPreferenceInput(event('ingredients', '鸡肉'))
  home.onSavePreferences()
  await home.onStartDecision()
  assert.ok(home.data.currentFood.recipeId >= 1000)
  assert.ok(home._selectedFood.steps.length >= 2)
  for (const field of ['steps', 'preparations', 'notes', 'sourceText', 'sourcePath', 'sourceRevision', 'ingredientNames', 'ingredients']) {
    assert.equal(Object.hasOwn(home.data.currentFood, field), false, `Result card must not send full cooking data: ${field}`)
  }
  home.onOpenRecommendedRecipe()
  assert.match(c.navigations.at(-1), /recipe-detail\?id=\d+&people=1$/)
  home.onShow()
  await home.refreshRecipeCatalog()
  await home.refreshOnlineSignals()
  assert.equal(home.data.currentFood, null, 'Returning to the page clears a result until current account restrictions are checked')
  await home.onStartDecision()
  assert.ok(home.data.currentFood && home._selectedFood)
  home.onModeTap(event('', 'fat-loss'))
  saveBodyProfile(home)
  assert.equal(home.data.candidateCount, 0)
  assert.ok(home.data.nutritionMissingCount > 0)
  home.onBuildMealSuggestion()
  home.onBuildDayPlan()
  assert.equal(home.data.nutritionMealSuggestion.items.length, 0)
  assert.ok(c.setDataSizes.length > 20)
  assert.ok(Math.max(...c.setDataSizes) < 900 * 1024)
  t.diagnostic(`${items.length} 道真实菜谱，最大单次 setData ${Math.max(...c.setDataSizes)} bytes`)
})

function unifiedHome(options = {}) {
  const chosen = backendFood(301)
  const c = cachedClient({ request(request) {
    const route = new URL(request.url).pathname
    const send = data => request.success({statusCode:200,data})
    if (route === '/api/me') return send({authMode:'guest',user:{id:1},preference:{allergies:['花生'],cuisines:['粤菜'],maxSpicy:0,dietType:'不限'}})
    if (route === '/api/me/library') return send({favorites:[],dislikes:[]})
    if (route === '/api/recommendations/unified') {
      if (options.handle) return options.handle(request, chosen)
      return send({item:chosen,algorithm:'Unified-Hybrid-UserCF',reason:'结合口味和相似用户反馈',scoreRows:[{label:'在线内容偏好',value:15}],candidateCount:1,coldStart:false})
    }
    assert.fail(`Unexpected unified home request ${route}`)
  } })
  const api = c.load('utils/api.js'), base = api.getBaseUrl()
  c.storage.set(`recipe-cloud:${base}:session`,{authMode:'guest',user:{id:1},token:'anonymous-fixture',expiresAt:new Date(Date.now()+3600000).toISOString()})
  c.storage.set(`recipe-cloud:${base}:consent-guest-v3`,true)
  const home = c.load('pages/index/index.js')
  home.loadLocalState(); home.applyFilters({mode:'preference'})
  return {...c,home,api}
}

test('账号限制核对中仍暂停选餐，成功后恢复数量并清除旧限制提示', async () => {
  const c = unifiedHome(), home = c.home
  assert.equal(home.data.accountConstraintsBlocked, true)
  assert.equal(home.data.candidateCount, 0)
  assert.equal(home.eligibleFoods().length, 0)
  assert.ok(home._allFoods.length > 0)
  assert.equal(home.data.recommendationNotice, home.data.accountConstraintsNotice)
  assert.ok(home.data.accountConstraintsNotice)
  assert.equal(home.data.decisionView.action, 'retry')
  const send = c.wx.request
  let complete, markStarted
  const started = new Promise(resolve => { markStarted = resolve })
  c.wx.request = request => {
    if (new URL(request.url).pathname !== '/api/me') return send(request)
    c.requests.push(request)
    complete = () => request.success({ statusCode: 200, data: {
      authMode: 'guest', user: { id: 1 },
      preference: { allergies: ['花生'], cuisines: ['粤菜'], maxSpicy: 0, dietType: '不限' }
    } })
    markStarted()
  }
  const loading = home.refreshOnlineSignals()
  await started
  assert.equal(home.data.onlineSignalsLoading, true)
  assert.equal(home.data.decisionView.busy, true)
  const pendingRequestCount = c.requests.length
  home.onPrimaryAction()
  assert.equal(c.requests.length, pendingRequestCount)
  assert.equal(home.data.currentFood, null)
  assert.equal(home.data.candidateCount, 0)
  complete()
  await loading
  assert.equal(home.data.onlineSignalsLoading, false)
  assert.equal(home.data.accountConstraintsBlocked, false)
  assert.ok(home.data.candidateCount > 0)
  assert.equal(home.data.accountConstraintsNotice, '')
  assert.equal(home.data.recommendationNotice, '')
  assert.equal(home.data.decisionView.action, 'start')
  assert.ok(home.eligibleFoods().every(food => !food.ingredients.some(value => value.includes('花生'))))
  assert.ok(c.requests.every(request => !request.url.endsWith('/api/recommendations/unified')))
})

test('统一喜好模式结合在线账号约束与反馈，发送本餐条件而非原始身体资料', async () => {
  const c = unifiedHome(), home = c.home
  home.onPreferenceInput(event('excludeIngredients','虾'))
  home.onSavePreferences()
  await home.onStartDecision()
  assert.equal(home.data.currentFood.recommendation.source,'在线账号推荐')
  assert.equal(home.data.currentFood.recommendation.algorithm,'Unified-Hybrid-UserCF')
  const body = c.requests.find(request=>request.url.endsWith('/api/recommendations/unified')).data
  assert.equal(body.mode,'preference')
  assert.deepEqual(Array.from(body.localPreferences.excludeIngredients),['虾'])
  assert.ok(!JSON.stringify(body).includes('heightCm'))
  assert.ok(!JSON.stringify(body).includes('weightKg'))
  assert.ok(!JSON.stringify(body).includes('bodyProfile'))
  assert.ok(!body.candidateIds.includes(306),'Account peanut allergy must be applied before the request')
})

test('服务器明确没有候选时首页不能回退本机放宽账号限制', async () => {
  const c = unifiedHome({handle:request=>request.success({statusCode:200,data:{item:null,notice:'账号忌口下没有合格菜谱',candidateCount:0}})})
  await c.home.onStartDecision()
  assert.equal(c.home.data.currentFood,null)
  assert.equal(c.home.data.decisionStage,'idle')
  assert.match(c.home.data.recommendationNotice,/没有合格菜谱/)
})

test('临时断网明确标注离线选餐，鉴权失败则中止且不采用本机结果', async () => {
  const offline = unifiedHome({handle:request=>request.fail()})
  await offline.home.onStartDecision()
  assert.equal(offline.home.data.currentFood.recommendation.source,'本机推荐')
  assert.match(offline.home.data.recommendationNotice,/无法联网.*离线选餐/)
  const unauthorized = unifiedHome({handle:request=>request.success({statusCode:401,data:{message:'会话已失效',code:'SESSION_INVALID'}})})
  await unauthorized.home.onStartDecision()
  assert.equal(unauthorized.home.data.currentFood,null)
  assert.equal(unauthorized.home.data.decisionStage,'idle')
  assert.match(unauthorized.home.data.recommendationNotice,/失效/)
})

test('切换推荐模式后旧在线响应不能覆盖当前模式或显示旧结果', async () => {
  let complete, started
  const waiting = new Promise(resolve=>{started=resolve})
  const c = unifiedHome({handle:(request,chosen)=>{complete=()=>request.success({statusCode:200,data:{item:chosen,algorithm:'old',scoreRows:[],reason:'旧结果'}});started()}})
  const task = c.home.onStartDecision()
  await waiting
  c.home.onModeTap(event('','random'))
  complete();await task
  assert.equal(c.home.data.filters.mode,'random')
  assert.equal(c.home.data.currentFood,null)
  assert.equal(c.home.data.decisionStage,'idle')
})

test('在线推荐期间A→B→A切换拒绝同号旧菜谱，取消请求也不落地', async () => {
  let complete, started
  const waiting = new Promise(resolve=>{started=resolve})
  const c = unifiedHome({handle:(request,chosen)=>{complete=()=>request.success({statusCode:200,data:{item:chosen,algorithm:'old',scoreRows:[],reason:'旧结果'}});started()}})
  const original = c.api.getBaseUrl(), task = c.home.onStartDecision()
  await waiting
  c.api.setBaseUrl('http://127.0.0.1:4200');c.api.setBaseUrl(original)
  c.home.onCancelDecision()
  complete();await task
  assert.equal(c.home.data.currentFood,null)
  assert.equal(c.home.data.decisionStage,'idle')
})

test('服务器菜谱配方更新后不再满足首页忌口时拒绝展示；失效营养也不可用', async () => {
  const c = unifiedHome({handle:(request,chosen)=>request.success({statusCode:200,data:{item:{...chosen,ingredients:['花生100克']},algorithm:'updated',reason:'不可采用',scoreRows:[]}})})
  await c.home.onStartDecision()
  assert.equal(c.home.data.currentFood,null)
  assert.match(c.home.data.recommendationNotice,/不再符合/)
  const recommendation = c.load('utils/recommendation.js')
  const food = c.load('utils/recipe-catalog.js').recipeToFood(backendFood(301))
  food.metadataFlags = {nutritionReviewStatus:'needs-recalculation'}
  assert.equal(recommendation.getPerServingNutrition(food),null)
})

test('账号限制未确认时新进程离线暂停三模式和配餐，不新增敏感限制缓存', async () => {
  const online = unifiedHome()
  await online.home.refreshOnlineSignals()
  const service = online.load('utils/recommendation-service.js')
  assert.deepEqual(Array.from(online.home._onlineSignals.preferences.allergies), ['花生'])
  const persisted = JSON.stringify(online.storage.get(service.SYNC_KEY))
  assert.ok(!persisted.includes('allergies') && !persisted.includes('花生'))
  const offline = homeClient({ request: request => request.fail() })
  for (const [key, value] of online.storage) offline.storage.set(key, JSON.parse(JSON.stringify(value)))
  cacheCatalog(offline, [backendFood(306, { name: '花生鸡丁', ingredients: ['鸡肉200克', '花生50克'] })])
  const home = offline.load('pages/index/index.js')
  home.onLoad()
  await home.refreshRecipeCatalog(); await home.refreshOnlineSignals()
  saveBodyProfile(home)
  for (const mode of ['random', 'preference', 'fat-loss']) {
    home.applyFilters({ mode })
    await home.onStartDecision()
    assert.equal(home.data.accountConstraintsBlocked, true)
    assert.equal(home.data.candidateCount, 0)
    assert.equal(home.data.currentFood, null)
    assert.match(home.data.recommendationNotice, /联网|未确认/)
  }
  home.onBuildMealSuggestion(); home.onBuildDayPlan()
  assert.equal(home.data.nutritionMealSuggestion, null)
  assert.equal(home.data.nutritionDayPlan, null)
  assert.equal(home.nutritionWorkflowContext().foods.length, 0)
  assert.equal(home.nutritionWorkflowContext().currentFood, null)
  assert.ok(offline.requests.every(request => !request.url.endsWith('/api/recommendations/unified')))
})

test('账号过期或退出后已有目录不放宽限制，从未连接的另一后台仍可用本机条件', async () => {
  for (const state of ['expired', 'forgotten']) {
    const c = unifiedHome()
    await c.home.refreshOnlineSignals()
    const base = c.api.getBaseUrl(), sessionKey = `recipe-cloud:${base}:session`
    if (state === 'expired') c.storage.set(sessionKey, { ...c.storage.get(sessionKey), expiresAt: new Date(Date.now() - 1).toISOString() })
    else c.api.forget()
    c.home.onShow()
    c.home.applyFilters({ mode: 'preference' })
    await c.home.onStartDecision()
    assert.equal(c.home.data.currentFood, null)
    assert.equal(c.home.data.accountConstraintsBlocked, true)
    assert.match(c.notices.at(-1), /联网连接/)
    c.api.setBaseUrl('http://other-service.test')
    cacheCatalog(c, [backendFood(401)])
    c.home.onShow()
    c.home.applyFilters({ mode: 'preference' })
    await c.home.onStartDecision()
    assert.equal(c.home.data.accountConstraintsBlocked, false)
    assert.equal(c.home.data.currentFood.id, 'recipe:401')
  }
})

test('返回首页重新核对限制；资料页新忌口和同址换账号都不能使用上一次限制', async () => {
  let online = true, owner = 1, allergies = [], responseId = 301
  const c = homeClient({ request(request) {
    if (!online) return request.fail()
    const route = new URL(request.url).pathname
    const data = route === '/api/me' ? { authMode: 'guest', user: { id: owner }, preference: { allergies, dietType: '不限', maxSpicy: 3 } }
      : route === '/api/me/library' ? { favorites: [], dislikes: [] }
        : route === '/api/recommendations/unified' ? { item: backendFood(responseId), candidateCount: 2, algorithm: 'synthetic', scoreRows: [], reason: '测试' }
          : { items: fixtureRecipes(), revision: 'synthetic' }
    request.success({ statusCode: 200, data })
  } })
  const api = c.load('utils/api.js'), base = api.getBaseUrl(), sessionKey = `recipe-cloud:${base}:session`
  c.storage.set(sessionKey, { authMode: 'guest', user: { id: owner }, token: 'synthetic', expiresAt: new Date(Date.now() + 3600000).toISOString() })
  c.storage.set(`recipe-cloud:${base}:consent-guest-v3`, true)
  cacheCatalog(c)
  const home = c.load('pages/index/index.js')
  home.loadLocalState(); home.applyFilters({ mode: 'preference' })
  await home.onStartDecision()
  saveBodyProfile(home)
  home.onBuildMealSuggestion()
  home.onHide(); online = false
  home.onShow(); await home.refreshRecipeCatalog(); await home.refreshOnlineSignals()
  assert.equal(home.data.accountConstraintsBlocked, true)
  assert.equal(home.data.currentFood, null)
  assert.equal(home.data.nutritionMealSuggestion, null)
  online = true; allergies = ['鸡肉']
  await home.refreshOnlineSignals()
  assert.equal(home.data.accountConstraintsBlocked, false)
  assert.ok(home.eligibleFoods().every(food => !food.ingredients.some(value => value.includes('鸡肉'))))
  owner = 2
  c.storage.set(sessionKey, { ...c.storage.get(sessionKey), user: { id: owner } })
  home.updateCandidateCount()
  assert.equal(home.data.accountConstraintsBlocked, true)
  assert.equal(home.nutritionWorkflowContext().foods.length, 0)
  allergies = []
  await home.refreshOnlineSignals()
  assert.equal(home.data.accountConstraintsBlocked, false)
  assert.equal(home._onlineSignals.owner, 'guest:2')
})

test('在线再选一个发送排除ID且替换为其他候选，本机断网回退也不重复上一道', async () => {
  for (const fallback of [false, true]) {
    let count = 0
    const c = unifiedHome({ handle(request) {
      count++
      if (count > 1 && fallback) return request.fail()
      const id = request.data.candidateIds[0]
      request.success({ statusCode: 200, data: { item: backendFood(id), algorithm: 'synthetic', reason: '测试', scoreRows: [], candidateCount: request.data.candidateIds.length } })
    } })
    await c.home.onStartDecision()
    const previous = c.home.data.currentFood.recipeId
    await c.home.onStartDecision()
    assert.notEqual(c.home.data.currentFood.recipeId, previous)
    const requests = c.requests.filter(request => request.url.endsWith('/api/recommendations/unified'))
    assert.equal(requests[1].data.excludeId, previous)
    assert.ok(!requests[1].data.candidateIds.includes(previous))
  }
})

test('仅剩当前一道菜时明确提示无其他候选并保留结果，在线和本机一致', async () => {
  for (const online of [false, true]) {
    const c = online ? unifiedHome() : cachedClient()
    cacheCatalog(c, [backendFood(301)])
    const home = online ? c.home : c.load('pages/index/index.js')
    home.loadLocalState(); home.applyFilters({ mode: 'preference' })
    await home.onStartDecision()
    const result = home.data.currentFood, before = c.requests.length
    await home.onStartDecision()
    assert.equal(home.data.currentFood.id, result.id)
    assert.equal(c.requests.length, before)
    assert.match(c.notices.at(-1), /没有其他合格菜谱/)
    assert.match(home.data.recommendationNotice, /没有其他合格菜谱/)
  }
})
