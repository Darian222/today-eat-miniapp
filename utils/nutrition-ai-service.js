const api = require('./api.js')
const recommendationService = require('./recommendation-service.js')

const TARGETS = ['dailyEnergyKcal', 'dailyProteinG', 'dailyFiberG', 'dailySodiumMg']
const MEALS = ['早餐', '午餐', '晚餐']
const MODES = ['model', 'rules', 'fallback']

function captureAccount() {
  const context = api.captureContext(), account = recommendationService.accountConstraintState(context)
  if (!account.usable) throw new Error('请先连接在线账号，再使用 AI；本机识别和已有计划仍可使用')
  return { context, owner: account.owner, sessionExpiresAt: account.sessionExpiresAt }
}

function assertAccount(account) {
  api.assertContext(account.context)
  const current = recommendationService.accountConstraintState(account.context)
  if (!current.usable || current.owner !== account.owner || current.sessionExpiresAt !== account.sessionExpiresAt) {
    const error = new Error('账号或登录状态已改变，请重新操作')
    error.code = 'CLOUD_ACCOUNT_CHANGED'
    throw error
  }
}

function explanationPayload(value) {
  if (!value || !['meal', 'day'].includes(value.kind) || !Array.isArray(value.meals) ||
    value.meals.length !== (value.kind === 'day' ? 3 : 1)) throw new Error('请先生成有效的本机配餐计划')
  const used = new Set(), labels = new Set()
  const meals = value.meals.map(meal => {
    if (!meal || !MEALS.includes(meal.label) || labels.has(meal.label) || !Array.isArray(meal.items) ||
      !meal.items.length || meal.items.length > 2) throw new Error('配餐的餐次或菜品无效，请重新生成')
    labels.add(meal.label)
    return { label: meal.label, items: meal.items.map(item => {
      if (!item || !Number.isInteger(item.recipeId) || item.recipeId <= 0 || ![0.5, 1].includes(item.portionScale) || used.has(item.recipeId)) throw new Error('配餐的菜谱或份量无效，请重新生成')
      used.add(item.recipeId)
      return { recipeId: item.recipeId, portionScale: item.portionScale }
    }) }
  })
  const targets = Object.fromEntries(TARGETS.map(key => {
    if (!Number.isFinite(value.targets && value.targets[key]) || value.targets[key] <= 0) throw new Error('用餐参考目标无效，请核对身体资料')
    return [key, value.targets[key]]
  }))
  const source = value.localExcludeIngredients
  if (!Array.isArray(source) || source.length > 30 || source.some(item => typeof item !== 'string' || !item.trim() || item.trim().length > 60)) throw new Error('忌口资料无效，请重新核对')
  return { operation: 'explainPlan', kind: value.kind, meals, targets, localExcludeIngredients: [...new Set(source.map(item => item.trim()))] }
}

function validateExplanation(result, payload) {
  const preview = result.preview
  if (!preview || preview.kind !== payload.kind || !Array.isArray(preview.meals) || preview.meals.length !== payload.meals.length ||
    TARGETS.some(key => preview.targets && preview.targets[key] !== payload.targets[key]) || !preview.targets) throw new Error('配餐解释与本次计划不一致，请重新生成')
  for (const meal of payload.meals) {
    const row = preview.meals.find(item => item && item.label === meal.label)
    if (!row || !Array.isArray(row.items) || row.items.length !== meal.items.length || meal.items.some(item =>
      !row.items.some(ref => ref && ref.recipeId === item.recipeId && ref.portionScale === item.portionScale))) throw new Error('配餐解释引用了其他菜谱，请重新生成')
  }
  if (typeof result.explanation !== 'string' || !result.explanation.trim() || result.explanation.length > 4000) throw new Error('未取得有效的配餐解释，请继续参考本机计划')
}

async function request(payload, account = captureAccount()) {
  assertAccount(account)
  let data
  if (payload.operation === 'parseProfile') {
    const message = typeof payload.message === 'string' ? payload.message.trim() : ''
    if (payload.consent !== true || !message || message.length > 800) throw new Error('请确认后发送 1 至 800 字的当次描述')
    data = { operation: 'parseProfile', message, consent: true }
  } else data = explanationPayload(payload)
  const session = wx.getStorageSync(`recipe-cloud:${account.context.base}:session`)
  const result = await api.raw('/api/ai/nutrition', { method: 'POST', data, token: session.token, context: account.context, timeout: 45000 })
  assertAccount(account)
  if (!result || !MODES.includes(result.mode) || !result.preview || typeof result.preview !== 'object') throw new Error('AI 返回内容无效，请继续使用本机结果')
  if (data.operation === 'explainPlan') validateExplanation(result, data)
  return result
}

module.exports = { captureAccount, assertAccount, request, explanationPayload }
