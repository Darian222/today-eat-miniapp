import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../src/app.js'
import { openDatabase, getRecipe, saveRecipe, defaultPreference } from '../src/database.js'

const targets = { dailyEnergyKcal: 2000, dailyProteinG: 60, dailyFiberG: 28, dailySodiumMg: 2300 }
const profileRequest = (changes = {}) => ({ operation: 'parseProfile', message: '本次测试身高175厘米，体重70公斤', consent: true, ...changes })
const planRequest = (changes = {}) => ({ operation: 'explainPlan', kind: 'meal', targets,
  meals: [{ label: '午餐', items: [{ recipeId: 1, portionScale: 0.5 }] }], localExcludeIngredients: [], ...changes })
function barrier() {
  let release
  const promise = new Promise(resolve => { release = resolve })
  return { promise, release }
}
function counts(db) {
  return Object.fromEntries(['ai_messages', 'recommendation_logs', 'interactions'].map(table => [table, db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n]))
}
async function fixture(t, onModel = () => ({ updates: { heightCm: 175, weightKg: 70 } })) {
  const db = openDatabase(':memory:'), calls = []
  const original = getRecipe(db, 1)
  saveRecipe(db, { ...original, name: '营养AI接口测试菜，非实际营养', ingredients: ['番茄100克', '豆腐100克'],
    ingredientNames: [], allergens: [], spicyLevel: 0, dietType: '纯素', mealRole: '菜肴', mealTimes: ['午餐'],
    portion: { label: '测试两人份，非真实配方', grams: 600, servings: 2 },
    nutrition: { energyKcal: 600, proteinG: 40, fatG: 20, carbsG: 60, fiberG: 10, sodiumMg: 400, estimated: true, source: '仅自动化测试资料' },
    metadataFlags: {} }, 1)
  const admin = 'nutrition-ai-http-test-admin'.repeat(3)
  const server = createApp(db, { authMode: 'guest', adminToken: admin,
    llmBaseUrl: 'https://model.example.invalid/v1', llmModel: 'mock-only-model', llmApiKey: 'mock-only-never-real', llmTimeoutMs: 2000,
    fetcher: async (_url, options) => {
      const request = JSON.parse(options.body), payload = JSON.parse(request.messages[1].content)
      calls.push({ request, payload })
      const value = await onModel({ request, payload })
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(value) } }] }) }
    } })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const base = `http://127.0.0.1:${server.address().port}`
  const request = async (route, body, method = 'POST', token) => {
    const result = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
    return { status: result.status, data: await result.json() }
  }
  const login = await request('/api/auth/guest', { credential: 'f'.repeat(64) })
  assert.equal(login.status, 200)
  const { token, user } = login.data
  return { db, calls, token, user, admin, request,
    ai: body => request('/api/ai/nutrition', body, 'POST', token) }
}

test('营养AI HTTP要求有效身份及本次身体描述同意，拒绝整份档案和历史且不发模型请求', async t => {
  const f = await fixture(t), before = counts(f.db)
  for (const token of [undefined, 'invalid-session-token', '0'.repeat(64)]) {
    assert.equal((await f.request('/api/ai/nutrition', profileRequest(), 'POST', token)).status, 401)
  }
  for (const change of [{ consent: false }, { consent: undefined }, { bodyProfile: { weightKg: 90 } },
    { history: ['以前的身体资料'] }, { userId: 123 }, { targets }]) {
    assert.equal((await f.ai(profileRequest(change))).status, 400)
  }
  assert.equal(f.calls.length, 0)
  assert.deepEqual(counts(f.db), before)
})

test('身体资料 HTTP仅发送当次描述，模型结果保持待确认预览，身体文字与更新均不落库', async t => {
  const f = await fixture(t), before = counts(f.db)
  const accountBefore = f.db.prepare('SELECT * FROM users WHERE id=?').get(f.user.id)
  const input = profileRequest()
  const result = await f.ai(input)
  assert.equal(result.status, 200)
  assert.equal(result.data.mode, 'model')
  assert.equal(result.data.preview.requiresConfirmation, true)
  assert.deepEqual(result.data.preview.updates, { heightCm: '175', weightKg: '70' })
  assert.deepEqual(f.calls[0].payload, { message: input.message })
  assert.deepEqual(f.db.prepare('SELECT * FROM users WHERE id=?').get(f.user.id), accountBefore)
  assert.deepEqual(counts(f.db), before)
  const history = await f.request('/api/ai/messages', undefined, 'GET', f.token)
  assert.equal(history.status, 200)
  assert.deepEqual(history.data.items, [])
})

test('搭配解释 HTTP拒绝客户端伪造事实，模型仅收到服务端重算且不含身体档案身份或历史', async t => {
  const f = await fixture(t, () => ({ explanation: '所列半份约150千卡，仍须核对其他食物和营养缺口。' })), before = counts(f.db)
  for (const change of [{ bodyProfile: { heightCm: 175 } }, { targets: { ...targets, weightKg: 70 } },
    { meals: [{ label: '午餐', items: [{ recipeId: 1, portionScale: 0.5, energyKcal: 1 }] }] }]) {
    assert.equal((await f.ai(planRequest(change))).status, 400)
  }
  assert.equal(f.calls.length, 0)
  const result = await f.ai(planRequest())
  assert.equal(result.status, 200)
  assert.equal(result.data.mode, 'model')
  assert.equal(result.data.preview.totals.energyKcal, 150)
  assert.equal(result.data.preview.meals[0].items[0].portionScale, 0.5)
  assert.equal(f.calls[0].payload.meals[0].totals.energyKcal, 150)
  const serialized = JSON.stringify(f.calls[0].payload)
  for (const key of ['bodyProfile', 'weightKg', 'heightCm', 'userId', 'nickname', 'history', 'credential', 'allergies', 'localExcludeIngredients']) {
    assert.equal(serialized.includes(key), false, key)
  }
  assert.deepEqual(counts(f.db), before)
})

test('身体识别等待模型时注销账号会返回401，不回退成功也不保存描述', { timeout: 10000 }, async t => {
  const entered = barrier(), modelResponse = barrier()
  const f = await fixture(t, async () => { entered.release(); await modelResponse.promise; return { updates: { weightKg: 70 } } })
  const before = counts(f.db), pending = f.ai(profileRequest())
  await entered.promise
  try { assert.equal((await f.request('/api/me', undefined, 'DELETE', f.token)).status, 200) }
  finally { modelResponse.release() }
  const result = await pending
  assert.equal(result.status, 401)
  assert.equal(result.data.preview, undefined)
  assert.deepEqual(counts(f.db), before)
})

test('搭配解释等待模型时菜谱下架返回409，不返回旧说明或写问答曝光', { timeout: 10000 }, async t => {
  const entered = barrier(), modelResponse = barrier()
  const f = await fixture(t, async () => { entered.release(); await modelResponse.promise; return { explanation: '原有搭配的旧说明' } })
  const before = counts(f.db), pending = f.ai(planRequest())
  await entered.promise
  try { assert.equal((await f.request('/api/admin/recipes/1/status', { enabled: false }, 'PUT', f.admin)).status, 200) }
  finally { modelResponse.release() }
  const result = await pending
  assert.equal(result.status, 409)
  assert.equal(result.data.explanation, undefined)
  assert.deepEqual(counts(f.db), before)
})

test('搭配解释等待模型时新增账号过敏限制返回409并隐藏旧搭配', { timeout: 10000 }, async t => {
  const entered = barrier(), modelResponse = barrier()
  const f = await fixture(t, async () => { entered.release(); await modelResponse.promise; return { explanation: '之前的豆腐搭配说明' } })
  const before = counts(f.db), pending = f.ai(planRequest())
  await entered.promise
  try { assert.equal((await f.request('/api/me/preferences', { ...defaultPreference(), allergies: ['大豆'] }, 'PUT', f.token)).status, 200) }
  finally { modelResponse.release() }
  const result = await pending
  assert.equal(result.status, 409)
  assert.equal(result.data.preview, undefined)
  assert.deepEqual(counts(f.db), before)
})
