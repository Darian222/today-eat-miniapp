const test = require('node:test')
const assert = require('node:assert/strict')
const { foods: builtInFoods } = require('../data/foods.js')
const { enrichFood } = require('../utils/food-profile.js')
const { nutritionRulesForMeal } = require('../utils/nutrition-profile.js')
const {
  buildMealSuggestion, buildDayPlan, parseBodyProfileMessage,
  buildNutritionAiContext, validateNutritionAiResult, createNutritionAssistant
} = require('../utils/nutrition-workflow.js')

const plan = { status: 'ready', dailyEnergyKcal: 1800, dailyProteinG: 60, dailyFiberG: 25, dailySodiumMg: 2300 }
const profile = { heightCm: '170', weightKg: '70', age: '28', sex: 'male', activityLevel: 'light',
  goal: 'gentle-loss', targetWeightKg: '', specialStatus: 'none' }

function food(id, overrides = {}) {
  return { id, name: `菜品${id}`, category: '中餐', mealRole: '主食', tastes: ['清淡'],
    ingredients: ['米饭', '鸡蛋', '西兰花'], cuisine: '家常菜', spicyLevel: 0, dietType: '素食',
    mealTimes: ['早餐', '午餐', '晚餐'], minPeople: 1, maxPeople: 10,
    portion: { label: '一碗', grams: 350, servings: 1 },
    nutrition: { energyKcal: 500, proteinG: 20, fatG: 15, carbsG: 55, fiberG: 6, sodiumMg: 500,
      estimated: true, source: '测试配方估算' }, ...overrides }
}

function context(foods = [food(1), food(2), food(3)], extra = {}) {
  return { foods, plan, bodyProfile: profile, mealTime: '午餐', ...extra }
}

test('没有完整有效计划时，一餐和每日计划不编出营养目标', () => {
  for (const invalid of [undefined, { status: 'incomplete' }, { status: 'ready', dailyEnergyKcal: 1800 },
    { ...plan, dailyEnergyKcal: Infinity }, { ...plan, dailySodiumMg: 0 }]) {
    const meal = buildMealSuggestion(context(undefined, { plan: invalid }))
    assert.deepEqual(meal.items, [])
    assert.equal(meal.partial, true)
    assert.match(meal.notice, /有效/)
    assert.deepEqual(buildDayPlan(context(undefined, { plan: invalid })).meals, [])
  }
})

test('一餐实际组合主食与菜肴，合计只使用真实配方营养', () => {
  const main = food(1, { ingredients: ['米饭'], nutrition: { ...food(1).nutrition,
    energyKcal: 350, proteinG: 6, fiberG: 1, sodiumMg: 100 } })
  const side = food(2, { mealRole: '菜肴', ingredients: ['豆腐', '西兰花'], nutrition: { ...food(2).nutrition,
    energyKcal: 250, proteinG: 20, fiberG: 9, sodiumMg: 400 } })
  const original = JSON.stringify([main, side])
  const meal = buildMealSuggestion(context([main, side]))
  assert.equal(meal.items.length, 2)
  assert.equal(meal.energyKcal, 600)
  assert.equal(meal.proteinG, 26)
  assert.equal(meal.fiberG, 10)
  assert.equal(meal.sodiumMg, 500)
  assert.equal(meal.partial, false)
  assert.equal(meal.targetEnergyKcal, nutritionRulesForMeal(plan, '午餐').mealEnergyKcal)
  assert.equal(meal.source, 'local-rules')
  assert.equal(JSON.stringify([main, side]), original)
})

test('只剩菜肴不能称作完整一餐，主食补充不捏造营养', () => {
  const meal = buildMealSuggestion(context([food(1, { mealRole: '菜肴', ingredients: ['豆腐', '西兰花'] })]))
  assert.equal(meal.partial, true)
  assert.deepEqual(meal.missingGroups, ['主食'])
  assert.match(meal.notice, /补充主食/)
  assert.match(meal.notice, /未计入/)
  assert.equal(meal.energyKcal, 500)
})

test('单餐与AI保留合格已选菜品，条件变化有说明，每日计划不沿用该锚点', () => {
  const input = context(undefined, { currentFood: food(1), favorites: [2] })
  const meal = buildMealSuggestion(input)
  assert.ok(meal.items.some(item => item.id === 1))
  assert.equal(buildNutritionAiContext('explainMeal', input).selectedFoodId, 'local:1')
  assert.equal(validateNutritionAiResult('explainMeal', { items: [{ candidateId: 'local:2', portionScale: 1 }] }, input).valid, false)
  assert.equal(validateNutritionAiResult('explainMeal', { items: [{ candidateId: 'local:1', portionScale: 1 }] }, input).valid, true)
  const day = buildDayPlan(input)
  assert.equal(day.meals[0].items[0].id, 2)
  assert.equal(buildNutritionAiContext('createDayPlan', input).selectedFoodId, null)
  const changed = context([food(1, { ingredients: ['鸡胸肉'] }), food(2)], {
    currentFood: food(1), preferences: { excludeIngredients: ['鸡肉'] } })
  const replacement = buildMealSuggestion(changed)
  assert.deepEqual(replacement.items.map(item => item.id), [2])
  assert.match(replacement.notice, /当前菜品不符合/)
  assert.equal(buildNutritionAiContext('explainMeal', changed).selectedFoodId, null)
})

test('半份与原整份的多人份数正确折算，显示份量与营养一致', () => {
  const item = food(1, { portion: { label: '两人一盘', grams: 800, servings: 2 },
    nutrition: { ...food(1).nutrition, energyKcal: 2000, proteinG: 80, fiberG: 16, sodiumMg: 2400 } })
  const meal = buildMealSuggestion(context([item]))
  assert.equal(meal.items[0].portionScale, 0.5)
  assert.match(meal.items[0].portionLabel, /半份.*200 克/)
  assert.match(meal.items[0].nutritionLabel, /500 千卡/)
  assert.equal(meal.energyKcal, 500)
  assert.equal(meal.proteinG, 20)
  assert.equal(meal.fiberG, 4)
  assert.equal(meal.sodiumMg, 600)
})

test('套餐保留忌口别名、辣度、素荤、餐次和近期回避，饮品不当正餐', () => {
  const foods = [food(1, { ingredients: ['鸡胸肉', '西兰花'], dietType: '荤食' }),
    food(2, { spicyLevel: 2 }), food(3, { mealTimes: ['晚餐'] }),
    food(4, { mealRole: '饮品' }), food(5), food(6)]
  const meal = buildMealSuggestion(context(foods, { preferences: { excludeIngredients: ['鸡肉'] },
    filters: { diet: '素食', maxSpicy: '0' }, history: [{ foodId: 5, confirmedAt: '2026-10-14T08:00:00+08:00' }],
    avoidRecentDays: 7, now: new Date('2026-10-14T12:00:00+08:00') }))
  assert.deepEqual(meal.items.map(item => item.id), [6])
  const none = buildMealSuggestion(context([food(5)], { history: [{ foodId: 5, confirmedAt: '2026-10-14T08:00:00+08:00' }],
    avoidRecentDays: 7, now: new Date('2026-10-14T12:00:00+08:00') }))
  assert.equal(none.items.length, 0)
  assert.match(none.notice, /近期回避/)
})

test('一日计划按早餐午餐晚餐提供不同菜品，正确累计并明确能量缺口', () => {
  const result = buildDayPlan(context())
  assert.deepEqual(result.meals.map(meal => meal.label), ['早餐', '午餐', '晚餐'])
  const ids = result.meals.flatMap(meal => meal.items.map(item => item.id))
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(result.totalEnergyKcal, 1500)
  assert.equal(result.totalProteinG, 60)
  assert.equal(result.totalFiberG, 18)
  assert.equal(result.energyGapKcal, 300)
  assert.equal(result.partial, true)
  assert.match(result.notice, /不能直接作为完整/)
  assert.match(result.notice, /膳食纤维未达到/)
})

test('库中仅有一种菜品时其他餐次空缺而不会重复凑齐三餐', () => {
  const result = buildDayPlan(context([food(1)]))
  assert.equal(result.meals[0].items.length, 1)
  assert.equal(result.meals[1].items.length, 0)
  assert.equal(result.meals[2].items.length, 0)
  assert.equal(result.partial, true)
  assert.equal(result.totalEnergyKcal, 500)
})

test('真实菜品库的每日菜单每餐均保持可食份量与营养上限', () => {
  const result = buildDayPlan(context(builtInFoods.map(enrichFood)))
  const ids = []
  result.meals.forEach(meal => {
    const rules = nutritionRulesForMeal(plan, meal.label)
    assert.ok(meal.energyKcal <= rules.maxEnergyKcal)
    assert.ok(meal.sodiumMg <= rules.maxSodiumMg)
    meal.items.forEach(item => {
      ids.push(item.id)
      assert.ok(item.mealTimes.includes(meal.label))
      assert.ok(['主食', '菜肴'].includes(item.mealRole))
      assert.equal(item.perServingNutrition.energyKcal, item.nutrition.energyKcal / item.portion.servings * item.portionScale)
    })
  })
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(result.totalEnergyKcal, Math.round(result.meals.reduce((sum, meal) => sum + meal.energyKcal, 0) * 10) / 10)
})

test('聊天只解析明确提及字段，单位换算并区分当前与目标体重', () => {
  const original = JSON.stringify(profile)
  const result = parseBodyProfileMessage('身高1.75米，现在体重140斤，目标65公斤，30岁，女性，轻度活动，维持体重', profile)
  assert.deepEqual(result.updates, { heightCm: '175', age: '30', targetWeightKg: '65', weightKg: '70',
    sex: 'female', activityLevel: 'light', goal: 'maintain' })
  assert.equal(result.requiresConfirmation, true)
  assert.equal(result.source, 'local-rules')
  assert.equal(JSON.stringify(profile), original)
  assert.equal(result.changes.some(change => change.field === 'weightKg'), false)
  assert.deepEqual(parseBodyProfileMessage('目标120斤', profile).updates, { targetWeightKg: '60' })
  assert.deepEqual(parseBodyProfileMessage('身高170cm', profile).updates, { heightCm: '170' })
})

test('聊天不能识别时不覆盖资料，否定性别活动与极速目标不强行录入', () => {
  assert.equal(parseBodyProfileMessage('今天想吃鱼', profile), null)
  assert.equal(parseBodyProfileMessage('', profile), null)
  assert.equal(parseBodyProfileMessage('我不是男性，也不是久坐', profile), null)
  const unsupported = parseBodyProfileMessage('我要一周瘦10斤，每天500千卡', profile)
  assert.deepEqual(unsupported.updates, {})
  assert.match(unsupported.summary, /未采用快速减重/)
  assert.equal(unsupported.requiresConfirmation, true)
  const negative = parseBodyProfileMessage('身高-170cm，体重- 70公斤，-28岁', profile)
  assert.deepEqual(negative.updates, {})
  assert.match(negative.summary, /未采用负数/)
})

test('未注入AI provider时三个方向均运行本地，不发送网络或资料', async () => {
  const assistant = createNutritionAssistant()
  assert.equal((await assistant.explainMeal(context())).source, 'local-rules')
  assert.equal((await assistant.createDayPlan(context())).source, 'local-rules')
  assert.equal((await assistant.parseProfile(context(undefined, { message: '体重72公斤' }))).updates.weightKg, '72')
})

test('未来AI上下文只提供合格菜品与最小个人资料，排除历史与无关秘密', () => {
  const result = buildNutritionAiContext('createDayPlan', context([food(1), food(2, { ingredients: ['鸡胸肉'] })], {
    preferences: { excludeIngredients: ['鸡肉'] }, bodyProfile: { ...profile, apiKey: 'never-send' },
    history: [{ foodId: 1, userSecret: 'never-send' }], favorites: ['1'] }))
  assert.equal(result.schemaVersion, 1)
  assert.deepEqual(result.candidates.map(item => item.id), ['local:1'])
  assert.equal(result.bodyProfile.apiKey, undefined)
  assert.equal(result.history, undefined)
  assert.equal(JSON.stringify(result).includes('never-send'), false)
  assert.deepEqual(result.constraints.allowedPortionScales, [0.5, 1])
})

test('AI建议仅可引用合格菜品，营养由本地重算而非信任模型数值', async () => {
  let observed
  const assistant = createNutritionAssistant({ run: async (operation, data) => {
    observed = { operation, data }
    return { items: [{ candidateId: 'local:1', portionScale: 1 }], energyKcal: 1,
      explanation: '这份搭配包含主食、蛋白质食物和蔬菜。' }
  } })
  const result = await assistant.explainMeal(context())
  assert.equal(observed.operation, 'explainMeal')
  assert.equal(result.source, 'ai-provider')
  assert.equal(result.energyKcal, 500)
  assert.equal(result.items[0].name, '菜品1')
  assert.match(result.explanation, /主食/)
  const invalids = [
    { items: [{ candidateId: 'made-up:rice', portionScale: 1 }] },
    { items: [{ candidateId: 'local:1', portionScale: 0.1 }] },
    { items: [{ candidateId: 'local:1', portionScale: 1 }, { candidateId: 'local:1', portionScale: 0.5 }] }
  ]
  invalids.forEach(raw => assert.equal(validateNutritionAiResult('explainMeal', raw, context()).valid, false))
})

test('AI不能绕开忌口、营养预算、餐次或一日去重，错误与服务失败均退本地', async () => {
  const ref = { candidateId: 'local:1', portionScale: 1 }
  assert.equal(validateNutritionAiResult('explainMeal', { items: [ref] },
    context([food(1, { ingredients: ['鸡胸肉'] })], { preferences: { excludeIngredients: ['鸡肉'] } })).valid, false)
  assert.equal(validateNutritionAiResult('explainMeal', { items: [ref] },
    context([food(1, { nutrition: { ...food(1).nutrition, energyKcal: 900 } })])).valid, false)
  assert.equal(validateNutritionAiResult('explainMeal', { items: [ref] },
    context([food(1, { mealTimes: ['晚餐'] })])).valid, false)
  assert.equal(validateNutritionAiResult('createDayPlan', { meals: ['早餐', '午餐', '晚餐'].map(label => ({ label, items: [ref] })) }, context()).valid, false)
  assert.equal((await createNutritionAssistant({ run: async () => ({ items: [{ candidateId: 'none', portionScale: 1 }] }) })
    .explainMeal(context())).source, 'local-rules')
  assert.equal((await createNutritionAssistant({ run: async () => { throw new Error('offline') } })
    .createDayPlan(context())).source, 'local-rules')
})

test('AI聊天更新仍需确认且校验字段与成人资料，不能写入未授权字段', async () => {
  const result = await createNutritionAssistant({ run: async () => ({ updates: { weightKg: '72' } }) })
    .parseProfile(context(undefined, { message: '体重72公斤' }))
  assert.equal(result.source, 'ai-provider')
  assert.equal(result.updates.weightKg, '72')
  assert.equal(result.requiresConfirmation, true)
  assert.equal(validateNutritionAiResult('parseProfile', { updates: { admin: true } }, context()).valid, false)
  assert.equal(validateNutritionAiResult('parseProfile', { updates: { weightKg: '-10' } }, context()).valid, false)
})

test('AI可逐项录入首次档案草稿，缺少其他必填项不阻挡合法字段且保留交叉校验', async () => {
  const initial = { heightCm: '', weightKg: '', age: '', sex: '', activityLevel: '',
    goal: 'gentle-loss', targetWeightKg: '', specialStatus: 'none' }
  const original = JSON.stringify(initial)
  const assistant = createNutritionAssistant({ run: async () => ({ updates: { heightCm: 172 } }) })
  const result = await assistant.parseProfile({ bodyProfile: initial, message: '我一米七二' })
  assert.equal(result.source, 'ai-provider')
  assert.deepEqual(result.updates, { heightCm: '172' })
  assert.equal(result.requiresConfirmation, true)
  assert.equal(result.plan, undefined)
  assert.equal(JSON.stringify(initial), original)
  for (const updates of [{ heightCm: '90' }, { age: '17' }, { sex: 'unknown' },
    { activityLevel: 'athlete' }, { heightCm: true }, { targetWeightKg: {} }]) {
    assert.equal(validateNutritionAiResult('parseProfile', { updates }, { bodyProfile: initial }).valid, false)
  }
  assert.equal(validateNutritionAiResult('parseProfile', { updates: { targetWeightKg: '75' } }, { bodyProfile: profile }).valid, false)
  assert.equal(validateNutritionAiResult('parseProfile', { updates: { weightKg: '60' } },
    { bodyProfile: { ...profile, targetWeightKg: '65' } }).valid, false)
})

test('大菜库配餐只按菜谱数量读取营养对象，不按组合数量复制，保持份量及营养上限', () => {
  let reads = 0
  const foods = Array.from({length:600}, (_,index) => {
    const item = food(index+1, { mealRole:index % 2 ? '主食' : '菜肴' })
    const nutrition = { ...item.nutrition, energyKcal:250, sodiumMg:100 }
    Object.defineProperty(item,'nutrition',{ enumerable:true,get() { reads++; return nutrition } })
    return item
  })
  const meal = buildMealSuggestion(context(foods))
  assert.ok(reads < foods.length*30, `Unexpected repeated nutrition reads: ${reads}`)
  assert.equal(meal.items.length,2)
  assert.ok(meal.energyKcal <= nutritionRulesForMeal(plan,'午餐').maxEnergyKcal)
  assert.ok(meal.sodiumMg <= nutritionRulesForMeal(plan,'午餐').maxSodiumMg)
  assert.deepEqual(meal.items.map(item=>item.id),[2,1])
})
