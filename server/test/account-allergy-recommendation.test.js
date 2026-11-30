import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../src/app.js'
import { openDatabase, getRecipe, saveRecipe, defaultPreference } from '../src/database.js'
import { rankRecipes } from '../src/recommender.js'

const allergies = ['甲壳类', '坚果', '小麦', '乳制品', '贝类', '鱼类']
const unsafeIngredients = ['虾仁100克', '巴旦木20克', '扁桃仁20克', '烤麸100克', '乳清粉10克', '蚝油10克']
const nutritionRules = { maxEnergyKcal: 500, minProteinG: 15, minFiberG: 3, maxSodiumMg: 800 }

function fixture(original, id, ingredients, extra = {}) {
  return { ...original, id, name: `仅供自动化测试的过敏筛选${id}`, enabled: true,
    ingredients, ingredientNames: [], allergens: [], tags: [], tastes: ['清淡'],
    spicyLevel: 0, dietType: '纯素', mealRole: '菜肴',
    // Synthetic values make every test candidate pass the nutrition screen;
    // these never leave this in-memory database or enter the real catalogue.
    portion: { label: '自动化测试，非真实食谱', grams: 300, servings: 1 },
    nutrition: { energyKcal: 300, proteinG: 20, fatG: 10, carbsG: 30, fiberG: 5, sodiumMg: 200,
      estimated: true, source: '仅自动化测试，非实际营养资料' },
    metadataFlags: {}, ...extra }
}

test('共用账号约束仍按不可用、辣度、饮食类型、过敏独立统计第一次失败', () => {
  const db = openDatabase()
  try {
    const original = getRecipe(db, 1)
    const recipes = [
      fixture(original, 1, ['虾仁100克'], { enabled: false }),
      fixture(original, 2, ['虾仁100克'], { spicyLevel: 3 }),
      fixture(original, 3, ['虾仁100克'], { dietType: '荤食' }),
      fixture(original, 4, ['虾仁100克']),
      fixture(original, 5, ['鸡腿菇100克', '鱼香调味汁10克'])
    ]
    const result = rankRecipes({ recipes, rows: [], userId: 1,
      preference: { ...defaultPreference(), maxSpicy: 0, dietType: '蛋奶素', allergies: ['甲壳类', '鱼类'] } })
    assert.deepEqual(result.items.map(item => item.id), [5])
    assert.equal(result.diagnostics.excludedCount, 4)
    assert.equal(result.diagnostics.exclusions.unavailable, 1)
    assert.equal(result.diagnostics.exclusions.spicy, 1)
    assert.equal(result.diagnostics.exclusions.diet, 1)
    assert.equal(result.diagnostics.exclusions.allergy, 1)
    assert.equal(Object.values(result.diagnostics.exclusions).reduce((sum, count) => sum + count, 0), 4)
  } finally { db.close() }
})

test('内存API：助手、旧推荐和三个统一模式均排除缺标签的过敏食材、已标标签和未知原料', async t => {
  const db = openDatabase(':memory:')
  const original = getRecipe(db, 1)
  db.prepare('UPDATE recipes SET enabled=0').run()
  const testRecipes = unsafeIngredients.map((ingredient, index) => fixture(original, index + 1, [ingredient]))
  testRecipes.push(fixture(original, 7, ['番茄100克'], { allergens: ['甲壳类'] }))
  testRecipes.push(fixture(original, 8, []))
  const safeId = 9
  testRecipes.push(fixture(original, safeId, ['茄子250克', '鸡腿菇100克', '鱼香调味汁10克']))
  for (const recipe of testRecipes) {
    saveRecipe(db, recipe, recipe.id)
    db.prepare('UPDATE recipes SET enabled=1 WHERE id=?').run(recipe.id)
  }
  const server = createApp(db, { authMode: 'guest' })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const base = `http://127.0.0.1:${server.address().port}`
  async function request(route, method, body, token) {
    const response = await fetch(base + route, { method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) })
    const result = await response.json()
    assert.equal(response.status, 200, `${route}: ${result.message || response.status}`)
    return result
  }
  const session = await request('/api/auth/guest', 'POST', { credential: 'a'.repeat(64) })
  await request('/api/me/preferences', 'PUT', { allergies, avoidDays: 0 }, session.token)
  const filters = { excludeIngredients: ['鸡肉'] }
  const old = await request('/api/recommendations', 'POST', { filters, limit: 20 }, session.token)
  assert.deepEqual(old.items.map(item => item.id), [safeId])
  assert.equal(old.diagnostics.exclusions.allergy, 8)
  const assistant = await request('/api/ai/recommend', 'POST', { message: '推荐一道清淡的菜', confirmedFilters: filters }, session.token)
  assert.deepEqual(assistant.items.map(item => item.id), [safeId])
  assert.equal(assistant.recommendation.diagnostics.exclusions.allergy, 8)
  for (const mode of ['random', 'preference', 'fat-loss']) {
    const result = await request('/api/recommendations/unified', 'POST', {
      mode, candidateIds: testRecipes.map(recipe => recipe.id),
      localPreferences: filters, ...(mode === 'fat-loss' ? { nutritionRules } : {})
    }, session.token)
    assert.equal(result.item?.id, safeId, mode)
    assert.equal(result.candidateCount, 1, mode)
    const blocked = await request('/api/recommendations/unified', 'POST', {
      mode, candidateIds: testRecipes.filter(recipe => recipe.id !== safeId).map(recipe => recipe.id),
      ...(mode === 'fat-loss' ? { nutritionRules } : {})
    }, session.token)
    assert.equal(blocked.item, null, `${mode} must not relax allergies when no candidate remains`)
  }
})
