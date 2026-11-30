import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { estimateRecipeNutrition, nutritionReferenceIssues } from '../src/nutrition-estimation.js'
import { recipeNutritionFingerprint } from '../src/nutrition-drafts.js'

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const references = JSON.parse(fs.readFileSync(path.join(serverRoot, 'catalog/nutrition-reference/references.json'), 'utf8'))
const ref = id => references.items.find(item => item.id === `usda-fdc-${id}`)
const recipe = { name: '测试配方：带皮生番茄拌糖', ingredients: ['带皮生番茄200克（可食部分）', '颗粒白砂糖20克'], steps: ['将切好的带皮番茄与白砂糖拌匀，所有汁液一同食用'], servings: 2 }
const input = () => ({
  recipe: structuredClone(recipe), references: structuredClone(references), cookedGrams: 220, servings: 2,
  measurements: [
    { original: recipe.ingredients[0], name: ref(170457).name, grams: 200, referenceId: ref(170457).id },
    { original: recipe.ingredients[1], name: ref(169655).name, grams: 20, referenceId: ref(169655).id }
  ], assumptions: ['测试输入：两项均为实际可食克重，拌好成品为220克。'], computedAt: '2026-10-16T00:00:00.000Z'
})
const codes = result => result.issues?.map(issue => issue.code) || []

test('USDA references preserve original identities and all six source values including explicit zero and sodium in water', () => {
  assert.ok(references.items.length >= 6)
  assert.equal(new Set(references.items.map(item => item.id)).size, references.items.length)
  for (const id of [170457, 169655, 174158, 171077, 172217, 173468]) assert.ok(ref(id), `Original reference ${id} must remain`)
  for (const item of references.items) {
    assert.deepEqual(nutritionReferenceIssues(item), [])
    for (const [key, value] of Object.entries(item.nutrientsPer100g)) assert.equal(value, item.nutrientEvidence[key].amount)
    assert.equal(item.sourceVersion, '2019-04-01')
    assert.match(item.rawFileSha256, /^[a-f0-9]{64}$/)
  }
  assert.equal(ref(174158).nutrientsPer100g.sodiumMg, 2)
  assert.equal(ref(169655).nutrientsPer100g.fiberG, 0)
})

test('sums ingredient grams into a whole-recipe estimate without dividing by servings', () => {
  const result = estimateRecipeNutrition(input())
  assert.ok(result.draft)
  assert.equal(result.draft.status, 'pending')
  assert.equal(result.draft.recipeFingerprint, recipeNutritionFingerprint(recipe))
  assert.deepEqual(result.draft.nutrition, {
    energyKcal: 113.4, proteinG: 1.76, fatG: 0.4, carbsG: 27.776, fiberG: 2.4, sodiumMg: 10.2,
    estimated: true, source: result.draft.nutrition.source
  })
  assert.equal(result.draft.portion.grams, 220)
  assert.equal(result.draft.portion.servings, 2)
  assert.ok(result.draft.assumptions.some(value => value.includes('待人工复核')))
  assert.match(result.draft.nutrition.source, /170457@2019-04-01/)
})

test('unknown oil and salt amounts remain issues rather than zero-valued nutrition', () => {
  const options = input()
  options.recipe.ingredients.push('油适量', '盐少许')
  const result = estimateRecipeNutrition(options)
  assert.equal(result.draft, undefined)
  assert.equal(result.issues.filter(issue => issue.code === 'UNMATCHED_INGREDIENT').length, 2)
})

test('missing sodium is not converted to zero', () => {
  const options = input()
  delete options.references.items.find(item => item.id === ref(170457).id).nutrientsPer100g.sodiumMg
  const result = estimateRecipeNutrition(options)
  assert.equal(result.draft, undefined)
  assert.ok(codes(result).includes('MISSING_REFERENCE_NUTRIENT'))
})

test('missing cooked weight does not fall back to raw ingredient sum', () => {
  const options = input()
  delete options.cookedGrams
  const result = estimateRecipeNutrition(options)
  assert.equal(result.draft, undefined)
  assert.ok(codes(result).includes('MISSING_COOKED_WEIGHT'))
})

test('rejects numeric strings, source-free references, wrong names, unknown references and stale ingredient lines', () => {
  for (const [mutation, expected] of [
    [options => { options.measurements[0].grams = '200' }, 'MISSING_EDIBLE_GRAMS'],
    [options => { delete options.references.items[0].sourceVersion }, 'INVALID_REFERENCE_SOURCE'],
    [options => { options.measurements[0].name = '熟番茄' }, 'REFERENCE_NAME_MISMATCH'],
    [options => { options.measurements[0].referenceId = 'unknown' }, 'UNKNOWN_REFERENCE'],
    [options => { options.recipe.ingredients[0] = '另一种配方原料' }, 'UNKNOWN_INGREDIENT']
  ]) {
    const options = input(); mutation(options)
    const result = estimateRecipeNutrition(options)
    assert.equal(result.draft, undefined)
    assert.ok(codes(result).includes(expected), expected)
  }
})

test('requires every original line to be covered once, and records justified utensil exclusions', () => {
  const options = input()
  const original = '原文必备（未在计算段列明用量）：冰箱'
  options.recipe.ingredients.push(original)
  options.excluded = [{ original, category: 'equipment', reason: '冷藏器具，不食用。' }]
  const result = estimateRecipeNutrition(options)
  assert.ok(result.draft)
  assert.ok(result.draft.assumptions.some(value => value.includes('明确排除') && value.includes(original)))
  options.measurements.push(options.measurements[0])
  assert.ok(codes(estimateRecipeNutrition(options)).includes('DUPLICATE_INGREDIENT'))
})

test('cannot exclude food or unmeasured oil as equipment or cooking water', () => {
  const options = input()
  options.recipe.ingredients.push('食用油适量')
  options.excluded = [{ original: '食用油适量', category: 'equipment', reason: '没有克数，先忽略。' }]
  assert.ok(codes(estimateRecipeNutrition(options)).includes('INVALID_EXCLUSION'))
  options.excluded[0].category = 'processing-medium'
  assert.ok(codes(estimateRecipeNutrition(options)).includes('INVALID_EXCLUSION'))
  for (const original of ['食用油（平底锅用）', '冰箱，食盐2克', '饮用水1000ml（用于蒸锅），食盐2g']) {
    const attempt = input()
    attempt.recipe.ingredients.push(original)
    attempt.excluded = [{ original, category: original.startsWith('饮用水') ? 'processing-medium' : 'equipment', reason: '排除测试' }]
    assert.ok(codes(estimateRecipeNutrition(attempt)).includes('INVALID_EXCLUSION'), original)
  }
})

test('equipment exclusions reject cooking instructions and compound food lines, while allowing a simple count', () => {
  for (const original of ['鸡肉放入冰箱', '食用油倒入平底锅', '冰箱（放入冬瓜）', '蒸锅，加入扁桃仁']) {
    const options = input()
    options.recipe.ingredients.push(original)
    options.excluded = [{ original, category: 'equipment', reason: '器具排除测试' }]
    const result = estimateRecipeNutrition(options)
    assert.equal(result.draft, undefined, original)
    assert.ok(codes(result).includes('INVALID_EXCLUSION'), original)
  }
  for (const original of ['冰箱一台', '菜刀 1 把', '筷子一双']) {
    const options = input()
    options.recipe.ingredients.push(original)
    options.excluded = [{ original, category: 'equipment', reason: '纯器具，不食用。' }]
    assert.ok(estimateRecipeNutrition(options).draft, original)
  }
})

test('processing water exclusions require a complete pure-water line with a nonfood purpose', () => {
  for (const original of ['糖水1000ml（用于蒸锅）', '冬瓜加水1000ml（用于蒸锅）', '饮用水1000ml（用于蒸锅）另加冬瓜', '清水1000ml（用于蒸锅，加入扁桃仁）', '清水1000ml']) {
    const options = input()
    options.recipe.ingredients.push(original)
    options.excluded = [{ original, category: 'processing-medium', reason: '工艺用水排除测试' }]
    const result = estimateRecipeNutrition(options)
    assert.equal(result.draft, undefined, original)
    assert.ok(codes(result).includes('INVALID_EXCLUSION'), original)
  }
})

test('explicit discarded steamer water may be excluded and remains visible in audit assumptions', () => {
  const options = input()
  options.recipe.ingredients.push('饮用水1000ml（用于蒸锅）')
  options.excluded = [{ original: options.recipe.ingredients[2], category: 'processing-medium', reason: '蒸锅用水不进入可食成品。' }]
  const result = estimateRecipeNutrition(options)
  assert.ok(result.draft)
  assert.ok(result.draft.assumptions.some(value => value.includes('蒸锅用水不进入可食成品')))
})

test('CLI creates drafts separately and leaves the input SQLite database byte-identical', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-nutrition-test-'))
  try {
    const filename = path.join(directory, 'recipes.db')
    const plans = path.join(directory, 'measurements.json')
    const output = path.join(directory, 'output')
    const db = new DatabaseSync(filename)
    db.exec('CREATE TABLE recipes(id INTEGER PRIMARY KEY,name TEXT,content TEXT,deleted_at TEXT)')
    db.prepare('INSERT INTO recipes VALUES(?,?,?,NULL)').run(1, recipe.name, JSON.stringify(recipe))
    db.close()
    fs.writeFileSync(plans, JSON.stringify({ items: [{ ...input(), recipe: undefined, references: undefined, recipeId: 1 }] }))
    const hash = () => createHash('sha256').update(fs.readFileSync(filename)).digest('hex')
    const before = hash()
    const result = spawnSync(process.execPath, [path.join(serverRoot, 'scripts/prepare-nutrition-estimates.mjs'), '--database', filename, '--output-dir', output, '--measurements', plans], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(hash(), before)
    const drafts = JSON.parse(fs.readFileSync(path.join(output, 'drafts.json'), 'utf8'))
    assert.equal(drafts.items.length, 1)
    assert.equal(drafts.items[0].recipeId, 1)
    assert.equal(drafts.items[0].draft.nutrition.energyKcal, 113.4)
    assert.equal(JSON.parse(fs.readFileSync(path.join(output, 'report.json'), 'utf8')).databaseMode, 'read-only')
  } finally {
    const resolved = path.resolve(directory)
    assert.equal(path.dirname(resolved).toLowerCase(), path.resolve(os.tmpdir()).toLowerCase())
    assert.ok(path.basename(resolved).startsWith('recipe-nutrition-test-'))
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
