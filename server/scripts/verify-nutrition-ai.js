// Two fixed, anonymous model calls in an isolated database. Never opens recipes.db.
import assert from 'node:assert/strict'
import { config } from '../src/config.js'
import { isModelConfigured } from '../src/ai.js'
import { nutritionAI } from '../src/nutrition-ai.js'
import { openDatabase, getRecipe, saveRecipe } from '../src/database.js'
import { login } from '../src/auth.js'

if (!isModelConfigured(config)) throw new Error('请先在服务端私有环境配置模型')
const db = openDatabase(':memory:')
try {
  const userId = login(db, 'd'.repeat(64)).user.id
  const original = getRecipe(db, 1)
  saveRecipe(db, { ...original, name: '匿名接口测试菜（非真实营养）',
    ingredients: ['自动化测试番茄100克', '自动化测试豆腐100克'], ingredientNames: [],
    allergens: [], dietType: '纯素', spicyLevel: 0, mealRole: '菜肴', mealTimes: ['午餐'],
    portion: { label: '仅匿名接口测试，非实际配方', grams: 400, servings: 2 },
    nutrition: { energyKcal: 600, proteinG: 40, fatG: 20, carbsG: 60, fiberG: 10, sodiumMg: 400, estimated: true, source: '匿名接口测试构造值，不用于真实饮食建议' },
    metadataFlags: {} }, 1)
  const tests = [
    { name: '身体描述识别', input: { operation: 'parseProfile', message: '以下仅为匿名接口测试：30岁女性，身高165厘米，体重60公斤，轻度活动，希望维持体重。', consent: true }, check(result) {
      assert.equal(result.preview.updates.heightCm, '165')
      assert.equal(result.preview.updates.weightKg, '60')
      assert.equal(result.preview.requiresConfirmation, true)
    } },
    { name: '库内搭配解释', input: { operation: 'explainPlan', kind: 'meal',
      meals: [{ label: '午餐', items: [{ recipeId: 1, portionScale: 1 }] }],
      targets: { dailyEnergyKcal: 2000, dailyProteinG: 60, dailyFiberG: 28, dailySodiumMg: 2300 }, localExcludeIngredients: [] }, check(result) {
      assert.equal(result.preview.totals.energyKcal, 300)
      assert.ok(result.explanation.trim())
    } }
  ]
  for (const sample of tests) {
    const started = Date.now()
    const result = await nutritionAI(db, config, userId, sample.input)
    if (result.mode !== 'model') throw new Error(`${sample.name}未返回模型结果：${result.mode}`)
    sample.check(result)
    console.log(JSON.stringify({ check: sample.name, passed: true, mode: result.mode, elapsedMs: Date.now() - started }))
  }
  assert.equal(db.prepare('SELECT COUNT(*) count FROM ai_messages').get().count, 0)
  console.log('PASS: 两项匿名模型验证通过，身体描述未写入消息库；正式数据库未打开。')
} finally { db.close() }
