import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { openDatabase } from '../src/database.js'
import { createApp } from '../src/app.js'
import { cuisines, recipe } from '../src/validation.js'
import { seedRecipes } from '../src/seed-recipes.js'

test('统一菜系枚举支持地方菜及待确认，未知名称仍拒绝', () => {
  assert.equal(new Set(cuisines).size, cuisines.length)
  for (const cuisine of ['桂菜', '陕菜', '晋菜', '新疆菜', '沪菜', '台湾风味', '待确认']) {
    assert.equal(recipe({ ...seedRecipes[0], cuisine }).cuisine, cuisine)
  }
  assert.throws(() => recipe({ ...seedRecipes[0], cuisine: '任意伪造菜系' }))
})

test('管理员与用户读取同一菜系枚举，手动改菜系保留原文并防止后续自动覆盖', async t => {
  const db = openDatabase(), admin = 'cuisine-api-admin-test-'.repeat(3)
  const server = createApp(db, { authMode: 'guest', adminToken: admin })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const base = `http://127.0.0.1:${server.address().port}`
  const request = async (url, method = 'GET', token, body) => {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: response.status, data: await response.json() }
  }
  assert.equal((await request('/api/admin/meta')).status, 401)
  const user = (await request('/api/auth/guest', 'POST', null, { credential: randomBytes(32).toString('hex') })).data
  assert.equal((await request('/api/admin/meta', 'GET', user.token)).status, 401)
  assert.deepEqual((await request('/api/admin/meta', 'GET', admin)).data.cuisines, cuisines)
  assert.deepEqual((await request('/api/meta', 'GET', user.token)).data.cuisines, cuisines)
  const original = { ...seedRecipes[0], name: '可核对菜系测试', cuisine: '家常菜', sourceText: '# 来源原文\n明确菜系说明', cuisineEvidence: '历史导入占位', metadataFlags: { cuisineInferred: true } }
  const created = await request('/api/admin/recipes', 'POST', admin, original)
  assert.equal(created.status, 201)
  const id = created.data.id
  const changed = await request(`/api/admin/recipes/${id}`, 'PUT', admin, { cuisine: '桂菜' })
  assert.equal(changed.status, 200)
  const detail = (await request(`/api/recipes/${id}`, 'GET', user.token)).data.recipe
  assert.equal(detail.cuisine, '桂菜')
  assert.equal(detail.cuisineEvidence, '管理员手动指定菜系')
  assert.equal(detail.metadataFlags.cuisineReviewStatus, 'manual')
  assert.equal(detail.metadataFlags.cuisineInferred, false)
  assert.equal(detail.sourceText, original.sourceText)
  assert.equal((await request('/api/me/preferences', 'PUT', user.token, { cuisines: ['桂菜', '陕菜'] })).status, 200)
})
