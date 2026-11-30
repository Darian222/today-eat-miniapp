const test = require('node:test')
const assert = require('node:assert/strict')
const {
  getDefaultFilters, createCandidateSet, getRecommendationCandidates, selectRecommendation,
  weightedPick, getPerServingNutrition, normalizePreferences, normalizeNutritionRules,
  DEFAULT_NUTRITION_RULES, RECOMMENDATION_MODES
} = require('../utils/recommendation.js')

function meal(id, overrides = {}) {
  return {
    id, name: `菜品${id}`, category: '中餐', spicyLevel: 0, dietType: '荤食',
    mealTimes: ['午餐', '晚餐'], minPeople: 1, maxPeople: 10,
    tastes: ['清淡'], ingredients: ['鸡胸肉', '西兰花'], cuisine: '家常菜', mealRole: '菜肴',
    portion: { label: '一份', grams: 350, servings: 1 },
    nutrition: { energyKcal: 400, proteinG: 25, fatG: 12, carbsG: 35, fiberG: 5, sodiumMg: 600,
      estimated: true, source: '测试配方估算' },
    ...overrides
  }
}

function candidates(foods, options = {}) {
  return getRecommendationCandidates(foods, { ...getDefaultFilters(), ...options.filters }, options.history || [],
    options.days || 0, options.currentId, options.preferences, options.rules)
}

test('三种模式提供独立入口，旧随机筛选接口继续工作', () => {
  assert.deepEqual(RECOMMENDATION_MODES.map(item => item.key), ['random', 'preference', 'fat-loss'])
  assert.equal(getDefaultFilters({ defaultPeople: 2, defaultMealTime: '午餐' }).mode, 'random')
  const foods = [meal(1), meal(2, { category: '西餐' })]
  const result = createCandidateSet(foods, { ...getDefaultFilters(), category: '中餐' }, [], 7)
  assert.deepEqual(result.candidates.map(item => item.id), [1])
})

test('加权随机仍可探索未收藏菜品，收藏和拒绝分别提高和降低出现机会', () => {
  const foods = [meal(1), meal(2)]
  assert.equal(weightedPick(foods, [1], {}, true, () => 0.6).id, 1)
  assert.equal(weightedPick(foods, [1], {}, true, () => 0.99).id, 2)
  assert.equal(weightedPick(foods, [], { 1: 4 }, true, () => 0.2).id, 2)
  assert.equal(weightedPick(foods, [1], {}, false, () => 0.6).id, 2)
  assert.equal(weightedPick([], [], {}, true), null)
})

test('随机推荐解释反馈权重且不改变菜品源数据', () => {
  const source = meal(1)
  const result = selectRecommendation({ candidates: [source], favorites: ['1'], random: () => 0 })
  assert.equal(result.id, 1)
  assert.equal(result.recommendation.mode, 'random')
  assert.equal(result.recommendation.score, 1.8)
  assert.equal(source.recommendation, undefined)
})

test('三模式始终过滤忌口，包括食材别名、包含名称和未知配方', () => {
  const foods = [meal(1), meal(2, { ingredients: ['豆腐', '西兰花'] }),
    meal(3, { ingredients: ['花生油', '土豆'] }), meal(4, { ingredients: [] })]
  const preferences = { excludeIngredients: ['鸡肉', '花生'] }
  for (const mode of ['random', 'preference', 'fat-loss']) {
    const result = candidates(foods, { filters: { mode }, preferences })
    assert.deepEqual(result.candidates.map(item => item.id), [2])
    assert.equal(result.excludedIngredientCount, 3)
    assert.equal(selectRecommendation({ candidates: foods, mode, preferences, random: () => 0 }).id, 2)
  }
  assert.equal(selectRecommendation({ candidates: [foods[0], foods[3]], preferences }), null)
})

test('带用量的原配方与旧标准名合并筛忌口，两层推荐入口使用同一规则', () => {
  const foods = [meal(1, { ingredients: ['鸡胸肉２００克（去皮）'], ingredientNames: ['豆腐'] }),
    meal(2, { ingredients: ['猪里脊（切丝）150克'] }), meal(3, { ingredients: ['茄子250克', '鱼香调味汁20克'] }),
    meal(4, { ingredients: ['鸡腿肉150克'] })]
  for (const mode of ['random', 'preference', 'fat-loss']) {
    const preferences = { excludeIngredients: ['鸡肉', '猪肉', '鱼'] }
    assert.deepEqual(candidates(foods, { filters: { mode }, preferences }).candidates.map(item => item.id), [3])
    assert.equal(selectRecommendation({ candidates: foods, mode, preferences, random: () => 0 }).id, 3)
    assert.deepEqual(candidates(foods, { filters: { mode }, preferences: { excludeIngredients: ['鸡胸'] } }).candidates.map(item => item.id), [2, 3, 4])
  }
  const preferred = selectRecommendation({ foods, mode: 'preference', preferences: { ingredients: ['鸡肉'] } })
  assert.equal(preferred.id, 1)
  assert.match(preferred.recommendation.reason, /鸡肉/)
})

test('营养按已声明的份数折算，比较每人一份而非整盘或用餐人数', () => {
  const food = meal(1, {
    portion: { label: '两人一盘', grams: 800, servings: 2 },
    nutrition: { energyKcal: 1200, proteinG: 30, fatG: 30, carbsG: 160, fiberG: 6, sodiumMg: 1600,
      estimated: true, source: '测试配方' }
  })
  const perServing = getPerServingNutrition(food)
  assert.equal(perServing.energyKcal, 600)
  assert.equal(perServing.proteinG, 15)
  assert.equal(perServing.fiberG, 3)
  assert.equal(perServing.sodiumMg, 800)
  assert.equal(perServing.grams, 400)
  assert.equal(perServing.energyDensityKcalPer100g, 150)
  for (const people of [1, 4]) {
    assert.equal(candidates([food], { filters: { mode: 'fat-loss', people } }).candidates.length, 1)
  }
})

test('营养边界包含等值，超出任一阈值均被排除且不会偷放宽规则', () => {
  const baseline = { energyKcal: 600, proteinG: 15, fatG: 20, carbsG: 90, fiberG: 3, sodiumMg: 800 }
  const foods = [meal(1, { nutrition: baseline }),
    meal(2, { nutrition: { ...baseline, energyKcal: 600.01 } }),
    meal(3, { nutrition: { ...baseline, proteinG: 14.99 } }),
    meal(4, { nutrition: { ...baseline, fiberG: 2.99 } }),
    meal(5, { nutrition: { ...baseline, sodiumMg: 800.01 } })]
  const result = candidates(foods, { filters: { mode: 'fat-loss' } })
  assert.deepEqual(result.candidates.map(item => item.id), [1])
  assert.equal(result.excludedNutritionCount, 4)
  const empty = candidates(foods.slice(1), { filters: { mode: 'fat-loss' }, days: 7 })
  assert.equal(empty.candidates.length, 0)
  assert.equal(empty.usedRecentFallback, false)
  assert.equal(selectRecommendation({ candidates: foods.slice(1), mode: 'fat-loss' }), null)
})

test('自定义营养规则生效，零值允许表达严格上限或取消下限', () => {
  const food = meal(1)
  assert.equal(candidates([food], { filters: { mode: 'fat-loss' }, rules: { maxEnergyKcal: 399 } }).candidates.length, 0)
  assert.equal(candidates([food], { filters: { mode: 'fat-loss' }, rules: { minProteinG: 26 } }).candidates.length, 0)
  assert.equal(candidates([food], { filters: { mode: 'fat-loss' }, rules: { maxSodiumMg: 0 } }).candidates.length, 0)
  assert.deepEqual(normalizeNutritionRules({ maxEnergyKcal: '', minProteinG: -1, minFiberG: null, maxSodiumMg: Infinity }), DEFAULT_NUTRITION_RULES)
  assert.equal(normalizeNutritionRules({ minFiberG: 0 }).minFiberG, 0)
})

test('营养缺失、非数值、无有效份量，以及甜品饮品汤品均不冒充减脂正餐', () => {
  const source = meal(1)
  const invalid = [meal(2, { nutrition: null }), meal(3, { nutrition: { ...source.nutrition, fiberG: undefined } }),
    meal(4, { portion: { grams: 300, servings: 0 } }), meal(5, { nutrition: { ...source.nutrition, sodiumMg: NaN } }),
    meal(6, { nutrition: { ...source.nutrition, fatG: -1 } }), meal(7, { nutrition: { ...source.nutrition, energyKcal: '400' } })]
  for (const food of invalid) assert.equal(getPerServingNutrition(food), null)
  const foods = [source, ...invalid, meal(8, { mealRole: '甜品' }), meal(9, { mealRole: '饮品' }), meal(10, { mealRole: '汤品' })]
  const result = candidates(foods, { filters: { mode: 'fat-loss' } })
  assert.deepEqual(result.candidates.map(item => item.id), [1])
  assert.equal(result.excludedNutritionCount, 9)
  assert.equal(result.excludedMissingNutritionCount, 6)
  // 没有忌口时，无营养的自定义菜仍可参与随机和喜好推荐。
  assert.equal(candidates([invalid[0]]).candidates.length, 1)
})

test('有完整零热量数据的饮品保留营养展示，仍不能作为减脂正餐', () => {
  const drink = meal(1, { mealRole: '饮品', nutrition: {
    energyKcal: 0, proteinG: 0, fatG: 0, carbsG: 0, fiberG: 0, sodiumMg: 0,
    estimated: true, source: '测试无糖茶' }
  })
  assert.equal(getPerServingNutrition(drink).energyKcal, 0)
  assert.equal(candidates([drink], { filters: { mode: 'fat-loss' } }).candidates.length, 0)
  assert.equal(candidates([drink], { filters: { mode: 'fat-loss' } }).excludedMissingNutritionCount, 0)
})

test('近期回避可以回退，忌口和营养规则在回退时依然严格有效', () => {
  const foods = [meal(1), meal(2, { nutrition: null }), meal(3, { ingredients: ['花生', '鸡肉'] })]
  const history = foods.map(food => ({ foodId: food.id, confirmedAt: new Date().toISOString() }))
  const result = candidates(foods, { filters: { mode: 'fat-loss' }, preferences: { excludeIngredients: ['花生'] }, history, days: 7 })
  assert.deepEqual(result.candidates.map(item => item.id), [1])
  assert.equal(result.usedRecentFallback, true)
  assert.equal(result.excludedNutritionCount, 1)
  assert.equal(result.excludedIngredientCount, 1)
})

test('换一道在筛选后的有效候选内排除当前菜，只有一道时保留候选', () => {
  const foods = [meal(1), meal(2)]
  assert.deepEqual(candidates(foods, { currentId: '1' }).candidates.map(food => food.id), [2])
  assert.deepEqual(candidates([foods[0]], { currentId: '1' }).candidates.map(food => food.id), [1])
  const first = selectRecommendation({ candidates: foods, mode: 'preference', preferences: { tastes: ['清淡'] } })
  const next = selectRecommendation({ candidates: candidates(foods, { currentId: first.id }).candidates,
    mode: 'preference', preferences: { tastes: ['清淡'] } })
  assert.notEqual(next.id, first.id)
})

test('喜好推荐由口味、食材和菜系共同打分，并说明真实匹配理由', () => {
  const foods = [meal(1), meal(2, { tastes: ['麻辣'], ingredients: ['牛肉', '青椒'], cuisine: '川菜' })]
  const result = selectRecommendation({ foods, mode: 'preference',
    preferences: { tastes: ['麻辣'], ingredients: ['牛肉'], cuisines: ['川菜'] } })
  assert.equal(result.id, 2)
  assert.equal(result.recommendation.coldStart, false)
  assert.match(result.recommendation.reason, /麻辣/)
  assert.match(result.recommendation.reason, /牛肉/)
  assert.match(result.recommendation.reason, /川菜/)
})

test('喜好推荐会使用收藏和不想吃记录，同分维持稳定顺序', () => {
  const foods = [meal(1), meal(2)]
  assert.equal(selectRecommendation({ foods, mode: 'preference', favorites: ['2'] }).id, 2)
  const options = { foods, mode: 'preference', preferences: { tastes: ['清淡'] } }
  assert.equal(selectRecommendation(options).id, 1)
  assert.equal(selectRecommendation({ ...options, dislikeCounts: { 1: 1 } }).id, 2)
  assert.equal(selectRecommendation({ ...options, random: () => 0.99 }).id, 1)
})

test('喜好冷启动明确说明暂无信号并随机探索，过期和未知历史不伪造偏好', () => {
  const foods = [meal(1), meal(2)]
  const result = selectRecommendation({ foods, mode: 'preference', random: () => 0.75,
    now: '2026-10-14T12:00:00Z', history: [
      { foodId: 1, confirmedAt: '2025-10-14T12:00:00Z' },
      { foodId: 999, confirmedAt: '2026-10-13T12:00:00Z' }
    ] })
  assert.equal(result.id, 2)
  assert.equal(result.recommendation.coldStart, true)
  assert.match(result.recommendation.reason, /随机探索/)
})

test('填写口味但候选资料缺失或完全无匹配时随机探索，有效负反馈仍排序', () => {
  const foods = [meal(1, { tastes: [] }), meal(2, { tastes: [] })]
  const options = { foods, mode: 'preference', preferences: { tastes: ['麻辣'], ingredients: ['牛肉'], cuisines: ['川菜'] }, random: () => 0.75 }
  const result = selectRecommendation(options)
  assert.equal(result.id, 2)
  assert.equal(result.recommendation.coldStart, true)
  assert.match(result.recommendation.reason, /当前候选未匹配/)
  assert.match(result.recommendation.reason, /随机探索/)
  const feedback = selectRecommendation({ ...options, dislikeCounts: { 1: 1 } })
  assert.equal(feedback.id, 2)
  assert.equal(feedback.recommendation.coldStart, false)
  assert.ok(feedback.recommendation.scoreRows.find(row => row.label === '不想吃降分').value === 0)
  assert.equal(selectRecommendation({ ...options, favorites: [1] }).id, 1)
})

test('历史选择推断相似菜品，但再多重复行为也无法压过明确偏好', () => {
  const chosen = meal(3, { tastes: ['麻辣'], ingredients: ['牛肉', '青椒'], cuisine: '川菜' })
  const foods = [meal(1), meal(2, { tastes: chosen.tastes, ingredients: chosen.ingredients, cuisine: chosen.cuisine }), chosen]
  const history = Array.from({ length: 1000 }, (_, index) => ({ foodId: 3, confirmedAt: `2026-10-13T12:00:${String(index % 60).padStart(2, '0')}Z` }))
  const options = { foods, candidates: foods.slice(0, 2), mode: 'preference', history, now: '2026-10-14T12:00:00Z' }
  assert.equal(selectRecommendation(options).id, 2)
  const explicit = selectRecommendation({ ...options, preferences: { tastes: ['清淡'] } })
  assert.equal(explicit.id, 1)
  assert.ok(explicit.recommendation.scoreRows.find(row => row.label === '近期选择偏好').value <= 8)
})

test('单次选择信号随时间衰减，历史刚好有一条时也不能被归一化抹掉衰减', () => {
  const food = meal(1)
  const options = { foods: [food], mode: 'preference', now: '2026-10-14T12:00:00Z' }
  const recent = selectRecommendation({ ...options, history: [{ foodId: 1, confirmedAt: '2026-10-13T12:00:00Z' }] })
  const older = selectRecommendation({ ...options, history: [{ foodId: 1, confirmedAt: '2026-08-14T12:00:00Z' }] })
  assert.ok(recent.recommendation.score > older.recommendation.score)
})

test('减脂期按营养综合评分，而非只取最低热量，偏好仅作同分排序', () => {
  const lowerEnergy = meal(1, { nutrition: { energyKcal: 200, proteinG: 15, fatG: 7, carbsG: 20, fiberG: 3, sodiumMg: 800 } })
  const balanced = meal(2, { nutrition: { energyKcal: 400, proteinG: 30, fatG: 10, carbsG: 45, fiberG: 8, sodiumMg: 300 } })
  const result = selectRecommendation({ candidates: [lowerEnergy, balanced], mode: 'fat-loss', favorites: [1] })
  assert.equal(result.id, 2)
  assert.equal(result.recommendation.scoreRows.length, 4)
  assert.equal(result.recommendation.perServingNutrition.proteinG, 30)
  assert.match(result.recommendation.reason, /每人一份/)
  const tie = selectRecommendation({ candidates: [meal(1), meal(2, { cuisine: '川菜' })], mode: 'fat-loss',
    preferences: { cuisines: ['川菜'] } })
  assert.equal(tie.id, 2)
})

test('偏好输入归一化且不会修改默认值，空候选与未知模式行为清晰', () => {
  assert.deepEqual(normalizePreferences({ tastes: [' 清淡 ', '清淡', null], ingredients: '鸡肉' }),
    { tastes: ['清淡'], ingredients: [], cuisines: [], excludeIngredients: [] })
  assert.equal(selectRecommendation({ candidates: [], foods: [meal(1)] }), null)
  assert.equal(selectRecommendation({ candidates: [meal(1)], mode: 'unknown' }).recommendation.mode, 'random')
})
