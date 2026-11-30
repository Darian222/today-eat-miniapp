import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { openDatabase } from '../src/database.js'
import { createApp } from '../src/app.js'

function chinaDate(offset = 0) {
  const date = new Date(Date.now() + 8 * 60 * 60 * 1000 + offset * 86400000)
  return date.toISOString().slice(0, 10)
}

async function fixture(t) {
  const db = openDatabase()
  const server = createApp(db, { authMode: 'guest', adminToken: 'week-plan-admin-token' })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    db.close()
  })
  const base = `http://127.0.0.1:${server.address().port}`
  async function request(route, { method = 'GET', body, token } = {}) {
    const response = await fetch(base + route, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    return { status: response.status, data: await response.json() }
  }
  async function user() {
    return (await request('/api/auth/guest', { method: 'POST', body: { credential: randomBytes(32).toString('hex') } })).data
  }
  return { db, request, user }
}

async function familyWithAllergy(request, user, allergy = '花生') {
  const owner = await user()
  const created = await request('/api/family', { method: 'POST', token: owner.token, body: { name: '一周菜单测试家' } })
  assert.equal(created.status, 201)
  const member = await request('/api/family/members', {
    method: 'POST', token: owner.token,
    body: { name: '奶奶', relation: '祖辈', ageGroup: '老年人', healthTags: ['控盐'], allergies: [allergy] }
  })
  assert.equal(member.status, 201)
  return owner
}

function previewItems(plan) {
  return plan.days.flatMap(day => day.meals.map(meal => ({ date: day.date, mealType: meal.mealType, recipeId: meal.recipe.id, servings: meal.servings })))
}

test('一周菜单预览：覆盖七天三餐、忌口硬过滤、优先临期库存且尽量不重复', async t => {
  const { request, user } = await fixture(t)
  const owner = await familyWithAllergy(request, user)
  const from = chinaDate()
  const pantry = await request('/api/pantry/items', {
    method: 'POST', token: owner.token,
    body: { name: '鸡蛋', category: '蛋奶', quantity: 10, unit: '个', purchasedOn: from, expiresOn: chinaDate(2), cost: 12 }
  })
  assert.equal(pantry.status, 201)

  const preview = await request('/api/family/weekly-plan/preview', {
    method: 'POST', token: owner.token,
    body: { from, days: 7, servings: 3, seed: 42 }
  })
  assert.equal(preview.status, 200)
  const plan = preview.data
  assert.equal(plan.dayCount, 7)
  assert.equal(plan.days.length, 7)
  assert.equal(plan.summary.planCount, 21)
  assert.equal(plan.summary.uniqueRecipes, 21)
  assert.ok(plan.constraints.allergies.includes('花生'))
  assert.ok(plan.summary.expiringMeals >= 1)
  for (const day of plan.days) {
    assert.equal(day.meals.length, 3)
    assert.deepEqual(day.meals.map(meal => meal.mealType), ['早餐', '午餐', '晚餐'])
    for (const meal of day.meals) {
      assert.equal(meal.servings, 3)
      assert.notEqual(meal.recipe.id, 1, '含花生的宫保鸡丁不应进入菜单')
      assert.ok(meal.recipe.name)
    }
  }
})

test('采用一周菜单后写入家庭菜单，重复采用会跳过已有餐次', async t => {
  const { request, user } = await fixture(t)
  const owner = await familyWithAllergy(request, user)
  const from = chinaDate()
  const preview = await request('/api/family/weekly-plan/preview', {
    method: 'POST', token: owner.token, body: { from, days: 7, servings: 2, seed: 7 }
  })
  assert.equal(preview.status, 200)
  const items = previewItems(preview.data)
  assert.equal(items.length, 21)

  const applied = await request('/api/family/weekly-plan/apply', {
    method: 'POST', token: owner.token,
    body: { from, days: 7, servings: 2, items }
  })
  assert.equal(applied.status, 200)
  assert.equal(applied.data.created, 21)
  assert.equal(applied.data.skipped, 0)

  const dashboard = await request('/api/family/dashboard', { token: owner.token })
  assert.equal(dashboard.status, 200)
  assert.equal(dashboard.data.mealPlans.length, 21)
  assert.ok(dashboard.data.mealPlans.every(plan => plan.servings === 2 && plan.status === 'planned'))

  const again = await request('/api/family/weekly-plan/apply', {
    method: 'POST', token: owner.token,
    body: { from, days: 7, servings: 2, items }
  })
  assert.equal(again.status, 200)
  assert.equal(again.data.created, 0)
  assert.equal(again.data.skipped, 21)

  const shopping = await request('/api/shopping-list/generate', {
    method: 'POST', token: owner.token, body: { from, to: chinaDate(6) }
  })
  assert.equal(shopping.status, 200)
  assert.equal(shopping.data.planCount, 21)
})

test('采用接口会拒绝不符合家庭忌口和超出日期范围的菜单', async t => {
  const { request, user } = await fixture(t)
  const owner = await familyWithAllergy(request, user)
  const from = chinaDate()
  const allergic = await request('/api/family/weekly-plan/apply', {
    method: 'POST', token: owner.token,
    body: { from, days: 7, items: [{ date: from, mealType: '午餐', recipeId: 1 }] }
  })
  assert.equal(allergic.status, 400)
  assert.match(allergic.data.error || allergic.data.message || '', /忌口/)

  const outOfRange = await request('/api/family/weekly-plan/apply', {
    method: 'POST', token: owner.token,
    body: { from, days: 7, items: [{ date: chinaDate(30), mealType: '午餐', recipeId: 2 }] }
  })
  assert.equal(outOfRange.status, 400)

  const dashboard = await request('/api/family/dashboard', { token: owner.token })
  assert.equal(dashboard.data.mealPlans.length, 0)
})
