const {
  getDefaultFilters, getRecommendationCandidates, getPerServingNutrition,
  normalizePreferences, recentFoodIds, selectRecommendation
} = require('./recommendation.js')
const { idKey } = require('./storage.js')
const { nutritionRulesForMeal, validateBodyProfile } = require('./nutrition-profile.js')

const MEALS = ['早餐', '午餐', '晚餐']
const NUTRIENTS = ['energyKcal', 'proteinG', 'fatG', 'carbsG', 'fiberG', 'sodiumMg']
const PROFILE_FIELDS = ['heightCm', 'weightKg', 'age', 'sex', 'activityLevel', 'goal', 'targetWeightKg', 'specialStatus']
const LABELS = {
  heightCm: '身高（厘米）', weightKg: '当前体重（公斤）', age: '年龄', sex: '计算用性别',
  activityLevel: '活动量', goal: '目标方式', targetWeightKg: '目标体重（公斤）', specialStatus: '特殊阶段'
}
const VALUE_LABELS = {
  male: '男性', female: '女性', sedentary: '久坐', light: '轻度活动', moderate: '中等活动', active: '高活动量',
  maintain: '维持体重', 'gentle-loss': '温和减脂', none: '无', 'pregnant-or-breastfeeding': '孕期或哺乳期'
}
const round = value => Math.round(value * 10) / 10

function readyPlan(plan) {
  return Boolean(plan && plan.status === 'ready' &&
    ['dailyEnergyKcal', 'dailyProteinG', 'dailyFiberG', 'dailySodiumMg'].every(key => Number.isFinite(plan[key]) && plan[key] > 0))
}

function mealLabel(context = {}) {
  return MEALS.includes(context.mealTime) ? context.mealTime :
    MEALS.includes(context.filters && context.filters.mealTime) ? context.filters.mealTime : '午餐'
}

function mealTargets(plan, label) {
  const rules = nutritionRulesForMeal(plan, label)
  return {
    energyKcal: rules.mealEnergyKcal, proteinG: rules.mealProteinG, fiberG: rules.mealFiberG,
    maxEnergyKcal: Number(rules.maxEnergyKcal), maxSodiumMg: Number(rules.maxSodiumMg)
  }
}

function candidatePool(context, label, usedIds = new Set()) {
  const filters = { ...getDefaultFilters(), ...context.filters, mode: 'preference', mealTime: label }
  const foods = Array.isArray(context.foods) ? context.foods : []
  const recent = recentFoodIds(context.history, context.avoidRecentDays, context.now || new Date())
  const result = getRecommendationCandidates(foods, filters, context.history, context.avoidRecentDays,
    undefined, context.preferences)
  // 套餐不解除近期回避，也不把饮品、甜品或缺失营养的菜品作为正餐。
  return result.candidates.filter(food => ['主食', '菜肴'].includes(food.mealRole) &&
    !recent.has(idKey(food.id)) && !usedIds.has(idKey(food.id)) &&
    getPerServingNutrition(food) && getPerServingNutrition(food).energyKcal > 0)
}

function portionItem(food, scale = 1) {
  const base = getPerServingNutrition(food)
  const perServingNutrition = NUTRIENTS.reduce((result, key) => {
    result[key] = base[key] * scale
    return result
  }, {})
  perServingNutrition.grams = base.grams * scale
  perServingNutrition.estimated = base.estimated
  perServingNutrition.source = base.source
  const original = food.portion.servings === 1 ? food.portion.label : `原整份 ÷ ${food.portion.servings} 人份`
  return {
    ...food, portion: { ...food.portion }, nutrition: { ...food.nutrition },
    candidateId: `local:${idKey(food.id)}`, portionScale: scale,
    portionLabel: `每人${scale === 0.5 ? '半' : '一'}份 · ${original} · ${round(base.grams * scale)} 克`,
    nutritionLabel: `所选份量约 ${Math.round(perServingNutrition.energyKcal)} 千卡 · 蛋白质 ${round(perServingNutrition.proteinG)}g（估算）`,
    perServingNutrition
  }
}

function sumItems(items) {
  return items.reduce((result, item) => {
    NUTRIENTS.forEach(key => { result[key] += item.perServingNutrition[key] })
    return result
  }, Object.fromEntries(NUTRIENTS.map(key => [key, 0])))
}

function missingGroups(items) {
  const ingredients = items.flatMap(item => Array.isArray(item.ingredients) ? item.ingredients : [])
  const hasProtein = ingredients.some(tag => /肉|鱼|虾|鱿鱼|蛋|豆腐|豆类|腰豆|黄豆|牛奶|酸奶/.test(tag))
  const hasVegetables = ingredients.some(tag => /菜|西兰花|番茄|黄瓜|萝卜|豌豆|青椒|四季豆|笋|木耳|菇|洋葱|藕/.test(tag))
  return [items.some(item => item.mealRole === '主食') ? '' : '主食', hasProtein ? '' : '蛋白质食物',
    hasVegetables ? '' : '蔬菜'].filter(Boolean)
}

function describeMeal(items, totals, targets) {
  const missing = missingGroups(items)
  const notes = ['营养按库内示例配方及所示每人份量估算。']
  if (missing.length) notes.push(`这份搭配仍需补充${missing.join('、')}；补充部分未计入营养合计。`)
  if (totals.energyKcal < targets.energyKcal * 0.85) {
    notes.push(`距离本餐能量参考值还差约 ${Math.round(targets.energyKcal - totals.energyKcal)} 千卡，请补充适合的食物。`)
  }
  if (targets.proteinG && totals.proteinG < targets.proteinG) notes.push('本餐蛋白质尚未达到分配参考值。')
  if (targets.fiberG && totals.fiberG < targets.fiberG) notes.push('本餐膳食纤维尚未达到分配参考值。')
  const partial = !items.length || missing.length > 0 || totals.energyKcal < targets.energyKcal * 0.85 ||
    totals.proteinG < targets.proteinG || totals.fiberG < targets.fiberG
  return { partial, missingGroups: missing, notice: notes.join('') }
}

function makeMeal(items, label, targets, source = 'local-rules') {
  const totals = sumItems(items)
  return {
    label, items, ...Object.fromEntries(NUTRIENTS.map(key => [key, round(totals[key])])),
    ...describeMeal(items, totals, targets), source,
    targetEnergyKcal: targets.energyKcal, energyGapKcal: round(targets.energyKcal - totals.energyKcal),
    planCoverage: {
      energy: targets.energyKcal ? round(totals.energyKcal / targets.energyKcal * 100) : 0,
      protein: targets.proteinG ? round(totals.proteinG / targets.proteinG * 100) : null,
      fiber: targets.fiberG ? round(totals.fiberG / targets.fiberG * 100) : null
    }
  }
}

function emptyMeal(label, notice) {
  return { label, items: [], energyKcal: 0, proteinG: 0, fiberG: 0, sodiumMg: 0,
    partial: true, notice, source: 'local-rules' }
}

function qualifyingAnchor(context, pool, targets) {
  const selectedId = context.currentFood && context.currentFood.id
  if (selectedId === undefined || selectedId === null) return null
  const food = pool.find(item => idKey(item.id) === idKey(selectedId))
  if (!food) return null
  const nutrition = getPerServingNutrition(food)
  return nutrition.energyKcal * 0.5 <= targets.maxEnergyKcal && nutrition.sodiumMg * 0.5 <= targets.maxSodiumMg ? food : null
}

function buildMealSuggestion(context = {}) {
  const label = mealLabel(context)
  if (!readyPlan(context.plan)) return emptyMeal(label, '请先保存有效的身体资料并计算用餐参考目标。')
  const targets = mealTargets(context.plan, label)
  const pool = candidatePool(context, label, new Set((context.usedFoodIds || []).map(idKey)))
  const anchor = qualifyingAnchor(context, pool, targets)
  const preference = food => selectRecommendation({ candidates: [food], foods: context.foods, mode: 'preference',
    preferences: context.preferences, favorites: context.favorites, dislikeCounts: context.dislikeCounts,
    history: context.history, now: context.now, random: () => 0 }).recommendation.score
  // Materialize two portions per recipe, not two full recipes per combination.
  // Compare candidates as a stream; ties keep the original enumeration order.
  const candidates = pool.map(food => {
    const missing = missingGroups([food]), preferenceScore = preference(food)
    return { food, variants: [1, 0.5].map(scale => {
      const item = portionItem(food, scale)
      return { item, nutrition: item.perServingNutrition, preferenceScore,
        main: food.mealRole === '主食', protein: !missing.includes('蛋白质食物'), vegetables: !missing.includes('蔬菜'),
        anchor: Boolean(anchor && idKey(food.id) === idKey(anchor.id)) }
    }) }
  })
  let best = null
  function consider(first, second) {
    const a = first.nutrition, b = second && second.nutrition
    const energy = a.energyKcal + (b ? b.energyKcal : 0), sodium = a.sodiumMg + (b ? b.sodiumMg : 0)
    if (energy > targets.maxEnergyKcal || sodium > targets.maxSodiumMg) return
    const protein = a.proteinG + (b ? b.proteinG : 0), fiber = a.fiberG + (b ? b.fiberG : 0)
    const groups = Number(first.main || Boolean(second && second.main)) +
      Number(first.protein || Boolean(second && second.protein)) + Number(first.vegetables || Boolean(second && second.vegetables))
    const score = 40 * (1 - Math.abs(energy - targets.energyKcal) / targets.energyKcal) +
      (targets.proteinG ? 20 * Math.min(1, protein / targets.proteinG) : 0) +
      (targets.fiberG ? 15 * Math.min(1, fiber / targets.fiberG) : 0) + 20 * groups +
      Math.min(10, (first.preferenceScore + (second ? second.preferenceScore : 0)) / 10)
    const containsAnchor = first.anchor || Boolean(second && second.anchor)
    if (!best || Number(containsAnchor) > Number(best.containsAnchor) || containsAnchor === best.containsAnchor && score > best.score) {
      best = { first, second, score, containsAnchor }
    }
  }
  candidates.forEach(row => row.variants.forEach(variant => consider(variant)))
  const mains = candidates.filter(row => row.food.mealRole === '主食')
  const sides = candidates.filter(row => row.food.mealRole === '菜肴')
  for (const main of mains) for (const side of sides) {
    if (idKey(main.food.id) === idKey(side.food.id)) continue
    for (const first of main.variants) for (const second of side.variants) consider(first, second)
  }
  if (!best) return emptyMeal(label, (context.currentFood ? '当前菜品不符合这次的筛选或营养上限。' : '') +
    '暂无同时符合忌口、餐次、近期回避和本餐营养上限的搭配。可补充有份量和营养资料的菜品。')
  const meal = makeMeal(best.second ? [best.first.item, best.second.item] : [best.first.item], label, targets)
  if (context.currentFood && !anchor) meal.notice = '当前菜品不符合这次的筛选或营养上限，已重新选择符合条件的搭配。' + meal.notice
  return meal
}

function buildDayPlan(context = {}) {
  if (!readyPlan(context.plan)) return { meals: [], totalEnergyKcal: 0, totalProteinG: 0, totalFiberG: 0,
    partial: true, notice: '请先保存有效的身体资料并计算用餐参考目标。', source: 'local-rules' }
  const used = new Set()
  const meals = MEALS.map(label => {
    const meal = buildMealSuggestion({ ...context, currentFood: null, mealTime: label, usedFoodIds: [...used] })
    meal.items.forEach(item => used.add(idKey(item.id)))
    return meal
  })
  return summarizeDay(meals, context.plan)
}

function summarizeDay(meals, plan, source = 'local-rules') {
  const total = key => round(meals.reduce((sum, meal) => sum + (meal[key] || 0), 0))
  const totalEnergyKcal = total('energyKcal')
  const gap = round(plan.dailyEnergyKcal - totalEnergyKcal)
  const partial = meals.some(meal => meal.partial || !meal.items.length) ||
    Math.abs(gap) > plan.dailyEnergyKcal * 0.1 || total('proteinG') < plan.dailyProteinG || total('fiberG') < plan.dailyFiberG
  const notes = ['三餐仅合计所列食物的示例估算，未计入自行补充的食物。']
  if (meals.some(meal => meal.partial || !meal.items.length)) notes.push('部分餐次仍有食物搭配或营养参考缺口。')
  if (gap > plan.dailyEnergyKcal * 0.1) notes.push(`所列三餐距离每日能量参考值还差约 ${Math.round(gap)} 千卡，不能直接作为完整的一日摄入。`)
  if (gap < -plan.dailyEnergyKcal * 0.1) notes.push(`所列三餐比每日能量参考值高约 ${Math.round(-gap)} 千卡。`)
  if (total('proteinG') < plan.dailyProteinG) notes.push('蛋白质未达到每日参考值。')
  if (total('fiberG') < plan.dailyFiberG) notes.push('膳食纤维未达到每日参考值。')
  return { meals, totalEnergyKcal, totalProteinG: total('proteinG'), totalFiberG: total('fiberG'),
    totalSodiumMg: total('sodiumMg'), energyGapKcal: gap, partial, notice: notes.join(''), source,
    planCoverage: { energy: round(totalEnergyKcal / plan.dailyEnergyKcal * 100),
      protein: plan.dailyProteinG ? round(total('proteinG') / plan.dailyProteinG * 100) : null,
      fiber: plan.dailyFiberG ? round(total('fiberG') / plan.dailyFiberG * 100) : null } }
}

function parsedProfile(updates, currentProfile, notes = []) {
  const changes = Object.keys(updates).filter(field => String(currentProfile[field] || '') !== updates[field])
    .map(field => ({ field, label: LABELS[field], value: updates[field], displayValue: VALUE_LABELS[updates[field]] || updates[field] }))
  const summary = changes.length ? changes.map(change => `${change.label}：${change.displayValue}`).join('；') :
    Object.keys(updates).length ? '所提资料与当前填写内容一致。' : '未识别到可填入的身体资料。'
  return { updates, changes, summary: [summary, ...notes].join(' '), notes, source: 'local-rules', requiresConfirmation: true }
}

function parseBodyProfileMessage(message, currentProfile = {}) {
  if (typeof message !== 'string' || !message.trim()) return null
  const text = message.slice(0, 2000).replace(/㎏/g, 'kg').replace(/厘米|公分/gi, 'cm')
  const updates = {}
  const notes = []
  const isPositiveCapture = match => {
    if (!match) return false
    const numberStart = match.index + match[0].indexOf(match[1])
    return !/[.．−－-]\s*$/.test(text.slice(0, numberStart)) && Number(match[1]) > 0
  }
  const height = text.match(/(?:身高\s*(?:是|为|[:：])?\s*)?(\d+(?:\.\d+)?)\s*(cm|米|m)(?![a-z])/i)
  if (isPositiveCapture(height)) updates.heightCm = String(round(Number(height[1]) * (/^(米|m)$/i.test(height[2]) ? 100 : 1)))
  const age = text.match(/(?:年龄\s*(?:是|为|[:：])?\s*)?(\d+)\s*岁/)
  if (isPositiveCapture(age)) updates.age = String(Number(age[1]))
  const target = text.match(/(?:目标体重|目标|想减到|减到|希望(?:体重)?达到)\s*(?:是|为|[:：])?\s*(\d+(?:\.\d+)?)\s*(公斤|千克|kg|斤)/i)
  if (isPositiveCapture(target)) updates.targetWeightKg = String(Number(target[1]) / (target[2] === '斤' ? 2 : 1))
  // 先剔除目标体重片段，避免把“目标 60 公斤”覆盖当前体重。
  const withoutTarget = target ? text.replace(target[0], '') : text
  const current = withoutTarget.match(/(?:现在(?:体重)?|目前(?:体重)?|当前体重|体重|我重)\s*(?:是|为|[:：])?\s*(\d+(?:\.\d+)?)\s*(公斤|千克|kg|斤)/i) ||
    withoutTarget.match(/(?:^|[,，。;；\s])(\d+(?:\.\d+)?)\s*(公斤|千克|kg|斤)/i)
  // current 的 match.index 属于剔除目标后的文本，检查也使用相同文本。
  if (current && Number(current[1]) > 0 &&
    !/[.．−－-]\s*$/.test(withoutTarget.slice(0, current.index + current[0].indexOf(current[1])))) {
    updates.weightKg = String(Number(current[1]) / (current[2] === '斤' ? 2 : 1))
  }
  if (/[-−－]\s*\d+(?:\.\d+)?\s*(?:cm|米|m|公斤|千克|kg|斤|岁)/i.test(text)) {
    notes.push('未采用负数身高、体重或年龄，请核对后重新填写。')
  }
  if (/(?:性别\s*[:：]?\s*女|我是女|女性|女生)/.test(text) && !/(?:不是|非)\s*(?:女性|女生|女)/.test(text)) updates.sex = 'female'
  else if (/(?:性别\s*[:：]?\s*男|我是男|男性|男生)/.test(text) && !/(?:不是|非)\s*(?:男性|男生|男)/.test(text)) updates.sex = 'male'
  if (/(?:活动量|活动强度)\s*[:：]?\s*(?:高|大)|高强度活动|重体力劳动/.test(text)) updates.activityLevel = 'active'
  else if (/中等活动|中等强度活动|(?:活动量|活动强度)\s*[:：]?\s*中等/.test(text)) updates.activityLevel = 'moderate'
  else if (/轻度活动|轻体力|(?:活动量|活动强度)\s*[:：]?\s*轻/.test(text)) updates.activityLevel = 'light'
  else if (/(?:久坐|基本不运动|很少运动)/.test(text) && !/(?:不|不是)\s*久坐/.test(text)) updates.activityLevel = 'sedentary'
  if (/维持(?:体重)?|保持体重/.test(text) && !/(?:不|不想|不要)\s*(?:维持|保持)/.test(text)) updates.goal = 'maintain'
  else if (/温和减脂|缓慢减脂|慢慢减/.test(text)) updates.goal = 'gentle-loss'
  if (/(?:孕期|怀孕|哺乳)/.test(text) && !/(?:没有|不是|未|不在|非)\s*(?:怀孕|孕期|哺乳)/.test(text)) updates.specialStatus = 'pregnant-or-breastfeeding'
  if (/极速|快速减|暴瘦|断食|不吃饭|一周.{0,8}(?:减|瘦)|(?:每天|每日)\s*(?:[0-9]{1,3}|1000)\s*(?:千卡|大卡)/.test(text)) {
    notes.push('未采用快速减重或极低摄入要求；请使用温和减脂或维持体重目标。')
  }
  if (!Object.keys(updates).length && !notes.length) return null
  return parsedProfile(updates, currentProfile, notes)
}

function buildNutritionAiContext(operation, context = {}) {
  const bodyProfile = PROFILE_FIELDS.reduce((result, key) => {
    if (context.bodyProfile && context.bodyProfile[key] !== undefined) result[key] = context.bodyProfile[key]
    return result
  }, {})
  const labels = operation === 'createDayPlan' ? MEALS : [mealLabel(context)]
  const pools = labels.map(label => ({ label, foods: candidatePool(context, label) }))
  const unique = new Map(pools.flatMap(pool => pool.foods).map(food => [idKey(food.id), food]))
  const anchor = operation === 'explainMeal' && readyPlan(context.plan) ?
    qualifyingAnchor(context, pools[0].foods, mealTargets(context.plan, pools[0].label)) : null
  return { schemaVersion: 1, operation, bodyProfile,
    selectedFoodId: anchor ? `local:${idKey(anchor.id)}` : null,
    plan: context.plan ? { status: context.plan.status, dailyEnergyKcal: context.plan.dailyEnergyKcal,
      dailyProteinG: context.plan.dailyProteinG, dailyFiberG: context.plan.dailyFiberG, dailySodiumMg: context.plan.dailySodiumMg } : null,
    preferences: normalizePreferences(context.preferences),
    message: typeof context.message === 'string' ? context.message.slice(0, 2000) : undefined,
    candidates: [...unique.values()].map(food => ({ id: `local:${idKey(food.id)}`, name: food.name,
      ingredients: [...(food.ingredients || [])], tastes: [...(food.tastes || [])], cuisine: food.cuisine, mealRole: food.mealRole,
      portion: { ...food.portion }, nutrition: { ...getPerServingNutrition(food) } })),
    constraints: { allowedPortionScales: [0.5, 1], noInventedFoodsOrNutrition: true, noDailyDuplicates: true,
      meals: pools.map(pool => ({ label: pool.label, candidateIds: pool.foods.map(food => `local:${idKey(food.id)}`),
        targets: readyPlan(context.plan) ? mealTargets(context.plan, pool.label) : null })),
      requiresProfileConfirmation: true } }
}

function validateNutritionAiResult(operation, raw, context = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { valid: false, errors: ['返回内容不是有效对象。'] }
  if (operation === 'parseProfile') {
    if (!raw.updates || typeof raw.updates !== 'object' || Array.isArray(raw.updates) ||
      !Object.keys(raw.updates).length || Object.keys(raw.updates).some(key => !PROFILE_FIELDS.includes(key))) {
      return { valid: false, errors: ['资料字段不合法。'] }
    }
    if (Object.values(raw.updates).some(value =>
      typeof value !== 'string' && (typeof value !== 'number' || !Number.isFinite(value)))) {
      return { valid: false, errors: ['资料值必须是文字或有限数字。'] }
    }
    const updates = Object.fromEntries(Object.entries(raw.updates).map(([key, value]) => [key, String(value).trim()]))
    const validation = validateBodyProfile({ ...context.bodyProfile, ...updates })
    // 聊天可以逐项填写：仅检查本次更新字段，缺失的必填资料留到保存时检查。
    const errors = validation.errors.filter(error => Object.prototype.hasOwnProperty.call(updates, error.field))
    const merged = validation.profile
    const decimal = value => /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) ? Number(value) : null
    const weight = decimal(merged.weightKg)
    const target = decimal(merged.targetWeightKg)
    const affectsTarget = ['weightKg', 'targetWeightKg', 'goal'].some(key => Object.prototype.hasOwnProperty.call(updates, key))
    if (affectsTarget && merged.goal === 'gentle-loss' && weight >= 35 && weight <= 250 &&
      target >= 35 && target <= 250 && target > weight) {
      errors.push({ field: 'targetWeightKg', message: '减脂目标体重不能高于当前体重。' })
    }
    if (errors.length) return { valid: false, errors: errors.map(error => error.message) }
    return { valid: true, errors: [], result: { ...parsedProfile(updates, context.bodyProfile || {}), source: 'ai-provider' } }
  }
  if (!readyPlan(context.plan)) return { valid: false, errors: ['缺少有效的用餐参考目标。'] }
  const isDay = operation === 'createDayPlan'
  if (!isDay && operation !== 'explainMeal') return { valid: false, errors: ['不支持的操作。'] }
  const rows = isDay ? raw.meals : [{ label: mealLabel(context), items: raw.items }]
  if (!Array.isArray(rows) || rows.length !== (isDay ? 3 : 1) ||
    (isDay && (new Set(rows.map(row => row && row.label)).size !== 3 || rows.some(row => !row || !MEALS.includes(row.label))))) {
    return { valid: false, errors: ['餐次不合法。'] }
  }
  const used = new Set()
  const meals = []
  for (const row of rows) {
    const pool = new Map(candidatePool(context, row.label).map(food => [`local:${idKey(food.id)}`, food]))
    if (!Array.isArray(row.items) || !row.items.length || row.items.length > 2) return { valid: false, errors: ['每餐必须引用 1 至 2 项有效菜品。'] }
    const items = []
    for (const ref of row.items) {
      if (!ref || !pool.has(ref.candidateId) || ![0.5, 1].includes(ref.portionScale) || used.has(ref.candidateId)) {
        return { valid: false, errors: ['菜品、份量、忌口、餐次或重复条件未通过校验。'] }
      }
      used.add(ref.candidateId)
      items.push(portionItem(pool.get(ref.candidateId), ref.portionScale))
    }
    const targets = mealTargets(context.plan, row.label)
    const anchor = !isDay ? qualifyingAnchor(context, [...pool.values()], targets) : null
    if (anchor && !items.some(item => idKey(item.id) === idKey(anchor.id))) {
      return { valid: false, errors: ['这餐搭配必须保留符合条件的当前菜品。'] }
    }
    const totals = sumItems(items)
    if (totals.energyKcal > targets.maxEnergyKcal || totals.sodiumMg > targets.maxSodiumMg) {
      return { valid: false, errors: ['本餐能量或钠超出上限。'] }
    }
    meals.push(makeMeal(items, row.label, targets, 'ai-provider'))
  }
  const result = isDay ? summarizeDay(MEALS.map(label => meals.find(meal => meal.label === label)), context.plan, 'ai-provider') : meals[0]
  // 模型提供的营养数值不会参与结果；说明与本地缺口提示分别呈现。
  if (typeof raw.explanation === 'string') result.explanation = raw.explanation.slice(0, 2000)
  return { valid: true, errors: [], result }
}

function createNutritionAssistant(provider) {
  async function run(operation, context = {}) {
    const local = () => operation === 'explainMeal' ? buildMealSuggestion(context) :
      operation === 'createDayPlan' ? buildDayPlan(context) : parseBodyProfileMessage(context.message, context.bodyProfile)
    if (!provider || typeof provider.run !== 'function' || (operation !== 'parseProfile' && !readyPlan(context.plan))) return local()
    try {
      const raw = await provider.run(operation, buildNutritionAiContext(operation, context))
      const checked = validateNutritionAiResult(operation, raw, context)
      if (checked.valid) return checked.result
    } catch (_) { /* 服务失败时仍使用本地规则；不声称已获得 AI 结果。 */ }
    return local()
  }
  return { explainMeal: context => run('explainMeal', context), createDayPlan: context => run('createDayPlan', context),
    parseProfile: context => run('parseProfile', context) }
}

module.exports = { buildMealSuggestion, buildDayPlan, parseBodyProfileMessage,
  buildNutritionAiContext, validateNutritionAiResult, createNutritionAssistant }
