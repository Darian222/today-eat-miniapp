import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { openDatabase, now } from '../src/database.js'
import { createApp } from '../src/app.js'

async function fixture(t, waitAt) {
  const db = openDatabase()
  const adminToken = 'recipe-availability-test-admin-token-only'
  let enterModel, releaseModel
  const entered = new Promise(resolve => { enterModel = resolve })
  const released = new Promise(resolve => { releaseModel = resolve })
  const server = createApp(db, {
    authMode: 'guest', adminToken,
    llmBaseUrl: 'https://model.test', llmApiKey: 'test-key-only', llmModel: 'test-model',
    fetcher: async (_url, options) => {
      const input = JSON.parse(JSON.parse(options.body).messages[1].content)
      const phase = input.question ? 'question' : input.recipes ? 'explanation' : 'parse'
      if (phase === waitAt) { enterModel(input); await released }
      const result = phase === 'question' ? { answer: '根据已提供菜谱制作的模拟回答' }
        : phase === 'explanation' ? { reasons: input.recipes.map(recipe => ({ id: recipe.id, reason: '根据已提供候选生成的模拟解释' })) }
        : {}
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(result) } }] }) }
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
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
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    return { status: response.status, data: await response.json() }
  }
  const session = await request('/api/auth/guest', { method: 'POST', body: { credential: 'a'.repeat(64) } })
  assert.equal(session.status, 200)
  return { db, request, adminToken, session: session.data, entered, releaseModel }
}

function changeAvailability(db, id, action) {
  const timestamp = now()
  db.prepare('UPDATE recipes SET enabled=0,deleted_at=?,updated_at=? WHERE id=?')
    .run(action === 'trash' ? timestamp : null, timestamp, id)
}

function assertNoAiWrites(db) {
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ai_messages').get().n, 0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recommendation_logs').get().n, 0)
}

for (const phase of ['question', 'explanation']) {
  for (const action of ['unpublish', 'trash']) {
    test(`模型等待期间${action === 'trash' ? '移入回收站' : '下架'}菜谱后，不返回旧${phase === 'question' ? '问答' : '推荐'}或记录曝光`, { timeout: 10000 }, async t => {
      const { db, request, session, entered, releaseModel } = await fixture(t, phase)
      const pending = request('/api/ai/recommend', {
        method: 'POST', token: session.token,
        body: { message: '按这些菜谱提供建议', ...(phase === 'question' ? { recipeId: 1 } : { confirmedFilters: {} }) }
      })
      pending.catch(() => {})
      const input = await entered
      const recipeId = phase === 'question' ? input.recipe.id : input.recipes[0].id
      assert.ok(recipeId)
      changeAvailability(db, recipeId, action)
      releaseModel()
      const response = await pending
      assert.equal(response.status, 404)
      assert.match(response.data.message, phase === 'question' ? /重新选择/ : /重新推荐/)
      assert.deepEqual(Object.keys(response.data), ['message'])
      assertNoAiWrites(db)
      assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes WHERE id=?').get(recipeId).n, 1)
    })
  }

  test(`菜谱仍可用时正常返回模型${phase === 'question' ? '问答' : '推荐'}并写入问答`, { timeout: 10000 }, async t => {
    const { db, request, session } = await fixture(t)
    const response = await request('/api/ai/recommend', {
      method: 'POST', token: session.token,
      body: { message: '按这些菜谱提供建议', ...(phase === 'question' ? { recipeId: 1 } : { confirmedFilters: {} }) }
    })
    assert.equal(response.status, 200)
    assert.equal(response.data.mode, 'model')
    assert.equal(db.prepare('SELECT COUNT(*) n FROM ai_messages').get().n, 2)
    const exposures = db.prepare('SELECT COUNT(*) n FROM recommendation_logs').get().n
    assert.equal(exposures, phase === 'question' ? 0 : response.data.items.length)
    if (phase === 'explanation') assert.ok(exposures > 0)
  })
}

test('请求开始时已下架、已删除或不存在的问答菜谱保持200规则提示且不写日志', { timeout: 10000 }, async t => {
  const { db, request, session } = await fixture(t)
  changeAvailability(db, 1, 'unpublish')
  changeAvailability(db, 2, 'trash')
  for (const recipeId of [1, 2, 999999]) {
    const response = await request('/api/ai/recommend', { method: 'POST', token: session.token, body: { message: '怎么做？', recipeId } })
    assert.equal(response.status, 200)
    assert.equal(response.data.mode, 'rules')
    assert.deepEqual(response.data.items, [])
    assert.match(response.data.answer, /下架/)
  }
  assertNoAiWrites(db)
})

test('管理员用户行为保留回收站菜谱名称与全部历史，并明确标记已删除', { timeout: 10000 }, async t => {
  const { db, request, session, adminToken } = await fixture(t)
  const recipeName = db.prepare('SELECT name FROM recipes WHERE id=1').get().name
  const behavior = await request('/api/behaviors', {
    method: 'POST', token: session.token,
    body: { recipeId: 1, type: 'cook', value: 1, eventId: 'cook-before-trash' }
  })
  assert.equal(behavior.status, 200)
  changeAvailability(db, 1, 'trash')
  const response = await request(`/api/admin/users/${session.user.id}`, { token: adminToken })
  assert.equal(response.status, 200)
  assert.equal(response.data.behaviors.total, 1)
  assert.equal(response.data.behaviors.items.length, 1)
  const item = response.data.behaviors.items[0]
  assert.equal(item.recipeId, 1)
  assert.equal(item.recipeName, recipeName)
  assert.equal(item.recipeEnabled, false)
  assert.equal(item.recipeDeleted, true)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions WHERE user_id=?').get(session.user.id).n, 1)
})

for (const change of ['diet', 'allergies', 'dislike', 'cook', 'recipe']) {
  test(`模型推荐等待期间更新${change}拒绝旧结果，且不保存问答和曝光`, { timeout: 10000 }, async t => {
    const { db, request, session, entered, releaseModel } = await fixture(t, 'explanation')
    const pending = request('/api/ai/recommend', { method: 'POST', token: session.token, body: { message: '推荐', confirmedFilters: {} } })
    const input = await entered, rid = input.recipes[0].id
    if (change === 'diet' || change === 'allergies') {
      const pref = JSON.parse(db.prepare('SELECT preference FROM users WHERE id=?').get(session.user.id).preference)
      if (change === 'diet') pref.dietType = '纯素'
      else pref.allergies = ['花生']
      const updated = await request('/api/me/preferences', { method: 'PUT', token: session.token, body: pref })
      assert.equal(updated.status, 200)
    } else if (change === 'recipe') {
      const row = db.prepare('SELECT content FROM recipes WHERE id=?').get(rid), recipe = JSON.parse(row.content)
      recipe.ingredients.push('新增花生20克')
      db.prepare('UPDATE recipes SET content=? WHERE id=?').run(JSON.stringify(recipe),rid)
    } else {
      const updated = await request('/api/behaviors', { method: 'POST', token: session.token, body: { recipeId: rid, type: change, value: 1, eventId: 'concurrent-change' } })
      assert.equal(updated.status,200)
    }
    releaseModel()
    const response = await pending
    assert.equal(response.status,409)
    assert.match(response.data.message,/已更新/)
    assertNoAiWrites(db)
  })
}

test('指定菜谱问答等待期间修改步骤但保持上架，也拒绝旧回答', { timeout: 10000 }, async t => {
  const { db, request, session, entered, releaseModel } = await fixture(t, 'question')
  const pending = request('/api/ai/recommend', { method: 'POST', token: session.token, body: { message: '怎么做', recipeId: 1 } })
  await entered
  const recipe = JSON.parse(db.prepare('SELECT content FROM recipes WHERE id=1').get().content)
  recipe.steps.push('核对新步骤')
  db.prepare('UPDATE recipes SET content=? WHERE id=1').run(JSON.stringify(recipe))
  releaseModel()
  const response = await pending
  assert.equal(response.status,409)
  assertNoAiWrites(db)
})
