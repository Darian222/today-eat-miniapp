import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { openDatabase, getRecipe, saveRecipe } from '../src/database.js'
import { createApp } from '../src/app.js'
import { recipe, constraints } from '../src/validation.js'

const require = createRequire(import.meta.url)
const { getRecommendationCandidates, getDefaultFilters } = require('../../utils/recommendation.js')
const { recipeToFood } = require('../../utils/recipe-catalog.js')

test('菜谱两大分组是独立字段，不将外国风味强填中国菜系；辅助配方不参与本机推荐', () => {
  const db = openDatabase()
  try {
    const original = getRecipe(db, 1)
    const item = recipe({ ...original, cuisine: '待确认', cuisineGroup: '其他菜谱' })
    assert.equal(item.cuisineGroup, '其他菜谱')
    assert.equal(item.cuisine, '待确认')
    assert.equal(constraints({ cuisineGroup: '其他菜谱' }).cuisineGroup, '其他菜谱')
    assert.throws(() => recipe({ ...original, cuisineGroup: '假分类' }))
    const food = recipeToFood({ ...item, id: 101, metadataFlags: { browseOnly: true } }, 'http://test')
    assert.equal(food.cuisineGroup, '其他菜谱')
    assert.equal(food.category, '其他')
    assert.equal(getRecommendationCandidates([food], getDefaultFilters()).candidates.length, 0)
  } finally { db.close() }
})

test('两大分组同步、详情和搜索保留，辅助配方可浏览但所有推荐均排除', async t => {
  const db = openDatabase(), adminToken = 'cuisine-group-test-admin-'.repeat(3)
  const original = getRecipe(db, 1)
  const foreignId = saveRecipe(db, { ...original, name: '仅测试意式配方', cuisine: '待确认', cuisineGroup: '其他菜谱', metadataFlags: { servingsUnknown: true, cookingTimeUnknown: true } })
  const estimatedId = saveRecipe(db, { ...original, name: '仅测试导入占位配方', cuisine: '待确认', cuisineGroup: '其他菜谱', metadataFlags: { servingsEstimated: true, cookingTimeEstimated: true } })
  const sauceId = saveRecipe(db, { ...original, name: '仅测试辅助酱料', metadataFlags: { browseOnly: true } })
  const app = createApp(db, { authMode: 'guest', adminToken })
  app.listen(0, '127.0.0.1'); await once(app, 'listening')
  t.after(async () => { app.closeAllConnections(); await new Promise(resolve => app.close(resolve)); db.close() })
  const base = `http://127.0.0.1:${app.address().port}`
  let token
  async function request(route, method = 'GET', data, authorization = token) {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(authorization ? { Authorization: `Bearer ${authorization}` } : {}) }, ...(data ? { body: JSON.stringify(data) } : {}) })
    return { status: response.status, data: await response.json() }
  }
  token = (await request('/api/auth/guest', 'POST', { credential: 'c'.repeat(64) })).data.token
  assert.deepEqual((await request('/api/meta')).data.cuisineGroups, ['中华菜谱', '其他菜谱'])
  const others = await request('/api/recipes?cuisineGroup=' + encodeURIComponent('其他菜谱'))
  assert.equal(others.data.total, 2)
  assert.ok(others.data.items.some(item => item.id === foreignId))
  assert.equal((await request('/api/recipe-catalog')).data.items.find(item => item.id === sauceId).metadataFlags.browseOnly, true)
  assert.equal((await request(`/api/recipes/${foreignId}`)).data.recipe.cuisineGroup, '其他菜谱')
  assert.equal((await request(`/api/recipes/${foreignId}`)).data.portionScale, null)
  assert.equal((await request(`/api/recipes/${estimatedId}?people=6`)).data.portionScale, null)
  const unknownTime = await request('/api/recommendations', 'POST', { filters: { cuisineGroup: '其他菜谱', maxTime: 600 } })
  assert.equal(unknownTime.data.items.length, 0)
  const legacy = await request('/api/recommendations', 'POST', { filters: {}, limit: 20 })
  assert.ok(legacy.data.items.every(item => item.id !== sauceId))
  for (const mode of ['random', 'preference', 'fat-loss']) {
    const result = await request('/api/recommendations/unified', 'POST', { mode, candidateIds: [sauceId], ...(mode === 'fat-loss' ? { nutritionRules: { maxEnergyKcal: 600, minProteinG: 15, minFiberG: 3, maxSodiumMg: 800 } } : {}) })
    assert.equal(result.status, 200)
    assert.equal(result.data.item, null)
  }
  assert.equal((await request(`/api/admin/recipes/${foreignId}`, 'PUT', { servings: 3, cookingTime: 35 }, adminToken)).status, 200)
  const reviewed = (await request(`/api/recipes/${foreignId}?people=6`)).data
  assert.equal(reviewed.portionScale, 2)
  assert.equal(reviewed.recipe.metadataFlags.servingsUnknown, false)
  assert.equal(reviewed.recipe.metadataFlags.cookingTimeUnknown, false)
  const confirmedTime = await request('/api/recommendations', 'POST', { filters: { cuisineGroup: '其他菜谱', maxTime: 600 } })
  assert.deepEqual(confirmedTime.data.items.map(item => item.id), [foreignId])
})
