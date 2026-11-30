import { allRecipes, behaviorRows, getPreference, now } from './database.js'
import { createRequire } from 'node:module'
const { ingredientNames, ingredientMatches, hasExcludedIngredient } = createRequire(import.meta.url)('../../utils/ingredient-matching.js')
const { accountConstraintViolation } = createRequire(import.meta.url)('../../utils/account-constraints.js')

// Favorite/dislike/rating are states, not accumulating counters. Views/cooks are capped.
export function buildRatings(rows, at = Date.now()) {
  const states = new Map()
  for (const row of rows) {
    const key = `${row.user_id}:${row.recipe_id}`
    const state = states.get(key) || { user: row.user_id, recipe: row.recipe_id, view: 0, cook: 0, favorite: 0, dislike: 0, rating: 0 }
    const decay = Math.exp(-0.015 * Math.max(0, (at - Date.parse(row.created_at)) / 86400000))
    if (row.type === 'view') state.view = Math.min(1, state.view + 0.25 * decay)
    if (row.type === 'cook') state.cook = Math.min(3, state.cook + 2 * decay)
    if (row.type === 'favorite') state.favorite = row.value ? 4 * decay : 0
    if (row.type === 'dislike') state.dislike = row.value ? -8 * decay : 0
    if (row.type === 'rate') state.rating = (row.value - 3) * 2 * decay
    states.set(key, state)
  }
  const matrix = new Map()
  for (const s of states.values()) {
    if (!matrix.has(s.user)) matrix.set(s.user, new Map())
    matrix.get(s.user).set(s.recipe, Math.max(-10, Math.min(10, s.view + s.cook + s.favorite + s.dislike + s.rating)))
  }
  return matrix
}
export function cosine(a, b) {
  let dot = 0, a2 = 0, b2 = 0, shared = 0
  for (const [id, value] of a) { a2 += value * value; if (b.has(id)) { dot += value * b.get(id); shared++ } }
  for (const value of b.values()) b2 += value * value
  // Full-vector norm and significance shrinkage avoid a perfect neighbor from one common click.
  return a2 && b2 ? dot / Math.sqrt(a2 * b2) * shared / (shared + 2) : 0
}
export function stateFor(rows, userId, recipeId) {
  const result = { favorite: false, dislike: false, rating: 0, cooked: false }
  rows.filter(r => r.user_id === userId && r.recipe_id === recipeId).forEach(r => {
    if (r.type === 'favorite' || r.type === 'dislike') result[r.type] = Boolean(r.value)
    if (r.type === 'rate') result.rating = r.value
    if (r.type === 'cook') result.cooked = true
  })
  return result
}
function tokens(recipe) { return new Set([recipe.cuisine, ...(recipe.tags || [])]) }
function jaccard(a, b) { const intersection = [...a].filter(v => b.has(v)).length; return intersection / Math.max(1, new Set([...a, ...b]).size) }
export function scoreWeights(algorithm, cfReady) {
  const zero = { cf: 0, content: 0, ingredientFit: 0, popularity: 0, random: 0 }
  if (algorithm === 'random') return { ...zero, random: 1 }
  if (algorithm === 'popularity' || (algorithm === 'usercf' && !cfReady)) return { ...zero, popularity: 1 }
  if (algorithm === 'usercf') return { ...zero, cf: 1 }
  return cfReady ? { ...zero, cf: 0.6, content: 0.2, ingredientFit: 0.1, popularity: 0.1 }
    : { ...zero, content: 0.55, ingredientFit: 0.25, popularity: 0.2 }
}
export function rankRecipes({ recipes, rows, userId, preference, filters = {}, algorithm = 'hybrid', limit = 8, at = Date.now(), random = Math.random, excludeIds = [] }) {
  const matrix = buildRatings(rows, at)
  const target = matrix.get(userId) || new Map()
  const neighbors = [...matrix].filter(([id]) => id !== userId).map(([id, values]) => ({ id, values, similarity: cosine(target, values) }))
    .filter(n => n.similarity > 0).sort((a, b) => b.similarity - a.similarity).slice(0, 20)
  const positive = recipes.filter(r => (target.get(r.id) || 0) >= 2)
  const userRows = rows.filter(r => r.user_id === userId)
  const popularity = new Map()
  for (const ratings of matrix.values()) for (const [id, score] of ratings) if (score > 0) popularity.set(id, (popularity.get(id) || 0) + 1)
  const maxPop = Math.max(1, ...popularity.values())
  const strictSpicy = Math.min(preference.maxSpicy, filters.maxSpicy ?? 3)
  // “中辣”这类明确辣度既是上限也是目标：先只在够辣的菜里挑，实在没有才放宽，
  // 并在结果理由里说明放宽了什么，避免把 0 辣的菜当成“中辣推荐”。
  const targetSpicy = Math.min(strictSpicy, Number.isInteger(filters.minSpicy) ? filters.minSpicy : 0)
  const spicyLevels = ['不辣', '微辣', '中辣', '特辣']
  const strictDiets = [preference.dietType, filters.dietType].filter(v => v && v !== '不限')
  const acceptableDiet = (diet, rule) => rule === '蛋奶素' ? ['蛋奶素','纯素'].includes(diet) : diet === rule
  const recent = new Set(userRows.filter(r => r.type === 'cook' && Date.parse(r.created_at) > at - preference.avoidDays * 86400000).map(r => r.recipe_id))
  const excluded = new Set(excludeIds)
  const recipeIngredients = new Map(recipes.map(recipe => [recipe.id, ingredientNames(recipe)]))
  const matchesIngredient = (recipe, rule) => recipeIngredients.get(recipe.id).some(name => ingredientMatches(name, rule))
  // Exclusive first-failure counts form a reproducible filtering waterfall.
  const exclusions = { unavailable: 0, disliked: 0, recent: 0, spicy: 0, diet: 0, allergy: 0, time: 0, cuisine: 0, excludedIngredient: 0, ingredient: 0, heldOut: 0 }
  const candidates = recipes.filter(r => {
    const accountViolation = accountConstraintViolation(r, preference)
    const cause = !r.enabled || accountViolation === 'unavailable' ? 'unavailable' : excluded.has(r.id) ? 'heldOut'
      : stateFor(userRows, userId, r.id).dislike ? 'disliked' : recent.has(r.id) ? 'recent'
      : accountViolation === 'spicy' || r.spicyLevel > strictSpicy ? 'spicy'
      : accountViolation === 'diet' || strictDiets.some(d => !acceptableDiet(r.originalDietType || r.dietType, d)) ? 'diet'
      : accountViolation === 'allergy' ? 'allergy'
      : filters.maxTime && (r.metadataFlags?.cookingTimeUnknown === true || r.metadataFlags?.cookingTimeEstimated === true || r.cookingTime > filters.maxTime) ? 'time'
      : filters.cuisine && r.cuisine !== filters.cuisine ? 'cuisine'
      : filters.cuisineGroup && (r.cuisineGroup || '中华菜谱') !== filters.cuisineGroup ? 'cuisine'
      : hasExcludedIngredient(r, filters.excludeIngredients) ? 'excludedIngredient'
      : filters.ingredients?.length && !filters.ingredients.some(k => matchesIngredient(r, k)) ? 'ingredient' : ''
    if (cause) exclusions[cause]++
    return !cause
  })
  // 明确说出辣度时，先只在够辣的菜里挑；连一道都没有才放宽，并计入诊断。
  const targeted = targetSpicy > 0 ? candidates.filter(r => r.spicyLevel >= targetSpicy) : candidates
  const spicyRelaxed = targetSpicy > 0 && targeted.length === 0 && candidates.length > 0
  exclusions.spicyTarget = candidates.length - targeted.length
  const pool = spicyRelaxed ? candidates : targeted
  const cfReady = target.size >= 3 && neighbors.length > 0
  let effective = algorithm === 'hybrid' ? (cfReady ? 'Hybrid-UserCF' : 'Content-ColdStart') : algorithm === 'usercf' ? (cfReady ? 'UserCF' : 'Popularity-Fallback') : algorithm
  let weights = scoreWeights(algorithm, cfReady)
  let items = pool.map(r => {
    let weighted = 0, norm = 0, supporters = 0
    for (const n of neighbors) if (n.values.has(r.id)) { weighted += n.similarity * n.values.get(r.id); norm += n.similarity; if (n.values.get(r.id) > 0) supporters++ }
    const cf = norm ? Math.max(0, weighted / norm) / 10 : 0
    const cuisineFit = preference.cuisines.includes(r.cuisine) ? 1 : 0
    const historyFit = positive.length ? positive.reduce((sum, p) => sum + jaccard(tokens(r), tokens(p)), 0) / positive.length : 0
    const content = Math.min(1, 0.5 * cuisineFit + 0.5 * historyFit)
    const ingredientFit = filters.ingredients?.length ? filters.ingredients.filter(k => matchesIngredient(r, k)).length / filters.ingredients.length : 0
    const pop = (popularity.get(r.id) || 0) / maxPop
    const components = { cf, content, ingredientFit, popularity: pop, random: algorithm === 'random' ? random() : 0 }
    const contributions = Object.fromEntries(Object.entries(weights).map(([key, weight]) => [key, weight * components[key]]))
    const score = Object.values(contributions).reduce((sum, value) => sum + value, 0)
    const baseReason = algorithm === 'random' ? '随机基线：在相同合格候选中随机排序，不代表个性化偏好'
      : weights.popularity === 1 ? (pop ? '按群体正反馈热门度排序；不代表与你口味相似' : '暂无正反馈热门信号，使用编号稳定排序')
      : weights.cf > 0 && cf > 0 ? '与你有共同偏好的用户也喜欢这道菜'
      : weights.ingredientFit > 0 && ingredientFit ? '包含你提供的食材；请核对是否还需补充其他原料'
      : weights.content > 0 && cuisineFit ? `符合你偏好的${r.cuisine}`
      : weights.content > 0 && historyFit ? '与已喜欢的菜谱有相近的风味标签' : '符合筛选条件，当前有效排序信号有限'
    // 放宽辣度这件事必须写在结果里，否则用户只会看到“要中辣却给了不辣”，
    // 判定为推荐不准；宁可说清库里的缺口，也不假装满足。
    const spicyNote = spicyRelaxed && r.spicyLevel < targetSpicy
      ? `菜谱库里暂无${spicyLevels[targetSpicy]}的${r.cuisine}，已放宽到${spicyLevels[r.spicyLevel] || '不辣'}`
      : ''
    const reason = spicyNote ? `${spicyNote}；${baseReason}` : baseReason
    return { ...r, suggestedPeople: filters.people || preference.people, score: Number(score.toFixed(5)), reason, algorithm: effective,
      spicyTarget: targetSpicy, spicyRelaxed,
      components, contributions, evidence: { similarSupporters: weights.cf > 0 ? supporters : 0, cuisineMatch: Boolean(cuisineFit), historySimilarity: historyFit,
        matchedIngredients: (filters.ingredients || []).filter(k => matchesIngredient(r, k)), positiveUsers: popularity.get(r.id) || 0 } }
  })
  const exploration = algorithm === 'hybrid' && items.length > 0 &&
    items.every(item => Object.values(item.contributions).every(value => value === 0)) &&
    !pool.some(recipe => (target.get(recipe.id) || 0) < 0)
  if (exploration) {
    effective = 'Random-Exploration'
    weights = scoreWeights('random', false)
    items = items.map(item => {
      const value = random()
      const spicyNote = spicyRelaxed && item.spicyLevel < targetSpicy
        ? `菜谱库里暂无${spicyLevels[targetSpicy]}的${item.cuisine}，已放宽到${spicyLevels[item.spicyLevel] || '不辣'}；` : ''
      return { ...item, algorithm: effective, score: Number(value.toFixed(5)),
        components: { ...item.components, random: value },
        contributions: { cf: 0, content: 0, ingredientFit: 0, popularity: 0, random: value },
        reason: `${spicyNote}当前候选未匹配可用的个人偏好或反馈排序信号，先随机探索` }
    })
  }
  // 放宽辣度时，接近目标辣度的菜排前面，而不是按编号稳定排序。
  items = items.sort((a, b) => b.score - a.score
    || (spicyRelaxed ? Math.abs(a.spicyLevel - targetSpicy) - Math.abs(b.spicyLevel - targetSpicy) : 0)
    || a.id - b.id).slice(0, limit)
  const relaxNotice = spicyRelaxed
    ? `；菜谱库里暂无${spicyLevels[targetSpicy]}的${items[0]?.cuisine || '该菜系'}，已放宽到最接近的${spicyLevels[items[0]?.spicyLevel] || '不辣'}`
    : ''
  return { items, algorithm: effective, weights, cfReady, neighborCount: neighbors.length, behaviorRecipeCount: target.size, totalCandidates: pool.length,
    spicyTarget: targetSpicy, spicyRelaxed,
    diagnostics: { catalogCount: recipes.length, excludedCount: recipes.length - pool.length, exclusions },
    notice: (exploration ? '当前候选暂无有效匹配或反馈排序信号，使用随机探索' : algorithm === 'random' ? '随机排序基线，不使用个人偏好评分' : algorithm === 'popularity' ? '按群体正反馈热门度排序'
      : cfReady ? '相似用户信号可用；按所选算法排序' : '至少需3道菜的反馈及正相似用户；当前明确使用冷启动或热门回退') + relaxNotice, demoData: false }
}
export function recommend(db, userId, filters = {}, options = {}) {
  const result = rankRecipes({ recipes: allRecipes(db), rows: behaviorRows(db, options.demoData, options.wechatAppId), userId, preference: getPreference(db, userId), filters, algorithm: options.algorithm || 'hybrid', limit: options.limit || 8 })
  result.demoData = Boolean(options.demoData)
  if (options.log !== false) recordRecommendations(db, userId, result)
  return result
}
export function recordRecommendations(db, userId, result) {
  const stmt = db.prepare('INSERT INTO recommendation_logs(user_id,recipe_id,algorithm,score,reason,created_at) VALUES(?,?,?,?,?,?)')
  for (const r of result.items) {
    r.recommendationId = Number(stmt.run(userId, r.id, result.algorithm, r.score, r.reason, now()).lastInsertRowid)
  }
}
