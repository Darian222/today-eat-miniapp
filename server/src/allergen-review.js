import { createHash } from 'node:crypto'
import { HttpError, allergens } from './validation.js'

const list = value => Array.isArray(value) ? value : []
const lines = value => Array.isArray(value) && value.length > 0 && value.every(item => typeof item === 'string' && item.trim())
const reviewKeys = ['allergenReviewStatus', 'allergenRecipeFingerprint', 'allergensInferred']

// Include supplemental notes and normalized names: both can reveal an omitted
// ingredient even when the primary ingredients textarea has not changed.
export function allergenRecipeFingerprint(recipe) {
  return createHash('sha256').update(JSON.stringify([
    recipe.name ?? null, list(recipe.ingredients), list(recipe.ingredientNames),
    list(recipe.steps), list(recipe.preparations), list(recipe.notes),
    [...list(recipe.allergens)].sort(), recipe.sourceText ?? null,
    recipe.cookingMethod ?? null, recipe.servings ?? null
  ])).digest('hex')
}

function reviewable(recipe) {
  return lines(recipe.ingredients) && lines(recipe.steps) && recipe.steps.length >= 2 &&
    Array.isArray(recipe.allergens) && recipe.allergens.every(item => allergens.includes(item))
}

export function hasCurrentAllergenReview(recipe) {
  const flags = recipe?.metadataFlags
  return Boolean(recipe && reviewable(recipe) && flags?.allergensInferred === false &&
    flags.allergenReviewStatus === 'manual' && flags.allergenRecipeFingerprint === allergenRecipeFingerprint(recipe))
}

export function reconcileAllergenReview(existing = {}, input = {}, merged) {
  if (input.allergenReviewConfirmed !== undefined && typeof input.allergenReviewConfirmed !== 'boolean') {
    throw new HttpError(400, '过敏原复核确认须为布尔值')
  }
  const flags = { ...(merged.metadataFlags || {}) }
  const previous = existing.metadataFlags || {}
  if (input.allergenReviewConfirmed === true) {
    if (!reviewable(merged)) throw new HttpError(400, '复核过敏原须先填写完整食材、至少两步做法及有效过敏原标签')
    flags.allergensInferred = false
    flags.allergenReviewStatus = 'manual'
    flags.allergenRecipeFingerprint = allergenRecipeFingerprint(merged)
  } else if (hasCurrentAllergenReview(existing) && allergenRecipeFingerprint(existing) === allergenRecipeFingerprint(merged)) {
    // Persisted evidence wins over reflected or fabricated metadata in a form.
    for (const key of reviewKeys) flags[key] = previous[key]
  } else {
    const claimedReview = previous.allergenReviewStatus === 'manual' || flags.allergenReviewStatus === 'manual' ||
      previous.allergenRecipeFingerprint !== undefined || flags.allergenRecipeFingerprint !== undefined || flags.allergensInferred === false
    delete flags.allergenRecipeFingerprint
    if (flags.allergensInferred === false) delete flags.allergensInferred
    if (claimedReview) flags.allergenReviewStatus = 'pending'
    else if (previous.allergenReviewStatus === 'pending') flags.allergenReviewStatus = 'pending'
  }
  if (merged.metadataFlags !== undefined || Object.keys(flags).length) merged.metadataFlags = flags
  // Request-level confirmation is never durable review evidence by itself.
  delete merged.allergenReviewConfirmed
  return merged
}
