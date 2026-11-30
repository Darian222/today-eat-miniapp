import { createRequire } from 'node:module'
import { allRecipes, behaviorRows, getPreference } from './database.js'
import { rankRecipes, recordRecommendations, stateFor } from './recommender.js'
import { HttpError, object, integer, strings } from './validation.js'

const require = createRequire(import.meta.url)
const { ingredientNames, ingredientMatches, hasExcludedIngredient } = require('../../utils/ingredient-matching.js')
const { accountAllowsRecipe } = require('../../utils/account-constraints.js')
const { getPerServingNutrition } = require('../../utils/recommendation.js')
const MODES = { random: '随机推荐', preference: '喜好推荐', 'fat-loss': '减脂期推荐' }
const RULE_FIELDS = ['maxEnergyKcal', 'minProteinG', 'minFiberG', 'maxSodiumMg']

export function unifiedInput(input) {
  object(input)
  if (!Object.hasOwn(MODES, input.mode)) throw new HttpError(400, '推荐模式不正确')
  if (!Array.isArray(input.candidateIds) || input.candidateIds.length > 5000 ||
      input.candidateIds.some(id => !Number.isSafeInteger(id) || id < 1 || id > 2147483647) ||
      new Set(input.candidateIds).size !== input.candidateIds.length) throw new HttpError(400, '候选须为最多5000个不重复的有效菜谱编号')
  const local = object(input.localPreferences ?? {})
  const localPreferences = Object.fromEntries(['tastes', 'ingredients', 'cuisines', 'excludeIngredients']
    .map(key => [key, strings(local[key] ?? [], key, 100, 100)]))
  if (input.weightedFeedback !== undefined && typeof input.weightedFeedback !== 'boolean') throw new HttpError(400, '反馈加权须为布尔值')
  const localFavoriteIds = input.localFavoriteIds ?? []
  if (!Array.isArray(localFavoriteIds) || localFavoriteIds.length > 5000 || localFavoriteIds.some(id => !Number.isSafeInteger(id) || id < 1 || id > 2147483647) || new Set(localFavoriteIds).size !== localFavoriteIds.length) throw new HttpError(400, '本机收藏编号不正确')
  const localDislikeCounts = object(input.localDislikeCounts ?? {})
  if (Object.keys(localDislikeCounts).length > 5000 || Object.entries(localDislikeCounts).some(([id, count]) => !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) > 2147483647 || !Number.isInteger(count) || count < 0 || count > 20)) throw new HttpError(400, '本机反馈次数不正确')
  let nutritionRules
  if (input.mode === 'fat-loss' || input.nutritionRules !== undefined) {
    const source = object(input.nutritionRules)
    nutritionRules = Object.fromEntries(RULE_FIELDS.map(key => {
      const value = source[key]
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1000000 || (key === 'maxEnergyKcal' && !value)) throw new HttpError(400, '请填写完整有效的本餐营养条件')
      return [key, value]
    }))
  }
  return { mode: input.mode, candidateIds: input.candidateIds, localPreferences, nutritionRules, localFavoriteIds, localDislikeCounts,
    weightedFeedback: input.weightedFeedback !== false,
    avoidRecentDays: integer(input.avoidRecentDays, '去重天数', 0, 30, 0),
    excludeId: input.excludeId === undefined ? undefined : integer(input.excludeId, '排除菜谱编号', 1, 2147483647) }
}

function preferenceFit(recipe, preferences) {
  const tastes = preferences.tastes.filter(taste => (recipe.tastes || []).includes(taste))
  const names = ingredientNames(recipe)
  const ingredients = preferences.ingredients.filter(rule => names.some(name => ingredientMatches(name, rule)))
  const cuisine = preferences.cuisines.includes(recipe.cuisine)
  const rows = [
    { label: '口味匹配', value: preferences.tastes.length ? 30 * tastes.length / preferences.tastes.length : 0 },
    { label: '食材匹配', value: preferences.ingredients.length ? 30 * ingredients.length / preferences.ingredients.length : 0 },
    { label: '菜系匹配', value: cuisine ? 20 : 0 }
  ]
  return { score: rows.reduce((sum, row) => sum + row.value, 0), rows,
    reasons: [...(tastes.length ? [`符合${tastes.join('、')}口味`] : []), ...(ingredients.length ? [`含你喜欢的${ingredients.join('、')}`] : []), ...(cuisine ? [`属于你喜欢的${recipe.cuisine}`] : [])] }
}
function nutritionFit(recipe, rules) {
  if (recipe.metadataFlags?.nutritionReviewStatus === 'needs-recalculation' || recipe.metadataFlags?.nutritionEstimateDraft?.status === 'stale') return null
  const nutrition = getPerServingNutrition(recipe)
  if (!['主食', '菜肴'].includes(recipe.mealRole) || !nutrition || nutrition.energyKcal <= 0 ||
      nutrition.energyKcal > rules.maxEnergyKcal || nutrition.proteinG < rules.minProteinG ||
      nutrition.fiberG < rules.minFiberG || nutrition.sodiumMg > rules.maxSodiumMg) return null
  const clamp = value => Math.max(0, Math.min(1, value))
  const rows = [
    { label: '蛋白质评分', value: 40 * clamp(nutrition.proteinG / 30) },
    { label: '膳食纤维评分', value: 25 * clamp(nutrition.fiberG / 8) },
    { label: '能量密度评分', value: 20 * clamp((300 - nutrition.energyDensityKcalPer100g) / 250) },
    { label: '钠含量评分', value: 15 * clamp(1 - nutrition.sodiumMg / 1000) }
  ]
  return { nutrition, rows, score: rows.reduce((sum, row) => sum + row.value, 0) }
}
function fraction(random) {
  const value = Number(random())
  return Number.isFinite(value) ? Math.max(0, Math.min(1 - Number.EPSILON, value)) : 0
}
function round(value) { return Math.round(value * 1000) / 1000 }

// The submitted IDs can only narrow this pool. All account restrictions and
// current recipe facts are evaluated on the server before any selection.
export function selectUnified({ recipes, rows, userId, preference, input, at = Date.now(), random = Math.random }) {
  const requested = new Set(input.candidateIds)
  const favoriteIds = new Set(input.localFavoriteIds)
  const online = rankRecipes({ recipes, rows, userId,
    preference: { ...preference, avoidDays: Math.max(preference.avoidDays, input.avoidRecentDays) },
    filters: { excludeIngredients: input.localPreferences.excludeIngredients },
    algorithm: 'hybrid', limit: recipes.length, at, random,
    excludeIds: input.excludeId === undefined ? [] : [input.excludeId] })
  const pool = online.items.filter(item => requested.has(item.id) && accountAllowsRecipe(item, preference) && !hasExcludedIngredient(item, input.localPreferences.excludeIngredients))
    .map(item => {
      const accountFavorite = stateFor(rows, userId, item.id).favorite
      const fit = preferenceFit(item, input.localPreferences)
      const localFeedback = [
        { label: '本机收藏加分', value: favoriteIds.has(item.id) && !accountFavorite ? 12 : 0 },
        { label: '本机不想吃降分', value: -Math.min(20, (input.localDislikeCounts[item.id] || 0) * 4) }
      ]
      fit.rows.push(...localFeedback)
      fit.score += localFeedback.reduce((sum, row) => sum + row.value, 0)
      if (localFeedback[0].value) fit.reasons.push('你已在本机收藏这道菜')
      return { item, fit, accountFavorite,
      // A cold-start random number is exploration, not an online preference signal.
      onlineScore: online.algorithm === 'Random-Exploration' ? 0 : item.score * 100,
      nutritionFit: input.mode === 'fat-loss' ? nutritionFit(item, input.nutritionRules) : undefined }
    })
    .filter(entry => input.mode !== 'fat-loss' || entry.nutritionFit)
  const empty = { item: null, algorithm: input.mode === 'fat-loss' ? 'Nutrition-Rules' : input.mode === 'random' ? 'Weighted-Random' : online.algorithm,
    reason: '', scoreRows: [], notice: input.mode === 'fat-loss' ? '暂无同时满足忌口、营养资料及本餐条件的菜谱；不会放宽营养条件' : '暂无满足当前筛选和账号饮食限制的菜谱',
    neighborCount: online.neighborCount, candidateCount: pool.length, coldStart: false }
  if (!pool.length) return empty
  const coldStart = input.mode === 'preference' && pool.every(entry => entry.fit.score === 0 && entry.onlineScore === 0)
  let winner, score, scoreRows, reason, algorithm
  if (input.mode === 'random' || coldStart) {
    const weighted = pool.map(entry => ({ ...entry, weight: input.weightedFeedback
      ? (entry.accountFavorite || favoriteIds.has(entry.item.id) ? 1.8 : 1) / (1 + (input.localDislikeCounts[entry.item.id] || 0) * 1.5) : 1 }))
    let target = fraction(random) * weighted.reduce((sum, entry) => sum + entry.weight, 0)
    winner = weighted.find(entry => { target -= entry.weight; return target < 0 }) || weighted.at(-1)
    score = winner.weight
    scoreRows = [{ label: '抽选权重', value: score }]
    algorithm = coldStart ? 'Random-Exploration' : input.weightedFeedback ? 'Weighted-Random' : 'Uniform-Random'
    reason = coldStart ? '当前候选暂无有效偏好或在线反馈匹配，先随机探索' : input.weightedFeedback ? '在符合筛选和账号忌口的菜谱中抽选，收藏增加机会，本机不想吃记录降低机会' : '在符合筛选和账号忌口的菜谱中等概率抽选'
  } else {
    const ranked = pool.sort((a, b) => input.mode === 'fat-loss'
      ? b.nutritionFit.score - a.nutritionFit.score || (b.fit.score + b.onlineScore) - (a.fit.score + a.onlineScore) || a.item.id - b.item.id
      : (b.fit.score + b.onlineScore) - (a.fit.score + a.onlineScore) || a.item.id - b.item.id)
    winner = ranked[0]
    if (input.mode === 'fat-loss') {
      score = winner.nutritionFit.score
      scoreRows = winner.nutritionFit.rows
      const n = winner.nutritionFit.nutrition
      reason = `每人一份约${Math.round(n.energyKcal)}千卡，蛋白质${n.proteinG.toFixed(1)}克、膳食纤维${n.fiberG.toFixed(1)}克；符合本餐营养条件`
      algorithm = 'Nutrition-Rules'
    } else {
      score = winner.fit.score + winner.onlineScore
      scoreRows = [...winner.fit.rows,
        { label: '相似用户反馈', value: (winner.item.contributions.cf || 0) * 100 },
        { label: '在线内容偏好', value: (winner.item.contributions.content || 0) * 100 },
        { label: '群体正反馈', value: (winner.item.contributions.popularity || 0) * 100 }]
      reason = [...winner.fit.reasons, ...(winner.onlineScore > 0 ? [winner.item.reason] : [])].join('；')
      algorithm = online.algorithm === 'Random-Exploration' ? 'Explicit-Preference' : `Unified-${online.algorithm}`
    }
  }
  scoreRows = scoreRows.map(row => ({ ...row, value: round(row.value) }))
  const recommendation = { mode: input.mode, label: MODES[input.mode], coldStart, algorithm, reason, score: round(score), scoreRows,
    ...(winner.nutritionFit ? { perServingNutrition: winner.nutritionFit.nutrition, rules: input.nutritionRules } : {}) }
  return { ...empty, item: { ...winner.item, algorithm, score: round(score), reason, recommendation }, algorithm, reason, scoreRows,
    notice: coldStart ? reason : input.mode === 'preference' ? online.notice : input.mode === 'fat-loss' ? '营养规则优先，在线偏好只用于同分菜谱排序' : '收藏参与加权；账号明确不喜欢及忌口始终排除', coldStart }
}

export function recommendUnified(db, userId, source, options = {}) {
  const input = unifiedInput(source)
  const result = selectUnified({ recipes: allRecipes(db), rows: behaviorRows(db, options.demoData, options.wechatAppId),
    userId, preference: getPreference(db, userId), input })
  if (result.item) recordRecommendations(db, userId, { items: [result.item], algorithm: result.algorithm })
  return result
}
