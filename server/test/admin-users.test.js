import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { openDatabase, seedDemo, defaultPreference, allRecipes } from '../src/database.js'
import { login } from '../src/auth.js'
import { createApp } from '../src/app.js'

async function fixture(t) {
  const db = openDatabase()
  const adminToken = randomBytes(32).toString('hex')
  const server = createApp(db, { authMode: 'wechat', wechatAppId: 'wx1234567890abcdef', wechatAppSecret: 'test-secret-only', adminToken }, {
    wechatFetch: async url => ({ ok: true, json: async () => ({ openid: `private-openid-${url.searchParams.get('js_code').split('-')[0]}`, session_key: 'private-session-key' }) })
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  async function request(route, { token, method = 'GET', body } = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    })
    return { status: response.status, data: await response.json() }
  }
  async function user(code) { return (await request('/api/auth/wechat', { method: 'POST', body: { code, role: 'admin', isAdmin: true } })).data }
  return { db, adminToken, request, user }
}

test('微信用户不能进入后台：所有管理读写接口都要求独立口令，伪造角色无效', async t => {
  const { request, user, db, adminToken } = await fixture(t)
  const a = await user('alice-1')
  assert.equal(a.role, 'user')
  assert.equal((await request('/api/me', { token: a.token })).data.role, 'user')
  const cases = [
    ['/api/admin/stats'], ['/api/admin/users?role=admin&isAdmin=true'], [`/api/admin/users/${a.user.id}`], ['/api/admin/recipes'],
    ['/api/admin/recipes', 'POST', allRecipes(db)[0]], ['/api/admin/recipes/1', 'PUT', allRecipes(db)[0]],
    ['/api/admin/recipes/1/status', 'PUT', { enabled: false }], ['/api/admin/import', 'POST', { items: [] }]
  ]
  for (const [route, method = 'GET', body] of cases) {
    for (const token of [undefined, a.token, 'invalid-admin']) {
      const response = await request(route, { method, body, token })
      assert.equal(response.status, 401, `${method} ${route}`)
      assert.deepEqual(Object.keys(response.data), ['message'])
    }
  }
  assert.equal(allRecipes(db).length, 32)
  assert.equal((await request('/api/admin/users', { token: adminToken })).status, 200)
  // Administrative credentials are not user sessions either.
  assert.equal((await request('/api/me', { token: adminToken })).status, 401)
})

test('管理员用户列表区分微信、旧访客与模拟用户，搜索分页并且不泄露身份密钥', async t => {
  const { request, user, db, adminToken } = await fixture(t)
  const a = await user('alice-1'), b = await user('bob-1')
  const guest = login(db, 'a'.repeat(64))
  seedDemo(db)
  await request('/api/me/profile', { method: 'PUT', token: a.token, body: { nickname: '爱吃家常菜' } })
  const list = (await request('/api/admin/users', { token: adminToken })).data
  assert.equal(list.total, 3)
  assert.equal(list.items.some(item => item.isDemo), false)
  assert.equal(list.items.find(item => item.id === a.user.id).loginType, 'wechat')
  assert.equal(list.items.find(item => item.id === guest.user.id).loginType, 'guest')
  assert.ok(list.items.find(item => item.id === a.user.id).lastLoginAt)
  const serialized = JSON.stringify(list)
  for (const secret of ['private-openid', 'private-session-key', 'credential_hash', 'token_hash', 'app_id', 'open_id', a.token]) assert.ok(!serialized.includes(secret))
  const search = (await request('/api/admin/users?keyword=' + encodeURIComponent('家常菜'), { token: adminToken })).data
  assert.equal(search.total, 1); assert.equal(search.items[0].id, a.user.id)
  assert.equal((await request('/api/admin/users?type=wechat', { token: adminToken })).data.total, 2)
  assert.equal((await request('/api/admin/users?type=guest', { token: adminToken })).data.total, 1)
  assert.equal((await request('/api/admin/users?type=demo', { token: adminToken })).data.total, 24)
  assert.equal((await request('/api/admin/users?type=all', { token: adminToken })).data.total, 27)
  const first = (await request('/api/admin/users?type=wechat&pageSize=1', { token: adminToken })).data
  const second = (await request('/api/admin/users?type=wechat&pageSize=1&page=2', { token: adminToken })).data
  assert.notEqual(first.items[0].id, second.items[0].id)
  assert.deepEqual(new Set([first.items[0].id, second.items[0].id]), new Set([a.user.id, b.user.id]))
  for (const query of ['type=admin','page=0','pageSize=101','keyword=' + 'x'.repeat(61), 'page=NaN']) assert.equal((await request('/api/admin/users?' + query, { token: adminToken })).status, 400)
  assert.equal((await request('/api/admin/users?keyword=' + encodeURIComponent("' OR 1=1 --"), { token: adminToken })).data.total, 0)
})

test('用户详情只读，按账号分页反馈；撤销如实展示，删除后不可继续查询', async t => {
  const { request, user, db, adminToken } = await fixture(t)
  const a = await user('alice-1'), b = await user('bob-1')
  await request('/api/me/preferences', { method: 'PUT', token: a.token, body: { cuisines: ['粤菜'], allergies: ['花生'], people: 2 } })
  for (const [i, type, value] of [[1, 'favorite', 1], [2, 'favorite', 0], [3, 'rate', 5]]) {
    await request('/api/behaviors', { method: 'POST', token: a.token, body: { recipeId: 1, type, value, eventId: `event-${i}` } })
  }
  await request('/api/behaviors', { method: 'POST', token: b.token, body: { recipeId: 2, type: 'cook', value: 1, eventId: 'bob-event' } })
  await request('/api/ai/recommend', { method: 'POST', token: a.token, body: { message: 'private-question-not-for-admin' } })
  const response = await request(`/api/admin/users/${a.user.id}?pageSize=2`, { token: adminToken })
  assert.equal(response.status, 200)
  const detail = response.data
  assert.deepEqual(detail.preference.cuisines, ['粤菜'])
  assert.deepEqual(detail.preference.allergies, ['花生'])
  assert.equal(detail.behaviors.total, 3); assert.equal(detail.behaviors.items.length, 2)
  assert.equal(detail.behaviors.items[0].type, 'rate')
  assert.equal(detail.behaviors.items[1].type, 'favorite'); assert.equal(detail.behaviors.items[1].value, 0)
  assert.ok(detail.behaviors.items.every(item => item.recipeId === 1))
  assert.ok(!JSON.stringify(detail).includes('private-question'))
  assert.ok(!JSON.stringify(detail).includes('event-'))
  assert.ok(detail.recommendationCount > 0)
  const last = (await request(`/api/admin/users/${a.user.id}?pageSize=2&page=2`, { token: adminToken })).data
  assert.equal(last.behaviors.items.length, 1)
  assert.equal((await request(`/api/admin/users/${a.user.id}`, { token: adminToken, method: 'DELETE' })).status, 404)
  assert.equal((await request('/api/me', { token: a.token })).status, 200)
  await request('/api/me', { token: a.token, method: 'DELETE' })
  assert.equal((await request(`/api/admin/users/${a.user.id}`, { token: adminToken })).status, 404)
  assert.equal((await request('/api/admin/users', { token: adminToken })).data.items.some(item => item.id === a.user.id), false)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions WHERE user_id=?').get(b.user.id).n, 1)
})

test('展示昵称只能修改自己的账号；微信重登恢复昵称与登录时间，不升级角色', async t => {
  const { request, user, db, adminToken } = await fixture(t)
  const a = await user('alice-1'), b = await user('bob-1')
  const result = await request('/api/me/profile', { token: a.token, method: 'PUT', body: { nickname: ' 小厨师 ', userId: b.user.id, role: 'admin' } })
  assert.equal(result.status, 200); assert.equal(result.data.user.id, a.user.id)
  assert.equal(result.data.user.nickname, '小厨师'); assert.equal(result.data.role, 'user')
  assert.equal((await request('/api/me', { token: b.token })).data.user.nickname, '美食探索者')
  for (const nickname of ['', ' ', 'x'.repeat(25), {}, 'bad\u0000name']) assert.equal((await request('/api/me/profile', { token: a.token, method: 'PUT', body: { nickname } })).status, 400)
  db.prepare('UPDATE users SET last_login_at=? WHERE id=?').run('2020-01-01T00:00:00.000Z', a.user.id)
  const restored = await user('alice-2')
  assert.equal(restored.user.id, a.user.id); assert.equal(restored.user.nickname, '小厨师')
  const detail = (await request(`/api/admin/users/${a.user.id}`, { token: adminToken })).data
  assert.ok(detail.user.lastLoginAt > '2020-01-01T00:00:00.000Z')
  assert.equal((await request('/api/admin/users', { token: restored.token })).status, 401)
})

test('v2数据库无损升级：保留用户偏好，旧账号登录时间不伪造，重复打开不重置', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'recipe-user-migration-'))
  const filename = path.join(folder, 'test.db')
  let db
  try {
    db = new DatabaseSync(filename)
    db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,credential_hash TEXT UNIQUE NOT NULL,
      nickname TEXT NOT NULL DEFAULT '美食探索者',is_demo INTEGER NOT NULL DEFAULT 0,
      preference TEXT NOT NULL,created_at TEXT NOT NULL);PRAGMA user_version=2;`)
    const pref = { ...defaultPreference(), cuisines: ['川菜'] }
    db.prepare('INSERT INTO users(credential_hash,nickname,preference,created_at) VALUES(?,?,?,?)').run('old-hash', '旧账号', JSON.stringify(pref), '2026-01-01T00:00:00.000Z')
    db.close(); db = openDatabase(filename)
    const row = db.prepare('SELECT * FROM users WHERE id=1').get()
    assert.equal(row.nickname, '旧账号'); assert.deepEqual(JSON.parse(row.preference), pref)
    assert.equal(row.last_login_at, null); assert.equal(db.prepare('PRAGMA user_version').get().user_version, 7)
    db.prepare('UPDATE users SET last_login_at=? WHERE id=1').run('2026-10-11T00:00:00.000Z')
    db.close(); db = openDatabase(filename)
    assert.equal(db.prepare('SELECT last_login_at FROM users WHERE id=1').get().last_login_at, '2026-10-11T00:00:00.000Z')
  } finally {
    db?.close()
    if (path.dirname(path.resolve(folder)) === path.resolve(os.tmpdir()) && path.basename(folder).startsWith('recipe-user-migration-')) await rm(folder, { recursive: true, force: true })
  }
})
