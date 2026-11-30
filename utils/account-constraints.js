const { hasExcludedIngredient } = require('./ingredient-matching.js')

// Check labelled allergens and common ingredient names together. A missing
// label must not override an explicit ingredient such as shrimp or peanut oil.
const ALLERGEN_INGREDIENTS = Object.freeze({
  花生: ['花生'], 坚果: ['坚果', '核桃', '杏仁', '腰果', '榛子', '开心果', '碧根果', '夏威夷果', '松子'],
  大豆: ['大豆', '黄豆酱', '酱油', '生抽', '老抽'], 小麦: ['小麦', '面粉', '面条', '挂面', '面包', '馒头', '馄饨皮', '饺子皮'],
  鸡蛋: ['鸡蛋'], 乳制品: ['乳制品'], 鱼类: ['鱼'], 甲壳类: ['虾', '蟹'],
  贝类: ['贝类', '贝', '蛤蜊', '蛏子', '蚬', '生蚝', '牡蛎', '贻贝', '鲍鱼', '青口', '文蛤'], 芝麻: ['芝麻', '香油', '麻油']
})
const ALLERGEN_ALIASES = Object.freeze({ 蛋: '鸡蛋', 鱼: '鱼类', 虾蟹: '甲壳类' })
function normalizeAllergen(value) { return ALLERGEN_ALIASES[value] || value }
function allergyIngredientRules(allergies = []) {
  return [...new Set((Array.isArray(allergies) ? allergies : [])
    .flatMap(value => ALLERGEN_INGREDIENTS[normalizeAllergen(value)] || [value]).filter(value => typeof value === 'string' && value.trim()))]
}
// Return the same first failing account rule to every recommendation entry.
// The server uses the cause for its existing exclusive filtering waterfall.
function accountConstraintViolation(recipe, preferences = {}) {
  if (!recipe || recipe.enabled === false || recipe.deletedAt || recipe.metadataFlags?.browseOnly === true) return 'unavailable'
  if (Number.isFinite(preferences.maxSpicy) && (!Number.isFinite(recipe.spicyLevel) || recipe.spicyLevel > preferences.maxSpicy)) return 'spicy'
  const diet = recipe.originalDietType || recipe.dietType
  const dietRule = preferences.dietType
  if (dietRule && dietRule !== '不限') {
    const allowed = dietRule === '蛋奶素' ? ['蛋奶素', '纯素'] : dietRule === '素食' ? ['素食', '蛋奶素', '纯素'] : [dietRule]
    if (!allowed.includes(diet)) return 'diet'
  }
  const allergies = (Array.isArray(preferences.allergies) ? preferences.allergies : []).map(normalizeAllergen)
  if ((Array.isArray(recipe.allergens) ? recipe.allergens : []).some(value => allergies.includes(normalizeAllergen(value)))) return 'allergy'
  return hasExcludedIngredient(recipe, allergyIngredientRules(allergies)) ? 'allergy' : ''
}
function accountAllowsRecipe(recipe, preferences = {}) { return !accountConstraintViolation(recipe, preferences) }

module.exports = { accountAllowsRecipe, accountConstraintViolation, allergyIngredientRules }
