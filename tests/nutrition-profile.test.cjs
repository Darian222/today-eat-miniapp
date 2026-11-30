const test = require('node:test')
const assert = require('node:assert/strict')
const {
  DEFAULT_BODY_PROFILE, ACTIVITY_OPTIONS, NUTRITION_PLAN_SOURCES,
  normalizeBodyProfile, validateBodyProfile, estimateNutritionPlan, nutritionRulesForMeal
} = require('../utils/nutrition-profile.js')

const adult = { heightCm: '170', weightKg: '70', age: '30', sex: 'male', activityLevel: 'sedentary', goal: 'gentle-loss', targetWeightKg: '', specialStatus: 'none' }

test('资料只保留固定字段，保留数字文本但不猜测缺失的成年人资料', () => {
  for (const raw of [undefined, null, [], false, '170']) assert.deepEqual(normalizeBodyProfile(raw), DEFAULT_BODY_PROFILE)
  const raw = { ...adult, heightCm: ' 170.5 ', weightKg: 70, age: ' 30 ', unknown: '不保存' }
  const snapshot = { ...raw }
  const normalized = normalizeBodyProfile(raw)
  assert.deepEqual(raw, snapshot)
  assert.equal(normalized.heightCm, '170.5')
  assert.equal(normalized.weightKg, '70')
  assert.equal(normalized.age, '30')
  assert.equal(Object.hasOwn(normalized, 'unknown'), false)
  assert.equal(normalizeBodyProfile({ goal: null }).goal, '')
  assert.equal(normalizeBodyProfile({ specialStatus: false }).specialStatus, '')
  assert.notEqual(normalizeBodyProfile(), DEFAULT_BODY_PROFILE)
  assert.equal(estimateNutritionPlan().status, 'incomplete')
  assert.equal(estimateNutritionPlan().dailyEnergyKcal, null)
})

test('年龄、身高、体重、枚举和小数输入校验，拒绝类型强转和单位混入', () => {
  assert.equal(validateBodyProfile(adult).valid, true)
  assert.equal(validateBodyProfile({ ...adult, heightCm: 170.5, weightKg: '70.2' }).valid, true)
  for (const field of ['heightCm', 'weightKg', 'age']) {
    for (const value of ['', ' ', null, undefined, true, false, [], {}, Infinity, NaN, '0xAA', '1e2', '170cm', '70kg', '1,700', '未知', -1]) {
      const result = validateBodyProfile({ ...adult, [field]: value })
      assert.equal(result.valid, false, `${field}: ${String(value)}`)
      assert.ok(result.errors.some(error => error.field === field))
    }
  }
  for (const [field, values] of Object.entries({ heightCm: [119.9, 220.1], weightKg: [34.9, 250.1], age: [17, 81, 30.5], sex: ['', 'unknown'], activityLevel: ['', 'very-active'], goal: ['', 'rapid-loss'], specialStatus: ['', 'unknown'] })) {
    for (const value of values) assert.equal(validateBodyProfile({ ...adult, [field]: value }).valid, false, `${field}: ${String(value)}`)
  }
  assert.equal(validateBodyProfile({ ...adult, heightCm: 120, weightKg: 35, age: 18 }).valid, true)
  assert.equal(validateBodyProfile({ ...adult, heightCm: 220, weightKg: 250, age: 80 }).valid, true)
  const empty = validateBodyProfile({})
  assert.ok(empty.errors.length >= 5)
  assert.equal(empty.message, empty.errors[0].message)
})

test('男性与女性使用原始 Mifflin 简化式，活动量和目标改变产生不同热量估算', () => {
  const male = estimateNutritionPlan(adult)
  assert.equal(male.status, 'ready')
  assert.equal(male.restingEnergyKcal, 1618)
  assert.equal(male.maintenanceEnergyKcal, 2265)
  assert.equal(male.dailyEnergyKcal, 2038)
  assert.equal(male.deficitKcal, 227)
  assert.equal(male.dailyProteinG, 56)
  assert.equal(male.dailyFiberG, 28.5)
  assert.equal(male.dailySodiumMg, 2300)
  assert.equal(male.bmi, 24.2)
  assert.equal(male.bmiText, '24.2')
  assert.equal(male.source, 'local-estimate')
  assert.equal(male.modelVersion, 'mifflin-v1')
  const female = estimateNutritionPlan({ ...adult, sex: 'female' })
  assert.equal(female.restingEnergyKcal, 1452)
  assert.equal(female.maintenanceEnergyKcal, 2032)
  assert.equal(female.dailyEnergyKcal, 1829)
  assert.ok(female.dailyEnergyKcal < male.dailyEnergyKcal)
  const maintain = estimateNutritionPlan({ ...adult, goal: 'maintain' })
  assert.equal(maintain.dailyEnergyKcal, maintain.maintenanceEnergyKcal)
  assert.equal(maintain.deficitKcal, 0)
  const active = estimateNutritionPlan({ ...adult, activityLevel: 'active' })
  assert.equal(active.deficitKcal, 300)
  assert.ok(active.dailyEnergyKcal > male.dailyEnergyKcal)
  assert.deepEqual(ACTIVITY_OPTIONS.map(option => option.factor), [1.4, 1.6, 1.8, 2])
  assert.ok(Object.values(NUTRITION_PLAN_SOURCES).every(url => url.startsWith('https://')))
})

test('未成年、孕哺期、当前低 BMI、目标低 BMI 禁止生成可用营养目标', () => {
  for (const raw of [
    { ...adult, age: 17 },
    { age: 15 },
    { ...adult, specialStatus: 'pregnant-or-breastfeeding' },
    { specialStatus: 'pregnant-or-breastfeeding' },
    { ...adult, heightCm: 180, weightKg: 55 },
    { ...adult, targetWeightKg: 45 }
  ]) {
    const plan = estimateNutritionPlan(raw)
    assert.equal(plan.status, 'unsupported')
    assert.equal(plan.dailyEnergyKcal, null)
    assert.equal(plan.dailyProteinG, null)
    assert.equal(plan.deficitKcal, null)
    assert.equal(nutritionRulesForMeal(plan), null)
    assert.ok(plan.notice)
  }
  assert.equal(estimateNutritionPlan({ ...adult, age: -1 }).status, 'incomplete')
  assert.equal(estimateNutritionPlan({ ...adult, age: 81 }).status, 'incomplete')
  assert.equal(estimateNutritionPlan({ ...adult, heightCm: 0 }).status, 'incomplete')
})

test('可选目标体重不产生激进缺口，维持目标不受减脂目标约束', () => {
  const regular = estimateNutritionPlan(adult)
  const target = estimateNutritionPlan({ ...adult, targetWeightKg: 60 })
  assert.equal(target.dailyEnergyKcal, regular.dailyEnergyKcal)
  assert.equal(estimateNutritionPlan({ ...adult, targetWeightKg: 71 }).status, 'incomplete')
  for (const value of [0, 34, 251, '60公斤', '1e2', '0x40', [], true]) {
    assert.equal(validateBodyProfile({ ...adult, targetWeightKg: value }).valid, false)
  }
  const sameWeight = estimateNutritionPlan({ ...adult, targetWeightKg: 70 })
  assert.equal(sameWeight.deficitKcal, 0)
  assert.match(sameWeight.notice, /维持体重/)
  assert.equal(estimateNutritionPlan({ ...adult, goal: 'maintain', targetWeightKg: 45 }).status, 'ready')
  assert.equal(estimateNutritionPlan({ ...adult, goal: 'maintain', targetWeightKg: null }).status, 'ready')
})

test('低热量估算不扣额外缺口，成人低风险范围遵守保护下限与维护值', () => {
  const limited = estimateNutritionPlan({ ...adult, heightCm: 150, weightKg: 45, age: 70 })
  assert.equal(limited.status, 'ready')
  assert.equal(limited.deficitKcal, 0)
  assert.equal(limited.dailyEnergyKcal, limited.maintenanceEnergyKcal)
  assert.match(limited.notice, /不足以留出/)
  for (const sex of ['male', 'female']) {
    for (const activity of ACTIVITY_OPTIONS) {
      const plan = estimateNutritionPlan({ ...adult, sex, activityLevel: activity.key })
      assert.ok(plan.dailyEnergyKcal <= plan.maintenanceEnergyKcal)
      assert.ok(plan.dailyEnergyKcal >= plan.restingEnergyKcal)
      assert.ok(plan.dailyEnergyKcal >= (sex === 'female' ? 1200 : 1500))
      assert.ok(plan.deficitKcal >= 0 && plan.deficitKcal <= 300)
    }
  }
})

test('早餐、午餐、晚餐目标按产品比例分配，单菜筛选不冒充整餐营养', () => {
  const plan = estimateNutritionPlan(adult)
  const breakfast = nutritionRulesForMeal(plan, '早餐')
  const lunch = nutritionRulesForMeal(plan)
  const dinner = nutritionRulesForMeal(plan, '晚餐')
  assert.equal(breakfast.mealFraction, 0.3)
  assert.equal(lunch.mealFraction, 0.35)
  assert.equal(dinner.mealFraction, 0.35)
  assert.equal(lunch.mealTime, '午餐')
  assert.equal(lunch.mealEnergyKcal, 713)
  assert.equal(lunch.mealProteinG, 19.6)
  assert.equal(lunch.mealFiberG, 10)
  assert.equal(lunch.mealSodiumMg, 805)
  assert.equal(lunch.maxEnergyKcal, lunch.mealEnergyKcal)
  assert.equal(lunch.minProteinG, 13.7)
  assert.equal(lunch.minFiberG, 3.5)
  assert.ok(lunch.minProteinG < lunch.mealProteinG)
  assert.ok(lunch.minFiberG < lunch.mealFiberG)
  assert.equal(lunch.maxSodiumMg, lunch.mealSodiumMg)
  assert.equal(nutritionRulesForMeal(plan, '夜宵').mealTime, '午餐')
  assert.equal(nutritionRulesForMeal(plan, '下午茶').mealTime, '午餐')
  assert.equal(nutritionRulesForMeal(plan, '__proto__').mealTime, '午餐')
  assert.equal(nutritionRulesForMeal(null), null)
  assert.equal(nutritionRulesForMeal({ ...plan, dailyEnergyKcal: NaN }), null)
  assert.equal(nutritionRulesForMeal({ ...plan, dailyProteinG: '56' }), null)
  assert.equal(nutritionRulesForMeal({ ...plan, dailySodiumMg: -1 }), null)
})
