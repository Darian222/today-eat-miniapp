(function (root, factory) {
  const library = factory()
  if (typeof module === 'object' && module.exports) module.exports = library
  else root.recipeLibraryTools = library
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict'
  const CATEGORIES = ['全部', '荤菜', '素菜', '水产', '主食', '汤粥', '早餐', '甜品', '饮品', '辅助配方']
  const READINESS_FILTERS = ['missing-nutrition', 'pending-nutrition', 'complete-nutrition', 'missing-ingredients', 'pending-allergens', 'pending-source', 'pending-classification', 'fat-loss-ready']
  function matchesReadiness(audit, filter) {
    if (!READINESS_FILTERS.includes(filter)) return true
    if (!audit) return false
    switch (filter) {
      case 'missing-nutrition': return !audit.nutritionUsable
      case 'pending-nutrition': return audit.nutritionReviewNeeded === true
      case 'complete-nutrition': return audit.nutritionReviewed === true && audit.nutritionReviewNeeded !== true
      case 'missing-ingredients': return !audit.ingredientsComplete
      case 'pending-allergens': return audit.allergenReviewNeeded === true
      case 'pending-source': return audit.sourceReviewNeeded === true
      case 'pending-classification': return audit.classificationReviewNeeded === true
      case 'fat-loss-ready': return audit.fatLossDataReady === true
      default: return true
    }
  }
  const strings = value => Array.isArray(value) ? value.filter(item => typeof item === 'string').map(item => item.trim()) : []
  function classifyRecipe(recipe = {}) {
    if (recipe.metadataFlags?.browseOnly === true) return '辅助配方'
    // Preparation contexts are mutually exclusive management categories. A
    // vegetable source folder is not evidence that a recipe contains no meat.
    const source = String(recipe.sourceCategory || '').trim()
    const sources = { 早餐: '早餐', 主食: '主食', 汤粥: '汤粥', 甜品: '甜品', 饮品: '饮品', 饮料: '饮品' }
    const sourceRole = Object.hasOwn(sources, source) ? sources[source] : null
    if (sourceRole) return sourceRole
    const roles = { 主食: '主食', 汤品: '汤粥', 甜品: '甜品', 饮品: '饮品' }
    const role = Object.hasOwn(roles, recipe.mealRole) ? roles[recipe.mealRole] : null
    if (role) return role
    const tags = strings(recipe.tags)
    for (const [category, labels] of [['早餐', ['早餐']], ['主食', ['主食']], ['汤粥', ['汤', '汤品', '粥', '汤粥']], ['甜品', ['甜品']], ['饮品', ['饮品', '饮料']]]) {
      if (labels.some(label => tags.includes(label))) return category
    }
    if (source === '水产' || source === '海鲜' || tags.some(tag => ['水产', '海鲜', '鱼肉', '鱼', '虾', '虾仁', '贝类'].includes(tag))) return '水产'
    return ['纯素', '蛋奶素', '素食'].includes(recipe.dietType) ? '素菜' : '荤菜'
  }
  function filterRecipes(items, filters = {}) {
    const keyword = String(filters.keyword || '').trim().toLocaleLowerCase()
    return items.filter(recipe => {
      if (filters.category && filters.category !== '全部' && classifyRecipe(recipe) !== filters.category) return false
      if (filters.cuisine && filters.cuisine !== 'all' && recipe.cuisine !== filters.cuisine) return false
      if (filters.cuisineGroup && filters.cuisineGroup !== 'all' && (recipe.cuisineGroup === '其他菜谱' ? '其他菜谱' : '中华菜谱') !== filters.cuisineGroup) return false
      if (filters.diet && filters.diet !== 'all') {
        if (filters.diet === '素食' ? !['纯素', '蛋奶素', '素食'].includes(recipe.dietType) : recipe.dietType !== filters.diet) return false
      }
      if (filters.availability && filters.availability !== 'all' && (filters.availability === 'enabled') !== Boolean(recipe.enabled)) return false
      const haystack = [recipe.name, recipe.cuisine, recipe.cuisineGroup || '中华菜谱', ...strings(recipe.ingredients), ...strings(recipe.tags)].join(' ').toLocaleLowerCase()
      return !keyword || haystack.includes(keyword)
    })
  }
  function categoryCounts(items, filters = {}) {
    const matches = filterRecipes(items, { ...filters, category: '全部' })
    const counts = Object.fromEntries(CATEGORIES.map(category => [category, 0]))
    counts['全部'] = matches.length
    for (const recipe of matches) counts[classifyRecipe(recipe)]++
    return counts
  }
  function cuisineCounts(items, filters = {}, cuisines = []) {
    const matches = filterRecipes(items, { ...filters, cuisine: 'all' })
    const names = [...new Set([...strings(cuisines), ...items.map(recipe => recipe.cuisine).filter(value => typeof value === 'string'), filters.cuisine]
      .filter(value => typeof value === 'string' && value.trim() && value !== 'all').map(value => value.trim()))]
    const counts = Object.fromEntries([['all', matches.length], ...names.map(name => [name, 0])])
    for (const recipe of matches) {
      if (typeof recipe.cuisine === 'string' && Object.hasOwn(counts, recipe.cuisine)) counts[recipe.cuisine]++
    }
    return counts
  }
  return { CATEGORIES, READINESS_FILTERS, matchesReadiness, classifyRecipe, filterRecipes, categoryCounts, cuisineCounts }
})
