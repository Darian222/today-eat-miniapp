const api = require('../../utils/api.js')
const view = require('../../utils/recommendation-view.js')
const { KEYS, readObject } = require('../../utils/storage.js')
const { hasExcludedIngredient } = require('../../utils/ingredient-matching.js')
const ingredientList = values => [...new Set(values.flat().filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean))]
Page({
  data: { message: '', busy: false, error: '', answer: '', items: [], modeLabel: '', recipeName: '', examples: ['两个人，清淡一点，半小时内做好','有番茄和鸡蛋，做什么好？','推荐一道下饭的川菜'], messages: [],
    analysis: null, draft: {}, cuisineIndex: 0, dietIndex: 0, cuisines: ['不限菜系'], diets: ['不限','荤食','蛋奶素','纯素'], spicyOptions: ['不辣','微辣','中辣','不限辣度'], algorithmText: '', recommendation: null, weightRows: [], demoData: false },
  onLoad(query) { this._context = api.captureContext(); this._recipeId = query.recipeId ? Number(query.recipeId) : undefined; if (query.name) this.setData({ recipeName: decodeURIComponent(query.name) }) },
  onShow() {
    if (!this.ensureContext() || this._recipeId) return
    const exclusions = this.homeExcludedIngredients()
    if (this.data.analysis) {
      const draftExclusions = (this.data.draft.excludeIngredientsText || '').split(/[,，、\n]/)
      this.setData({ 'draft.excludeIngredientsText': ingredientList([draftExclusions, exclusions]).join('、') })
    }
    const items = this.data.items.filter(item => !hasExcludedIngredient(item, exclusions))
    if (items.length !== this.data.items.length) this.setData({ items, answer: '已隐藏不符合当前忌口的菜谱，请重新确认条件后推荐。', recommendation: null, weightRows: [], algorithmText: '' })
  },
  ensureContext() {
    if (!this._context) { this._context = api.captureContext(); return true }
    try { api.assertContext(this._context); return true } catch (_) {
      this._context = api.captureContext()
      this._recipeId = undefined
      this.setData({ busy: false, error: '服务地址或登录状态已改变，请重新识别需求', recipeName: '', analysis: null, draft: {}, cuisineIndex: 0, dietIndex: 0, cuisines: ['不限菜系'], answer: '', items: [], messages: [], modeLabel: '', algorithmText: '', recommendation: null, weightRows: [], demoData: false })
      return false
    }
  },
  isCurrentContext(context) {
    try { api.assertContext(context); return true } catch (_) { this.ensureContext(); return false }
  },
  onInput(event) { this.ensureContext(); if (this.data.busy) return; this.setData({ message: event.detail.value, analysis: null, answer: '', items: [], algorithmText: '' }) },
  onExample(event) { this.onInput({ detail: { value: event.currentTarget.dataset.text } }) },
  homeExcludedIngredients() {
    const values = readObject(KEYS.preferences).excludeIngredients
    return ingredientList([Array.isArray(values) ? values : []])
  },
  async onAnalyze() {
    if (!this.ensureContext()) return
    if (this.data.busy || !this.data.message.trim()) return
    const context = api.captureContext()
    const homeExclusions = this.homeExcludedIngredients()
    this.setData({ busy: true, error: '', analysis: null, answer: '', items: [] })
    try {
      const [result, meta] = await Promise.all([
        api.request('/api/ai/parse', { method: 'POST', data: { message: this.data.message.trim() }, timeout: 20000 }),
        api.request('/api/meta')
      ])
      if (!this.isCurrentContext(context)) return
      const filters = { ...result.filters, excludeIngredients: ingredientList([result.filters.excludeIngredients || [], homeExclusions, this.homeExcludedIngredients()]) }
      const cuisines = ['不限菜系', ...meta.cuisines]
      this.setData({ cuisines, analysis: { ...result, filters }, draft: { ...filters, people: filters.people || result.preference.people, maxTime: filters.maxTime || '', maxSpicy: filters.maxSpicy === undefined ? result.preference.maxSpicy : filters.maxSpicy,
        minSpicy: Number.isInteger(filters.minSpicy) ? filters.minSpicy : 0,
        ingredientsText: (filters.ingredients || []).join('、'), excludeIngredientsText: (filters.excludeIngredients || []).join('、') },
        cuisineIndex: Math.max(0,cuisines.indexOf(filters.cuisine)), dietIndex: Math.max(0,this.data.diets.indexOf(filters.dietType)) })
    } catch (error) { if (this.isCurrentContext(context)) this.setData({ error: error.message }) }
    finally { if (this.isCurrentContext(context)) this.setData({ busy: false }) }
  },
  onDraftInput(event) { if (this.ensureContext() && !this.data.busy) this.setData({ [`draft.${event.currentTarget.dataset.field}`]: event.detail.value }) },
  // 手动改辣度等于改成“上限”语义，不能继续沿用文本里识别出的目标辣度。
  onDraftSpicy(event) { if (this.ensureContext() && !this.data.busy) this.setData({ 'draft.maxSpicy': Number(event.detail.value), 'draft.minSpicy': 0 }) },
  onDraftCuisine(event) { if (this.ensureContext() && !this.data.busy) this.setData({ cuisineIndex: Number(event.detail.value) }) },
  onDraftDiet(event) { if (this.ensureContext() && !this.data.busy) this.setData({ dietIndex: Number(event.detail.value) }) },
  confirmedFilters() {
    const draft = this.data.draft, filters = { people: Number(draft.people), maxSpicy: Number(draft.maxSpicy), dietType: this.data.diets[this.data.dietIndex] }
    // 文本里点名的辣度（中辣等）是目标值，只有手动改过辣度才清零。
    if (Number(draft.minSpicy) > 0 && Number(draft.minSpicy) <= Number(draft.maxSpicy)) filters.minSpicy = Number(draft.minSpicy)
    if (draft.maxTime !== '') filters.maxTime = Number(draft.maxTime)
    if (this.data.cuisineIndex) filters.cuisine = this.data.cuisines[this.data.cuisineIndex]
    for (const [key, field] of [['ingredients','ingredientsText'],['excludeIngredients','excludeIngredientsText']]) filters[key] = (draft[field] || '').split(/[,，、\n]/).map(value => value.trim()).filter(Boolean)
    // Saved home exclusions remain mandatory even if this editable draft is
    // cleared or the home settings change after the intent was parsed.
    filters.excludeIngredients = ingredientList([filters.excludeIngredients, this.homeExcludedIngredients()])
    return filters
  },
  async onSubmit() {
    if (!this.ensureContext()) return
    if (this.data.busy || !this.data.message.trim()) return
    if (!this._recipeId && !this.data.analysis) { await this.onAnalyze(); return }
    const context = api.captureContext()
    this.setData({ busy: true, error: '', answer: '', items: [], modeLabel: '' })
    try {
      const confirmedFilters = this._recipeId ? undefined : this.confirmedFilters()
      const result = await api.request('/api/ai/recommend', { method: 'POST', data: { message: this.data.message.trim(), ...(this._recipeId ? { recipeId: this._recipeId } : { confirmedFilters }) }, timeout: 45000 })
      if (!this.isCurrentContext(context)) return
      const exclusions = ingredientList([confirmedFilters?.excludeIngredients || [], this.homeExcludedIngredients()])
      const items = this._recipeId ? result.items : (result.items || []).filter(item => !hasExcludedIngredient(item, exclusions))
      const changed = !this._recipeId && items.length !== (result.items || []).length
      const recommendation = changed ? null : result.recommendation || null
      this.setData({ answer: changed ? '已隐藏不符合当前忌口的菜谱，请重新确认条件后推荐。' : result.answer, items, recommendation,
        weightRows: recommendation ? view.explainItem({}, recommendation.weights).scoreRows.map(row => ({ ...row, percent: Math.round(row.weight * 100) })) : [],
        modeLabel: result.modeLabel, demoData: result.demoData, algorithmText: changed ? '' : view.algorithmNames[result.algorithm] || result.algorithm })
    } catch (error) { if (this.isCurrentContext(context)) this.setData({ error: error.message }) }
    finally { if (this.isCurrentContext(context)) this.setData({ busy: false }) }
  },
  async onHistory() {
    if (!this.ensureContext()) return
    const context = api.captureContext()
    try { const result = await api.request('/api/ai/messages'); if (this.isCurrentContext(context)) this.setData({ messages: result.items }) } catch (error) { if (this.isCurrentContext(context)) api.showError(error) }
  },
  onDetail(event) { if (!this.ensureContext()) return; const { id, people } = event.currentTarget.dataset; if (!this.data.items.some(item => String(item.id) === String(id))) return; wx.navigateTo({ url: `/pages/recipe-detail/recipe-detail?id=${id}${people ? '&people=' + people : ''}` }) },
  onProfile() { wx.navigateTo({ url: '/pages/cloud-profile/cloud-profile' }) }
})
