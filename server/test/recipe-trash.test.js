import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { openDatabase, allRecipes, getRecipe, saveRecipe, now } from '../src/database.js'
import { createApp } from '../src/app.js'
import { seedRecipes } from '../src/seed-recipes.js'

const adminToken = 'recipe-trash-admin-token-'.repeat(3)

function temporaryFile(t) {
  const tempRoot = fs.realpathSync(os.tmpdir())
  const directory = fs.mkdtempSync(path.join(tempRoot, 'recipe-trash-test-'))
  t.after(() => {
    const relative = path.relative(tempRoot, fs.realpathSync(directory))
    assert.ok(relative.startsWith('recipe-trash-test-') && !relative.includes(path.sep) && !path.isAbsolute(relative))
    fs.rmSync(directory, { recursive: true, force: true })
  })
  return path.join(directory, 'isolated.db')
}

async function fixture(t) {
  const db = openDatabase()
  const server = createApp(db, { authMode: 'guest', adminToken })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const base = `http://127.0.0.1:${server.address().port}`
  async function request(route, { method = 'GET', body, token = adminToken } = {}) {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: response.status, data: await response.json() }
  }
  const user = async () => (await request('/api/auth/guest', { method: 'POST', body: { credential: randomBytes(32).toString('hex') }, token: '' })).data
  return { db, server, base, request, user }
}

test('旧数据库无损增加deleted_at，重启不重置原配方/ID/上下架，回收站不触发重种', t => {
  const filename = temporaryFile(t)
  const content = JSON.stringify({ ...seedRecipes[0], id: 73, name: '原有自编菜', source: '原始来源', metadataFlags: { contentModified: true } })
  const legacy = new DatabaseSync(filename)
  legacy.exec('CREATE TABLE recipes (id INTEGER PRIMARY KEY,name TEXT NOT NULL UNIQUE,content TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL); PRAGMA user_version=3')
  legacy.prepare('INSERT INTO recipes VALUES(73,?,?,0,?)').run('原有自编菜', content, '2020-03-04T05:06:07.000Z')
  legacy.close()
  let db = openDatabase(filename)
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 7)
    assert.ok(db.prepare('PRAGMA table_info(recipes)').all().some(column => column.name === 'deleted_at'))
    const row = db.prepare('SELECT * FROM recipes WHERE id=73').get()
    assert.equal(row.content, content); assert.equal(row.enabled, 0)
    assert.equal(row.updated_at, '2020-03-04T05:06:07.000Z'); assert.equal(row.deleted_at, null)
    assert.equal(allRecipes(db, true).length, 1)
    db.prepare('UPDATE recipes SET deleted_at=? WHERE id=73').run(now())
    db.close(); db = openDatabase(filename, true)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes').get().n, 1)
    assert.equal(allRecipes(db, true).length, 0)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions').get().n, 0)
    assert.equal(getRecipe(db, 73), null)
    assert.equal(getRecipe(db, 73, { includeDeleted: true }).source, '原始来源')
    const id = saveRecipe(db, { ...seedRecipes[0], name: '之后新增菜谱' })
    assert.equal(id, 74)
  } finally { db.close() }
})

test('批量移入回收站保留内容和用户历史，前台目录/推荐/健康统计移除，详情反馈404', async t => {
  const { db, request, user } = await fixture(t)
  const session = await user(), token = session.token
  await request('/api/behaviors', { method: 'POST', token, body: { recipeId: 1, type: 'cook', eventId: 'cooked-before-trash' } })
  await request('/api/behaviors', { method: 'POST', token, body: { recipeId: 1, type: 'favorite', value: 1, eventId: 'favorite-before-trash' } })
  db.prepare('INSERT INTO recommendation_logs(user_id,recipe_id,algorithm,score,reason,created_at) VALUES(?,?,?,?,?,?)').run(session.user.id, 1, 'random', 1, '此前推荐', now())
  const original = db.prepare('SELECT id,content FROM recipes WHERE id IN (1,2) ORDER BY id').all()
  const deleted = await request('/api/admin/recipes/trash', { method: 'POST', body: { ids: [1, 2] } })
  assert.equal(deleted.status, 200); assert.equal(deleted.data.affected, 2); assert.equal(deleted.data.deleted, 2)
  const rows = db.prepare('SELECT * FROM recipes WHERE id IN (1,2) ORDER BY id').all()
  for (let i = 0; i < rows.length; i++) {
    assert.equal(rows[i].id, original[i].id); assert.equal(rows[i].content, original[i].content)
    assert.equal(rows[i].enabled, 0); assert.ok(rows[i].deleted_at)
  }
  const stats = await request('/api/admin/stats')
  assert.equal(stats.data.recipes, 30); assert.equal(stats.data.deletedRecipes, 2)
  assert.equal((await request('/api/health', { token: '' })).data.recipeCount, 30)
  const active = await request('/api/admin/recipes')
  assert.equal(active.data.items.length, 30)
  assert.ok(active.data.items.every(item => item.id > 2 && item.deletedAt === undefined))
  const trash = await request('/api/admin/recipes/trash')
  assert.deepEqual(trash.data.items.map(item => item.id), [1, 2])
  assert.ok(trash.data.items.every(item => item.deletedAt && item.enabled === false))
  const catalog = await request('/api/recipe-catalog', { token })
  assert.equal(catalog.data.count, 30)
  assert.ok(catalog.data.items.every(item => item.id > 2))
  const recommended = await request('/api/recommendations', { method: 'POST', token, body: { limit: 20 } })
  assert.ok(recommended.data.items.every(item => item.id > 2))
  assert.equal((await request('/api/recipes/1', { token })).status, 404)
  assert.equal((await request('/api/behaviors', { method: 'POST', token, body: { recipeId: 1, type: 'view', eventId: 'after-trash' } })).status, 404)
  const library = await request('/api/me/library', { token })
  assert.equal(library.data.behaviorCount, 2); assert.equal(library.data.favorites.length, 0)
  assert.equal(library.data.history[0].recipe.id, 1)
  assert.equal(library.data.history[0].recipe.name, JSON.parse(original[0].content).name)
  assert.ok(library.data.history[0].recipe.deletedAt)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions').get().n, 2)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recommendation_logs WHERE recipe_id=1').get().n, 1)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
})

test('恢复保持下架且保留原内容；编辑/上架回收站项不能暗中复活；单项DELETE也是回收站', async t => {
  const { db, request, user } = await fixture(t)
  const token = (await user()).token
  const original = db.prepare('SELECT content FROM recipes WHERE id=1').get().content
  assert.equal((await request('/api/admin/recipes/1', { method: 'DELETE' })).status, 200)
  assert.equal((await request('/api/admin/recipes/1', { method: 'PUT', body: { description: '被删除后修改' } })).status, 404)
  assert.equal((await request('/api/admin/recipes/1/status', { method: 'PUT', body: { enabled: true } })).status, 404)
  const restored = await request('/api/admin/recipes/restore', { method: 'POST', body: { ids: [1] } })
  assert.equal(restored.status, 200); assert.equal(restored.data.restored, 1)
  const row = db.prepare('SELECT * FROM recipes WHERE id=1').get()
  assert.equal(row.content, original); assert.equal(row.deleted_at, null); assert.equal(row.enabled, 0)
  assert.equal((await request('/api/admin/recipes/trash')).data.items.length, 0)
  assert.equal((await request('/api/recipes/1', { token })).status, 404)
  assert.equal((await request('/api/admin/recipes/1/status', { method: 'PUT', body: { enabled: true } })).status, 200)
  assert.equal((await request('/api/recipes/1', { token })).status, 200)
  assert.equal((await request('/api/admin/recipes/restore', { method: 'POST', body: { ids: [1] } })).status, 409)
})

test('批量无效ID、重复和状态冲突均4xx，任一失败整批不变；最多500项', async t => {
  const { db, request } = await fixture(t)
  const invalid = [{}, { ids: [] }, { ids: '1' }, { ids: ['1'] }, { ids: [true] }, { ids: [null] }, { ids: [0] }, { ids: [-1] }, { ids: [1.2] }, { ids: [1, 1] }, { ids: Array.from({ length: 501 }, (_, index) => index + 1) }]
  for (const body of invalid) assert.equal((await request('/api/admin/recipes/trash', { method: 'POST', body })).status, 400, JSON.stringify(body))
  assert.equal((await request('/api/admin/recipes/trash', { method: 'POST', body: { ids: [1, 999999] } })).status, 404)
  assert.equal(getRecipe(db, 1).enabled, true)
  await request('/api/admin/recipes/trash', { method: 'POST', body: { ids: [2] } })
  assert.equal((await request('/api/admin/recipes/trash', { method: 'POST', body: { ids: [1, 2] } })).status, 409)
  assert.equal(getRecipe(db, 1).enabled, true)
  assert.equal((await request('/api/admin/recipes/restore', { method: 'POST', body: { ids: [2, 1] } })).status, 409)
  assert.equal(getRecipe(db, 2), null)
  const repeated = await request('/api/admin/recipes/trash', { method: 'POST', body: { ids: [2] } })
  assert.equal(repeated.status, 409)
  assert.match(repeated.data.message, /已在回收站/)
  const insert = db.prepare('INSERT INTO recipes(name,content,enabled,updated_at) VALUES(?,?,1,?)')
  const ids = []
  for (let index = 0; index < 500; index++) ids.push(Number(insert.run(`批量测试${index}`, JSON.stringify({ ...seedRecipes[0], name: `批量测试${index}` }), now()).lastInsertRowid))
  const batch = await request('/api/admin/recipes/trash', { method: 'POST', body: { ids } })
  assert.equal(batch.status, 200); assert.equal(batch.data.deleted, 500)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes WHERE deleted_at IS NOT NULL').get().n, 501)
})

test('普通用户和缺失管理员口令不能读取回收站或执行删除恢复', async t => {
  const { db, request, user } = await fixture(t)
  const token = (await user()).token
  for (const auth of ['', token, 'wrong-admin-token']) {
    for (const [route, method, body] of [['/api/admin/recipes/trash', 'GET'], ['/api/admin/recipes/trash', 'POST', { ids: [1] }], ['/api/admin/recipes/restore', 'POST', { ids: [1] }], ['/api/admin/recipes/1', 'DELETE']]) {
      assert.equal((await request(route, { method, body, token: auth })).status, 401)
    }
  }
  assert.equal(allRecipes(db).length, 32)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes WHERE deleted_at IS NOT NULL').get().n, 0)
})

test('所有菜谱回收后重启仍保留行和下架状态，不重新导入32道示例', t => {
  const filename = temporaryFile(t)
  let db = openDatabase(filename)
  try {
    db.prepare('UPDATE recipes SET enabled=0,deleted_at=?').run(now())
    db.close(); db = openDatabase(filename)
    assert.equal(allRecipes(db, true).length, 0)
    assert.equal(allRecipes(db, true, { onlyDeleted: true }).length, 32)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes').get().n, 32)
  } finally { db.close() }
})

test('管理员慢PUT正文期间发生删除，迟到编辑或上架均404且不改回收站内容', async t => {
  const { db, request, server, base } = await fixture(t)
  for (const [id, suffix, body] of [[1, '', { description: '迟到编辑不得覆盖' }], [2, '/status', { enabled: true }]]) {
    const original = db.prepare('SELECT content FROM recipes WHERE id=?').get(id).content
    const payload = JSON.stringify(body)
    const arriving = once(server, 'request')
    let outgoing
    const pending = new Promise((resolve, reject) => {
      outgoing = httpRequest(`${base}/api/admin/recipes/${id}${suffix}`, { method: 'PUT', headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, response => {
        const chunks = []
        response.on('data', chunk => chunks.push(chunk))
        response.on('end', () => resolve({ status: response.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }))
      })
      outgoing.on('error', reject)
      outgoing.write(payload.slice(0, 1))
    })
    await arriving
    const deleted = await request('/api/admin/recipes/trash', { method: 'POST', body: { ids: [id] } })
    assert.equal(deleted.status, 200)
    outgoing.end(payload.slice(1))
    assert.equal((await pending).status, 404)
    const row = db.prepare('SELECT * FROM recipes WHERE id=?').get(id)
    assert.equal(row.content, original); assert.equal(row.enabled, 0); assert.ok(row.deleted_at)
  }
})
