// Run from server: node --env-file-if-exists=.env scripts/verify-model.js
// Local records use only an in-memory database; fixed anonymous fixtures are sent to the configured provider.
// Never opens the configured application database or prints provider response bodies.
import { config } from '../src/config.js'
import { assistant, isModelConfigured, parseIntent } from '../src/ai.js'
import { allRecipes, defaultPreference, now, openDatabase } from '../src/database.js'

if (!isModelConfigured(config)) {
  console.log(JSON.stringify({ passed: false, category: 'configuration_incomplete', calls: 0 }))
  process.exitCode = 1
} else {
  let calls = 0
  let callStatus = 'not_called'
  const testConfig = {
    ...config,
    authMode: 'guest',
    demoData: false,
    fetcher: async (url, options) => {
      if (++calls > 3) throw new Error('call_limit')
      callStatus = 'request_pending'
      try {
        const response = await fetch(url, options)
        callStatus = response.ok ? 'response_received' : `http_${response.status}`
        return response
      } catch (error) {
        callStatus = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'network_error'
        throw error
      }
    }
  }
  const db = openDatabase()
  let passed = 0
  async function check(name, run, validate, count) {
    const started = Date.now()
    callStatus = 'not_called'
    try {
      const result = await run()
      const ok = result.mode === 'model' && validate(result)
      if (ok) passed++
      console.log(JSON.stringify({ check: name, passed: ok, mode: result.mode, durationMs: Date.now() - started,
        count: count(result), category: ok ? 'ok' : callStatus === 'response_received' ? 'model_response_invalid' : callStatus }))
    } catch {
      console.log(JSON.stringify({ check: name, passed: false, durationMs: Date.now() - started, count: 0,
        category: callStatus === 'response_received' ? 'application_validation_failed' : callStatus }))
    }
  }
  try {
    const userId = Number(db.prepare('INSERT INTO users(credential_hash,nickname,preference,created_at) VALUES(?,?,?,?)')
      .run('model-verification-only', '模型联调临时用户', JSON.stringify(defaultPreference()), now()).lastInsertRowid)
    const recipes = allRecipes(db)
    const recipeIds = new Set(recipes.map(recipe => recipe.id))
    await check('intent', () => parseIntent(testConfig, '两个人，不辣，30分钟内做好，想吃豆腐，不吃花生。'),
      result => result.filters.people === 2 && result.filters.maxSpicy === 0 && result.filters.maxTime === 30 &&
        result.filters.ingredients.includes('豆腐') && result.filters.excludeIngredients.includes('花生'),
      result => Object.keys(result.filters).length)
    await check('recommendation_reasons', () => assistant(db, testConfig, userId, '请从菜谱库推荐三道菜，并简要解释推荐理由。', undefined, { confirmedFilters: {} }),
      result => result.items.length > 0 && result.items.every(recipe => recipeIds.has(recipe.id) && typeof recipe.aiReason === 'string' && recipe.aiReason.trim()),
      result => result.items.length)
    await check('recipe_question', () => assistant(db, testConfig, userId, '请根据这道菜谱，概括制作步骤并说明需要注意的地方。', recipes[0].id),
      result => typeof result.answer === 'string' && result.answer.trim().length > 0 && result.items.length === 0,
      result => Number(Boolean(result.answer?.trim())))
  } finally {
    db.close()
  }
  console.log(JSON.stringify({ passed: passed === 3 && calls === 3, checksPassed: passed, checksTotal: 3, calls, database: 'memory_only' }))
  if (passed !== 3 || calls !== 3) process.exitCode = 1
}
