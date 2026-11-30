import { createRequire } from 'node:module'
import { nutritionRecipeFingerprint, NUTRIENTS } from './nutrition-drafts.js'
import { cuisines, cuisineGroups, allergens } from './validation.js'
import { hasCurrentAllergenReview } from './allergen-review.js'

const require = createRequire(import.meta.url)
const { getPerServingNutrition, DEFAULT_NUTRITION_RULES, selectRecommendation } = require('../../utils/recommendation.js')
const record = value => value && typeof value === 'object' && !Array.isArray(value)
const text = value => typeof value === 'string' && Boolean(value.trim())
const lines = value => Array.isArray(value) && value.length > 0 && value.every(text)
const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0
const knownNutrient = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
const placeholder = /待(?:复核|核验|补|确认)|未知|未提供|未填写/

// This reports existing facts; it neither estimates nutrients nor edits recipes.
export function auditRecipeReadiness(recipes) {
  if (!Array.isArray(recipes) || recipes.some(item => !record(item))) throw new Error('菜谱输入须为对象数组')
  const items = recipes.filter(recipe => !recipe.deletedAt && !recipe.deleted_at).map((recipe, index) => {
    const flags = record(recipe.metadataFlags) ? recipe.metadataFlags : {}
    const issues = []
    const add = (code, message) => issues.push({ code, message })
    const enabled = recipe.enabled === true || recipe.enabled === 1 ? true : recipe.enabled === false || recipe.enabled === 0 ? false : null
    const ingredientsComplete = lines(recipe.ingredients)
    const stepsComplete = lines(recipe.steps)
    if (!ingredientsComplete) add('INGREDIENTS_MISSING', '食材原文缺失、为空或含无效条目，无法核对忌口及配方营养')
    if (!lines(recipe.ingredientNames)) add('INGREDIENT_NAMES_MISSING', '尚未记录完整的标准食材名，需核对原配方后整理')
    if (!stepsComplete) add('STEPS_MISSING', '制作步骤缺失或不完整，需补回具体配方')
    if (!lines(recipe.tastes)) add('TASTES_MISSING', '口味标签尚未填写，不能据菜名强行补全')

    const portionComplete = record(recipe.portion) && positive(recipe.portion.grams) && positive(recipe.portion.servings)
    if (!portionComplete) add('PORTION_INCOMPLETE', '缺少有效的成品可食总重或营养对应份数，菜谱用餐人数不能替代营养份量')
    const missingNutritionFields = NUTRIENTS.filter(key => !knownNutrient(recipe.nutrition?.[key]))
    if (missingNutritionFields.length) add('NUTRIENTS_INCOMPLETE', '六项正式营养存在未知或无效值；未知不按0处理')
    const perServing = getPerServingNutrition(recipe)
    const nutritionUsable = Boolean(perServing)
    const draft = flags.nutritionEstimateDraft
    const stale = flags.nutritionReviewStatus === 'needs-recalculation' || draft?.status === 'stale'
    if (stale) add('NUTRITION_STALE', '配方营养已标记失效，须重新计算并人工复核')
    if (draft?.status === 'pending') add('NUTRITION_DRAFT_PENDING', '有待复核估算草稿；草稿不替代正式营养')
    if (!missingNutritionFields.length && portionComplete && !nutritionUsable && !stale) {
      add('NUTRITION_NOT_USABLE', '每人份营养计算结果无效，需核对数值与份量')
    }
    const nutritionSourceRecorded = text(recipe.nutrition?.source) && !placeholder.test(recipe.nutrition.source)
    const nutritionReviewRecorded = ['verified', 'reviewed-estimate'].includes(flags.nutritionReviewStatus)
    const nutritionBindingMatches = flags.nutritionRecipeFingerprint === nutritionRecipeFingerprint(recipe)
    if (recipe.nutrition && !nutritionSourceRecorded) add('NUTRITION_SOURCE_MISSING', '正式营养缺少明确数据来源，或来源仍标待核验')
    if (recipe.nutrition && !nutritionReviewRecorded) add('NUTRITION_REVIEW_UNCONFIRMED', '未记录本配方营养已人工复核；数值齐全不代表已复核')
    if (recipe.nutrition && !nutritionBindingMatches) add('NUTRITION_BINDING_UNCONFIRMED', '正式营养未绑定当前配方与份量，需通过后台复核保存')
    if (recipe.nutrition && recipe.nutrition.estimated !== false) {
      add('NUTRITION_ESTIMATED', '营养为配方估算或未注明实测，须保留估算标记和假设，不视为成品实测')
    }
    const nutritionReviewed = nutritionUsable && nutritionSourceRecorded && nutritionReviewRecorded && nutritionBindingMatches && !stale
    const nutritionReviewNeeded = Boolean(recipe.nutrition && !nutritionReviewed) || ['pending', 'stale'].includes(draft?.status) || ['pending', 'needs-recalculation'].includes(flags.nutritionReviewStatus)

    const allergensValid = Array.isArray(recipe.allergens) && recipe.allergens.every(value => text(value) && allergens.includes(value))
    if (!allergensValid) add('ALLERGEN_LABELS_INVALID', '过敏原标签缺失或含当前系统无法识别的标签，需人工核对')
    // Inference is never promoted to manual review, even if another submitted
    // flag claims manual status. An empty label list does not prove absence.
    const allergenReviewRecorded = allergensValid && hasCurrentAllergenReview(recipe)
    if (flags.allergensInferred === true) add('ALLERGENS_INFERRED', '过敏原来自食材规则识别，须核对全部原料、调味品包装及遗漏项')
    else if (!allergenReviewRecorded) add('ALLERGEN_REVIEW_UNCONFIRMED', '未记录逐道人工核对过敏原；空标签不代表不含过敏原')
    if (flags.allergenReviewStatus === 'manual' && !allergenReviewRecorded) add('ALLERGEN_BINDING_UNCONFIRMED', '过敏原人工复核未绑定当前配方，须重新核对后确认保存')
    if (!ingredientsComplete && allergenReviewRecorded) add('ALLERGEN_INGREDIENTS_UNVERIFIABLE', '即使记录过人工核对，缺失原配方仍无法核查过敏原')
    const allergenReviewNeeded = !allergenReviewRecorded || !ingredientsComplete

    const sourceRecorded = text(recipe.source) && !placeholder.test(recipe.source)
    const licenseRecorded = text(recipe.sourceLicense)
    if (!sourceRecorded) add('SOURCE_MISSING', '菜谱来源缺失或仍待复核，需补充可追溯出处')
    if (!licenseRecorded) add('SOURCE_RIGHTS_UNCONFIRMED', '未记录来源许可或自有内容依据，需确认可展示范围')
    if (flags.sourceContentUnverified === true) add('SOURCE_CONTENT_UNVERIFIED', '原文内容尚未核对，需确认食材、步骤与出处一致')
    const sourceReviewNeeded = !sourceRecorded || !licenseRecorded || flags.sourceContentUnverified === true

    const cuisinePending = !cuisines.includes(recipe.cuisine) || recipe.cuisine === '待确认' || flags.cuisineReviewStatus === 'pending' ||
      (flags.cuisineInferred === true && !['manual', 'source-explicit', 'general-home-style'].includes(flags.cuisineReviewStatus))
    const groupPending = !cuisineGroups.includes(recipe.cuisineGroup)
    if (cuisinePending) add('CUISINE_UNCONFIRMED', '菜系缺失、待确认或缺少明确归属依据，需核对来源')
    if (groupPending) add('CUISINE_GROUP_UNCONFIRMED', '尚未明确归入中华菜谱或其他菜谱，不在此审计中自动归类')
    const classificationReviewNeeded = cuisinePending || groupPending
    const recommendationAvailable = enabled === true && flags.browseOnly !== true
    const mainMeal = ['主食', '菜肴'].includes(recipe.mealRole)
    const fatLossDataReady = recommendationAvailable && mainMeal && nutritionUsable && perServing.energyKcal > 0
    const fatLossReviewedDataReady = fatLossDataReady && nutritionReviewed && ingredientsComplete && !allergenReviewNeeded && !sourceReviewNeeded
    // Reuse the runtime selector so threshold checks stay aligned with the app.
    const matchesDefaultNutritionRules = fatLossDataReady && Boolean(selectRecommendation({
      candidates: [recipe], mode: 'fat-loss', nutritionRules: DEFAULT_NUTRITION_RULES
    }))
    if (flags.browseOnly === true) add('BROWSE_ONLY', '此条目仅供浏览，不参与正餐推荐')
    if (!mainMeal) add('MEAL_ROLE_NOT_MAIN', '当前餐食类型不属于主食或菜肴，不进入现行减脂候选')
    if (nutritionUsable && perServing.energyKcal <= 0) add('ENERGY_NOT_POSITIVE', '每人份热量须大于0才可进入现行减脂推荐')
    return {
      index, id: Number.isSafeInteger(recipe.id) ? recipe.id : null,
      name: text(recipe.name) ? recipe.name.trim().slice(0, 60) : '未命名菜谱',
      enabled, recommendationAvailable, ingredientsComplete, portionComplete: Boolean(portionComplete),
      nutritionUsable, nutritionReviewed: Boolean(nutritionReviewed), nutritionReviewNeeded, missingNutritionFields,
      perServingNutrition: perServing ? Object.fromEntries([...NUTRIENTS, 'grams'].map(key => [key, perServing[key]])) : null,
      fatLossDataReady, fatLossReviewedDataReady: Boolean(fatLossReviewedDataReady), matchesDefaultNutritionRules,
      allergenReviewNeeded, sourceReviewNeeded, classificationReviewNeeded,
      needsHumanReview: issues.some(issue => issue.code !== 'BROWSE_ONLY' && issue.code !== 'MEAL_ROLE_NOT_MAIN' && issue.code !== 'NUTRITION_ESTIMATED'),
      issues
    }
  })
  const count = (key, subset = items) => subset.filter(item => item[key]).length
  const enabled = items.filter(item => item.enabled === true)
  const summarize = subset => ({
    total: subset.length, recommendationAvailable: count('recommendationAvailable', subset),
    nutritionUsable: count('nutritionUsable', subset), nutritionReviewed: count('nutritionReviewed', subset),
    missingNutrition: subset.filter(item => !item.nutritionUsable).length, nutritionReviewNeeded: count('nutritionReviewNeeded', subset),
    fatLossDataReady: count('fatLossDataReady', subset), fatLossReviewedDataReady: count('fatLossReviewedDataReady', subset),
    matchesDefaultNutritionRules: count('matchesDefaultNutritionRules', subset),
    missingIngredients: subset.filter(item => !item.ingredientsComplete).length,
    allergenReviewNeeded: count('allergenReviewNeeded', subset), sourceReviewNeeded: count('sourceReviewNeeded', subset),
    classificationReviewNeeded: count('classificationReviewNeeded', subset), needsHumanReview: count('needsHumanReview', subset)
  })
  return {
    version: 1, mode: 'read-only', scope: 'explicit-input-recipes-only',
    summary: summarize(items), enabledSummary: summarize(enabled), unknownEnabledCount: items.filter(item => item.enabled === null).length,
    excludedDeletedCount: recipes.length - items.length,
    defaultNutritionRules: { ...DEFAULT_NUTRITION_RULES },
    limitations: [
      '统计只针对显式输入的菜谱快照，不代表线上数据库或全部来源的完成比例。',
      '未提供enabled状态的公开来源条目记为未知，不假定已经上架；enabledSummary只统计显式上架项。',
      'nutritionUsable沿用现行每人份营养计算；nutritionReviewed另要求复核状态、明确来源和当前配方指纹。',
      'fatLossDataReady只表示现行减脂规则资料可用，不代表满足某位用户的本餐阈值或全部忌口。',
      'matchesDefaultNutritionRules仅检查示例阈值；实际用户的身体目标、用餐预算和忌口须另行筛选。',
      'fatLossReviewedDataReady额外要求完整食材与过敏原、来源的复核记录，不自动阻断或修改运行时推荐。',
      '未推断食材用量、未填营养数值、未调用模型或远程服务，未写数据库或其他文件。'
    ], items
  }
}

