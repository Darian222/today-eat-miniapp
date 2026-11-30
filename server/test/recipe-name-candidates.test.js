import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openDatabase, allRecipes, getRecipe, saveRecipe, defaultPreference } from '../src/database.js'
import { createApp } from '../src/app.js'
import { seedRecipes } from '../src/seed-recipes.js'
import { normalizeRecipeName, recipeNameSource, listRecipeNames, planRecipeNameImport, importRecipeNames, ignoreRecipeName, completeRecipeName } from '../src/recipe-name-candidates.js'

const candidate = (id, name = `待完善测试菜${id}`) => ({ name, sourceUrl: `https://home.meishichina.com/recipe-${id}.html` })
const complete = name => ({ ...seedRecipes[0], name })
const snapshot = db => db.prepare('SELECT * FROM recipes ORDER BY id').all().map(row => ({ ...row }))

test('v4 migrates drafts independently while preserving recipes, trash and behavior records', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-names-v5-'))
  const filename = path.join(directory, 'test.db')
  t.after(() => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()))
    assert.ok(path.basename(directory).startsWith('recipe-names-v5-'))
    fs.rmSync(directory, { recursive: true, force: true })
  })
  const previous = openDatabase(filename)
  previous.exec('DROP TABLE recipe_name_candidates; PRAGMA user_version=4;')
  previous.prepare('UPDATE recipes SET enabled=0,deleted_at=? WHERE id=?').run('2026-10-15T10:00:00.000Z', seedRecipes[0].id)
  previous.prepare('INSERT INTO users(id,credential_hash,preference,created_at) VALUES(?,?,?,?)').run(1001, 'old-account', JSON.stringify(defaultPreference()), 'old-created')
  previous.prepare('INSERT INTO interactions(user_id,recipe_id,type,value,event_id,created_at) VALUES(?,?,?,?,?,?)').run(1001, seedRecipes[0].id, 'favorite', 1, 'old-event', 'old-created')
  const recipesBefore = snapshot(previous)
  const behaviorBefore = previous.prepare('SELECT * FROM interactions').all().map(row => ({ ...row }))
  previous.close()
  const migrated = openDatabase(filename)
  assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 7)
  assert.deepEqual(snapshot(migrated), recipesBefore)
  assert.deepEqual(migrated.prepare('SELECT * FROM interactions').all().map(row => ({ ...row })), behaviorBefore)
  assert.deepEqual(listRecipeNames(migrated), { items: [], count: 0 })
  assert.equal(migrated.prepare('PRAGMA foreign_key_check').all().length, 0)
  migrated.close()
  const reopened = openDatabase(filename)
  assert.deepEqual(snapshot(reopened), recipesBefore)
  reopened.close()
})

test('read-only planning supports unmigrated v4 without creating or altering any table', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec("CREATE TABLE recipes(id INTEGER PRIMARY KEY,name TEXT NOT NULL); INSERT INTO recipes(name) VALUES('已有菜'); PRAGMA user_version=4;")
  assert.deepEqual(planRecipeNameImport(db, [candidate(1, '已有菜'), candidate(2)]), { additions: [{ ...candidate(2), sourceIdentity: 'Meishichina:name:2' }], skipped: 1 })
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4)
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='recipe_name_candidates'").get().n, 0)
})

test('name and source validation rejects HTML, control characters and misleading hosts', () => {
  assert.equal(normalizeRecipeName('  Cre\u0300me菜  '), 'Crème菜')
  for (const name of ['', ' '.repeat(3), '菜'.repeat(61), '菜\n名', '<b>菜</b>', '菜\u0000名', '菜\u202e名', '菜\u2028名', 123]) assert.throws(() => normalizeRecipeName(name), error => error.status === 400)
  for (const source of ['http://home.meishichina.com/recipe-1.html', 'https://meishichina.com/recipe-1.html', 'https://home.meishichina.com.evil.example/recipe-1.html', 'https://evil.example/recipe-1.html', 'https://home.meishichina.com:443/recipe-1.html', 'https://user@home.meishichina.com/recipe-1.html', 'https://home.meishichina.com/recipe-1.html?q=x', 'https://home.meishichina.com/recipe-1.html#x', 'https://home.meishichina.com/recipe-x.html']) assert.throws(() => recipeNameSource(source), error => error.status === 400)
  assert.deepEqual(recipeNameSource('https://home.meishichina.com/recipe-001.html'), { sourceUrl: 'https://home.meishichina.com/recipe-1.html', sourceIdentity: 'Meishichina:name:1' })
})

test('imports only drafts, deduplicates names/URLs/identities and never revives ignored names', t => {
  const db = openDatabase()
  t.after(() => db.close())
  const before = snapshot(db)
  db.prepare('UPDATE recipes SET enabled=0 WHERE id=?').run(seedRecipes[0].id)
  db.prepare('UPDATE recipes SET enabled=0,deleted_at=? WHERE id=?').run('trashed', seedRecipes[1].id)
  const oldRows = snapshot(db)
  const result = importRecipeNames(db, [candidate(1, 'Cre\u0300me菜'), candidate(2, 'Crème菜'), candidate(1, '另一个同链接名字'), candidate(3, seedRecipes[0].name), candidate(4, seedRecipes[1].name), candidate(5)])
  assert.equal(result.imported, 2)
  assert.equal(result.skipped, 4)
  assert.equal(result.ids.length, 2)
  assert.deepEqual(snapshot(db), oldRows)
  assert.equal(listRecipeNames(db).count, 2)
  assert.equal(listRecipeNames(db).items[0].sourceName, '美食天下')
  ignoreRecipeName(db, result.ids[0])
  assert.equal(listRecipeNames(db).count, 1)
  assert.deepEqual(importRecipeNames(db, [candidate(1, 'Crème菜')]), { imported: 0, skipped: 1, ids: [] })
  assert.equal(db.prepare('SELECT status FROM recipe_name_candidates WHERE id=?').get(result.ids[0]).status, 'ignored')
  saveRecipe(db, complete(candidate(5).name))
  assert.equal(listRecipeNames(db).count, 0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes').get().n, before.length + 1)
})

test('validates complete batches and rolls back even an insertion-time failure', t => {
  const db = openDatabase()
  t.after(() => db.close())
  assert.throws(() => importRecipeNames(db, [candidate(1), { name: '<b>bad</b>', sourceUrl: candidate(2).sourceUrl }]))
  assert.throws(() => importRecipeNames(db, [{ ...candidate(1), ingredients: ['原站食材'] }]), error => error.status === 400)
  assert.throws(() => importRecipeNames(db, [{ ...candidate(1), steps: ['原站做法'] }]), error => error.status === 400)
  assert.equal(listRecipeNames(db).count, 0)
  db.exec("CREATE TRIGGER fail_candidate BEFORE INSERT ON recipe_name_candidates WHEN NEW.name='后失败' BEGIN SELECT RAISE(ABORT,'test failure'); END")
  assert.throws(() => importRecipeNames(db, [candidate(1), candidate(2, '后失败')]))
  assert.equal(listRecipeNames(db).count, 0)
  assert.throws(() => importRecipeNames(db, []), error => error.status === 400)
  assert.throws(() => importRecipeNames(db, Array.from({ length: 501 }, (_, i) => candidate(i + 10))), error => error.status === 400)
  assert.equal(importRecipeNames(db, Array.from({ length: 500 }, (_, i) => candidate(i + 10))).imported, 500)
})

test('promotion requires a full matching recipe and fixes name-only provenance', t => {
  const db = openDatabase()
  t.after(() => db.close())
  const name = '管理员独立完善菜'
  const id = importRecipeNames(db, [candidate(100, name)]).ids[0]
  const oldRows = snapshot(db)
  for (const input of [{ name }, { ...complete(name), steps: ['只有一步'] }, complete('想修改菜名'), { ...complete(name), sourceText: '复制原站食谱全文' }]) assert.throws(() => completeRecipeName(db, id, input), error => error.status === 400)
  assert.deepEqual(snapshot(db), oldRows)
  assert.equal(listRecipeNames(db).count, 1)
  const result = completeRecipeName(db, id, { ...complete(name), source: '假冒原站授权', sourceUrl: 'https://evil.example', sourceLicense: 'CC BY-SA 4.0', sourceLicenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/', sourceHistoryUrl: 'https://evil.example/history', sourceIdentity: 'Fake:1', sourceRevision: 'fake' })
  const value = getRecipe(db, result.id)
  assert.equal(value.name, name)
  assert.equal(value.sourceUrl, candidate(100).sourceUrl)
  assert.equal(value.sourceIdentity, 'Meishichina:name:100')
  assert.equal(value.sourceLicense, '菜名已获授权展示；做法由管理员录入')
  assert.match(value.sourceChanges, /未导入原站食材、步骤、图片或全文/)
  for (const key of ['sourceText', 'sourceLicenseUrl', 'sourceHistoryUrl', 'sourceRevision']) assert.equal(value[key], undefined)
  assert.equal(value.metadataFlags.nameOnlySource, true)
  const row = db.prepare('SELECT * FROM recipe_name_candidates WHERE id=?').get(id)
  assert.equal(row.status, 'completed')
  assert.equal(row.recipe_id, result.id)
  assert.equal(listRecipeNames(db).count, 0)
  assert.deepEqual(snapshot(db).filter(row => row.id !== result.id), oldRows)
  assert.throws(() => completeRecipeName(db, id, complete(name)), error => error.status === 409)
  assert.throws(() => ignoreRecipeName(db, id), error => error.status === 409)
})

test('promotion checks current status and same-name trash and rolls back both writes together', t => {
  const db = openDatabase()
  t.after(() => db.close())
  const ignored = importRecipeNames(db, [candidate(1)]).ids[0]
  ignoreRecipeName(db, ignored)
  assert.throws(() => completeRecipeName(db, ignored, complete(candidate(1).name)), error => error.status === 409)
  const collision = importRecipeNames(db, [candidate(2)]).ids[0]
  const otherRecipeId = saveRecipe(db, complete(candidate(2).name))
  db.prepare('UPDATE recipes SET enabled=0,deleted_at=? WHERE id=?').run('trash', otherRecipeId)
  assert.throws(() => completeRecipeName(db, collision, complete(candidate(2).name)), error => error.status === 409)
  const pending = importRecipeNames(db, [candidate(3)]).ids[0]
  const before = snapshot(db)
  db.exec("CREATE TRIGGER fail_complete BEFORE UPDATE OF status ON recipe_name_candidates WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT,'test failure'); END")
  assert.throws(() => completeRecipeName(db, pending, complete(candidate(3).name)))
  assert.deepEqual(snapshot(db), before)
  assert.equal(db.prepare('SELECT status FROM recipe_name_candidates WHERE id=?').get(pending).status, 'pending')
})

test('admin draft API is authenticated and never exposes names through user catalogs or counts', async t => {
  const db = openDatabase(), admin = 'recipe-name-api-admin-'.repeat(3)
  const server = createApp(db, { authMode: 'guest', adminToken: admin })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const base = `http://127.0.0.1:${server.address().port}`
  const request = async (route, method = 'GET', token, body) => {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
    return { status: response.status, data: await response.json() }
  }
  const user = (await request('/api/auth/guest', 'POST', undefined, { credential: randomBytes(32).toString('hex') })).data.token
  for (const [route, method, body] of [['/api/admin/recipe-names', 'GET'], ['/api/admin/recipe-names/import', 'POST', { items: [candidate(1)] }], ['/api/admin/recipe-names/1', 'DELETE'], ['/api/admin/recipe-names/1/recipe', 'POST', complete('测试')]]) {
    assert.equal((await request(route, method, undefined, body)).status, 401)
    assert.equal((await request(route, method, user, body)).status, 401)
  }
  const oldCount = allRecipes(db, true).length
  const imported = await request('/api/admin/recipe-names/import', 'POST', admin, { items: [candidate(1), candidate(2)] })
  assert.equal(imported.status, 201)
  assert.equal(imported.data.imported, 2)
  const ids = imported.data.ids
  assert.equal((await request('/api/admin/recipe-names', 'GET', admin)).data.count, 2)
  const stats = (await request('/api/admin/stats', 'GET', admin)).data
  assert.equal(stats.pendingRecipeNames, 2)
  assert.equal(stats.recipes, oldCount)
  assert.equal((await request('/api/health')).data.recipeCount, oldCount)
  const catalog = (await request('/api/recipe-catalog', 'GET', user)).data
  assert.equal(catalog.count, oldCount)
  assert.ok(catalog.items.every(item => !item.name.startsWith('待完善测试菜')))
  assert.equal((await request('/api/recipes?keyword=待完善测试菜', 'GET', user)).data.total, 0)
  const recommendations = (await request('/api/recommendations', 'POST', user, { limit: 20 })).data
  assert.doesNotMatch(JSON.stringify(recommendations), /待完善测试菜/)
  assert.equal((await request(`/api/admin/recipe-names/${ids[0]}`, 'DELETE', admin)).status, 200)
  assert.equal((await request(`/api/admin/recipe-names/${ids[0]}/recipe`, 'POST', admin, complete(candidate(1).name))).status, 409)
  assert.equal((await request(`/api/admin/recipe-names/${ids[1]}/recipe`, 'POST', admin, { name: candidate(2).name })).status, 400)
  const promoted = await request(`/api/admin/recipe-names/${ids[1]}/recipe`, 'POST', admin, complete(candidate(2).name))
  assert.equal(promoted.status, 201)
  assert.equal((await request('/api/admin/stats', 'GET', admin)).data.pendingRecipeNames, 0)
  assert.equal((await request('/api/admin/stats', 'GET', admin)).data.recipes, oldCount + 1)
  assert.equal((await request(`/api/recipes/${promoted.data.id}`, 'GET', user)).data.recipe.name, candidate(2).name)
  assert.equal((await request('/api/admin/recipe-names/9999999', 'DELETE', admin)).status, 404)
})
