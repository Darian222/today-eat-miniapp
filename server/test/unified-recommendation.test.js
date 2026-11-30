import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { openDatabase, saveRecipe } from '../src/database.js'
import { createApp } from '../src/app.js'
import { selectUnified, unifiedInput } from '../src/unified-recommendation.js'
import accountConstraints from '../../utils/account-constraints.js'

const at = Date.parse('2026-10-17T04:00:00Z')
const preference = { cuisines: [], allergies: [], maxSpicy: 3, dietType: '不限', people: 1, avoidDays: 0 }
const rules = { maxEnergyKcal: 600, minProteinG: 15, minFiberG: 3, maxSodiumMg: 800 }
function food(id, changes = {}) {
  return { id, enabled: true, name: `测试菜${id}`, cuisine: '家常菜', ingredients: ['鸡胸肉 200克', '番茄100克'],
    tags: [], tastes: ['清淡'], spicyLevel: 0, dietType: '荤食', allergens: [], mealRole: '菜肴', ...changes }
}
function behavior(user, recipe, type, value = 1, days = 1) {
  return { user_id: user, recipe_id: recipe, type, value, created_at: new Date(at - days * 86400000).toISOString() }
}
function pick(recipes, input = {}, options = {}) {
  return selectUnified({ recipes, rows: [], userId: 1, preference, at, random: () => 0.5,
    input: unifiedInput({ mode: 'preference', candidateIds: recipes.map(r => r.id), ...input }), ...options })
}
function nutritious(id, changes = {}) {
  return food(id, { portion: { grams: 600, servings: 2, label: '两人份' },
    nutrition: { energyKcal: 900, proteinG: 50, fatG: 20, carbsG: 100, fiberG: 8, sodiumMg: 1200, estimated: true, source: '测试估算' }, ...changes })
}

test('统一模式拒绝不完整和伪造的候选、反馈、营养输入', () => {
  const valid = { mode: 'random', candidateIds: [1] }
  for (const changes of [{ mode: '__proto__' }, { candidateIds: undefined }, { candidateIds: ['1'] }, { candidateIds: [1, 1] },
    { candidateIds: [-1] }, { candidateIds: Array.from({ length: 5001 }, (_, i) => i + 1) }, { localPreferences: { tastes: '清淡' } },
    { localFavoriteIds: ['1'] }, { localDislikeCounts: { 'recipe:1': 2 } }, { localDislikeCounts: { 1: 21 } },
    { weightedFeedback: 'yes' }, { avoidRecentDays: -1 }, { mode: 'fat-loss' }, { mode: 'fat-loss', nutritionRules: { maxEnergyKcal: 600 } }]) {
    assert.throws(() => unifiedInput({ ...valid, ...changes }), error => error.status === 400)
  }
  assert.deepEqual(unifiedInput({ ...valid, candidateIds: [] }).candidateIds, [])
})
test('候选编号只能收窄范围，上架、账号限制与本机忌口均再次验证', () => {
  const recipes = [food(1), food(2, { enabled: false }), food(3), food(4, { allergens: ['花生'] }),
    food(5, { spicyLevel: 3 }), food(6, { dietType: '蛋奶素' }), food(7), food(8, { ingredients: ['虾仁100克'] })]
  const result = pick(recipes, { mode: 'random', candidateIds: [2, 3, 4, 5, 6, 7, 8, 999], localPreferences: { excludeIngredients: ['虾'] }, avoidRecentDays: 3 },
    { preference: { ...preference, maxSpicy: 0, allergies: ['花生'] }, rows: [behavior(1, 3, 'dislike'), behavior(1, 7, 'cook')] })
  assert.equal(result.candidateCount, 1)
  assert.equal(result.item.id, 6)
  assert.equal(pick(recipes, { candidateIds: [999] }).item, null)
  assert.equal(pick(recipes, { candidateIds: [] }).item, null)
  assert.equal(pick([food(1)], { candidateIds: [1] }, { preference: { ...preference, dietType: '纯素' } }).item, null)
})
test('账号过敏规则补查原始食材，标签缺漏也不能让高分菜绕过', () => {
  for (const [allergy, ingredient] of [['花生', '花生油10克'], ['坚果', '核桃30克'], ['大豆', '豆腐200克'], ['小麦', '面粉100克'],
    ['鸡蛋', '蛋清2个'], ['乳制品', '奶酪20克'], ['鱼类', '三文鱼200克'], ['甲壳类', '虾仁100克'], ['贝类', '生蚝200克'], ['芝麻', '香油5克']]) {
    const result = pick([food(1, { ingredients: [ingredient], allergens: [] })], {}, { preference: { ...preference, allergies: [allergy] } })
    assert.equal(result.item, null, allergy)
  }
  assert.equal(pick([food(1, { ingredients: ['猪肉200克'], tastes: ['鱼香'] })], {}, { preference: { ...preference, allergies: ['鱼类'] } }).item.id, 1)
})
test('前后台共用账号约束：保留原素食类型、过敏别名和未知原料保护', () => {
  const { accountAllowsRecipe, allergyIngredientRules } = accountConstraints
  assert.ok(allergyIngredientRules(['虾蟹']).includes('虾'))
  assert.ok(allergyIngredientRules(['贝类']).includes('生蚝'))
  assert.equal(accountAllowsRecipe(food(1, { dietType: '素食', originalDietType: '蛋奶素' }), { dietType: '纯素' }), false)
  assert.equal(accountAllowsRecipe(food(1, { dietType: '素食', originalDietType: '纯素' }), { dietType: '蛋奶素' }), true)
  assert.equal(accountAllowsRecipe(food(1, { ingredients: [], ingredientNames: [] }), { allergies: ['花生'] }), false)
  assert.equal(accountAllowsRecipe(food(1, { allergens: ['鱼'], ingredients: ['番茄100克'] }), { allergies: ['鱼类'] }), false)
  assert.equal(accountAllowsRecipe(food(1, { spicyLevel: undefined }), { maxSpicy: 0 }), false)
  assert.equal(accountAllowsRecipe(food(1, { enabled: false }), {}), false)
  assert.equal(accountAllowsRecipe(food(1), {}), true)
})
test('随机仅使用收藏及本机降权抽选，不被口味评分偷偷替代', () => {
  const recipes = [food(1), food(2, { tastes: ['香辣'] })]
  const base = { mode: 'random', localPreferences: { tastes: ['香辣'] } }
  assert.equal(pick(recipes, base, { random: () => 0.4 }).item.id, 1)
  const favorite = pick(recipes, { ...base, localFavoriteIds: [2] }, { random: () => 0.4 })
  assert.equal(favorite.item.id, 2)
  assert.equal(favorite.item.recommendation.score, 1.8)
  assert.equal(pick(recipes, { ...base, localDislikeCounts: { 1: 2 } }, { random: () => 0.4 }).item.id, 2)
  assert.equal(pick(recipes, { ...base, weightedFeedback: false, localFavoriteIds: [2] }, { random: () => 0.4 }).item.id, 1)
  assert.equal(pick(recipes, base, { rows: [behavior(1, 2, 'favorite')], random: () => 0.4 }).item.id, 2)
})
test('喜好融合显式口味和在线协同信号，并展示实际分项贡献', () => {
  const recipes = [food(1), food(2, { tastes: ['香辣'], ingredients: ['牛肉200克'] }), food(3), food(4)]
  const local = pick(recipes.slice(0, 2), { localPreferences: { tastes: ['香辣'], ingredients: ['牛肉'] } })
  assert.equal(local.item.id, 2)
  assert.equal(local.algorithm, 'Explicit-Preference')
  assert.equal(local.item.score, 60)
  const rows = [1, 2, 3].flatMap(id => [behavior(1, id, 'rate', 5), behavior(2, id, 'rate', 5)])
  rows.push(behavior(2, 4, 'favorite'))
  const online = pick(recipes, { candidateIds: [4] }, { rows })
  assert.equal(online.item.id, 4)
  assert.equal(online.algorithm, 'Unified-Hybrid-UserCF')
  assert.equal(online.neighborCount, 1)
  assert.ok(online.scoreRows.find(row => row.label === '相似用户反馈').value > 0)
  assert.ok(Math.abs(online.scoreRows.reduce((sum, row) => sum + row.value, 0) - online.item.score) < 0.01)
})
test('完全没有有效偏好时明确随机探索，账户近期回避不能被客户端降低', () => {
  const result = pick([food(1), food(2)], {}, { random: () => 0.75 })
  assert.equal(result.algorithm, 'Random-Exploration'); assert.equal(result.coldStart, true); assert.equal(result.item.id, 2)
  assert.equal(pick([food(1)], { avoidRecentDays: 0 }, { preference: { ...preference, avoidDays: 7 }, rows: [behavior(1, 1, 'cook')] }).item, null)
})
test('减脂按真实每份营养硬筛；缺失、失效、超标、错餐型都不能被收藏或协同分放行', () => {
  const bad = [food(1), nutritious(2, { nutrition: { ...nutritious(2).nutrition, energyKcal: 1400 } }),
    nutritious(3, { mealRole: '甜品' }), nutritious(4, { metadataFlags: { nutritionReviewStatus: 'needs-recalculation' } }),
    nutritious(5, { metadataFlags: { nutritionEstimateDraft: { status: 'stale' } } })]
  assert.equal(pick(bad, { mode: 'fat-loss', nutritionRules: rules, localFavoriteIds: [1, 2, 3, 4, 5] }).item, null)
  const result = pick([...bad, nutritious(6)], { mode: 'fat-loss', nutritionRules: rules })
  assert.equal(result.candidateCount, 1); assert.equal(result.item.id, 6)
  assert.equal(result.item.recommendation.perServingNutrition.energyKcal, 450)
  assert.equal(result.item.recommendation.perServingNutrition.proteinG, 25)
  assert.equal(result.item.recommendation.perServingNutrition.estimated, true)
  const low = nutritious(7, { nutrition: { ...nutritious(7).nutrition, proteinG: 30 } })
  const ranked = pick([low, nutritious(6)], { mode: 'fat-loss', nutritionRules: rules, localFavoriteIds: [7] })
  assert.equal(ranked.item.id, 6)
})

test('统一推荐接口鉴权、最新下架状态、用户不喜欢与日志贯通，旧推荐接口保持兼容', async t => {
  const db = openDatabase()
  const server = createApp(db, { authMode: 'guest' })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const base = `http://127.0.0.1:${server.address().port}`
  async function request(route, body, token) {
    const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })
    return { status: response.status, data: await response.json() }
  }
  const route = '/api/recommendations/unified'
  const input = { mode: 'random', candidateIds: [1, 2] }
  assert.equal((await request(route, input)).status, 401)
  const session = (await request('/api/auth/guest', { credential: randomBytes(32).toString('hex') })).data
  db.prepare('UPDATE recipes SET enabled=0 WHERE id=1').run()
  const result = await request(route, input, session.token)
  assert.equal(result.status, 200); assert.equal(result.data.item.id, 2)
  assert.ok(result.data.item.recommendationId)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recommendation_logs WHERE user_id=?').get(session.user.id).n, 1)
  assert.equal((await request('/api/behaviors', { recipeId: 2, type: 'dislike', value: 1, eventId: 'no-more' }, session.token)).status, 200)
  const blocked = await request(route, input, session.token)
  assert.equal(blocked.status, 200); assert.equal(blocked.data.item, null)
  assert.equal((await request(route, { ...input, mode: 'fat-loss' }, session.token)).status, 400)
  const ordinary = await request('/api/recommendations', {}, session.token)
  assert.equal(ordinary.status, 200); assert.ok(Array.isArray(ordinary.data.items))
  const added = saveRecipe(db, { ...nutritious(1000), name: '配方营养测试' })
  const fatLoss = await request(route, { mode: 'fat-loss', candidateIds: [added], nutritionRules: rules }, session.token)
  assert.equal(fatLoss.status, 200); assert.equal(fatLoss.data.item.id, added)
})
