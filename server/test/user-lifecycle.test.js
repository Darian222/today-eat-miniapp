import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import { openDatabase, defaultPreference } from '../src/database.js'
import { createApp } from '../src/app.js'

async function fixture(t, waitAt) {
  const db = openDatabase()
  let modelEntered, releaseModel
  const entered = new Promise(resolve => { modelEntered = resolve })
  const released = new Promise(resolve => { releaseModel = resolve })
  const config = {
    authMode: 'wechat', wechatAppId: 'wx1234567890abcdef', wechatAppSecret: 'test-secret-only',
    llmBaseUrl: 'https://model.test', llmApiKey: 'test-key-only', llmModel: 'test-model',
    fetcher: async (_url, options) => {
      const input = JSON.parse(JSON.parse(options.body).messages[1].content)
      const phase = input.question ? 'recipe-question' : input.recipes ? 'explanation' : 'parse'
      if (phase === waitAt) { modelEntered(); await released }
      const result = phase === 'recipe-question' ? { answer: '模拟菜谱回答' }
        : phase === 'explanation' ? { reasons: input.recipes.map(recipe => ({ id: recipe.id, reason: '模拟推荐解释' })) }
        : { maxSpicy: 0 }
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(result) } }] }) }
    }
  }
  const server = createApp(db, config, {
    wechatFetch: async url => ({ ok: true, json: async () => ({
      openid: `test-openid-${url.searchParams.get('js_code')}`, session_key: 'test-session-key-only'
    }) })
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => {
    releaseModel()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    db.close()
  })
  const base = `http://127.0.0.1:${server.address().port}`
  async function request(route, { method = 'GET', body, token } = {}) {
    const response = await fetch(base + route, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    })
    return { status: response.status, data: await response.json() }
  }
  async function user(code) {
    const response = await request('/api/auth/wechat', { method: 'POST', body: { code } })
    assert.equal(response.status, 200)
    return response.data
  }
  return { db, server, request, user, entered, releaseModel }
}

function assertRevoked(response) {
  assert.ok([401, 410].includes(response.status), `Expected an expired/deleted session response, received ${response.status}`)
  assert.equal(typeof response.data.message, 'string')
  assert.ok(Object.keys(response.data).every(key => ['message', 'code'].includes(key)))
  assert.equal(response.data.code, 'SESSION_INVALID')
}

async function replaceAccount({ request, user }, previous) {
  assert.equal((await request('/api/me', { method: 'DELETE', token: previous.token })).status, 200)
  const replacement = await user('bob')
  // INTEGER PRIMARY KEY currently reuses the highest deleted account number.
  // Keep this assertion so the test exercises lifecycle validation, not a spare ID.
  assert.equal(replacement.user.id, previous.user.id)
  assert.notEqual(replacement.token, previous.token)
  return replacement
}

for (const phase of ['parse', 'recipe-question', 'explanation']) {
  test(`删除账号时撤销等待中的大模型请求（${phase}），旧提问不会写入新用户`, { timeout: 10000 }, async t => {
    const context = await fixture(t, phase)
    const { db, request, user, entered, releaseModel } = context
    const a = await user('alice')
    const oldRequest = request('/api/ai/recommend', {
      method: 'POST', token: a.token,
      body: { message: '仅属于已删除用户的私人提问', ...(phase === 'recipe-question' ? { recipeId: 1 } : {}) }
    })
    await entered
    const b = await replaceAccount(context, a)
    releaseModel()
    assertRevoked(await oldRequest)
    assert.deepEqual((await request('/api/ai/messages', { token: b.token })).data.items, [])
    for (const table of ['ai_messages', 'recommendation_logs', 'interactions']) {
      assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE user_id=?`).get(b.user.id).n, 0, table)
    }
  })
}

test('需求预解析等待期间注销：不向重用编号的新账号返回旧结果或偏好', { timeout: 10000 }, async t => {
  const context = await fixture(t,'parse')
  const { db,request,user,entered,releaseModel } = context
  const a = await user('alice')
  const oldRequest = request('/api/ai/parse',{method:'POST',token:a.token,body:{message:'仅属于旧账号的需求'}})
  await entered
  const b = await replaceAccount(context,a)
  releaseModel()
  assertRevoked(await oldRequest)
  assert.deepEqual((await request('/api/me',{token:b.token})).data.preference,defaultPreference())
  for (const table of ['ai_messages','recommendation_logs','interactions']) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n,0)
})

async function unfinishedBody(t, server, route, method, data, token) {
  const body = JSON.stringify(data)
  const split = Math.max(1, Math.floor(body.length / 2))
  const firstChunk = new Promise(resolve => {
    server.once('request', req => req.once('data', resolve))
  })
  let clientRequest
  const response = new Promise((resolve, reject) => {
    clientRequest = http.request({
      hostname: '127.0.0.1', port: server.address().port, path: route, method,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Authorization: `Bearer ${token}` }
    }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }) }
        catch (error) { reject(error) }
      })
      res.on('error', reject)
    })
    clientRequest.on('error', reject)
    clientRequest.write(body.slice(0, split))
  })
  // Attach an early handler so a test failure and cleanup cannot leave an
  // unhandled rejection from a deliberately unfinished local request.
  response.catch(() => {})
  t.after(() => clientRequest.destroy())
  await firstChunk
  return { complete: () => clientRequest.end(body.slice(split)), response }
}

for (const [route, method, body] of [
  ['/api/me/profile', 'PUT', { nickname: '旧账号的昵称' }],
  ['/api/me/preferences', 'PUT', { cuisines: ['川菜'], allergies: ['花生'], people: 5 }],
  ['/api/behaviors', 'POST', { recipeId: 1, type: 'favorite', value: 1, eventId: 'old-account-event' }]
]) {
  test(`旧会话慢请求体不能越过删除边界修改新用户：${method} ${route}`, { timeout: 10000 }, async t => {
    const context = await fixture(t)
    const { db, server, request, user } = context
    const a = await user('alice')
    const pending = await unfinishedBody(t, server, route, method, body, a.token)
    const b = await replaceAccount(context, a)
    pending.complete()
    assertRevoked(await pending.response)
    const current = await request('/api/me', { token: b.token })
    assert.equal(current.status, 200)
    assert.equal(current.data.user.nickname, '美食探索者')
    assert.deepEqual(current.data.preference, defaultPreference())
    assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions WHERE user_id=?').get(b.user.id).n, 0)
  })
}
