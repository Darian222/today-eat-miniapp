import test from 'node:test'
import assert from 'node:assert/strict'
import { nutritionAI } from '../src/nutrition-ai.js'
import { openDatabase, getRecipe, saveRecipe, defaultPreference } from '../src/database.js'
import { login } from '../src/auth.js'
import { HttpError } from '../src/validation.js'

const targets = { dailyEnergyKcal: 2000, dailyProteinG: 60, dailyFiberG: 28, dailySodiumMg: 2300 }
const plan = (changes = {}) => ({ operation: 'explainPlan', kind: 'meal', targets,
  meals: [{ label: '午餐', items: [{ recipeId: 1, portionScale: 1 }] }], localExcludeIngredients: [], ...changes })
function fixture(t) {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const userId = login(db, 'd'.repeat(64)).user.id
  const original = getRecipe(db, 1)
  for (const id of [1, 2, 3]) saveRecipe(db, { ...original, name: `仅自动化测试菜${id}`, ingredients: ['番茄100克', '豆腐100克'],
    ingredientNames: [], allergens: [], spicyLevel: 0, dietType: '纯素', mealRole: '菜肴', mealTimes: ['早餐', '午餐', '晚餐'],
    portion: { label: '自动化测试两份，非实际配方', grams: 600, servings: 2 },
    nutrition: { energyKcal: 600, proteinG: 40, fatG: 20, carbsG: 60, fiberG: 10, sodiumMg: 400, estimated: true, source: '仅供自动化测试' },
    metadataFlags: {} }, id)
  return { db, userId }
}
function model(value) {
  const calls = []
  const config = { llmBaseUrl: 'https://example.invalid/compatible-mode/v1', llmApiKey: 'mock-only-never-real', llmModel: 'mock-model',
    fetcher: async (_url, options) => {
      const request = JSON.parse(options.body)
      calls.push({ request, payload: JSON.parse(request.messages[1].content) })
      const result = typeof value === 'function' ? await value(calls.at(-1)) : value
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(result) } }] }) }
    } }
  return { config, calls }
}
function assertNoAIHistory(db) {
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ai_messages').get().n, 0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recommendation_logs').get().n, 0)
}

test('身体资料识别真实调用模型，仅发送当次描述，返回可确认预览且不写历史', async t => {
  const { db, userId } = fixture(t)
  const { config, calls } = model({ updates: { heightCm: 170, weightKg: 65, age: 30, activityLevel: 'light' } })
  let checks = 0
  const message = '身高170厘米，体重65公斤，30岁，轻度活动'
  const result = await nutritionAI(db, config, userId, { operation: 'parseProfile', message, consent: true }, { assertActive() { checks++ } })
  assert.equal(result.mode, 'model')
  assert.equal(result.preview.requiresConfirmation, true)
  assert.equal(result.preview.updates.heightCm, '170')
  assert.equal(result.preview.updates.weightKg, '65')
  assert.deepEqual(calls[0].payload, { message })
  assert.ok(checks >= 3)
  assertNoAIHistory(db)
})

test('识别拒绝未同意、过长描述和持久身体档案，非法模型字段回退本地规则', async t => {
  const { db, userId } = fixture(t)
  const { config, calls } = model({ updates: { heightCm: 999, inventedMedicalDiagnosis: '禁止' } })
  const base = { operation: 'parseProfile', message: '身高170厘米，体重65公斤', consent: true }
  for (const change of [{ consent: false }, { consent: undefined }, { message: '身'.repeat(801) }, { bodyProfile: { weightKg: 100 } }, { history: ['私人资料'] }]) {
    await assert.rejects(nutritionAI(db, config, userId, { ...base, ...change }), error => error.status === 400)
  }
  assert.equal(calls.length, 0)
  const result = await nutritionAI(db, config, userId, base)
  assert.equal(result.mode, 'fallback')
  assert.equal(result.preview.updates.heightCm, '170')
  assert.equal(result.preview.updates.weightKg, '65')
  assert.equal(result.preview.source, 'local-rules')
  assertNoAIHistory(db)
})

test('无模型配置和模型请求故障分别标明规则、回退来源', async t => {
  const { db, userId } = fixture(t)
  const input = { operation: 'parseProfile', message: '体重65公斤', consent: true }
  assert.equal((await nutritionAI(db, {}, userId, input)).mode, 'rules')
  const { config } = model(() => { throw new Error('simulated failure') })
  assert.equal((await nutritionAI(db, config, userId, input)).mode, 'fallback')
  const explanation = await nutritionAI(db, config, userId, plan())
  assert.equal(explanation.mode, 'fallback')
  assert.match(explanation.explanation, /300 千卡/)
  assertNoAIHistory(db)
})

test('搭配解释从当前库重算每人份量与预算，模型只返回文字且不获得身份档案和历史', async t => {
  const { db, userId } = fixture(t)
  const { config, calls } = model({ explanation: '按所列半份约150千卡；仍应核对蛋白质与膳食纤维参考缺口。' })
  const result = await nutritionAI(db, config, userId, plan({ meals: [{ label: '午餐', items: [{ recipeId: 1, portionScale: 0.5 }] }] }))
  assert.equal(result.mode, 'model')
  assert.equal(result.preview.meals[0].items[0].perServingNutrition.energyKcal, 150)
  assert.equal(result.preview.meals[0].items[0].perServingNutrition.proteinG, 10)
  assert.equal(result.preview.meals[0].budget.maxEnergyKcal, 700)
  assert.equal(calls[0].payload.meals[0].totals.energyKcal, 150)
  const serialized = JSON.stringify(calls[0].payload)
  for (const forbidden of ['bodyProfile', 'userId', 'nickname', 'credential', 'history', 'weightKg', 'heightCm', 'allergies', 'localExcludeIngredients']) assert.ok(!serialized.includes(forbidden), forbidden)
  assertNoAIHistory(db)
})

test('拒绝模型改选菜和虚构营养字段，回退说明保留服务端重算值', async t => {
  const { db, userId } = fixture(t)
  for (const raw of [{ explanation: '伪造', items: [{ recipeId: 9999 }] }, { explanation: '伪造', energyKcal: 0 }, { explanation: '长'.repeat(1501) }, { explanation: '' }]) {
    const { config } = model(raw)
    const result = await nutritionAI(db, config, userId, plan())
    assert.equal(result.mode, 'fallback')
    assert.equal(result.preview.totals.energyKcal, 300)
    assert.match(result.explanation, /300 千卡/)
  }
  assertNoAIHistory(db)
})

test('不接收伪造营养、重复或虚构编号、非法份量及不完整三餐，校验失败不调用模型', async t => {
  const { db, userId } = fixture(t)
  const { config, calls } = model({ explanation: '不得调用' })
  const requests = [
    plan({ bodyProfile: { weightKg: 65 } }), plan({ targets: { ...targets, weightKg: 65 } }),
    plan({ meals: [{ label: '午餐', items: [{ recipeId: 1, portionScale: 1, energyKcal: 0 }] }] }),
    plan({ meals: [{ label: '午餐', items: [{ recipeId: 1, portionScale: 1 }, { recipeId: 1, portionScale: 0.5 }] }] }),
    plan({ meals: [{ label: '午餐', items: [{ recipeId: 9999, portionScale: 1 }] }] }),
    plan({ meals: [{ label: '午餐', items: [{ recipeId: 1, portionScale: 0.25 }] }] }),
    plan({ kind: 'day' }), plan({ meals: [{ label: '加餐', items: [{ recipeId: 1, portionScale: 1 }] }] }),
    plan({ targets: { ...targets, dailyEnergyKcal: null } })
  ]
  for (const request of requests) await assert.rejects(nutritionAI(db, config, userId, request), error => error.status >= 400 && error.status < 500)
  assert.equal(calls.length, 0)
  assertNoAIHistory(db)
})

test('缺营养、失效营养、过敏原料、账号不喜欢、本机忌口、下架、超能量及超钠均不调用模型', async t => {
  const { db, userId } = fixture(t)
  const original = getRecipe(db, 1)
  const { config, calls } = model({ explanation: '不得调用' })
  const variants = [
    { nutrition: null }, { metadataFlags: { nutritionReviewStatus: 'needs-recalculation' } },
    { mealRole: '甜品' }, { mealTimes: ['早餐'] },
    { ingredients: ['乳清粉10克'] },
    { nutrition: { ...original.nutrition, energyKcal: 2000 } },
    { nutrition: { ...original.nutrition, sodiumMg: 3000 } }
  ]
  db.prepare('UPDATE users SET preference=? WHERE id=?').run(JSON.stringify({ ...defaultPreference(), allergies: ['乳制品'] }), userId)
  for (const variant of variants) {
    saveRecipe(db, { ...original, ...variant }, 1)
    await assert.rejects(nutritionAI(db, config, userId, plan()), error => error.status === 409)
  }
  saveRecipe(db, original, 1)
  await assert.rejects(nutritionAI(db, config, userId, plan({ localExcludeIngredients: ['豆腐'] })), error => error.status === 409)
  db.prepare('INSERT INTO interactions(user_id,recipe_id,type,value,event_id,created_at) VALUES(?,?,?,1,?,?)').run(userId, 1, 'dislike', 'nutrition-ai-test-dislike', new Date().toISOString())
  await assert.rejects(nutritionAI(db, config, userId, plan()), error => error.status === 409)
  db.prepare('DELETE FROM interactions').run()
  db.prepare('UPDATE recipes SET enabled=0 WHERE id=1').run()
  await assert.rejects(nutritionAI(db, config, userId, plan()), error => error.status === 409)
  assert.equal(calls.length, 0)
  assertNoAIHistory(db)
})

test('三餐使用当前库内三个独立引用，合计与每餐预算由规则计算', async t => {
  const { db, userId } = fixture(t)
  const { config, calls } = model({ explanation: '三餐仅所列食物约900千卡，尚未达到每日参考目标。' })
  const result = await nutritionAI(db, config, userId, plan({ kind: 'day', meals: ['早餐', '午餐', '晚餐'].map((label, index) => ({ label, items: [{ recipeId: index + 1, portionScale: 1 }] })) }))
  assert.equal(result.preview.totals.energyKcal, 900)
  assert.deepEqual(result.preview.meals.map(meal => meal.budget.maxEnergyKcal), [600, 700, 700])
  assert.equal(calls.length, 1)
  assertNoAIHistory(db)
})

test('模型等待期间账号撤销不会成为规则回退，配方或限制更新也不能返回旧计划', async t => {
  const { db, userId } = fixture(t)
  let active = true
  const { config } = model(() => { active = false; return { updates: { weightKg: 65 } } })
  await assert.rejects(nutritionAI(db, config, userId, { operation: 'parseProfile', message: '体重65公斤', consent: true },
    { assertActive() { if (!active) throw new HttpError(401, 'revoked') } }), error => error.status === 401)
  const original = getRecipe(db, 1)
  const changeRecipe = model(() => { saveRecipe(db, { ...original, nutrition: { ...original.nutrition, energyKcal: 800 } }, 1); return { explanation: '原来的300千卡' } })
  await assert.rejects(nutritionAI(db, changeRecipe.config, userId, plan()), error => error.status === 409)
  const changeRestriction = model(() => { db.prepare('UPDATE users SET preference=? WHERE id=?').run(JSON.stringify({ ...defaultPreference(), allergies: ['大豆'] }), userId); return { explanation: '旧的搭配' } })
  await assert.rejects(nutritionAI(db, changeRestriction.config, userId, plan()), error => error.status === 409)
  assertNoAIHistory(db)
})
