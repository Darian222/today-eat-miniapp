const test = require('node:test')
const assert = require('node:assert/strict')
const { foods, getFoodsByCategory } = require('../data/foods.js')
const { foodMetadata } = require('../data/food-metadata.js')
const { enrichFood, enrichFoods, NUTRITION_FIELDS, MEAL_ROLES } = require('../utils/food-profile.js')

test('100 个内置选项保留 ID，逐条提供配方、可食份量和六项估算营养', () => {
  assert.equal(foods.length, 100)
  assert.equal(Object.keys(foodMetadata).length, 100)
  assert.deepEqual(foods.map(food => food.id), Array.from({ length: 100 }, (_, index) => index + 1))
  assert.equal(foods[0].name, '宫保鸡丁')
  assert.equal(foods[99].name, '百香果柠檬水')
  for (const food of enrichFoods(foods)) {
    assert.ok(food.name && food.desc && food.emoji, food.name)
    assert.ok(food.tastes.length && food.ingredients.length && food.cuisine && food.cookingMethod, food.name)
    assert.ok(MEAL_ROLES.includes(food.mealRole), food.name)
    assert.ok(food.portion.grams > 0 && food.portion.servings === 1 && food.portion.label, food.name)
    assert.equal(food.nutrition.estimated, true, food.name)
    assert.match(food.nutrition.source, /项目示例配方人工估算/, food.name)
    assert.match(food.nutrition.source, /非实测/, food.name)
    for (const key of NUTRITION_FIELDS) assert.ok(Number.isFinite(food.nutrition[key]) && food.nutrition[key] >= 0, `${food.name}: ${key}`)
    const macroEstimate = food.nutrition.proteinG * 4 + food.nutrition.carbsG * 4 + food.nutrition.fatG * 9
    assert.ok(Math.abs(food.nutrition.energyKcal - macroEstimate) < 25, `${food.name}: 热量与宏量营养近似一致`)
    assert.match(food.portionLabel, /可食约/)
    assert.match(food.nutritionLabel, /估算/)
  }
  assert.ok(getFoodsByCategory('饮料').every(food => food.mealRole === '饮品'))
  assert.ok(getFoodsByCategory('甜品').every(food => food.mealRole === '甜品'))
})

test('荤素与项目选定配方一致：肉末四季豆、凤尾鱼沙拉、肉汤和猪油均为荤食', () => {
  const byName = Object.fromEntries(enrichFoods(foods).map(food => [food.name, food]))
  for (const name of ['干煸四季豆', '凯撒沙拉', '阳春面', '水煮鱼', '螺蛳粉']) assert.equal(byName[name].dietType, '荤食', name)
  for (const name of ['蛋炒饭', '番茄炒蛋', '菌菇火锅', '热干面', '芒果布丁']) assert.equal(byName[name].dietType, '素食', name)
  assert.ok(byName['干煸四季豆'].ingredients.includes('猪肉末'))
  assert.equal(enrichFood({ name: '自定义水煮肉', category: '中餐' }).dietType, '荤食')
  assert.equal(enrichFood({ name: '自定义沙拉', ingredients: ['生菜', '鸡胸肉'] }).dietType, '荤食')
})

test('规范化数值和标签，不修改输入或丢失旧自定义字段', () => {
  const original = {
    id: 'custom-old', name: '我的菜', category: '中餐', price: 25, remark: '旧备注', legacyField: { value: '保留' },
    tastes: [' 清淡 ', '清淡', '咸鲜', null], ingredients: [' 豆腐 ', '白菜', '豆腐'], cuisine: ' 家常菜 ',
    cookingMethod: ' 蒸 ', mealRole: '菜肴', spicyLevel: '1.2', minPeople: '2', maxPeople: '4',
    portion: { label: ' 两人共享 ', grams: '500', servings: '2', extra: '份量备注' },
    nutrition: { energyKcal: '400', proteinG: '30', fatG: '12', carbsG: '40', fiberG: '8', sodiumMg: '800', extra: '营养备注' }
  }
  const snapshot = JSON.parse(JSON.stringify(original))
  const food = enrichFood(original)
  assert.deepEqual(original, snapshot)
  assert.deepEqual(food.tastes, ['清淡', '咸鲜'])
  assert.deepEqual(food.ingredients, ['豆腐', '白菜'])
  assert.equal(food.tasteLabel, '清淡、咸鲜')
  assert.equal(food.ingredientsLabel, '豆腐、白菜')
  assert.equal(food.cuisine, '家常菜')
  assert.equal(food.cookingMethod, '蒸')
  assert.equal(food.spicyLevel, 1)
  assert.equal(food.spicyLabel, '微辣')
  assert.equal(food.portion.grams, 500)
  assert.equal(food.portion.servings, 2)
  assert.equal(food.nutrition.proteinG, 30)
  assert.match(food.nutritionLabel, /本份约 400/)
  assert.equal(food.nutrition.source, '用户录入；未经核验')
  assert.equal(food.price, 25)
  assert.equal(food.remark, '旧备注')
  assert.deepEqual(food.legacyField, { value: '保留' })
  assert.equal(food.portion.extra, '份量备注')
  assert.equal(food.nutrition.extra, '营养备注')
})

test('缺失、空白、负数、无穷或非数字营养不会补零，缺份量也不能使用营养', () => {
  const complete = { energyKcal: 400, proteinG: 30, fatG: 12, carbsG: 40, fiberG: 8, sodiumMg: 800 }
  const base = { name: '黑椒牛排', portion: { grams: 250, servings: 1 }, nutrition: complete }
  for (const key of NUTRITION_FIELDS) {
    for (const value of [undefined, null, '', ' ', '未知', -1, Infinity, NaN, true, [], {}]) {
      assert.equal(enrichFood({ ...base, nutrition: { ...complete, [key]: value } }).nutrition, null, `${key}: ${String(value)}`)
    }
  }
  for (const portion of [undefined, null, {}, { grams: 0, servings: 1 }, { grams: 250, servings: 0 }, { grams: -1, servings: 1 }, { grams: 250, servings: Infinity }]) {
    assert.equal(enrichFood({ ...base, portion }).nutrition, null)
  }
  const missing = enrichFood({ id: 'custom-steak', name: '黑椒牛排', category: '西餐' })
  assert.equal(missing.nutrition, null)
  assert.equal(missing.portion, null)
  assert.equal(missing.nutritionLabel, '营养信息待补充')
  assert.equal(missing.portionLabel, '份量待补充')
  assert.deepEqual(missing.ingredients, [])
  assert.equal(enrichFood({ ...base, nutrition: Object.fromEntries(NUTRITION_FIELDS.map(key => [key, 0])) }).nutrition.energyKcal, 0)
})

test('示例数据可按默认营养条件挑选主食或菜肴，饮料甜品保持各自角色', () => {
  const matches = enrichFoods(foods).filter(food => {
    const n = food.nutrition
    return ['主食', '菜肴'].includes(food.mealRole) && n.energyKcal <= 600 && n.proteinG >= 15 && n.fiberG >= 3 && n.sodiumMg <= 800
  })
  assert.ok(matches.some(food => food.mealRole === '主食'))
  assert.ok(matches.some(food => food.mealRole === '菜肴'))
  assert.ok(matches.some(food => food.dietType === '素食'))
  assert.ok(matches.some(food => food.name === '三明治'))
})
