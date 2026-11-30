const SPICY_LABELS = ['不辣', '微辣', '中辣', '特辣']

const CATEGORY_DEFAULTS = {
  '中餐': { dietType: '荤食', mealTimes: ['午餐', '晚餐'], minPeople: 1, maxPeople: 5 },
  '西餐': { dietType: '荤食', mealTimes: ['午餐', '晚餐'], minPeople: 1, maxPeople: 4 },
  '面食': { dietType: '荤食', mealTimes: ['早餐', '午餐', '晚餐', '夜宵'], minPeople: 1, maxPeople: 3 },
  '火锅': { dietType: '荤食', mealTimes: ['午餐', '晚餐', '夜宵'], minPeople: 2, maxPeople: 8 },
  '甜品': { dietType: '素食', mealTimes: ['下午茶', '夜宵'], minPeople: 1, maxPeople: 4 },
  '饮料': { dietType: '素食', mealTimes: ['早餐', '午餐', '下午茶', '晚餐', '夜宵'], minPeople: 1, maxPeople: 8 }
}

const SPICY_KEYWORDS = {
  3: ['麻辣火锅', '辣子鸡', '水煮鱼'],
  2: ['麻婆', '回锅', '担担', '热干', '重庆小面', '螺蛳粉', '串串', '酸辣', '小炒'],
  1: ['鱼香', '宫保', '酸菜鱼', '部队锅']
}

const VEGETARIAN_KEYWORDS = [
  '番茄炒蛋', '冰淇淋', '蛋糕', '布丁', '班戟', '甜品', '奶茶', '咖啡', '果汁', '酸梅汤', '双皮奶', '大福', '西米露'
]
const NUTRITION_FIELDS = ['energyKcal', 'proteinG', 'fatG', 'carbsG', 'fiberG', 'sodiumMg']
const MEAL_ROLES = ['主食', '菜肴', '汤品', '甜品', '饮品']
const ANIMAL_INGREDIENTS = ['猪肉', '猪油', '猪肚', '五花肉', '里脊', '排骨', '鸡肉', '鸡胸', '鸡翅', '鸡汤', '鸭肉', '牛肉', '牛油', '牛肚', '牛肠', '牛百叶', '羊肉', '羊排', '羊脊骨', '鱼', '虾', '鱿鱼', '螺蛳', '花胶', '火腿', '香肠']

function normalizeTags(value) {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter(tag => typeof tag === 'string').map(tag => tag.trim()).filter(Boolean))]
}

function numericValue(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  if (typeof value === 'string' && !value.trim()) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function normalizePortion(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const grams = numericValue(value.grams)
  const servings = numericValue(value.servings)
  if (grams === null || servings === null || grams <= 0 || servings <= 0) return null
  const label = typeof value.label === 'string' && value.label.trim() ? value.label.trim() : `${servings} 人份`
  return { ...value, label, grams, servings }
}

function normalizeNutrition(value, portion) {
  if (!portion || !value || typeof value !== 'object' || Array.isArray(value)) return null
  const result = { ...value }
  for (const key of NUTRITION_FIELDS) {
    const number = numericValue(value[key])
    if (number === null || number < 0) return null
    result[key] = number
  }
  result.estimated = value.estimated !== false
  result.source = typeof value.source === 'string' && value.source.trim() ? value.source.trim() : '用户录入；未经核验'
  return result
}

function includesKeyword(name, keywords) {
  return keywords.some(keyword => name.includes(keyword))
}

function inferSpicyLevel(name) {
  for (let level = 3; level >= 1; level -= 1) {
    if (includesKeyword(name, SPICY_KEYWORDS[level])) return level
  }
  return 0
}

function inferDietType(food, fallback) {
  const ingredients = normalizeTags(food.ingredients)
  if (ingredients.length) {
    return ingredients.some(ingredient => includesKeyword(ingredient, ANIMAL_INGREDIENTS)) ? '荤食' : '素食'
  }
  if (food.category === '甜品' || food.category === '饮料') return '素食'
  return includesKeyword(food.name, VEGETARIAN_KEYWORDS) ? '素食' : fallback
}

function enrichFood(food) {
  food = food && typeof food === 'object' && !Array.isArray(food) ? food : {}
  const defaults = CATEGORY_DEFAULTS[food.category] || CATEGORY_DEFAULTS['中餐']
  const minPeople = Math.max(1, Math.floor(numericValue(food.minPeople) || defaults.minPeople))
  const maxPeople = Math.max(minPeople, Math.floor(numericValue(food.maxPeople) || defaults.maxPeople))
  const numericSpicy = numericValue(food.spicyLevel)
  const spicyLevel = numericSpicy !== null
    ? Math.max(0, Math.min(3, Math.round(numericSpicy)))
    : inferSpicyLevel(food.name || '')
  const dietType = ['荤食', '素食'].includes(food.dietType) ? food.dietType : inferDietType(food, defaults.dietType)
  const validMealTimes = normalizeTags(food.mealTimes)
  const mealTimes = validMealTimes.length
    ? validMealTimes
    : defaults.mealTimes
  const tastes = normalizeTags(food.tastes)
  const ingredients = normalizeTags(food.ingredients)
  const portion = normalizePortion(food.portion)
  const nutrition = normalizeNutrition(food.nutrition, portion)
  const cuisine = typeof food.cuisine === 'string' && food.cuisine.trim() ? food.cuisine.trim() : '待补充'
  const cookingMethod = typeof food.cookingMethod === 'string' && food.cookingMethod.trim() ? food.cookingMethod.trim() : '待补充'
  const mealRole = MEAL_ROLES.includes(food.mealRole) ? food.mealRole : ({ '面食': '主食', '甜品': '甜品', '饮料': '饮品' }[food.category] || '菜肴')

  const result = {
    ...food,
    spicyLevel,
    spicyLabel: SPICY_LABELS[spicyLevel],
    dietType,
    mealTimes,
    minPeople,
    maxPeople,
    tastes, ingredients, cuisine, mealRole, cookingMethod, portion, nutrition,
    tasteLabel: tastes.length ? tastes.join('、') : '口味待补充',
    ingredientsLabel: ingredients.length ? ingredients.join('、') : '食材待补充',
    portionLabel: portion ? `${portion.label} · 可食约 ${portion.grams}g · ${portion.servings} 人份` : '份量待补充',
    nutritionLabel: nutrition ? `本份约 ${Math.round(nutrition.energyKcal)} 千卡 · 蛋白质 ${nutrition.proteinG}g${nutrition.estimated ? '（估算）' : ''}` : '营养信息待补充'
  }
  return result
}

function enrichFoods(foods) {
  return foods.map(enrichFood)
}

module.exports = {
  SPICY_LABELS,
  CATEGORY_DEFAULTS,
  NUTRITION_FIELDS,
  MEAL_ROLES,
  normalizeTags,
  normalizePortion,
  normalizeNutrition,
  enrichFood,
  enrichFoods
}
