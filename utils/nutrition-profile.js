const DEFAULT_BODY_PROFILE = {
  heightCm: '', weightKg: '', age: '', sex: '', activityLevel: '',
  goal: 'gentle-loss', targetWeightKg: '', specialStatus: 'none'
}

const SEX_OPTIONS = [{ key: 'male', label: '男性' }, { key: 'female', label: '女性' }]
// These four factors are product estimates, not measurements of an individual's PAL.
const ACTIVITY_OPTIONS = [
  { key: 'sedentary', label: '久坐为主', factor: 1.4 },
  { key: 'light', label: '少量活动', factor: 1.6 },
  { key: 'moderate', label: '规律活动', factor: 1.8 },
  { key: 'active', label: '活动较多', factor: 2.0 }
]
const GOAL_OPTIONS = [{ key: 'maintain', label: '维持体重' }, { key: 'gentle-loss', label: '温和减脂' }]
const SPECIAL_STATUS_OPTIONS = [
  { key: 'none', label: '非孕期、非哺乳期' },
  { key: 'pregnant-or-breastfeeding', label: '孕期或哺乳期' }
]

const NUTRITION_PLAN_SOURCES = {
  restingEnergy: 'https://pubmed.ncbi.nlm.nih.gov/2305711/?format=pubmed',
  adultScopeAndActivity: 'https://www.niddk.nih.gov/bwp',
  proteinAndFiber: 'https://www.canada.ca/en/health-canada/services/food-nutrition/healthy-eating/dietary-reference-intakes/tables/reference-values-macronutrients.html',
  sodium: 'https://www.fda.gov/food/nutrition-education-resources-materials/sodium-your-diet'
}

const MODEL_VERSION = 'mifflin-v1'
const MEAL_FRACTIONS = { '早餐': 0.3, '午餐': 0.35, '晚餐': 0.35 }

function inputString(value, fallback = '') {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return fallback
}

function normalizeBodyProfile(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const profile = {}
  for (const field of Object.keys(DEFAULT_BODY_PROFILE)) {
    // Only omitted settings use defaults. Explicit empty/invalid enums must be validated.
    profile[field] = inputString(input[field], input[field] === undefined ? DEFAULT_BODY_PROFILE[field] : '')
  }
  return profile
}

function numericInput(value) {
  // Form input must be plain decimal text: reject units, exponents and JS hex syntax.
  if (typeof value !== 'string' || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function hasOption(options, key) {
  return options.some(option => option.key === key)
}

function validateBodyProfile(raw) {
  const profile = normalizeBodyProfile(raw)
  const errors = []
  const numericFields = [
    { field: 'heightCm', label: '身高', min: 120, max: 220, unit: '厘米' },
    { field: 'weightKg', label: '体重', min: 35, max: 250, unit: '公斤' },
    { field: 'age', label: '年龄', min: 18, max: 80, unit: '岁', integer: true }
  ]
  for (const rule of numericFields) {
    const number = numericInput(profile[rule.field])
    if (number === null) errors.push({ field: rule.field, message: `请填写有效的${rule.label}（${rule.unit}）` })
    else if (rule.integer && !Number.isInteger(number)) errors.push({ field: rule.field, message: '年龄请填写整数' })
    else if (number < rule.min || number > rule.max) errors.push({ field: rule.field, message: `${rule.label}需在 ${rule.min}–${rule.max} ${rule.unit}范围内` })
  }
  for (const rule of [
    { field: 'sex', options: SEX_OPTIONS, message: '请选择计算用性别' },
    { field: 'activityLevel', options: ACTIVITY_OPTIONS, message: '请选择日常活动量' },
    { field: 'goal', options: GOAL_OPTIONS, message: '请选择维持体重或温和减脂' },
    { field: 'specialStatus', options: SPECIAL_STATUS_OPTIONS, message: '请选择孕期或哺乳期状态' }
  ]) {
    if (!hasOption(rule.options, profile[rule.field])) errors.push({ field: rule.field, message: rule.message })
  }
  const rawTarget = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.targetWeightKg : undefined
  const invalidTargetType = rawTarget !== null && rawTarget !== undefined &&
    (typeof rawTarget !== 'string' && typeof rawTarget !== 'number' || typeof rawTarget === 'number' && !Number.isFinite(rawTarget))
  if (invalidTargetType) {
    errors.push({ field: 'targetWeightKg', message: '目标体重请填写有效数字，或留空' })
  } else if (profile.targetWeightKg !== '') {
    const target = numericInput(profile.targetWeightKg)
    const weight = numericInput(profile.weightKg)
    if (target === null || target < 35 || target > 250) {
      errors.push({ field: 'targetWeightKg', message: '目标体重请填写 35–250 公斤范围内的有效数字，或留空' })
    } else if (profile.goal === 'gentle-loss' && weight !== null && target > weight) {
      errors.push({ field: 'targetWeightKg', message: '减脂目标体重不能高于当前体重' })
    }
  }
  return { valid: errors.length === 0, profile, errors, message: errors.length ? errors[0].message : '' }
}

function emptyPlan(profile, status, notice, bmi = null) {
  return {
    status, profile, bmi, bmiText: bmi === null ? '待填写' : bmi.toFixed(1),
    restingEnergyKcal: null, maintenanceEnergyKcal: null, dailyEnergyKcal: null,
    dailyProteinG: null, dailyFiberG: null, dailySodiumMg: null, deficitKcal: null,
    goalLabel: (GOAL_OPTIONS.find(option => option.key === profile.goal) || {}).label || '待选择',
    notice, source: 'local-estimate', modelVersion: MODEL_VERSION
  }
}

function roundOne(value) {
  return Math.round(value * 10) / 10
}

function estimateNutritionPlan(raw) {
  const validation = validateBodyProfile(raw)
  const profile = validation.profile
  const age = numericInput(profile.age)
  // Explicit unsupported states do not expose calorie numbers, even before the form is complete.
  if (age !== null && Number.isInteger(age) && age > 0 && age < 18) {
    return emptyPlan(profile, 'unsupported', '当前估算仅适用于成年人，未满 18 岁不生成减脂目标。')
  }
  if (profile.specialStatus === 'pregnant-or-breastfeeding') {
    return emptyPlan(profile, 'unsupported', '孕期或哺乳期不使用这套减脂估算，请按专业营养指导安排饮食。')
  }
  if (!validation.valid) return emptyPlan(profile, 'incomplete', validation.message)

  const height = numericInput(profile.heightCm)
  const weight = numericInput(profile.weightKg)
  const heightM = height / 100
  const rawBmi = weight / (heightM * heightM)
  const bmi = roundOne(rawBmi)
  if (rawBmi < 18.5) {
    return emptyPlan(profile, 'unsupported', '当前 BMI 低于 18.5，不生成减脂目标，请先关注营养充足。', bmi)
  }
  const target = numericInput(profile.targetWeightKg)
  if (profile.goal === 'gentle-loss' && target !== null && target / (heightM * heightM) < 18.5) {
    return emptyPlan(profile, 'unsupported', '目标体重对应的 BMI 低于 18.5，请调整目标体重。', bmi)
  }

  // Mifflin–St Jeor estimates resting expenditure (REE), not measured BMR.
  // Original simplified equation: 10w + 6.25h - 5a + 5 (male), -161 (female).
  const restingEnergy = 10 * weight + 6.25 * height - 5 * age + (profile.sex === 'male' ? 5 : -161)
  const factor = ACTIVITY_OPTIONS.find(option => option.key === profile.activityLevel).factor
  const maintenanceEnergy = restingEnergy * factor
  // Product policy: modest 10% deficit capped at 300 kcal, with conservative guardrails.
  // The REE / 1200 / 1500 bounds are product guardrails, not a guarantee of safe intake.
  const energyFloor = Math.max(restingEnergy, profile.sex === 'female' ? 1200 : 1500)
  const requestedDeficit = profile.goal === 'gentle-loss' && target !== weight ? Math.min(maintenanceEnergy * 0.1, 300) : 0
  const dailyEnergy = Math.min(maintenanceEnergy, Math.max(maintenanceEnergy - requestedDeficit, energyFloor))
  const dailyEnergyKcal = Math.round(dailyEnergy)
  const maintenanceEnergyKcal = Math.round(maintenanceEnergy)
  const deficitKcal = maintenanceEnergyKcal - dailyEnergyKcal
  // General adult reference values; individual clinical/sport requirements can differ.
  // Protein uses 0.8 g/kg/day; fiber uses 14 g/1000 kcal; sodium is an upper reference.
  let notice = '按成年人资料进行本机估算；活动量为粗略分档，实际需求会有差异。营养数值是一般参考，一道菜不等于完整一餐。'
  if (requestedDeficit > 0 && deficitKcal === 0) notice = '本次估算不足以留出温和热量缺口，先按维持体重参考选择餐食。' + notice
  if (profile.goal === 'gentle-loss' && target === weight) notice = '目标体重与当前相同，本次按维持体重估算。' + notice
  return {
    status: 'ready', profile, bmi, bmiText: bmi.toFixed(1),
    restingEnergyKcal: Math.round(restingEnergy), maintenanceEnergyKcal, dailyEnergyKcal,
    dailyProteinG: roundOne(weight * 0.8), dailyFiberG: roundOne(dailyEnergyKcal * 14 / 1000),
    dailySodiumMg: 2300, deficitKcal,
    goalLabel: GOAL_OPTIONS.find(option => option.key === profile.goal).label,
    notice, source: 'local-estimate', modelVersion: MODEL_VERSION
  }
}

function nutritionRulesForMeal(plan, mealTime = '午餐') {
  if (!plan || plan.status !== 'ready') return null
  const numericFields = ['dailyEnergyKcal', 'dailyProteinG', 'dailyFiberG', 'dailySodiumMg']
  if (numericFields.some(field => typeof plan[field] !== 'number' || !Number.isFinite(plan[field]) || plan[field] <= 0)) return null
  // Only ordinary meals are allocated. Unknown/snack requests are explicitly labelled as lunch.
  const allocatedMeal = Object.prototype.hasOwnProperty.call(MEAL_FRACTIONS, mealTime) ? mealTime : '午餐'
  const mealFraction = MEAL_FRACTIONS[allocatedMeal]
  // 30/35/35 is a product allocation, not a physiological requirement.
  const mealEnergyKcal = Math.round(plan.dailyEnergyKcal * mealFraction)
  const mealProteinG = roundOne(plan.dailyProteinG * mealFraction)
  const mealFiberG = roundOne(plan.dailyFiberG * mealFraction)
  const mealSodiumMg = Math.floor(plan.dailySodiumMg * mealFraction)
  return {
    // Filtering applies to one dish/staple, not a complete meal: request part of meal protein/fiber.
    maxEnergyKcal: mealEnergyKcal, minProteinG: roundOne(mealProteinG * 0.7),
    minFiberG: roundOne(mealFiberG * 0.35), maxSodiumMg: mealSodiumMg,
    mealTime: allocatedMeal, mealFraction, mealEnergyKcal, mealProteinG, mealFiberG, mealSodiumMg
  }
}

module.exports = {
  DEFAULT_BODY_PROFILE, SEX_OPTIONS, ACTIVITY_OPTIONS, GOAL_OPTIONS, SPECIAL_STATUS_OPTIONS,
  NUTRITION_PLAN_SOURCES, normalizeBodyProfile, validateBodyProfile, estimateNutritionPlan, nutritionRulesForMeal
}
