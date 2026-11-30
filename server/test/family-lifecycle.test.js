import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/database.js'
import { createApp } from '../src/app.js'

async function fixture(t) {
  const db = openDatabase()
  const adminToken = 'family-admin-token-2026'
  const server = createApp(db, { authMode: 'guest', adminToken })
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
    return (await request('/api/auth/guest', {
      method: 'POST', body: { credential: randomBytes(32).toString('hex') }
    })).data
  }
  return { db, request, user, adminToken }
}

test('家庭膳食主链：建家、共享成员、库存出库、菜单和采购清单联动', async t => {
  const { request, user, adminToken } = await fixture(t)
  const owner = await user()
  const member = await user()

  const created = await request('/api/family', {
    method: 'POST', token: owner.token, body: { name: '幸福之家' }
  })
  assert.equal(created.status, 201)
  assert.equal(created.data.household.role, 'owner')
  assert.match(created.data.household.inviteCode, /^[A-Z0-9_-]{6,8}$/)

  const joined = await request('/api/family/join', {
    method: 'POST', token: member.token,
    body: { inviteCode: created.data.household.inviteCode.toLowerCase() }
  })
  assert.equal(joined.status, 201)
  assert.equal(joined.data.household.id, created.data.household.id)
  assert.equal(joined.data.household.role, 'member')

  const forbidden = await request('/api/family/members', {
    method: 'POST', token: member.token, body: { name: '越权成员' }
  })
  assert.equal(forbidden.status, 403)

  const profile = await request('/api/family/members', {
    method: 'POST', token: owner.token,
    body: { name: '奶奶', relation: '祖辈', ageGroup: '老年人', healthTags: ['控盐'], allergies: ['花生'] }
  })
  assert.equal(profile.status, 201)

  const pantry = await request('/api/pantry/items', {
    method: 'POST', token: owner.token,
    body: { name: '鸡蛋', category: '蛋奶', quantity: 12, unit: '个', purchasedOn: '2026-11-03', expiresOn: '2099-11-20', cost: 15.8 }
  })
  assert.equal(pantry.status, 201)
  assert.equal(pantry.data.item.quantity, 12)

  const consumed = await request(`/api/pantry/items/${pantry.data.item.id}/use`, {
    method: 'POST', token: member.token, body: { eventType: 'consumed', quantity: 2 }
  })
  assert.equal(consumed.status, 200)
  assert.equal(consumed.data.item.quantity, 10)

  const plan = await request('/api/meal-plans', {
    method: 'POST', token: owner.token,
    body: { date: '2099-11-05', mealType: '晚餐', recipeId: 1, servings: 3 }
  })
  assert.equal(plan.status, 201)
  assert.equal(plan.data.plan.recipe.id, 1)

  const generated = await request('/api/shopping-list/generate', {
    method: 'POST', token: owner.token,
    body: { from: '2099-11-05', to: '2099-11-05' }
  })
  assert.equal(generated.status, 200)
  assert.equal(generated.data.planCount, 1)
  assert.ok(generated.data.added >= 1)

  const dashboard = await request('/api/family/dashboard', { token: member.token })
  assert.equal(dashboard.status, 200)
  assert.equal(dashboard.data.members[0].name, '奶奶')
  assert.equal(dashboard.data.pantry[0].quantity, 10)
  assert.equal(dashboard.data.mealPlans[0].servings, 3)
  assert.ok(dashboard.data.shopping.length >= 1)
  assert.equal(dashboard.data.summary.pendingShopping, dashboard.data.shopping.length)

  const checked = await request(`/api/shopping-list/items/${dashboard.data.shopping[0].id}`, {
    method: 'PUT', token: member.token, body: { purchased: true, estimatedCost: 9.9 }
  })
  assert.equal(checked.status, 200)
  assert.equal(checked.data.item.purchased, true)

  const stats = await request('/api/admin/stats', { token: adminToken })
  assert.equal(stats.status, 200)
  assert.equal(stats.data.households, 1)
  assert.equal(stats.data.pantryItems, 1)
  assert.equal(stats.data.mealPlans, 1)
})

test('家庭数据按账号和家庭隔离，未入家庭时返回明确空态', async t => {
  const { request, user } = await fixture(t)
  const first = await user()
  const outsider = await user()
  const empty = await request('/api/family/dashboard', { token: outsider.token })
  assert.equal(empty.status, 200)
  assert.equal(empty.data.household, null)

  await request('/api/family', { method: 'POST', token: first.token, body: { name: '第一家庭' } })
  const item = await request('/api/pantry/items', {
    method: 'POST', token: first.token, body: { name: '牛奶', quantity: 2, unit: '盒' }
  })
  await request('/api/family', { method: 'POST', token: outsider.token, body: { name: '第二家庭' } })
  const cross = await request(`/api/pantry/items/${item.data.item.id}/use`, {
    method: 'POST', token: outsider.token, body: { eventType: 'wasted', quantity: 1 }
  })
  assert.equal(cross.status, 404)
  const isolated = await request('/api/family/dashboard', { token: outsider.token })
  assert.equal(isolated.data.pantry.length, 0)
})

test('全生命周期校验拒绝非法日期、超量出库和重复菜单', async t => {
  const { request, user } = await fixture(t)
  const account = await user()
  await request('/api/family', { method: 'POST', token: account.token, body: { name: '校验家庭' } })
  const invalidDate = await request('/api/pantry/items', {
    method: 'POST', token: account.token,
    body: { name: '菠菜', quantity: 1, unit: '把', purchasedOn: '2026-11-03', expiresOn: '2026-11-02' }
  })
  assert.equal(invalidDate.status, 400)
  const item = await request('/api/pantry/items', {
    method: 'POST', token: account.token, body: { name: '菠菜', quantity: 1, unit: '把' }
  })
  assert.equal((await request(`/api/pantry/items/${item.data.item.id}/use`, {
    method: 'POST', token: account.token, body: { eventType: 'consumed', quantity: 2 }
  })).status, 400)
  const body = { date: '2099-12-01', mealType: '午餐', recipeId: 1, servings: 2 }
  assert.equal((await request('/api/meal-plans', { method: 'POST', token: account.token, body })).status, 201)
  assert.equal((await request('/api/meal-plans', { method: 'POST', token: account.token, body })).status, 409)
  const expired = await request('/api/pantry/items', {
    method: 'POST', token: account.token,
    body: { name: '旧牛奶', quantity: 1, unit: '盒', producedOn: '1999-12-01', purchasedOn: '1999-12-20', expiresOn: '2000-01-01' }
  })
  assert.equal((await request(`/api/pantry/items/${expired.data.item.id}/use`, {
    method: 'POST', token: account.token, body: { eventType: 'consumed', quantity: 1 }
  })).status, 409)
  assert.equal((await request(`/api/pantry/items/${expired.data.item.id}/use`, {
    method: 'POST', token: account.token, body: { eventType: 'wasted', quantity: 1 }
  })).status, 200)
})

test('采购转入库、成员编辑、批次盘点、低库存提醒和费用统计形成闭环', async t => {
  const { request, user } = await fixture(t)
  const account = await user()
  await request('/api/family', { method: 'POST', token: account.token, body: { name: '闭环家庭' } })
  const member = await request('/api/family/members', {
    method: 'POST', token: account.token,
    body: { name: '妈妈', relation: '母亲', ageGroup: '成年人', healthTags: ['控盐'], allergies: [] }
  })
  const edited = await request(`/api/family/members/${member.data.id}`, {
    method: 'PUT', token: account.token,
    body: { name: '妈妈', relation: '母亲', ageGroup: '成年人', healthTags: ['控盐', '控糖'], allergies: ['花生'] }
  })
  assert.equal(edited.status, 200)

  const shopping = await request('/api/shopping-list/items', {
    method: 'POST', token: account.token,
    body: { name: '低脂牛奶', quantityText: '2盒', category: '蛋奶', estimatedCost: 18.5 }
  })
  const stocked = await request(`/api/shopping-list/items/${shopping.data.item.id}/purchase`, {
    method: 'POST', token: account.token,
    body: { quantity: 2, unit: '盒', purchasedOn: '2026-11-04', expiresOn: '2099-11-30', storageLocation: '冷藏室', minimumQuantity: 3 }
  })
  assert.equal(stocked.status, 201)
  assert.equal(stocked.data.item.storageLocation, '冷藏室')
  assert.equal(stocked.data.shopping.stocked, true)
  assert.equal((await request(`/api/shopping-list/items/${shopping.data.item.id}/purchase`, {
    method: 'POST', token: account.token, body: { quantity: 1, unit: '盒' }
  })).status, 409)

  let dashboard = await request('/api/family/dashboard', { token: account.token })
  assert.deepEqual(dashboard.data.members[0].healthTags, ['控盐', '控糖'])
  assert.deepEqual(dashboard.data.members[0].allergies, ['花生'])
  assert.equal(dashboard.data.summary.lowStock, 1)
  assert.ok(dashboard.data.alerts.some(item => item.type === 'stock'))
  assert.equal(dashboard.data.stats.totalSpend, 18.5)

  const adjusted = await request(`/api/pantry/items/${stocked.data.item.id}`, {
    method: 'PUT', token: account.token, body: { quantity: 4, minimumQuantity: 3 }
  })
  assert.equal(adjusted.status, 200)
  assert.equal(adjusted.data.item.quantity, 4)
  dashboard = await request('/api/family/dashboard', { token: account.token })
  assert.equal(dashboard.data.summary.lowStock, 0)
  assert.equal(dashboard.data.shopping[0].stocked, true)
})

test('菜单执行先预览可靠单位匹配，再原子扣减库存并记录制作与统计', async t => {
  const { request, user, db } = await fixture(t)
  const account = await user()
  await request('/api/family', { method: 'POST', token: account.token, body: { name: '菜单家庭' } })
  const pantry = await request('/api/pantry/items', {
    method: 'POST', token: account.token,
    body: { name: '鸡肉', category: '肉类', quantity: 600, unit: '克', purchasedOn: '2026-11-04', expiresOn: '2099-11-20', cost: 30 }
  })
  const plan = await request('/api/meal-plans', {
    method: 'POST', token: account.token,
    body: { date: '2099-11-06', mealType: '晚餐', recipeId: 1, servings: 2 }
  })
  const preview = await request(`/api/meal-plans/${plan.data.plan.id}/deductions`, { token: account.token })
  assert.equal(preview.status, 200)
  assert.ok(preview.data.deductions.some(item => item.itemId === pantry.data.item.id && item.quantity === 300))
  const invalid = await request(`/api/meal-plans/${plan.data.plan.id}/complete`, {
    method: 'POST', token: account.token,
    body: { actualServings: 2, deductions: [{ itemId: pantry.data.item.id, quantity: 700 }] }
  })
  assert.equal(invalid.status, 409)
  assert.equal(db.prepare('SELECT quantity FROM pantry_items WHERE id=?').get(pantry.data.item.id).quantity, 600)
  assert.equal(db.prepare('SELECT status FROM meal_plans WHERE id=?').get(plan.data.plan.id).status, 'planned')

  const completed = await request(`/api/meal-plans/${plan.data.plan.id}/complete`, {
    method: 'POST', token: account.token,
    body: { actualServings: 2, deductions: preview.data.deductions.map(item => ({ itemId: item.itemId, quantity: item.quantity })) }
  })
  assert.equal(completed.status, 200)
  assert.equal(completed.data.plan.status, 'completed')
  assert.equal(db.prepare('SELECT quantity FROM pantry_items WHERE id=?').get(pantry.data.item.id).quantity, 300)
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pantry_events WHERE meal_plan_id=? AND event_type='consumed'").get(plan.data.plan.id).n, 1)
  assert.equal(db.prepare("SELECT COUNT(*) n FROM interactions WHERE type='cook'").get().n, 1)
  assert.equal((await request(`/api/meal-plans/${plan.data.plan.id}`, { method: 'DELETE', token: account.token })).status, 409)
  assert.equal((await request(`/api/meal-plans/${plan.data.plan.id}/complete`, {
    method: 'POST', token: account.token, body: { actualServings: 2, deductions: [] }
  })).status, 409)
  const dashboard = await request('/api/family/dashboard', { token: account.token })
  assert.equal(dashboard.data.stats.completedMeals, 1)
  assert.equal(dashboard.data.stats.consumedEvents, 1)
})

test('家庭推荐将所有成员过敏原作为硬约束，并返回健康与库存解释', async t => {
  const { request, user } = await fixture(t)
  const account = await user()
  await request('/api/family', { method: 'POST', token: account.token, body: { name: '健康家庭' } })
  await request('/api/family/members', {
    method: 'POST', token: account.token,
    body: { name: '孩子', relation: '子女', ageGroup: '儿童', healthTags: ['控盐'], allergies: ['花生'] }
  })
  await request('/api/pantry/items', {
    method: 'POST', token: account.token,
    body: { name: '鸡蛋', category: '蛋奶', quantity: 6, unit: '个', expiresOn: '2099-11-20' }
  })
  const result = await request('/api/family/recommendations', { token: account.token })
  assert.equal(result.status, 200)
  assert.deepEqual(result.data.constraints.allergies, ['花生'])
  assert.deepEqual(result.data.constraints.healthTags, ['控盐'])
  assert.ok(result.data.items.length > 0)
  assert.ok(result.data.items.every(item => item.id !== 1), '含花生的宫保鸡丁不能进入家庭推荐')
  assert.match(result.data.notice, /不能替代医生/)
})

test('退出家庭或注销管理员账号时自动移交权限，独户退出安全解散', async t => {
  const { request, user, db } = await fixture(t)
  const owner = await user(), member = await user()
  const family = await request('/api/family', { method: 'POST', token: owner.token, body: { name: '可移交家庭' } })
  await request('/api/family/join', { method: 'POST', token: member.token, body: { inviteCode: family.data.household.inviteCode } })
  await request('/api/pantry/items', { method: 'POST', token: owner.token, body: { name: '大米', quantity: 5, unit: '千克' } })
  const left = await request('/api/family/membership', { method: 'DELETE', token: owner.token })
  assert.equal(left.status, 200)
  assert.equal(left.data.ownershipTransferred, true)
  assert.equal((await request('/api/family/dashboard', { token: owner.token })).data.household, null)
  const inherited = await request('/api/family/dashboard', { token: member.token })
  assert.equal(inherited.data.household.role, 'owner')
  assert.equal(inherited.data.pantry[0].name, '大米')
  const disbanded = await request('/api/family/membership', { method: 'DELETE', token: member.token })
  assert.equal(disbanded.data.disbanded, true)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM households').get().n, 0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM pantry_items').get().n, 0)

  const secondOwner = await user(), secondMember = await user()
  const second = await request('/api/family', { method: 'POST', token: secondOwner.token, body: { name: '注销移交家庭' } })
  await request('/api/family/join', { method: 'POST', token: secondMember.token, body: { inviteCode: second.data.household.inviteCode } })
  assert.equal((await request('/api/me', { method: 'DELETE', token: secondOwner.token })).status, 200)
  const afterDeletion = await request('/api/family/dashboard', { token: secondMember.token })
  assert.equal(afterDeletion.data.household.role, 'owner')
  assert.equal(afterDeletion.data.summary.collaboratorCount, 1)
})

test('旧版家庭生命周期表原地升级到v7并保留原数据', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'family-v6-'))
  const filename = path.join(directory, 'legacy.db')
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const legacy = new DatabaseSync(filename)
  legacy.exec(`
    CREATE TABLE pantry_items (id INTEGER PRIMARY KEY,household_id INTEGER NOT NULL,name TEXT NOT NULL,category TEXT NOT NULL,quantity REAL NOT NULL,unit TEXT NOT NULL,purchased_on TEXT,expires_on TEXT,cost REAL,status TEXT NOT NULL DEFAULT 'active',created_by INTEGER,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE TABLE pantry_events (id INTEGER PRIMARY KEY,household_id INTEGER NOT NULL,pantry_item_id INTEGER,user_id INTEGER,event_type TEXT NOT NULL,quantity REAL NOT NULL,created_at TEXT NOT NULL);
    CREATE TABLE meal_plans (id INTEGER PRIMARY KEY,household_id INTEGER NOT NULL,plan_date TEXT NOT NULL,meal_type TEXT NOT NULL,recipe_id INTEGER NOT NULL,servings INTEGER NOT NULL,created_by INTEGER,created_at TEXT NOT NULL);
    CREATE TABLE shopping_items (id INTEGER PRIMARY KEY,household_id INTEGER NOT NULL,name TEXT NOT NULL,quantity_text TEXT NOT NULL DEFAULT '',category TEXT NOT NULL DEFAULT '其他',estimated_cost REAL,purchased INTEGER NOT NULL DEFAULT 0,source TEXT NOT NULL DEFAULT 'manual',created_by INTEGER,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    INSERT INTO pantry_items(household_id,name,category,quantity,unit,status,created_at,updated_at) VALUES(1,'旧库存','其他',2,'份','active','2026-01-01','2026-01-01');
    PRAGMA user_version=6;
  `)
  legacy.close()
  const migrated = openDatabase(filename)
  try {
    assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 7)
    const pantryColumns = new Set(migrated.prepare('PRAGMA table_info(pantry_items)').all().map(column => column.name))
    for (const name of ['produced_on', 'storage_location', 'minimum_quantity', 'source_shopping_item_id']) assert.ok(pantryColumns.has(name))
    assert.equal(migrated.prepare('SELECT name,quantity,storage_location,minimum_quantity FROM pantry_items WHERE id=1').get().name, '旧库存')
    const planColumns = new Set(migrated.prepare('PRAGMA table_info(meal_plans)').all().map(column => column.name))
    for (const name of ['status', 'actual_servings', 'completed_at', 'nutrition_snapshot']) assert.ok(planColumns.has(name))
    assert.deepEqual(migrated.prepare('PRAGMA foreign_key_check').all(), [])
  } finally { migrated.close() }
})
