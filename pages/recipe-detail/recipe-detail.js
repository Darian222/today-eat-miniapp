const api = require('../../utils/api.js')
const recommendationService = require('../../utils/recommendation-service.js')
const { readSnapshot } = require('../../utils/recipe-catalog.js')
const { KEYS, readArray, writeStorage, toDateKey, createLocalId } = require('../../utils/storage.js')
const CONTEXT_CHANGED_MESSAGE = '登录状态或服务地址已改变，请返回当前菜谱列表重新打开'
Page({
  data: { recipe: null, people: 1, portionScale: 1, state: {}, loading: true, busy: false, error: '', contextChanged: false, offlineCopy: false, showOriginal: false, stars: [1,2,3,4,5], justCooked: false, cookSavePending: false, cookSaveError: '', checkedIngredients: [], spicyLabels: ['不辣','微辣','中辣','较辣'] },
  onLoad(query) { this._context = api.captureContext(); this._id = Number(query.id); this._people = query.people ? Number(query.people) : undefined; this.load() },
  onShow() { if (this._context) this.ensureContext() },
  onUnload() { this._disposed = true; this._loadSequence = (this._loadSequence || 0) + 1 },
  invalidateContext() {
    this._pendingCook = null
    this._cookEventId = null
    this._loadSequence = (this._loadSequence || 0) + 1
    this.setData({ recipe: null, state: {}, people: 1, portionScale: 1, loading: false, busy: false, error: CONTEXT_CHANGED_MESSAGE, contextChanged: true, offlineCopy: false, showOriginal: false, justCooked: false, cookSavePending: false, cookSaveError: '', checkedIngredients: [] })
  },
  ensureContext() {
    if (this._disposed || this.data.contextChanged || !this._context) return false
    try { api.assertContext(this._context); return true }
    catch (_) { this.invalidateContext(); return false }
  },
  isCurrentLoad(sequence) { return sequence === this._loadSequence && this.ensureContext() },
  async load() {
    // A detail identifier belongs to the service and session that opened it.
    // Retrying an old page must never resolve the same number on another service.
    if (!this._context) this._context = api.captureContext()
    if (!this.ensureContext()) return
    const context = this._context
    const sequence = this._loadSequence = (this._loadSequence || 0) + 1
    this.setData({ loading: true, error: '', offlineCopy: false, showOriginal: false })
    try {
      const result = await api.request(`/api/recipes/${this._id}${this._people ? '?people=' + this._people : ''}`)
      if (!this.isCurrentLoad(sequence)) return
      const state = recommendationService.mirrorFeedbackState(this._id, result.state || {}, { context })
      if (!this.isCurrentLoad(sequence)) return
      this.setData({ recipe: result.recipe, people: result.people, portionScale: result.portionScale, state, checkedIngredients: [] })
      // View logging is best effort; failure must not hide the recipe.
      if (this.ensureContext()) api.behavior(this._id, 'view').then(() => this.ensureContext(), () => this.ensureContext())
    } catch (error) {
      if (!this.isCurrentLoad(sequence)) return
      if (error.code === 'CLOUD_CONTEXT_CHANGED') { this.invalidateContext(); return }
      const cached = !error.status && !error.code && /无法连接菜谱服务/.test(error.message || '') && readSnapshot(context.base)
      if (!this.isCurrentLoad(sequence)) return
      const recipe = cached && cached.items.find(item => Number(item.id) === this._id)
      if (recipe) {
        const people = this._people || 1
        this.setData({ recipe, people, portionScale: (recipe.metadataFlags?.servingsUnknown || recipe.metadataFlags?.servingsEstimated) ? null : Number((people / recipe.servings).toFixed(2)), state: {}, checkedIngredients: [], offlineCopy: true })
      } else this.setData({ error: error.message, recipe: null })
    }
    finally { if (this.isCurrentLoad(sequence)) this.setData({ loading: false }) }
  },
  async feedback(type, value) {
    if (!this.ensureContext() || this.data.loading || !this.data.recipe || this.data.busy || this.data.offlineCopy) return false
    this.setData({ busy: true })
    const context = this._context
    try {
      // Keep this identifier across uncertain network failures. Only a user
      // retry sends it again; the server can return the original confirmation.
      if (type === 'cook' && !this._cookEventId) this._cookEventId = api.eventId()
      const eventId = type === 'cook' ? this._cookEventId : undefined
      let result = await recommendationService.recordFeedback(this._id, type, value, { context, ...(eventId ? { eventId } : {}) })
      if (!this.ensureContext()) return false
      // Fall back only when nothing was sent; never retry a sent request here.
      if (result && result.sent === false) result = { ...await api.behavior(this._id, type, value, eventId), sent: true }
      if (!this.ensureContext()) return false
      if (!result || result.skipped || !result.state || (type === 'cook' && (result.pending || result.localOnly || result.sent !== true))) return false
      const state = recommendationService.mirrorFeedbackState(this._id, result.state, { context })
      if (!this.ensureContext()) return false
      this.setData({ state })
      if (result.pending) wx.showToast({ title: '已保存在本机，联网后同步', icon: 'none' })
      return true
    } catch (error) {
      if (error.code === 'CLOUD_CONTEXT_CHANGED' || error.code === 'CLOUD_ACCOUNT_CHANGED') this.invalidateContext()
      else if (this.ensureContext()) api.showError(error)
      return false
    }
    finally { if (this.ensureContext()) this.setData({ busy: false }) }
  },
  onFavorite() { return this.feedback('favorite', this.data.state.favorite ? 0 : 1) },
  onDislike() { return this.feedback('dislike', this.data.state.dislike ? 0 : 1) },
  onRate(event) { return this.feedback('rate', Number(event.currentTarget.dataset.value)) },
  onIngredientTap(event) {
    const index = Number(event.currentTarget.dataset.index)
    if (!this.ensureContext() || this.data.loading || !this.data.recipe || !Number.isInteger(index) || index < 0 || index >= this.data.recipe.ingredients.length) return
    const checkedIngredients = [...this.data.checkedIngredients]
    checkedIngredients[index] = !checkedIngredients[index]
    this.setData({ checkedIngredients })
  },
  async onCook() {
    if (!this.ensureContext() || !this.data.recipe || this.data.justCooked || this._cookInProgress) return
    this._cookInProgress = true
    const context = this._context, recipe = this.data.recipe, people = this.data.people
    try {
      if (!this._pendingCook) {
        if (!await this.feedback('cook', 1) || !this.ensureContext()) return
        const now = new Date()
        this._pendingCook = { id: createLocalId('record'), foodId: `recipe:${recipe.id}`, catalogBase: context.base,
          name: recipe.name, category: '中餐', emoji: recipe.emoji, people, amount: null,
          confirmedAt: now.toISOString(), dateKey: toDateKey(now), source: 'online-recipe' }
      }
      if (!this.ensureContext()) return
      const entry = this._pendingCook, history = readArray(KEYS.history)
      if (!history.some(row => row && row.id === entry.id)) writeStorage(KEYS.history, [entry, ...history].slice(0,500))
      this._pendingCook = null
      this._cookEventId = null
      this.setData({ justCooked: true, cookSavePending: false, cookSaveError: '' })
      wx.showToast({ title: '已记录，可到记录页补金额', icon: 'none' })
    } catch (error) {
      if (this.ensureContext()) {
        const message = '在线制作已记录，本机保存失败；清理空间后点击重试保存'
        this.setData({ cookSavePending: Boolean(this._pendingCook), cookSaveError: message })
        wx.showToast({ title: message, icon: 'none', duration: 3500 })
      }
    } finally { this._cookInProgress = false }
  },
  onAsk() { if (this.ensureContext() && !this.data.loading && !this.data.offlineCopy && this.data.recipe) wx.navigateTo({ url: `/pages/assistant/assistant?recipeId=${this._id}&name=${encodeURIComponent(this.data.recipe.name)}` }) },
  onCopySource() {
    if (this.ensureContext() && this.data.recipe && this.data.recipe.sourceUrl) wx.setClipboardData({ data: this.data.recipe.sourceUrl })
  },
  onCopySourceLicense() {
    if (this.ensureContext() && this.data.recipe && this.data.recipe.sourceLicenseUrl) wx.setClipboardData({ data: this.data.recipe.sourceLicenseUrl })
  },
  onCopySourceHistory() {
    if (this.ensureContext() && this.data.recipe && this.data.recipe.sourceHistoryUrl) wx.setClipboardData({ data: this.data.recipe.sourceHistoryUrl })
  },
  onOpenVideo(event) {
    const url = event.currentTarget.dataset.url
    if (!this.ensureContext() || !url) return
    wx.navigateTo({ url: `/pages/webview/webview?url=${encodeURIComponent(url)}` })
  },
  onCopyVideo(event) {
    const url = event.currentTarget.dataset.url
    if (!this.ensureContext() || !url) return
    wx.setClipboardData({ data: url, success: () => wx.showToast({ title: '链接已复制，可在对应平台粘贴打开', icon: 'none' }) })
  },
  onToggleOriginal() { if (this.ensureContext()) this.setData({ showOriginal: !this.data.showOriginal }) },
  onRetry() { this.load() }
})
