const { idKey, startOfDay } = require('./storage.js')
const { ingredientMatches, ingredientNames, hasExcludedIngredient: excludesIngredient } = require('./ingredient-matching.js')

const SPICY_OPTIONS = [
  { key: 'all', label: '不限' },
  { key: '0', label: '不辣' },
  { key: '1', label: '微辣' },
  { key: '2', label: '中辣' },
  { key: '3', label: '特辣' }
]

const DIET_OPTIONS = ['不限', '荤食', '素食']
const MEAL_TIME_OPTIONS = ['不限', '早餐', '午餐', '下午茶', '晚餐', '夜宵']
const FEEDBACK_WEIGHTS = Object.freeze({
  favoriteMultiplier: 1.8,
  dislikePenaltyStep: 1.5
})

const RECOMMENDATION_MODES = [
  { key: 'random', label: '随机推荐', description: '在符合条件的菜品中，结合收藏和不想吃记录加权抽选' },
  { key: 'preference', label: '喜好推荐', description: '根据口味、食材、菜系、收藏和近期选择记录排序' },
  { key: 'fat-loss', label: '减脂期推荐', description: '先填写身体资料，再按每日目标和本餐预算推荐' }
]
const DEFAULT_PREFERENCES = Object.freeze({
  tastes: Object.freeze([]), ingredients: Object.freeze([]),
  cuisines: Object.freeze([]), excludeIngredients: Object.freeze([])
})
// 这些是可编辑的每人一份菜品筛选值，不是每日摄入建议。
const DEFAULT_NUTRITION_RULES = Object.freeze({
  maxEnergyKcal: 600, minProteinG: 15, minFiberG: 3, maxSodiumMg: 800
})
const NUTRITION_FIELDS = ['energyKcal', 'proteinG', 'fatG', 'carbsG', 'fiberG', 'sodiumMg']
const HISTORY_LIMIT = 60
const HISTORY_MAX_DAYS = 90

function normalizeRecommendationMode(mode) {
  return RECOMMENDATION_MODES.some(item => item.key === mode) ? mode : 'random'
}

function normalizeTags(value) {
  return Array.isArray(value)
    ? [...new Set(value.filter(item => typeof item === 'string').map(item => item.trim()).filter(Boolean))]
    : []
}

function normalizePreferences(preferences = {}) {
  const source = preferences && typeof preferences === 'object' ? preferences : {}
  return {
    tastes: normalizeTags(source.tastes), ingredients: normalizeTags(source.ingredients),
    cuisines: normalizeTags(source.cuisines), excludeIngredients: normalizeTags(source.excludeIngredients)
  }
}

function normalizeNutritionRules(rules = {}) {
  const source = rules && typeof rules === 'object' ? rules : {}
  return Object.keys(DEFAULT_NUTRITION_RULES).reduce((result, key) => {
    const raw = source[key]
    const value = raw === '' || raw === null || raw === undefined || typeof raw === 'boolean' ? NaN : Number(raw)
    result[key] = Number.isFinite(value) && value >= 0 ? value : DEFAULT_NUTRITION_RULES[key]
    return result
  }, {})
}

function getDefaultFilters(settings = {}) {
  return {
    mode: 'random',
    category: '全部',
    maxSpicy: 'all',
    diet: '不限',
    mealTime: settings.defaultMealTime || '不限',
    people: Number(settings.defaultPeople) || 1
  }
}

function matchesFilters(food, filters = getDefaultFilters()) {
  if (!food || typeof food !== 'object') return false
  if (food.metadataFlags?.browseOnly === true) return false
  filters = { ...getDefaultFilters(), ...filters }
  if (filters.category !== '全部' && food.category !== filters.category) return false
  if (filters.maxSpicy !== 'all' && food.spicyLevel > Number(filters.maxSpicy)) return false
  if (filters.diet !== '不限' && food.dietType !== filters.diet) return false
  if (filters.mealTime !== '不限' && !(food.mealTimes || []).includes(filters.mealTime)) return false
  const people = Number(filters.people) || 1
  return food.minPeople <= people && food.maxPeople >= people
}

function recentFoodIds(history = [], days, now = new Date()) {
  const windowDays = Number(days)
  if (!Number.isFinite(windowDays) || windowDays <= 0) return new Set()
  const cutoff = startOfDay(now)
  cutoff.setDate(cutoff.getDate() - Math.floor(windowDays) + 1)
  return new Set((Array.isArray(history) ? history : [])
    .filter(item => item && new Date(item.confirmedAt || `${item.dateKey}T00:00:00`) >= cutoff)
    .map(item => idKey(item.foodId)))
}

function withRecentCandidates(matches, history, avoidRecentDays, currentFoodId) {
  if (currentFoodId !== undefined && currentFoodId !== null && matches.length > 1) {
    matches = matches.filter(food => idKey(food.id) !== idKey(currentFoodId))
  }
  const recent = recentFoodIds(history, avoidRecentDays)
  const fresh = matches.filter(food => !recent.has(idKey(food.id)))
  return {
    candidates: fresh.length ? fresh : matches,
    totalMatches: matches.length,
    usedRecentFallback: !fresh.length && matches.length > 0 && recent.size > 0
  }
}

function createCandidateSet(foods, filters, history, avoidRecentDays, currentFoodId) {
  return withRecentCandidates(foods.filter(food => matchesFilters(food, filters)), history, avoidRecentDays, currentFoodId)
}

function hasExcludedIngredient(food, preferences) {
  return excludesIngredient(food, preferences.excludeIngredients)
}

function getPerServingNutrition(food) {
  if (food && (food.metadataFlags?.nutritionReviewStatus === 'needs-recalculation' || food.metadataFlags?.nutritionEstimateDraft?.status === 'stale')) return null
  const portion = food && food.portion
  const nutrition = food && food.nutrition
  if (!portion || !nutrition || !Number.isFinite(portion.grams) || portion.grams <= 0 ||
      !Number.isFinite(portion.servings) || portion.servings <= 0 ||
      NUTRITION_FIELDS.some(key => !Number.isFinite(nutrition[key]) || nutrition[key] < 0)) return null
  const result = NUTRITION_FIELDS.reduce((values, key) => {
    values[key] = nutrition[key] / portion.servings
    return values
  }, {})
  result.grams = portion.grams / portion.servings
  result.energyDensityKcalPer100g = nutrition.energyKcal / portion.grams * 100
  if (!Number.isFinite(result.grams) || !Number.isFinite(result.energyDensityKcalPer100g) ||
      NUTRITION_FIELDS.some(key => !Number.isFinite(result[key]))) return null
  result.estimated = nutrition.estimated === true
  result.source = nutrition.source || ''
  return result
}

function matchesNutritionRules(food, nutritionRules) {
  if (!['主食', '菜肴'].includes(food.mealRole)) return false
  const nutrition = getPerServingNutrition(food)
  if (!nutrition) return false
  return nutrition.energyKcal > 0 && nutrition.energyKcal <= nutritionRules.maxEnergyKcal &&
    nutrition.proteinG >= nutritionRules.minProteinG &&
    nutrition.fiberG >= nutritionRules.minFiberG &&
    nutrition.sodiumMg <= nutritionRules.maxSodiumMg
}

function getRecommendationCandidates(foods, filters = getDefaultFilters(), history = [], avoidRecentDays = 0,
  currentFoodId, preferences = DEFAULT_PREFERENCES, nutritionRules = DEFAULT_NUTRITION_RULES) {
  const mode = normalizeRecommendationMode(filters.mode)
  const preference = normalizePreferences(preferences)
  const rules = normalizeNutritionRules(nutritionRules)
  let matches = foods.filter(food => matchesFilters(food, filters))
  const beforeIngredients = matches.length
  matches = matches.filter(food => !hasExcludedIngredient(food, preference))
  const excludedIngredientCount = beforeIngredients - matches.length
  let excludedNutritionCount = 0
  let excludedMissingNutritionCount = 0
  if (mode === 'fat-loss') {
    excludedMissingNutritionCount = matches.filter(food => !getPerServingNutrition(food)).length
    const beforeNutrition = matches.length
    matches = matches.filter(food => matchesNutritionRules(food, rules))
    excludedNutritionCount = beforeNutrition - matches.length
  }
  // 仅近期回避可回退；营养与忌口筛选在回退之前完成，始终保持有效。
  return {
    ...withRecentCandidates(matches, history, avoidRecentDays, currentFoodId),
    excludedIngredientCount, excludedNutritionCount, excludedMissingNutritionCount, mode
  }
}

function feedbackWeight(food, favorites, dislikeCounts) {
  const key = idKey(food.id)
  const favoriteBoost = favorites.has(key) ? FEEDBACK_WEIGHTS.favoriteMultiplier : 1
  const dislike = Number(dislikeCounts[key] || 0)
  const count = Number.isFinite(dislike) && dislike > 0 ? Math.min(dislike, 20) : 0
  return favoriteBoost / (1 + count * FEEDBACK_WEIGHTS.dislikePenaltyStep)
}

function randomFraction(random) {
  const value = Number(random())
  return Number.isFinite(value) ? Math.max(0, Math.min(1 - Number.EPSILON, value)) : 0
}

function weightedPick(foods, favorites = [], dislikeCounts = {}, weightedFeedback = true, random = Math.random) {
  if (!foods.length) return null
  if (!weightedFeedback) return foods[Math.floor(randomFraction(random) * foods.length)]
  const favoriteKeys = new Set(favorites.map(idKey))
  const weighted = foods.map(food => {
    // 权重 = 收藏加成 ÷ (1 + 不想吃次数 × 每次降权幅度)。
    // 最后在全部权重的累积区间上投放一个随机点，保留低权重项的少量出现机会。
    return { food, weight: feedbackWeight(food, favoriteKeys, dislikeCounts) }
  })
  const total = weighted.reduce((sum, item) => sum + item.weight, 0)
  let target = randomFraction(random) * total
  for (const item of weighted) {
    target -= item.weight
    if (target <= 0) return item.food
  }
  return weighted[weighted.length - 1].food
}

function matchedTags(foodTags, preferredTags, ingredients = false) {
  return preferredTags.filter(tag => foodTags.some(item => ingredients ? ingredientMatches(item, tag) : item === tag))
}

function buildHistorySignals(foods, history, now) {
  const foodMap = new Map(foods.map(food => [idKey(food.id), food]))
  const groups = new Map()
  const nowTime = new Date(now).getTime()
  const entries = (Array.isArray(history) ? history : []).filter(Boolean).map(item => ({
    item, timestamp: new Date(item.confirmedAt || `${item.dateKey}T00:00:00`).getTime()
  })).filter(entry => Number.isFinite(entry.timestamp) && entry.timestamp <= nowTime &&
    nowTime - entry.timestamp <= HISTORY_MAX_DAYS * 86400000)
    .sort((a, b) => b.timestamp - a.timestamp).slice(0, HISTORY_LIMIT)
  entries.forEach(({ item, timestamp }) => {
    const food = foodMap.get(idKey(item.foodId))
    if (!food) return
    const ageDays = (nowTime - timestamp) / 86400000
    const key = idKey(food.id)
    const existing = groups.get(key) || { food, weight: 0 }
    // 最多 60 条、90 天内，30 天半衰期；单道菜的累计权重最多 3。
    existing.weight = Math.min(3, existing.weight + Math.pow(0.5, ageDays / 30))
    groups.set(key, existing)
  })
  return [...groups.values()]
}

function tagSimilarity(a, b) {
  const left = normalizeTags(a)
  const right = normalizeTags(b)
  if (!left.length || !right.length) return 0
  const intersection = left.filter(tag => right.includes(tag)).length
  return intersection / (left.length + right.length - intersection)
}

function preferenceScore(food, preferences, favorites, dislikeCounts, historySignals) {
  const tastes = matchedTags(normalizeTags(food.tastes), preferences.tastes)
  const ingredients = matchedTags(ingredientNames(food), preferences.ingredients, true)
  const cuisine = preferences.cuisines.includes(food.cuisine)
  const favorite = favorites.has(idKey(food.id))
  const tasteScore = preferences.tastes.length ? 30 * tastes.length / preferences.tastes.length : 0
  const ingredientScore = preferences.ingredients.length ? 30 * ingredients.length / preferences.ingredients.length : 0
  const cuisineScore = cuisine ? 20 : 0
  const favoriteScore = favorite ? 12 : 0
  const totalHistoryWeight = historySignals.reduce((sum, entry) => sum + entry.weight, 0)
  const historyScore = totalHistoryWeight ? 8 * historySignals.reduce((sum, entry) => {
    const similarity = 0.35 * tagSimilarity(food.tastes, entry.food.tastes) +
      0.4 * tagSimilarity(food.ingredients, entry.food.ingredients) +
      (food.cuisine && food.cuisine === entry.food.cuisine ? 0.25 : 0)
    return sum + similarity * entry.weight
  }, 0) / Math.max(1, totalHistoryWeight) : 0
  const rawDislike = Number(dislikeCounts[idKey(food.id)] || 0)
  const dislikeScore = Number.isFinite(rawDislike) ? -Math.min(20, Math.max(0, rawDislike) * 4) : 0
  const scoreRows = [
    { label: '口味匹配', value: tasteScore }, { label: '食材匹配', value: ingredientScore },
    { label: '菜系匹配', value: cuisineScore }, { label: '收藏加分', value: favoriteScore },
    { label: '近期选择偏好', value: historyScore }, { label: '不想吃降分', value: dislikeScore }
  ].map(row => ({ ...row, value: Math.round(row.value * 10) / 10 }))
  const reasons = []
  if (tastes.length) reasons.push(`符合${tastes.join('、')}口味`)
  if (ingredients.length) reasons.push(`含你喜欢的${ingredients.join('、')}`)
  if (cuisine) reasons.push(`属于你喜欢的${food.cuisine}`)
  if (favorite) reasons.push('你已收藏这道菜')
  if (historyScore > 0) reasons.push('与近期选择的菜品相似')
  return {
    score: tasteScore + ingredientScore + cuisineScore + favoriteScore + historyScore + dislikeScore,
    scoreRows, reason: reasons.join('；') || '暂无直接匹配的偏好，按反馈和稳定顺序选择'
  }
}

function nutritionScore(nutrition) {
  const clamp = value => Math.max(0, Math.min(1, value))
  // 蛋白质和纤维贡献有限；同时考虑每 100 克能量和钠，避免只追求低热量。
  const scoreRows = [
    { label: '蛋白质评分', value: 40 * clamp(nutrition.proteinG / 30) },
    { label: '膳食纤维评分', value: 25 * clamp(nutrition.fiberG / 8) },
    { label: '能量密度评分', value: 20 * clamp((300 - nutrition.energyDensityKcalPer100g) / 250) },
    { label: '钠含量评分', value: 15 * clamp(1 - nutrition.sodiumMg / 1000) }
  ]
  return {
    score: scoreRows.reduce((sum, row) => sum + row.value, 0),
    scoreRows: scoreRows.map(row => ({ ...row, value: Math.round(row.value * 10) / 10 }))
  }
}

function selectRecommendation({ foods = [], candidates, mode = 'random', preferences = DEFAULT_PREFERENCES,
  nutritionRules = DEFAULT_NUTRITION_RULES, favorites = [], dislikeCounts = {}, history = [],
  weightedFeedback = true, random = Math.random, now = new Date() } = {}) {
  const normalizedMode = normalizeRecommendationMode(mode)
  const preference = normalizePreferences(preferences)
  const rules = normalizeNutritionRules(nutritionRules)
  // 即使调用者绕过候选生成器，也不能推荐含忌口或未满足营养规则的菜品。
  const pool = (Array.isArray(candidates) ? candidates : foods).filter(food => food &&
    !hasExcludedIngredient(food, preference) && (normalizedMode !== 'fat-loss' || matchesNutritionRules(food, rules)))
  if (!pool.length) return null
  const modeLabel = RECOMMENDATION_MODES.find(item => item.key === normalizedMode).label
  const favoriteKeys = new Set(favorites.map(idKey))
  const signals = buildHistorySignals(foods.length ? foods : pool, history, now)
  const scored = normalizedMode === 'random' ? [] : pool.map((food, index) => ({ food, index, fit: preferenceScore(food, preference, favoriteKeys, dislikeCounts, signals) }))
  const hasSignals = scored.some(({ fit }) => fit.score !== 0 || fit.scoreRows.some(row => row.value !== 0))
  if (normalizedMode === 'random' || (normalizedMode === 'preference' && !hasSignals)) {
    const food = weightedPick(pool, favorites, dislikeCounts, weightedFeedback, random)
    const weight = weightedFeedback ? feedbackWeight(food, favoriteKeys, dislikeCounts) : 1
    const coldStart = normalizedMode === 'preference'
    return { ...food, recommendation: {
      mode: normalizedMode, label: modeLabel, coldStart,
      reason: coldStart ? (preference.tastes.length + preference.ingredients.length + preference.cuisines.length
        ? '当前候选未匹配已设置的口味、食材或菜系，且暂无有效反馈信号，先随机探索；可补全菜谱资料或调整偏好'
        : '暂无可用的口味、收藏或近期选择匹配信号，先随机探索；设置偏好后会按匹配度排序') :
        weightedFeedback ? '在符合筛选和忌口条件的菜品中抽选，收藏增加机会，不想吃记录减少机会' : '在符合筛选和忌口条件的菜品中等概率抽选',
      score: Math.round(weight * 1000) / 1000, scoreRows: [{ label: '抽选权重', value: Math.round(weight * 1000) / 1000 }]
    } }
  }
  const ranked = scored.map(({ food, index, fit }) => {
    if (normalizedMode === 'preference') return { food, index, primaryScore: fit.score, secondaryScore: 0,
      recommendation: { mode: normalizedMode, label: modeLabel, coldStart: false, ...fit } }
    const nutrition = getPerServingNutrition(food)
    const score = nutritionScore(nutrition)
    return { food, index, primaryScore: score.score, secondaryScore: fit.score,
      recommendation: { mode: normalizedMode, label: modeLabel, coldStart: false, ...score,
        preferenceScore: fit.score, perServingNutrition: nutrition, rules,
        reason: `每人一份约 ${Math.round(nutrition.energyKcal)} 千卡，蛋白质 ${nutrition.proteinG.toFixed(1)} 克、膳食纤维 ${nutrition.fiberG.toFixed(1)} 克；符合你设置的营养条件` } }
  }).sort((a, b) => b.primaryScore - a.primaryScore || b.secondaryScore - a.secondaryScore || a.index - b.index)
  const winner = ranked[0]
  return { ...winner.food, recommendation: winner.recommendation }
}

module.exports = {
  SPICY_OPTIONS,
  DIET_OPTIONS,
  MEAL_TIME_OPTIONS,
  FEEDBACK_WEIGHTS,
  RECOMMENDATION_MODES,
  DEFAULT_PREFERENCES,
  DEFAULT_NUTRITION_RULES,
  normalizeRecommendationMode,
  normalizePreferences,
  normalizeNutritionRules,
  getDefaultFilters,
  matchesFilters,
  recentFoodIds,
  createCandidateSet,
  weightedPick,
  getPerServingNutrition,
  getRecommendationCandidates,
  selectRecommendation
}
