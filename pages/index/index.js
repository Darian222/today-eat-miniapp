const api = require('../../utils/api.js')
const recommendationService = require('../../utils/recommendation-service.js')
const nutritionAiPage = require('../../utils/nutrition-ai-page.js')
const { homePresentation } = require('../../utils/home-presentation.js')
const { accountAllowsRecipe, allergyIngredientRules } = require('../../utils/account-constraints.js')
const { getRecipeCatalog, syncRecipeCatalog, recipeToFood } = require('../../utils/recipe-catalog.js')
const {
  SPICY_OPTIONS,
  DIET_OPTIONS,
  MEAL_TIME_OPTIONS,
  RECOMMENDATION_MODES,
  DEFAULT_PREFERENCES,
  DEFAULT_NUTRITION_RULES,
  getDefaultFilters,
  getRecommendationCandidates,
  selectRecommendation,
  normalizePreferences,
  normalizeRecommendationMode,
  getPerServingNutrition
} = require('../../utils/recommendation.js')
const {
  DEFAULT_BODY_PROFILE,
  SEX_OPTIONS,
  ACTIVITY_OPTIONS,
  GOAL_OPTIONS,
  SPECIAL_STATUS_OPTIONS,
  normalizeBodyProfile,
  validateBodyProfile,
  estimateNutritionPlan,
  nutritionRulesForMeal
} = require('../../utils/nutrition-profile.js')
const {
  buildMealSuggestion,
  buildDayPlan,
  parseBodyProfileMessage
} = require('../../utils/nutrition-workflow.js')
const {
  KEYS,
  idKey,
  readArray,
  readObject,
  writeStorage,
  getFavorites,
  isFavorite,
  toggleFavorite,
  getDislikeCounts,
  addDislike,
  getSettings,
  toDateKey,
  createLocalId
} = require('../../utils/storage.js')

const DECISION_CONFIG = Object.freeze({
  countdownStart: 3,
  countdownIntervalMs: 480,
  rollingSteps: 24,
  rollingMinIntervalMs: 55,
  rollingMaxIntervalMs: 190,
  dislikeRestartDelayMs: 450,
  historyLimit: 500
})
const MAX_PEOPLE = 99
const CATEGORIES = ['全部', '中餐', '面食', '甜品', '饮料', '其他']

function splitTags(value) {
  return [...new Set(String(value || '').split(/[,，、;；\n]+/).map(tag => tag.trim()).filter(Boolean))].slice(0, 30)
}

function nutritionSummary(food) {
  const nutrition = getPerServingNutrition(food)
  return nutrition ? `每人份约 ${Math.round(nutrition.energyKcal)} 千卡 · 蛋白质 ${nutrition.proteinG.toFixed(1)}g · 膳食纤维 ${nutrition.fiberG.toFixed(1)}g · 钠 ${Math.round(nutrition.sodiumMg)}mg` : '营养信息待补充'
}

function preferenceInputs(preferences) {
  return Object.fromEntries(Object.entries(preferences).map(([key, values]) => [key, values.join('、')]))
}

function decisionProfile(food) {
  if (!food) return ''
  return JSON.stringify(['name', 'category', 'tastes', 'ingredients', 'cuisine', 'mealRole', 'portion', 'nutrition', 'spicyLevel', 'dietType', 'mealTimes', 'minPeople', 'maxPeople', 'catalogBase', 'steps'].map(key => food[key]))
}

function presentFoods(foods) {
  return foods.map(food => ({ ...food, mealTimeLabel: food.mealTimes.join(' · '), perServingNutritionLabel: nutritionSummary(food) }))
}

// Only the selected card crosses the WeChat view bridge. The full catalog and
// cooking instructions stay on the page instance / persistent catalog cache.
function displayFood(food) {
  if (!food) return null
  const fields = ['id', 'recipeId', 'catalogBase', 'name', 'category', 'emoji', 'desc', 'spicyLabel', 'dietType', 'cuisine', 'tasteLabel', 'ingredientsLabel', 'portionLabel', 'perServingNutritionLabel', 'mealTimeLabel', 'portion', 'nutrition', 'recommendation']
  return fields.reduce((result, key) => {
    if (food[key] !== undefined) result[key] = food[key]
    return result
  }, {})
}

function preferenceSummary(preferences) {
  return [...preferences.tastes, ...preferences.ingredients, ...preferences.cuisines].join(' · ') || '还没有设置偏爱，可先选几种喜欢的味道'
}

function catalogHistory() {
  const base = api.getBaseUrl()
  return readArray(KEYS.history).filter(item => item && item.catalogBase === base)
}

function pickDifferentFood(candidates, previousFood, random = Math.random) {
  if (!candidates.length) return null
  if (candidates.length === 1) return candidates[0]
  const previousKey = previousFood ? String(previousFood.id) : ''
  let food = candidates[Math.floor(random() * candidates.length)]
  let attempts = 0
  while (String(food.id) === previousKey && attempts < 6) {
    food = candidates[Math.floor(random() * candidates.length)]
    attempts += 1
  }
  return food
}

function createRollingSequence(candidates, target, steps) {
  const pool = candidates.filter(food => String(food.id) !== String(target.id))
  const sequence = []
  let previous = null
  const previewSteps = Math.max(0, steps - 1)

  for (let i = 0; i < previewSteps; i += 1) {
    const source = pool.length ? pool : candidates
    const next = pickDifferentFood(source, previous)
    if (next) {
      sequence.push(next)
      previous = next
    }
  }

  sequence.push(target)
  return sequence
}

function getRollingDelay(step, totalSteps) {
  const progress = totalSteps <= 1 ? 1 : step / (totalSteps - 1)
  const eased = progress * progress
  const range = DECISION_CONFIG.rollingMaxIntervalMs - DECISION_CONFIG.rollingMinIntervalMs
  return Math.round(DECISION_CONFIG.rollingMinIntervalMs + range * eased)
}

Page({
  ...nutritionAiPage,
  onToggleFilters() { this.setData({ filtersExpanded: !this.data.filtersExpanded }) },
  onToggleRecommendationInfo() { this.setData({ recommendationInfoExpanded: !this.data.recommendationInfoExpanded }) },
  onToggleBodyProfile() { this.setData({ bodyProfileExpanded: !this.data.bodyProfileExpanded }) },
  updateHomePresentation() {
    const decisionView = homePresentation({
      mode: this.data.filters.mode,
      catalogConnected: this.data.catalogConnected,
      catalogLoading: this.data.catalogLoading,
      onlineSignalsLoading: this.data.onlineSignalsLoading,
      accountConstraintsBlocked: this.data.accountConstraintsBlocked,
      hasSession: Boolean(api.getSession()),
      bodyReady: Boolean(this.data.bodyPlan && this.data.bodyPlan.status === 'ready'),
      bodyEditing: this.data.bodyProfileEditing || this.data.bodyProfileDirty,
      candidateCount: this.data.candidateCount,
      nutritionMissingCount: this.data.nutritionMissingCount
    })
    this.setData({ decisionView })
    return decisionView
  },
  onPrimaryAction() {
    const view = this.updateHomePresentation()
    if (view.busy) return
    if (view.action === 'login') { wx.navigateTo({ url: '/pages/login/login' }); return }
    if (view.action === 'retry') return this.onRefreshRecipeCatalog()
    if (view.action === 'body') {
      if (!this.data.bodyProfileEditing && !this.data.bodyProfileDirty) this.onEditBodyProfile()
      else if (!this.data.bodyProfileEditing) this.setData({ bodyProfileEditing: true })
      this.setData({ bodyProfileExpanded: true })
      if (wx.pageScrollTo) wx.pageScrollTo({ selector: '#body-profile', duration: 250 })
      return
    }
    if (view.action === 'filters') {
      this.setData({ filtersExpanded: true })
      if (wx.pageScrollTo) wx.pageScrollTo({ selector: '#meal-filters', duration: 250 })
      return
    }
    return this.onStartDecision()
  },
  data: {
    filtersExpanded: false,
    recommendationInfoExpanded: false,
    decisionView: homePresentation(),
    categories: CATEGORIES,
    spicyOptions: SPICY_OPTIONS,
    dietOptions: DIET_OPTIONS,
    mealTimeOptions: MEAL_TIME_OPTIONS,
    recommendationModes: RECOMMENDATION_MODES,
    selectedMode: RECOMMENDATION_MODES[0],
    preferences: DEFAULT_PREFERENCES,
    preferenceInputs: preferenceInputs(DEFAULT_PREFERENCES),
    preferenceSummary: preferenceSummary(DEFAULT_PREFERENCES),
    preferenceExpanded: false,
    favoritesCount: 0,
    nutritionRules: DEFAULT_NUTRITION_RULES,
    bodyProfile: DEFAULT_BODY_PROFILE,
    bodyInputs: { ...DEFAULT_BODY_PROFILE },
    bodySexOptions: SEX_OPTIONS,
    activityOptions: ACTIVITY_OPTIONS,
    goalOptions: GOAL_OPTIONS,
    specialStatusOptions: SPECIAL_STATUS_OPTIONS,
    bodyPlan: null,
    personalizedMeal: null,
    bodyProfileExpanded: false,
    bodyProfileEditing: true,
    bodyProfileDirty: false,
    bodyInputError: '',
    isPersonalNutritionReady: false,
    nutritionMealSuggestion: null,
    nutritionDayPlan: null,
    goalChatVisible: false,
    goalChatMessage: '',
    goalChatPreview: null,
    aiCapabilityText: '规则选餐 · 可请求 AI 辅助',
    nutritionAiBusy: false,
    nutritionAiNotice: '',
    aiMealExplanation: '',
    aiDayExplanation: '',
    nutritionExcludedCount: 0,
    nutritionMissingCount: 0,
    ingredientExcludedCount: 0,
    weightedFeedback: true,
    showRecipeDetails: false,
    recipeDetails: null,
    showRecommendationDetails: false,
    filters: getDefaultFilters(),
    candidateCount: 0,
    currentFood: null,
    decisionStage: 'idle',
    countdown: DECISION_CONFIG.countdownStart,
    isFavorite: false,
    resultConfirmed: false,
    recentDays: 7,
    feedbackLocked: false,
    decisionCandidateCount: 0,
    rollingStep: 0,
    rollingTotal: DECISION_CONFIG.rollingSteps,
    catalogSourceLabel: '统一菜谱库 · 尚未同步',
    catalogNotice: '请先连接并同步菜谱库。首页与菜单共用后台已上架菜谱。',
    catalogLoading: false,
    catalogConnected: false,
    catalogCachedAt: null,
    onlineSignalsReady: false,
    onlineSignalsLoading: false,
    accountConstraintsBlocked: false,
    accountConstraintsNotice: '',
    recommendationNotice: '',
    feedbackSaving: false
  },

  onLoad() {
    this._pageVisible = true
    wx.showShareMenu({
      withShareTicket: false,
      menus: ['shareAppMessage', 'shareTimeline']
    })
    this.loadLocalState()
    this.refreshRecipeCatalog()
    this.refreshOnlineSignals()
  },

  onShow() {
    this._pageVisible = true
    this.clearChangedOnlineContext()
    // Preferences may have changed on the profile page. Never keep showing a
    // recommendation or meal plan against the previous account restrictions.
    this._onlineSignals = null
    this._onlineSignalError = null
    this.setData({ onlineSignalsReady: false })
    this.loadLocalState()
    const requestedMode = wx.getStorageSync('today-eat-what-home-mode-request-v1')
    if (requestedMode) {
      wx.removeStorageSync('today-eat-what-home-mode-request-v1')
      if (RECOMMENDATION_MODES.some(mode => mode.key === requestedMode)) this.applyFilters({ mode: requestedMode })
    }
    this.refreshRecipeCatalog()
    this.refreshOnlineSignals()
  },

  onHide() {
    this.invalidateNutritionAI()
    this._pageVisible = false
    this._signalsTask = null
    this.stopDecision(true)
  },

  onUnload() {
    this.invalidateNutritionAI()
    this._pageVisible = false
    this._catalogDisposed = true
    this.stopDecision(false)
  },

  loadLocalState() {
    this.invalidateNutritionAI()
    const settings = getSettings()
    const catalog = getRecipeCatalog()
    const allFoods = presentFoods(catalog.foods)
    const savedFilters = { ...readObject(KEYS.filters) }
    delete savedFilters.budget
    const filters = {
      ...getDefaultFilters(settings),
      ...savedFilters,
      mode: normalizeRecommendationMode(savedFilters.mode),
      people: Math.max(1, Math.min(MAX_PEOPLE, Number(savedFilters.people || settings.defaultPeople || 1)))
    }
    if (filters.mode === 'fat-loss') filters.people = 1
    writeStorage(KEYS.filters, filters)

    const preferences = normalizePreferences(readObject(KEYS.preferences))
    const bodyProfile = normalizeBodyProfile(readObject(KEYS.bodyProfile))
    const bodyPlan = estimateNutritionPlan(bodyProfile)
    const personalizedMeal = bodyPlan.status === 'ready' ? nutritionRulesForMeal(bodyPlan, filters.mealTime) : null
    const nutritionRules = personalizedMeal || DEFAULT_NUTRITION_RULES

    const previousFood = this.data.currentFood ? this._selectedFood || this.data.currentFood : null
    const refreshedFood = previousFood
      ? allFoods.find(food => String(food.id) === String(previousFood.id))
      : null
    const resultStillMatches = refreshedFood && decisionProfile(refreshedFood) === decisionProfile(previousFood)
      && JSON.stringify(preferences) === JSON.stringify(this.data.preferences)
      && JSON.stringify(nutritionRules) === JSON.stringify(this.data.nutritionRules)
      && JSON.stringify(bodyProfile) === JSON.stringify(this.data.bodyProfile)
      && (settings.weightedFeedback !== false) === this.data.weightedFeedback
      && (!previousFood.recommendation || previousFood.recommendation.mode === filters.mode)
      && getRecommendationCandidates([refreshedFood], filters, [], 0, null, preferences, nutritionRules).candidates.length > 0

    this._allFoods = allFoods
    this._selectedFood = resultStillMatches ? { ...refreshedFood, recommendation: previousFood.recommendation || null } : null
    this.setData({
      catalogSourceLabel: catalog.sourceLabel,
      catalogNotice: catalog.notice,
      catalogConnected: catalog.connected,
      catalogCachedAt: catalog.cachedAt,
      filters,
      selectedMode: RECOMMENDATION_MODES.find(mode => mode.key === filters.mode),
      preferences,
      preferenceInputs: preferenceInputs(preferences),
      preferenceSummary: preferenceSummary(preferences),
      favoritesCount: getFavorites().filter(id => allFoods.some(food => idKey(food.id) === idKey(id))).length,
      nutritionRules,
      bodyProfile,
      bodyInputs: { ...bodyProfile },
      bodyPlan,
      personalizedMeal,
      bodyProfileExpanded: false,
      bodyProfileEditing: bodyPlan.status !== 'ready',
      bodyProfileDirty: false,
      bodyInputError: '',
      isPersonalNutritionReady: bodyPlan.status === 'ready',
      nutritionMealSuggestion: null,
      nutritionDayPlan: null,
      goalChatPreview: null,
      recentDays: Number(settings.avoidRecentDays) || 0,
      weightedFeedback: settings.weightedFeedback !== false,
      currentFood: displayFood(this._selectedFood),
      showRecipeDetails: false, recipeDetails: null, showRecommendationDetails: false,
      isFavorite: resultStillMatches ? isFavorite(refreshedFood.id) : false,
      decisionStage: resultStillMatches ? this.data.decisionStage : 'idle',
      resultConfirmed: resultStillMatches ? this.data.resultConfirmed : false,
      feedbackLocked: false
    })
    this.updateCandidateCount()
  },

  applyRecipeCatalog(catalog) {
    this.invalidateNutritionAI()
    const allFoods = presentFoods(catalog.foods)
    const previousFood = this.data.currentFood ? this._selectedFood || this.data.currentFood : null
    const refreshedFood = previousFood && allFoods.find(food => String(food.id) === String(previousFood.id))
    const keepResult = refreshedFood && decisionProfile(refreshedFood) === decisionProfile(previousFood) &&
      getRecommendationCandidates([refreshedFood], this.data.filters, [], 0, null, this.data.preferences, this.data.nutritionRules).candidates.length > 0
    const running = ['countdown', 'rolling'].includes(this.data.decisionStage)
    this.stopDecision(false)
    this._allFoods = allFoods
    this._selectedFood = keepResult && !running ? { ...refreshedFood, recommendation: previousFood.recommendation || null } : null
    this.setData({
      catalogSourceLabel: catalog.sourceLabel,
      catalogNotice: catalog.notice,
      catalogConnected: catalog.connected,
      catalogCachedAt: catalog.cachedAt,
      favoritesCount: getFavorites().filter(id => allFoods.some(food => idKey(food.id) === idKey(id))).length,
      currentFood: displayFood(this._selectedFood),
      showRecipeDetails: false, recipeDetails: null, showRecommendationDetails: false,
      decisionStage: keepResult && !running ? this.data.decisionStage : 'idle',
      isFavorite: keepResult && !running ? isFavorite(refreshedFood.id) : false,
      resultConfirmed: keepResult && !running ? this.data.resultConfirmed : false,
      feedbackLocked: false,
      nutritionMealSuggestion: null,
      nutritionDayPlan: null
    })
    this.updateCandidateCount()
  },

  refreshRecipeCatalog(explicit = false) {
    const context = api.captureContext()
    const pending = this._catalogRequest
    if (pending && pending.context.base === context.base && pending.context.epoch === context.epoch) return pending.promise
    const task = { context }
    this._catalogRequest = task
    this.setData({ catalogLoading: true })
    this.updateHomePresentation()
    task.promise = (async () => {
      try {
        const catalog = await syncRecipeCatalog({ explicit })
        api.assertContext(context)
        if (catalog && !this._catalogDisposed) this.applyRecipeCatalog(catalog)
      } catch (error) {
        if (!this._catalogDisposed && this._catalogRequest === task) {
          const offline = /^无法连接菜谱服务/.test(error.message || '')
          const catalog = getRecipeCatalog({ offline })
          if (!offline && error.code !== 'CLOUD_CONTEXT_CHANGED') catalog.notice = `同步未完成：${error.message || '请稍后重试'}。${catalog.connected ? '当前显示上次成功同步的菜谱。' : catalog.notice}`
          this.applyRecipeCatalog(catalog)
          if (explicit) api.showError(error)
        }
      } finally {
        if (this._catalogRequest === task) {
          this._catalogRequest = null
          if (!this._catalogDisposed) { this.setData({ catalogLoading: false }); this.updateHomePresentation() }
        }
      }
    })()
    return task.promise
  },

  async onConnectRecipeCatalog() { await this.refreshRecipeCatalog(true); return this.refreshOnlineSignals() },
  async onRefreshRecipeCatalog() { await this.refreshRecipeCatalog(true); return this.refreshOnlineSignals() },

  clearChangedOnlineContext() {
    if (!this._onlineSignalContext) return
    try { api.assertContext(this._onlineSignalContext) }
    catch (_) { this._onlineSignals = null; this._onlineSignalContext = null; this.setData({ onlineSignalsReady: false }) }
  },

  effectivePreferences() {
    this.clearChangedOnlineContext()
    const local = this.data.preferences
    const online = this._onlineSignals && this._onlineSignals.preferences
    return online ? normalizePreferences({ ...local, cuisines: [...local.cuisines, ...(online.cuisines || [])],
      excludeIngredients: [...local.excludeIngredients, ...allergyIngredientRules(online.allergies || [])] }) : local
  },

  accountConstraintsReady() {
    this.clearChangedOnlineContext()
    const state = recommendationService.accountConstraintState()
    if (!state.required) return true
    const signals = this._onlineSignals
    return Boolean(state.usable && signals && signals.owner === state.owner && signals.sessionExpiresAt === state.sessionExpiresAt)
  },

  eligibleFoods(foods = this._allFoods || []) {
    this.clearChangedOnlineContext()
    if (!this.accountConstraintsReady()) return []
    const online = this._onlineSignals
    if (!online) return foods
    return foods.filter(food => accountAllowsRecipe(food, online.preferences) && !(online.dislikeCounts[idKey(food.id)] > 0))
  },

  refreshOnlineSignals() {
    const context = api.captureContext()
    if (!recommendationService.canUseOnline(context)) {
      this.setData({ onlineSignalsLoading: false })
      this.updateHomePresentation()
      return Promise.resolve(null)
    }
    if (this._signalsTask && this._signalsTask.context.base === context.base && this._signalsTask.context.epoch === context.epoch) return this._signalsTask.promise
    const task = { context }
    this._signalsTask = task
    this.setData({ onlineSignalsLoading: true })
    this.updateHomePresentation()
    task.promise = (async () => {
      try {
        const signals = await recommendationService.loadOnlineSignals({ context })
        api.assertContext(context)
        if (!signals || this._catalogDisposed || this._pageVisible === false || this._signalsTask !== task) return null
        if (JSON.stringify(this._onlineSignals && [this._onlineSignals.owner, this._onlineSignals.preferences, this._onlineSignals.dislikeCounts]) !==
          JSON.stringify([signals.owner, signals.preferences, signals.dislikeCounts])) this.invalidateNutritionAI()
        this._onlineSignals = signals
        this._onlineSignalContext = context
        this._onlineSignalError = null
        this.setData({ onlineSignalsReady: true, favoritesCount: getFavorites().filter(id => (this._allFoods || []).some(food => idKey(food.id) === idKey(id))).length,
          isFavorite: this.data.currentFood ? isFavorite(this.data.currentFood.id) : false })
        this.updateCandidateCount()
        const current = this._selectedFood || this.data.currentFood
        if (current && !this.eligibleFoods([current]).length) { this.stopDecision(false); this._selectedFood = null; this.setData({ currentFood: null, decisionStage: 'idle' }) }
        return signals
      } catch (error) {
        if (recommendationService.isBlockingError(error) && this._pageVisible !== false && !this._catalogDisposed) {
          this.invalidateNutritionAI()
          this._onlineSignalError = error
          this._onlineSignals = null
          this.setData({ onlineSignalsReady: false, recommendationNotice: '登录状态已更新，请重新登录后继续选餐。' })
        }
        return null
      } finally {
        if (this._signalsTask === task) {
          this._signalsTask = null
          if (!this._catalogDisposed) { this.setData({ onlineSignalsLoading: false }); this.updateHomePresentation() }
        }
      }
    })()
    return task.promise
  },

  onOpenRecommendedRecipe() {
    const food = this.data.currentFood
    if (!food || !food.recipeId || food.catalogBase !== api.getBaseUrl()) return
    wx.navigateTo({ url: `/pages/recipe-detail/recipe-detail?id=${food.recipeId}&people=${Math.min(20, this.data.filters.people)}` })
  },

  updateCandidateCount(allFoods = this._allFoods || [], filters = this.data.filters) {
    const accountConstraintsBlocked = !this.accountConstraintsReady()
    const accountConstraintsNotice = accountConstraintsBlocked ? '暂时无法确认你的过敏和忌口，请联网重试后再选餐。' : ''
    const staleConstraintNotice = !accountConstraintsBlocked && this.data.accountConstraintsNotice && this.data.recommendationNotice === this.data.accountConstraintsNotice
    this.setData({ accountConstraintsBlocked, accountConstraintsNotice, ...(staleConstraintNotice ? { recommendationNotice: '' } : {}) })
    if (accountConstraintsBlocked) {
      this.invalidateNutritionAI()
      if (['countdown', 'rolling'].includes(this.data.decisionStage)) this.stopDecision(false)
      this._selectedFood = null
      this.setData({ candidateCount: 0, nutritionExcludedCount: 0, nutritionMissingCount: 0, ingredientExcludedCount: 0,
        currentFood: null, decisionStage: this.data.decisionStage === 'loading' ? 'loading' : 'idle',
        nutritionMealSuggestion: null, nutritionDayPlan: null, recommendationNotice: accountConstraintsNotice })
      this.updateHomePresentation()
      return
    }
    const bodyPlan = estimateNutritionPlan(this.data.bodyProfile)
    const personalizedMeal = bodyPlan.status === 'ready' ? nutritionRulesForMeal(bodyPlan, filters.mealTime) : null
    const isPersonalNutritionReady = bodyPlan.status === 'ready' && !this.data.bodyProfileDirty && !this.data.bodyProfileEditing
    this.setData({ bodyPlan, personalizedMeal, nutritionRules: personalizedMeal || DEFAULT_NUTRITION_RULES, isPersonalNutritionReady })
    if (filters.mode === 'fat-loss' && !isPersonalNutritionReady) {
      this.setData({ candidateCount: 0, nutritionExcludedCount: 0, nutritionMissingCount: 0, ingredientExcludedCount: 0 })
      this.updateHomePresentation()
      return
    }
    const settings = getSettings()
    const result = getRecommendationCandidates(this.eligibleFoods(allFoods), filters, catalogHistory(), settings.avoidRecentDays, null, this.effectivePreferences(), this.data.nutritionRules)
    this.setData({ candidateCount: result.candidates.length, nutritionExcludedCount: result.excludedNutritionCount || 0, nutritionMissingCount: result.excludedMissingNutritionCount || 0, ingredientExcludedCount: result.excludedIngredientCount || 0 })
    this.updateHomePresentation()
  },

  applyFilters(patch) {
    this.invalidateNutritionAI()
    this.stopDecision(false)
    const filters = { ...this.data.filters, ...patch }
    const modeChanged = filters.mode !== this.data.filters.mode
    if (filters.mode === 'fat-loss') filters.people = 1
    writeStorage(KEYS.filters, filters)
    this.setData({
      filters,
      ...(modeChanged ? { bodyProfileExpanded: false } : {}),
      selectedMode: RECOMMENDATION_MODES.find(mode => mode.key === filters.mode),
      currentFood: null,
      decisionStage: 'idle',
      resultConfirmed: false,
      showRecommendationDetails: false,
      showRecipeDetails: false,
      recipeDetails: null,
      nutritionMealSuggestion: null,
      nutritionDayPlan: null
    })
    this.updateCandidateCount(this._allFoods || [], filters)
  },

  onModeTap(e) {
    const mode = e.currentTarget.dataset.value
    if (!RECOMMENDATION_MODES.some(item => item.key === mode)) return
    this.applyFilters({ mode })
  },

  onPreferenceInput(e) {
    const field = e.currentTarget.dataset.field
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_PREFERENCES, field)) return
    this.invalidateNutritionAI()
    this.setData({ preferenceInputs: { ...this.data.preferenceInputs, [field]: e.detail.value } })
  },

  onTogglePreferences() {
    this.setData({ preferenceExpanded: !this.data.preferenceExpanded })
  },
  onSavePreferences() {
    const preferences = normalizePreferences(Object.fromEntries(Object.entries(this.data.preferenceInputs).map(([key, value]) => [key, splitTags(value)])))
    writeStorage(KEYS.preferences, preferences)
    this.setData({ preferences, preferenceInputs: preferenceInputs(preferences), preferenceSummary: preferenceSummary(preferences) })
    this.applyFilters({})
    wx.showToast({ title: '口味与忌口已保存', icon: 'none' })
  },

  onBodyInput(e) {
    const field = e.currentTarget.dataset.field
    if (!['heightCm', 'weightKg', 'age', 'targetWeightKg'].includes(field)) return
    this.invalidateNutritionAI()
    this.setData({ bodyInputs: { ...this.data.bodyInputs, [field]: e.detail.value }, bodyProfileDirty: true, bodyInputError: '', goalChatPreview: null })
    if (this.data.filters.mode === 'fat-loss') this.applyFilters({})
  },

  onBodyOption(e) {
    const { field, value } = e.currentTarget.dataset
    const options = { sex: SEX_OPTIONS, activityLevel: ACTIVITY_OPTIONS, goal: GOAL_OPTIONS, specialStatus: SPECIAL_STATUS_OPTIONS }
    if (!options[field] || !options[field].some(option => option.key === value)) return
    this.invalidateNutritionAI()
    this.setData({ bodyInputs: { ...this.data.bodyInputs, [field]: value }, bodyProfileDirty: true, bodyInputError: '', goalChatPreview: null })
    if (this.data.filters.mode === 'fat-loss') this.applyFilters({})
  },

  onSaveBodyProfile() {
    const validation = validateBodyProfile(this.data.bodyInputs)
    const plan = estimateNutritionPlan(this.data.bodyInputs)
    if (!validation.valid || plan.status !== 'ready') {
      this.setData({ bodyInputError: validation.message || plan.notice || '请核对身体资料', bodyProfileDirty: true, bodyProfileEditing: true, bodyProfileExpanded: true })
      this.updateCandidateCount()
      return
    }
    const bodyProfile = normalizeBodyProfile(this.data.bodyInputs)
    writeStorage(KEYS.bodyProfile, bodyProfile)
    this.setData({ bodyProfile, bodyInputs: { ...bodyProfile }, bodyProfileDirty: false, bodyProfileEditing: false, bodyInputError: '', goalChatPreview: null })
    this.applyFilters({})
    wx.showToast({ title: '资料已保存，目标已更新', icon: 'none' })
  },

  onEditBodyProfile() {
    this.setData({ bodyProfileEditing: true, bodyProfileExpanded: true, bodyInputs: { ...this.data.bodyProfile }, bodyProfileDirty: false, bodyInputError: '' })
    this.applyFilters({})
  },

  onCancelBodyEdit() {
    this.invalidateNutritionAI()
    this.setData({ bodyInputs: { ...this.data.bodyProfile }, bodyProfileDirty: false, bodyProfileEditing: !this.data.bodyPlan || this.data.bodyPlan.status !== 'ready', bodyInputError: '', goalChatPreview: null })
    this.updateCandidateCount()
  },

  onClearBodyProfile() {
    wx.removeStorageSync(KEYS.bodyProfile)
    const bodyProfile = normalizeBodyProfile({})
    this.setData({ bodyProfile, bodyInputs: { ...bodyProfile }, bodyProfileDirty: false, bodyProfileEditing: true, bodyInputError: '', goalChatPreview: null, goalChatMessage: '', goalChatVisible: false })
    this.applyFilters({})
    wx.showToast({ title: '身体资料已清除', icon: 'none' })
  },

  nutritionWorkflowContext() {
    return {
      foods: this.eligibleFoods(this._allFoods || []),
      bodyProfile: this.data.bodyProfile,
      plan: this.data.bodyPlan,
      mealTime: this.data.personalizedMeal && this.data.personalizedMeal.mealTime || '午餐',
      preferences: this.effectivePreferences(),
      filters: { ...this.data.filters, people: 1 },
      currentFood: this.accountConstraintsReady() ? this.data.currentFood : null,
      history: catalogHistory(),
      avoidRecentDays: getSettings().avoidRecentDays,
      favorites: getFavorites(),
      dislikeCounts: getDislikeCounts()
    }
  },

  onBuildMealSuggestion() {
    if (!this.data.isPersonalNutritionReady) return
    if (!this.accountConstraintsReady()) { this.updateCandidateCount(); wx.showToast({ title: '请先联网核对账号饮食限制', icon: 'none' }); return }
    this.invalidateNutritionAI()
    this.setData({ nutritionMealSuggestion: buildMealSuggestion(this.nutritionWorkflowContext()) })
  },

  onBuildDayPlan() {
    if (!this.data.isPersonalNutritionReady) return
    if (!this.accountConstraintsReady()) { this.updateCandidateCount(); wx.showToast({ title: '请先联网核对账号饮食限制', icon: 'none' }); return }
    this.invalidateNutritionAI()
    this.setData({ nutritionDayPlan: buildDayPlan(this.nutritionWorkflowContext()) })
  },

  onToggleGoalChat() {
    this.setData({ goalChatVisible: !this.data.goalChatVisible })
  },

  onGoalChatInput(e) {
    this.invalidateNutritionAI()
    this.setData({ goalChatMessage: e.detail.value, goalChatPreview: null })
  },

  onAnalyzeGoalChat() {
    this.invalidateNutritionAI()
    const message = String(this.data.goalChatMessage || '').trim()
    if (!message) { wx.showToast({ title: '先说说你想调整什么', icon: 'none' }); return }
    const preview = parseBodyProfileMessage(message, this.data.bodyInputs)
    this.setData({ goalChatPreview: preview })
    if (!preview || !Object.keys(preview.updates || {}).length) wx.showToast({ title: preview && preview.summary || '暂未识别，请直接填写资料', icon: 'none' })
  },

  onApplyGoalChat() {
    const preview = this.data.goalChatPreview
    if (!preview || !Object.keys(preview.updates || {}).length) return
    this.invalidateNutritionAI()
    const bodyInputs = normalizeBodyProfile({ ...this.data.bodyInputs, ...preview.updates })
    this.setData({ bodyInputs, bodyProfileDirty: true, bodyProfileEditing: true, bodyProfileExpanded: true, bodyInputError: '', goalChatPreview: null })
    this.applyFilters({})
    wx.showToast({ title: '已填入，请核对后保存', icon: 'none' })
  },

  onToggleRecipeDetails() {
    if (this.data.decisionStage !== 'result' || !this.data.currentFood || !this.currentFoodMatchesSource()) return
    if (this.data.showRecipeDetails) { this.setData({ showRecipeDetails: false, recipeDetails: null }); return }
    const food = this._selectedFood
    if (!food || food.id !== this.data.currentFood.id || food.catalogBase !== this.data.currentFood.catalogBase) return
    const recipeDetails = Object.fromEntries(['ingredients', 'steps', 'preparations', 'notes'].map(field => [field,
      Array.isArray(food[field]) ? food[field].filter(value => typeof value === 'string' && value.trim()) : []]))
    this.setData({ showRecipeDetails: true, recipeDetails })
  },

  onToggleRecommendationDetails() {
    if (this.data.decisionStage !== 'result' || !this.data.currentFood || !this.currentFoodMatchesSource()) return
    this.setData({ showRecommendationDetails: !this.data.showRecommendationDetails })
  },

  onCategoryTap(e) {
    this.applyFilters({ category: e.currentTarget.dataset.value })
  },

  onSpicyTap(e) {
    this.applyFilters({ maxSpicy: e.currentTarget.dataset.value })
  },

  onDietTap(e) {
    this.applyFilters({ diet: e.currentTarget.dataset.value })
  },

  onMealTimeTap(e) {
    this.applyFilters({ mealTime: e.currentTarget.dataset.value })
  },

  onPeopleMinus() {
    if (this.data.filters.people <= 1) return
    this.applyFilters({ people: this.data.filters.people - 1 })
  },

  onPeoplePlus() {
    if (this.data.filters.people >= MAX_PEOPLE) return
    this.applyFilters({ people: this.data.filters.people + 1 })
  },

  onResetFilters() {
    const settings = getSettings()
    this.applyFilters(getDefaultFilters(settings))
  },

  onStartDecision() {
    this.invalidateNutritionAI()
    if (!this.data.catalogConnected) {
      wx.showToast({ title: '请先连接并同步菜谱库', icon: 'none' })
      return
    }
    if (this.data.filters.mode === 'fat-loss' && !this.data.isPersonalNutritionReady) {
      this.setData({ bodyProfileEditing: true, bodyProfileExpanded: true })
      wx.showToast({ title: '请先填写并保存身体资料', icon: 'none' })
      return
    }
    if (!this.accountConstraintsReady()) {
      this.updateCandidateCount()
      if (recommendationService.canUseOnline()) return this.startOnlineDecision(null, getSettings())
      wx.showToast({ title: '请先联网连接并核对账号饮食限制', icon: 'none' })
      return
    }
    if (this.data.candidateCount <= 0) return
    if (this.data.decisionStage === 'countdown' || this.data.decisionStage === 'rolling') return
    const settings = getSettings()
    const history = catalogHistory()
    const previousId = this.data.currentFood && this.data.currentFood.id
    const result = getRecommendationCandidates(
      this.eligibleFoods(),
      this.data.filters,
      history,
      settings.avoidRecentDays,
      previousId,
      this.effectivePreferences(),
      this.data.nutritionRules
    )

    // The common candidate helper can retain a sole current item. Re-selecting
    // it must be explicit, rather than pretending that another dish was found.
    result.candidates = result.candidates.filter(food => !previousId || idKey(food.id) !== idKey(previousId))
    if (!result.candidates.length) {
      if (previousId) {
        this.setData({ recommendationNotice: '当前条件下没有其他合格菜谱，请调整条件后再选。' })
        wx.showToast({ title: '没有其他合格菜谱，请调整条件', icon: 'none' })
        return
      }
      wx.showModal({
        title: '没找到合适的选项',
        content: this.data.filters.mode === 'fat-loss'
          ? '已上架菜谱暂未满足本餐条件。请在后台补充可核验的份量与营养资料，再同步菜谱。'
          : '当前条件过窄，试试调整辣度、荤素、人数或已保存的忌口。',
        showCancel: false
      })
      return
    }

    if (result.usedRecentFallback) {
      wx.showToast({ title: '候选都近期吃过，本次允许重复', icon: 'none' })
    }

    if (recommendationService.canUseOnline(api.captureContext())) return this.startOnlineDecision(previousId, settings)

    const target = selectRecommendation({
      foods: this._allFoods || [],
      candidates: result.candidates,
      mode: this.data.filters.mode,
      preferences: this.effectivePreferences(),
      nutritionRules: this.data.nutritionRules,
      favorites: getFavorites(),
      dislikeCounts: getDislikeCounts(),
      history,
      weightedFeedback: settings.weightedFeedback
    })
    if (!target) return
    target.recommendation.source = '本机推荐'
    this.setData({ recommendationNotice: '离线选餐：按已保存的口味和菜谱为你挑选。' })
    if (this.data.filters.mode === 'fat-loss') {
      target.recommendation.reason = `按你的${this.data.personalizedMeal.mealTime}预算 ${this.data.personalizedMeal.mealEnergyKcal} 千卡筛选。${target.recommendation.reason}；菜肴需搭配主食和蔬菜组成完整一餐。`
    }
    if (this.data.filters.mode === 'random') this.beginCountdown(result.candidates, target)
    else {
      this.stopDecision(false)
      this._selectedFood = target
      this.setData({ currentFood: displayFood(target), decisionStage: 'result', isFavorite: isFavorite(target.id), resultConfirmed: false, feedbackLocked: false, showRecommendationDetails: false, showRecipeDetails: false, recipeDetails: null, decisionCandidateCount: result.candidates.length, nutritionMealSuggestion: null })
    }
  },

  async startOnlineDecision(previousId, settings) {
    this.stopDecision(false)
    const context = api.captureContext()
    const ticket = { context }
    this._decisionRequest = ticket
    this.setData({ decisionStage: 'loading', currentFood: null, showRecipeDetails: false, recipeDetails: null, showRecommendationDetails: false, recommendationNotice: '正在结合账号偏好与反馈推荐…' })
    const active = () => {
      if (this._decisionRequest !== ticket || this._pageVisible === false || this._catalogDisposed) return false
      try { api.assertContext(context); return true } catch (_) { return false }
    }
    try {
      await this.refreshOnlineSignals()
      if (!active()) return
      if (this._onlineSignalError) throw this._onlineSignalError
      if (!recommendationService.canUseOnline(context)) throw new Error('登录状态已改变，请重新连接菜谱服务')
      if (!this.accountConstraintsReady()) throw new Error('暂未确认账号饮食限制，请联网核对后再推荐')
      const result = getRecommendationCandidates(this.eligibleFoods(), this.data.filters, catalogHistory(), settings.avoidRecentDays,
        previousId, this.effectivePreferences(), this.data.nutritionRules)
      result.candidates = result.candidates.filter(food => !previousId || idKey(food.id) !== idKey(previousId))
      if (!result.candidates.length && previousId) throw new Error('当前条件下没有其他合格菜谱，请调整条件后再选')
      const response = await recommendationService.requestRecommendation({ context, mode: this.data.filters.mode, candidates: result.candidates,
        localPreferences: this.data.preferences, nutritionRules: this.data.filters.mode === 'fat-loss' ? this.data.nutritionRules : undefined,
        weightedFeedback: settings.weightedFeedback, avoidRecentDays: settings.avoidRecentDays, excludeId: previousId })
      if (!active()) return
      let target
      if (response === null) {
        target = selectRecommendation({ foods: this._allFoods || [], candidates: result.candidates, mode: this.data.filters.mode,
          preferences: this.effectivePreferences(), nutritionRules: this.data.nutritionRules, favorites: getFavorites(),
          dislikeCounts: getDislikeCounts(), history: catalogHistory(), weightedFeedback: settings.weightedFeedback })
        if (target) target.recommendation.source = '本机推荐'
        this.setData({ recommendationNotice: '暂时无法联网，正在为你离线选餐。' })
      } else if (response.item) {
        if (!result.candidates.some(food => food.recipeId === response.item.id)) throw new Error('推荐菜谱已更新，请重新同步')
        const food = presentFoods([recipeToFood(response.item, context.base)])[0]
        if (!accountAllowsRecipe(food, (this._onlineSignals && this._onlineSignals.preferences) || {}) ||
          !getRecommendationCandidates([food], this.data.filters, [], 0, null, this.effectivePreferences(), this.data.nutritionRules).candidates.length) {
          throw new Error('菜谱资料已更新，不再符合本次条件，请重新同步')
        }
        target = { ...food, recommendation: { mode: this.data.filters.mode, label: this.data.selectedMode.label,
          ...response.item.recommendation, algorithm: response.algorithm, reason: response.reason, scoreRows: response.scoreRows,
          source: '在线账号推荐', coldStart: response.coldStart } }
        this.setData({ recommendationNotice: response.notice || '已结合账号偏好、收藏与反馈推荐。' })
      } else this.setData({ recommendationNotice: response.notice || '账号偏好和当前筛选下暂无合格菜谱，请调整条件。' })
      if (!target) { this.setData({ currentFood: null, decisionStage: 'idle' }); return }
      if (this.data.filters.mode === 'random') this.beginCountdown(result.candidates, target)
      else {
        this._selectedFood = target
        this.setData({ currentFood: displayFood(target), decisionStage: 'result', isFavorite: isFavorite(target.id), resultConfirmed: false,
          feedbackLocked: false, showRecommendationDetails: false, showRecipeDetails: false, recipeDetails: null, decisionCandidateCount: response ? response.candidateCount : result.candidates.length, nutritionMealSuggestion: null })
      }
    } catch (error) {
      if (this._decisionRequest === ticket && this._pageVisible !== false && !this._catalogDisposed) {
        this._selectedFood = null
        this.setData({ currentFood: null, decisionStage: 'idle', recommendationNotice: error.message || '在线推荐未完成，请重试。' })
      }
    } finally { if (this._decisionRequest === ticket) this._decisionRequest = null }
  },

  beginCountdown(candidates, target) {
    this.stopDecision(false)
    this._selectedFood = null
    let countdown = DECISION_CONFIG.countdownStart
    this.setData({
      countdown,
      decisionStage: 'countdown',
      currentFood: null,
      resultConfirmed: false,
      showRecommendationDetails: false,
      showRecipeDetails: false,
      recipeDetails: null,
      decisionCandidateCount: candidates.length,
      rollingStep: 0,
      rollingTotal: DECISION_CONFIG.rollingSteps
    })
    this._countdownTimer = setInterval(() => {
      countdown -= 1
      if (countdown > 0) {
        this.setData({ countdown })
        return
      }
      clearInterval(this._countdownTimer)
      this._countdownTimer = null
      this.beginRolling(candidates, target)
    }, DECISION_CONFIG.countdownIntervalMs)
  },

  beginRolling(candidates, target) {
    const sequence = createRollingSequence(candidates, target, DECISION_CONFIG.rollingSteps)
    const totalSteps = sequence.length
    let step = 0
    const tick = () => {
      const currentFood = sequence[step]
      const isFinalStep = step >= totalSteps - 1

      if (isFinalStep) {
        this._rollingTimer = null
        this._selectedFood = target
        this.setData({
          currentFood: displayFood(target),
          decisionStage: 'result',
          isFavorite: isFavorite(target.id),
          resultConfirmed: false,
          feedbackLocked: false,
          showRecipeDetails: false, recipeDetails: null, showRecommendationDetails: false,
          rollingStep: totalSteps,
          rollingTotal: totalSteps
        })
        return
      }

      this.setData({
        currentFood: displayFood(currentFood),
        rollingStep: step + 1
      })
      step += 1
      this._rollingTimer = setTimeout(tick, getRollingDelay(step, totalSteps))
    }

    this.setData({
      decisionStage: 'rolling',
      currentFood: displayFood(sequence[0]),
      rollingStep: 1,
      rollingTotal: totalSteps
    })
    step = 1
    this._rollingTimer = setTimeout(tick, getRollingDelay(step, totalSteps))
  },

  stopDecision(resetStage = true) {
    this._decisionRequest = null
    if (this._countdownTimer) clearInterval(this._countdownTimer)
    if (this._rollingTimer) clearTimeout(this._rollingTimer)
    if (this._restartTimer) clearTimeout(this._restartTimer)
    this._countdownTimer = null
    this._rollingTimer = null
    this._restartTimer = null
    if (resetStage) {
      const decisionIsRunning = ['countdown', 'rolling', 'loading'].includes(this.data.decisionStage)
      const collapsed = { feedbackLocked: false, showRecipeDetails: false, recipeDetails: null, showRecommendationDetails: false }
      this.setData(decisionIsRunning
        ? { decisionStage: 'idle', currentFood: null, ...collapsed }
        : collapsed)
    }
  },

  onCancelDecision() {
    this.stopDecision(true)
    wx.showToast({ title: '已取消抽选', icon: 'none' })
  },

  onFavoriteTap() {
    if (!this.data.currentFood) return
    if (!this.currentFoodMatchesSource()) return
    if (this.data.feedbackSaving) return
    if (recommendationService.canUseOnline(api.captureContext())) return this.saveOnlineFeedback('favorite', this.data.isFavorite ? 0 : 1)
    const favorites = toggleFavorite(this.data.currentFood.id)
    const active = isFavorite(this.data.currentFood.id, favorites)
    this.setData({ isFavorite: active, favoritesCount: favorites.filter(id => (this._allFoods || []).some(food => idKey(food.id) === idKey(id))).length })
    wx.showToast({ title: active ? '已收藏' : '已取消收藏', icon: 'none' })
  },

  onDislikeTap() {
    if (!this.data.currentFood || this.data.feedbackLocked) return
    if (!this.currentFoodMatchesSource()) return
    if (this.data.feedbackSaving) return
    if (recommendationService.canUseOnline(api.captureContext())) return this.saveOnlineFeedback('dislike', 1)
    if (this._restartTimer) clearTimeout(this._restartTimer)
    this.setData({ feedbackLocked: true })
    addDislike(this.data.currentFood.id)
    wx.showToast({ title: '以后会减少推荐', icon: 'none' })
    this._restartTimer = setTimeout(() => {
      this._restartTimer = null
      this.setData({ feedbackLocked: false })
      this.onStartDecision()
    }, DECISION_CONFIG.dislikeRestartDelayMs)
  },

  onConfirmEat() {
    if (!this.data.currentFood || this.data.resultConfirmed) return
    const now = new Date()
    const food = this.data.currentFood
    if (food.catalogBase !== api.getBaseUrl()) {
      wx.showToast({ title: '服务地址已改变，请先同步菜谱', icon: 'none' })
      return
    }
    const people = this.data.filters.people
    const history = readArray(KEYS.history)
    const entry = {
      id: createLocalId('record'),
      foodId: food.id,
      catalogBase: food.catalogBase,
      name: food.name,
      category: food.category,
      emoji: food.emoji,
      recommendationMode: this.data.filters.mode,
      portion: food.portion || null,
      nutrition: food.nutrition || null,
      people,
      amount: null,
      confirmedAt: now.toISOString(),
      dateKey: toDateKey(now)
    }
    writeStorage(KEYS.history, [entry, ...history].slice(0, DECISION_CONFIG.historyLimit))
    this.setData({ resultConfirmed: true })
    wx.showToast({ title: '已记入今天', icon: 'success' })
    if (recommendationService.canUseOnline(api.captureContext())) recommendationService.recordFeedback(food.recipeId, 'cook', 1, { context: api.captureContext() })
      .catch(() => wx.showToast({ title: '本机已记录，在线记录未同步', icon: 'none' }))
  },

  async saveOnlineFeedback(type, value) {
    const food = this.data.currentFood, context = api.captureContext()
    this.setData({ feedbackSaving: true })
    try {
      const result = await recommendationService.recordFeedback(food.recipeId, type, value, { context })
      api.assertContext(context)
      if (this._catalogDisposed || this._pageVisible === false || !this.data.currentFood || this.data.currentFood.id !== food.id) return
      this.setData({ isFavorite: isFavorite(food.id), favoritesCount: getFavorites().filter(id => (this._allFoods || []).some(item => idKey(item.id) === idKey(id))).length })
      wx.showToast({ title: result.pending ? '已保存，联网后同步' : type === 'favorite' ? (value ? '已收藏' : '已取消收藏') : '已标记不想吃', icon: 'none' })
      if (type === 'dislike') { if (this._onlineSignals) this._onlineSignals.dislikeCounts[idKey(food.id)] = 1; this.updateCandidateCount(); this.onStartDecision() }
    } catch (error) { if (!this._catalogDisposed && this._pageVisible !== false) api.showError(error) }
    finally { if (!this._catalogDisposed) this.setData({ feedbackSaving: false }) }
  },

  currentFoodMatchesSource() {
    if (this.data.currentFood && this.data.currentFood.catalogBase === api.getBaseUrl()) return true
    this.stopDecision(true)
    this.loadLocalState()
    wx.showToast({ title: '服务地址已改变，请重新推荐', icon: 'none' })
    return false
  },

  onViewHistory() {
    wx.switchTab({ url: '/pages/history/history' })
  },

  onGoMenu() {
    wx.switchTab({ url: '/pages/menu/menu' })
  },

  onGoRecipes() {
    this.applyFilters({ mode: 'preference' })
  },

  onGoAssistant() {
    wx.navigateTo({ url: '/pages/assistant/assistant' })
  },

  onGoLab() {
    wx.navigateTo({ url: '/pages/recommendation-lab/recommendation-lab' })
  },

  onShareAppMessage() {
    const food = this.data.currentFood
    return {
      title: food ? `今天吃「${food.name}」，帮你决定好了！` : '今天吃什么？让转盘帮你决定',
      path: '/pages/index/index'
    }
  },

  onShareTimeline() {
    return {
      title: '今天吃什么？让转盘帮你决定'
    }
  }
})
