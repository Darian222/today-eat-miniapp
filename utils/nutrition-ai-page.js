const service = require('./nutrition-ai-service.js')
const { validateNutritionAiResult } = require('./nutrition-workflow.js')
const { getPerServingNutrition } = require('./recommendation.js')

function fingerprint(page) {
  return JSON.stringify([page.data.goalChatMessage, page.data.bodyInputs, page.data.bodyProfile, page.data.bodyPlan,
    page.data.filters, page.data.preferences, page.data.preferenceInputs, page.data.nutritionMealSuggestion, page.data.nutritionDayPlan,
    page._onlineSignals && [page._onlineSignals.owner, page._onlineSignals.preferences, page._onlineSignals.dislikeCounts]])
}

function start(page, kind, account) {
  const patch = { nutritionAiBusy: true, nutritionAiNotice: kind === 'parseProfile' ? '' : '正在核对菜谱份量并解释已有计划…' }
  if (kind === 'meal') patch.aiMealExplanation = ''
  if (kind === 'day') patch.aiDayExplanation = ''
  if (kind === 'parseProfile' && page._nutritionAiPreview) { patch.goalChatPreview = null; page._nutritionAiPreview = false }
  const ticket = { kind, account, fingerprint: fingerprint(page) }
  page._nutritionAiRequest = ticket
  page.setData(patch)
  return ticket
}

function active(page, ticket) {
  if (page._nutritionAiRequest !== ticket || page._pageVisible === false || page._catalogDisposed || ticket.fingerprint !== fingerprint(page)) return false
  try { service.assertAccount(ticket.account); return true } catch (_) { return false }
}

function finish(page, ticket) {
  if (page._nutritionAiRequest !== ticket) return
  const stillCurrent = active(page, ticket)
  page._nutritionAiRequest = null
  if (page._pageVisible !== false && !page._catalogDisposed) page.setData({ nutritionAiBusy: false,
    ...(!stillCurrent ? { nutritionAiNotice: '资料或账号已改变，请重新操作。' } : {}) })
}

function failure(page, ticket, error) {
  if (!active(page, ticket)) return
  page.setData({ nutritionAiNotice: `AI 未完成：${error.message || '网络暂不可用'}。本机资料与计划保留，可继续使用本机识别。` })
}

function planPayload(page, kind) {
  if (!page.data.isPersonalNutritionReady || !page.accountConstraintsReady()) throw new Error('请先保存身体资料并联网核对账号饮食限制')
  const account = service.captureAccount(), base = account.context.base
  const source = kind === 'meal' ? page.data.nutritionMealSuggestion : page.data.nutritionDayPlan
  const meals = kind === 'meal' ? [source] : source && source.meals
  if (!source || !Array.isArray(meals) || !meals.length || meals.some(meal => !meal || !Array.isArray(meal.items) || !meal.items.length)) throw new Error('请先生成有菜品的本机配餐计划')
  const eligible = new Map(page.eligibleFoods().map(food => [food.recipeId, food]))
  const refs = meals.map(meal => ({ label: meal.label, items: meal.items.map(item => {
    const current = item && eligible.get(item.recipeId)
    if (!current || item.catalogBase !== base || current.catalogBase !== base || !getPerServingNutrition(current)) throw new Error('配餐来源或菜谱资料已改变，请重新生成')
    return { recipeId: item.recipeId, portionScale: item.portionScale }
  }) }))
  const payload = service.explanationPayload({ kind, meals: refs, targets: page.data.bodyPlan,
    localExcludeIngredients: page.data.preferences.excludeIngredients || [] })
  return { account, payload }
}

async function explain(page, kind) {
  if (page.data.nutritionAiBusy) return
  let input
  try { input = planPayload(page, kind) }
  catch (error) { page.setData({ nutritionAiNotice: error.message }); return }
  const ticket = start(page, kind, input.account)
  try {
    const result = await service.request(input.payload, input.account)
    if (!active(page, ticket) || !page.accountConstraintsReady()) return
    page.setData({ [kind === 'meal' ? 'aiMealExplanation' : 'aiDayExplanation']: result.explanation,
      nutritionAiNotice: result.mode === 'model' ? 'AI 仅解释本机已选计划；营养由服务端按菜谱份量重新核对。'
        : result.mode === 'fallback' ? 'AI 暂不可用，以下为规则说明；本机计划未变更。' : '当前为规则说明；本机计划未变更。' })
  } catch (error) { failure(page, ticket, error) }
  finally { finish(page, ticket) }
}

module.exports = {
  invalidateNutritionAI() {
    this._nutritionAiRequest = null
    const patch = { nutritionAiBusy: false, nutritionAiNotice: '', aiMealExplanation: '', aiDayExplanation: '' }
    if (this._nutritionAiPreview) patch.goalChatPreview = null
    this._nutritionAiPreview = false
    this.setData(patch)
  },

  async onAnalyzeGoalChatWithAI() {
    if (this.data.nutritionAiBusy) return
    const message = String(this.data.goalChatMessage || '').trim()
    if (!message || message.length > 800) { wx.showToast({ title: message ? '当次描述请控制在 800 字以内' : '先说说你想调整什么', icon: 'none' }); return }
    let account
    try { account = service.captureAccount() }
    catch (error) { this.setData({ nutritionAiNotice: error.message }); return }
    const ticket = start(this, 'parseProfile', account)
    try {
      const consent = await new Promise(resolve => wx.showModal({ title: '发送当次身体目标描述？',
        content: '仅将输入框内这一次描述发送给服务器配置的大模型服务进行识别，不附带已保存的身体档案。服务端不保存这段描述；识别结果需你核对、填入并保存后才生效。', confirmText: '同意发送', cancelText: '暂不发送',
        success: resolve, fail: () => resolve({ confirm: false }) }))
      if (!active(this, ticket)) return
      if (!consent.confirm) { this.setData({ nutritionAiNotice: '已取消，描述未发送。仍可使用本机识别。' }); return }
      const result = await service.request({ operation: 'parseProfile', message, consent: true }, account)
      if (!active(this, ticket)) return
      const checked = validateNutritionAiResult('parseProfile', result.preview, { bodyProfile: this.data.bodyInputs })
      if (!checked.valid) throw new Error('识别结果未通过资料校验，请手动填写')
      const preview = { ...checked.result, source: result.mode === 'model' ? 'ai-provider' : 'local-rules' }
      this._nutritionAiPreview = true
      this.setData({ goalChatPreview: preview, nutritionAiNotice: result.mode === 'model'
        ? 'AI 识别完成。请核对预览，再填入并保存；当前资料尚未改变。'
        : result.mode === 'fallback' ? 'AI 暂不可用，已使用规则识别。请核对后填入并保存。' : '当前使用规则识别。请核对后填入并保存。' })
    } catch (error) { failure(this, ticket, error) }
    finally { finish(this, ticket) }
  },

  onExplainMealWithAI() { return explain(this, 'meal') },
  onExplainDayWithAI() { return explain(this, 'day') }
}
