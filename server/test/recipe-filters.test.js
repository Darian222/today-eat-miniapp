import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const module = { exports: {} }
vm.runInNewContext(fs.readFileSync(new URL('../public/recipe-filters.js', import.meta.url), 'utf8'), { module })
const { CATEGORIES, classifyRecipe, filterRecipes, categoryCounts, cuisineCounts } = module.exports
const item = (id, category, extra = {}) => ({ id, name: `菜谱${id}`, sourceCategory: category, ingredients: ['鸡蛋100克'], cuisine: '家常菜', dietType: '荤食', enabled: true, ...extra })
const catalog = [
  item(1, '荤菜', { name: '干锅花菜' }),
  item(2, '蔬菜菜肴', { name: '清炒油麦菜', dietType: '纯素' }),
  item(3, '水产', { name: '蒜蓉虾', cuisine: '粤菜', enabled: false }),
  item(4, '主食', { name: '蛋炒饭', dietType: '蛋奶素', cuisine: '苏菜' }),
  item(5, '汤粥', { name: '排骨汤' }),
  item(6, '早餐', { name: '牛奶燕麦', mealRole: '主食', dietType: '蛋奶素' }),
  item(7, '甜品', { name: '双皮奶', dietType: '蛋奶素' }),
  item(8, '饮品', { name: '茶', dietType: '纯素' })
]

test('管理分类互斥完整，素菜按配料类型判断，旧菜谱按明确标签兼容', () => {
  assert.equal(new Set(CATEGORIES).size, 10)
  assert.deepEqual(catalog.map(classifyRecipe), ['荤菜', '素菜', '水产', '主食', '汤粥', '早餐', '甜品', '饮品'])
  assert.equal(classifyRecipe(item(9, '蔬菜菜肴', { name: '干锅花菜', ingredients: ['花菜400克', '五花肉100克'] })), '荤菜')
  assert.equal(classifyRecipe(item(10, '', { tags: ['主食'] })), '主食')
  assert.equal(classifyRecipe(item(11, '', { tags: ['汤'] })), '汤粥')
  assert.equal(classifyRecipe(item(12, '', { tags: ['海鲜'] })), '水产')
})

test('分类、关键词、菜系、荤素和状态按交集筛选，分面数量忽略已选分类', () => {
  const before = JSON.stringify(catalog)
  const selected = filterRecipes(catalog, { category: '水产', keyword: '蒜蓉', cuisine: '粤菜', diet: '荤食', availability: 'disabled' })
  assert.deepEqual(Array.from(selected, recipe => recipe.id), [3])
  assert.equal(filterRecipes(catalog, { category: '水产', availability: 'enabled' }).length, 0)
  assert.equal(filterRecipes(catalog, { category: '主食', diet: '素食' }).length, 1)
  assert.equal(filterRecipes(catalog, { keyword: '鸡蛋100克' }).length, 8)
  assert.equal(filterRecipes(catalog, { cuisine: '不存在的菜系' }).length, 0)
  const counts = categoryCounts(catalog, { category: '水产', availability: 'enabled' })
  assert.equal(counts['全部'], 7)
  assert.equal(counts['水产'], 0)
  assert.equal(counts['主食'], 1)
  assert.equal(JSON.stringify(catalog), before)
})

test('真实增补菜谱均归入一个管理分类，分类数量相加等于全库且没有修改数据', () => {
  const source = JSON.parse(fs.readFileSync(new URL('../catalog/howtocook/recipes.json', import.meta.url), 'utf8')).items
  const records = source.map((recipe, index) => ({ ...recipe, id: index + 1, enabled: true }))
  const counts = categoryCounts(records)
  assert.equal(counts['全部'], records.length)
  assert.equal(CATEGORIES.filter(name => name !== '全部').reduce((sum, name) => sum + counts[name], 0), records.length)
  for (const recipe of records) assert.ok(CATEGORIES.includes(classifyRecipe(recipe)), recipe.name)
})

test('菜系分面忽略自身选择，按品类、搜索、荤素与上下架交集计数并保留扩展枚举零值', () => {
  const names = ['川菜', '粤菜', '苏菜', '家常菜', '西北菜', '云南菜', '待确认']
  const filters = { category: '水产', keyword: '鸡蛋', cuisine: '川菜', diet: '荤食', availability: 'disabled' }
  const before = JSON.stringify({ catalog, names, filters })
  const counts = cuisineCounts(catalog, filters, names)
  assert.equal(counts.all, 1)
  assert.equal(counts['粤菜'], 1)
  assert.equal(counts['川菜'], 0)
  assert.equal(counts['待确认'], 0)
  assert.equal(counts['西北菜'], 0)
  assert.equal(counts['云南菜'], 0)
  assert.equal(filterRecipes(catalog, filters).length, 0)
  assert.equal(counts['粤菜 · 1道'], undefined, 'Counts use the canonical cuisine value, never a display label')
  assert.equal(JSON.stringify({ catalog, names, filters }), before)
})

test('零结果的已选菜系仍在分面中，统计不会修改选择或自动放宽筛选', () => {
  const filters = { category: '素菜', cuisine: '云南菜', keyword: '不存在的食材', diet: '纯素', availability: 'enabled' }
  const before = JSON.stringify(filters)
  const counts = cuisineCounts(catalog, filters, ['粤菜', '家常菜', '待确认'])
  assert.equal(counts.all, 0)
  assert.equal(counts['云南菜'], 0, 'Keep a currently selected value even if the latest enum omits it')
  assert.equal(counts['待确认'], 0)
  assert.equal(filterRecipes(catalog, filters).length, 0)
  assert.equal(JSON.stringify(filters), before)
})

test('活动与回收站各自统计菜系，待确认与真实地域值分开且不改变原菜谱', () => {
  const active = [item(20, '主食', { cuisine: '西北菜' }), item(21, '荤菜', { cuisine: '待确认' })]
  const trash = [item(22, '主食', { cuisine: '云南菜', enabled: false }), item(23, '蔬菜菜肴', { cuisine: '待确认', enabled: false, dietType: '纯素' })]
  const names = ['西北菜', '云南菜', '待确认']
  const before = JSON.stringify({ active, trash })
  assert.equal(cuisineCounts(active, {}, names)['西北菜'], 1)
  assert.equal(cuisineCounts(active, {}, names)['云南菜'], 0)
  const trashCounts = cuisineCounts(trash, { category: '主食', availability: 'disabled' }, names)
  assert.equal(trashCounts.all, 1)
  assert.equal(trashCounts['云南菜'], 1)
  assert.equal(trashCounts['待确认'], 0)
  assert.equal(JSON.stringify({ active, trash }), before)
})

test('中华与其他菜谱分组兼容旧数据，并与分类、菜系及状态交集筛选', () => {
  const grouped = [
    item(30, '主食', { name: '旧版蛋炒饭', cuisine: '苏菜' }),
    item(31, '主食', { name: '意大利面', cuisineGroup: '其他菜谱', cuisine: '待确认' }),
    item(32, '主食', { name: '手工面条', cuisineGroup: '中华菜谱', cuisine: '待确认', enabled: false }),
    item(33, '水产', { name: '日式煎鱼', cuisineGroup: '其他菜谱', cuisine: '待确认', enabled: false })
  ]
  const before = JSON.stringify(grouped)
  assert.deepEqual(Array.from(filterRecipes(grouped, { cuisineGroup: '中华菜谱' }), recipe => recipe.id), [30, 32])
  assert.deepEqual(Array.from(filterRecipes(grouped, { cuisineGroup: '其他菜谱', category: '主食', cuisine: '待确认', availability: 'enabled' }), recipe => recipe.id), [31])
  assert.equal(filterRecipes(grouped, { keyword: '其他菜谱' }).length, 2)
  assert.equal(categoryCounts(grouped, { cuisineGroup: '其他菜谱', availability: 'disabled', category: '主食' })['水产'], 1)
  assert.equal(cuisineCounts(grouped, { cuisineGroup: '中华菜谱', cuisine: '苏菜' }).all, 2)
  assert.equal(filterRecipes(grouped, { cuisineGroup: 'all' }).length, 4)
  assert.equal(JSON.stringify(grouped), before)
})

test('辅助配方单独归类，分组不把调味油和酱料变成正餐素菜', () => {
  const recipes = [
    item(40, '酱料和其它材料', { name: '葱油', dietType: '纯素', metadataFlags: { browseOnly: true } }),
    item(41, '甜品', { name: '糖浆', cuisineGroup: '其他菜谱', dietType: '纯素', mealRole: '甜品', metadataFlags: { browseOnly: true } }),
    item(42, '素菜', { name: '炒青菜', dietType: '纯素' })
  ]
  assert.equal(classifyRecipe(recipes[0]), '辅助配方')
  assert.equal(classifyRecipe(recipes[1]), '辅助配方')
  assert.deepEqual(Array.from(filterRecipes(recipes, { category: '辅助配方', cuisineGroup: '中华菜谱' }), recipe => recipe.id), [40])
  const counts = categoryCounts(recipes)
  assert.equal(counts['全部'], 3)
  assert.equal(counts['辅助配方'], 2)
  assert.equal(counts['素菜'], 1)
  assert.equal(CATEGORIES.filter(category => category !== '全部').reduce((sum, category) => sum + counts[category], 0), 3)
})
