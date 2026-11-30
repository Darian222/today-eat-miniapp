import { createHash } from 'node:crypto'

export const NUTRIENTS = ['energyKcal', 'proteinG', 'fatG', 'carbsG', 'fiberG', 'sodiumMg']

// A draft belongs to one concrete recipe, not every dish sharing its name.
export function recipeNutritionFingerprint(recipe) {
  const fields = ['name', 'ingredients', 'steps', 'preparations', 'servings', 'cookingMethod']
  return createHash('sha256').update(JSON.stringify(fields.map(key => recipe[key] ?? null))).digest('hex')
}

// The same cooked recipe can describe different quantities. Formal nutrition
// therefore also belongs to its stated edible weight and number of portions.
export function nutritionRecipeFingerprint(recipe) {
  const portion = recipe.portion
  return createHash('sha256').update(JSON.stringify([
    recipeNutritionFingerprint(recipe),
    portion ? [portion.label, portion.grams, portion.servings] : null
  ])).digest('hex')
}

export function normalizeNutritionDraft(input) {
  const fail = () => { throw new Error('营养估算草稿格式不正确') }
  const record = value => value && typeof value === 'object' && !Array.isArray(value)
  const text = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit
  const number = (value, positive = false) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1000000 && (!positive || value > 0)
  if (!record(input) || input.version !== 1 || !/^[a-f0-9]{64}$/.test(input.recipeFingerprint || '') ||
      !['pending', 'applied', 'stale'].includes(input.status) || !record(input.portion) || !record(input.nutrition)) fail()
  if (!text(input.portion.label, 150) || !number(input.portion.grams, true) || !number(input.portion.servings, true) ||
      !text(input.nutrition.source, 300) || NUTRIENTS.some(key => !number(input.nutrition[key])) || input.nutrition.estimated !== true) fail()
  if (!Array.isArray(input.ingredients) || !input.ingredients.length || input.ingredients.length > 100 ||
      !Array.isArray(input.assumptions) || input.assumptions.length > 30 || input.assumptions.some(value => !text(value, 1000)) ||
      !text(input.computedAt, 50) || !Number.isFinite(Date.parse(input.computedAt))) fail()
  const ingredients = input.ingredients.map(item => {
    if (!record(item) || !text(item.original, 300) || !text(item.name, 100) || !number(item.grams, true) ||
        !['string', 'number'].includes(typeof item.referenceId) || !text(String(item.referenceId), 100) || !text(item.sourceUrl, 2000)) fail()
    let url
    try { url = new URL(item.sourceUrl) } catch { fail() }
    if (url.protocol !== 'https:') fail()
    return { original: item.original, name: item.name, grams: item.grams, referenceId: String(item.referenceId), sourceUrl: item.sourceUrl }
  })
  return {
    version: 1, recipeFingerprint: input.recipeFingerprint, status: input.status,
    portion: { label: input.portion.label, grams: input.portion.grams, servings: input.portion.servings },
    nutrition: { ...Object.fromEntries(NUTRIENTS.map(key => [key, input.nutrition[key]])), estimated: true, source: input.nutrition.source },
    ingredients, assumptions: [...input.assumptions], computedAt: input.computedAt
  }
}

export function reconcileNutritionDraft(existing, input, merged) {
  if (input.nutritionReviewConfirmed !== undefined && typeof input.nutritionReviewConfirmed !== 'boolean') {
    throw new Error('营养复核确认须为布尔值')
  }
  const oldDraft = existing.metadataFlags?.nutritionEstimateDraft
  const draft = merged.metadataFlags?.nutritionEstimateDraft
  const draftChanged = draft && recipeNutritionFingerprint(merged) !== draft.recipeFingerprint
  const draftEvidence = value => value ? JSON.stringify([
    value.recipeFingerprint, value.portion, value.nutrition, value.ingredients, value.assumptions, value.computedAt
  ]) : null
  const adopting = draft?.status === 'applied' &&
    (oldDraft?.status !== 'applied' || draftEvidence(oldDraft) !== draftEvidence(draft))
  if (adopting && draftChanged) throw new Error('配方或人数已改变，请重新估算营养后再采用草稿')
  if (adopting && (!merged.nutrition || merged.nutrition.estimated !== true || !merged.portion || !merged.nutrition.source?.trim())) {
    throw new Error('采用估算草稿须填写完整份量、六项营养与数据来源，并保留估算标记')
  }
  if (draftChanged && (draft.status === 'pending' || draft.status === 'applied')) {
    merged.metadataFlags = { ...merged.metadataFlags, nutritionEstimateDraft: { ...draft, status: 'stale' }, nutritionReviewStatus: 'needs-recalculation' }
  }

  const flags = { ...(merged.metadataFlags || {}) }
  // A reflected full editor form must not assert its own freshness. Compare
  // against the persisted binding and review state, never the submitted flags.
  const currentFingerprint = nutritionRecipeFingerprint(merged)
  const previousFingerprint = existing.metadataFlags?.nutritionRecipeFingerprint || nutritionRecipeFingerprint(existing)
  const contextChanged = currentFingerprint !== previousFingerprint
  const sameNutrition = (a, b) => JSON.stringify(a ? [...NUTRIENTS.map(key => a[key]), a.estimated !== false, a.source?.trim()] : null) ===
    JSON.stringify(b ? [...NUTRIENTS.map(key => b[key]), b.estimated !== false, b.source?.trim()] : null)
  const nutritionChanged = !sameNutrition(merged.nutrition, existing.nutrition)
  const alreadyStale = existing.metadataFlags?.nutritionReviewStatus === 'needs-recalculation' || oldDraft?.status === 'stale'
  const reviewed = input.nutritionReviewConfirmed === true || adopting

  if (!merged.nutrition) {
    delete flags.nutritionRecipeFingerprint
    merged.metadataFlags = flags
    return
  }
  if (!reviewed && nutritionChanged) {
    throw new Error('录入或修改营养资料须先确认已复核当前配方、份量与数据来源')
  }
  if (!reviewed && (contextChanged || alreadyStale || (draftChanged && oldDraft?.status === 'applied'))) {
    merged.nutrition = null
    delete flags.nutritionRecipeFingerprint
    flags.nutritionReviewStatus = 'needs-recalculation'
    flags.nutritionUnavailable = true
    merged.metadataFlags = flags
    return
  }
  if (reviewed) {
    if (!merged.portion || !merged.nutrition.source?.trim() ||
        NUTRIENTS.some(key => typeof merged.nutrition[key] !== 'number' || !Number.isFinite(merged.nutrition[key]) || merged.nutrition[key] < 0)) {
      throw new Error('复核营养须填写完整份量、六项营养与数据来源')
    }
    // A manually reviewed replacement supersedes an obsolete estimate. Keeping
    // that draft active would make the repaired record permanently unusable.
    if (!adopting && flags.nutritionEstimateDraft &&
        (flags.nutritionEstimateDraft.status !== 'applied' || draftChanged || nutritionChanged || contextChanged)) {
      delete flags.nutritionEstimateDraft
    }
    flags.nutritionReviewStatus = merged.nutrition.estimated === false ? 'verified' : 'reviewed-estimate'
    flags.nutritionUnavailable = false
  }
  // Legacy manual records acquire a binding on an otherwise unchanged save;
  // this does not let an edited recipe reuse the old values without review.
  flags.nutritionRecipeFingerprint = currentFingerprint
  merged.metadataFlags = flags
}
