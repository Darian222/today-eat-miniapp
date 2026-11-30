import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { auditRecipeReadiness, parseAuditArguments, readRecipeDatabase } from '../scripts/audit-recipe-readiness.js'
import { nutritionRecipeFingerprint } from '../src/nutrition-drafts.js'
import { allergenRecipeFingerprint } from '../src/allergen-review.js'

const cli = fileURLToPath(new URL('../scripts/audit-recipe-readiness.js', import.meta.url))
const codes = item => item.issues.map(issue => issue.code)
const hash = filename => createHash('sha256').update(fs.readFileSync(filename)).digest('hex')
function recipe(overrides = {}) {
  const value = {
    id: 1, name: '审核测试菜', enabled: true, cuisine: '家常菜', cuisineGroup: '中华菜谱', mealRole: '菜肴',
    ingredients: ['鸡肉200克', '西兰花200克'], ingredientNames: ['鸡肉', '西兰花'], steps: ['将食材洗净', '烹熟后食用'], tastes: ['清淡'], servings: 2,
    portion: { label: '整份熟食', grams: 400, servings: 2 },
    nutrition: { energyKcal: 600, proteinG: 50, fatG: 18, carbsG: 50, fiberG: 10, sodiumMg: 600, estimated: true, source: '测试配方称量及参考条目，含油盐' },
    allergens: [], source: '测试作者自有配方', sourceLicense: '作者自有内容',
    metadataFlags: { nutritionReviewStatus: 'reviewed-estimate', allergensInferred: false, allergenReviewStatus: 'manual', cuisineReviewStatus: 'manual', sourceContentUnverified: false },
    ...overrides
  }
  value.metadataFlags.nutritionRecipeFingerprint = nutritionRecipeFingerprint(value)
  value.metadataFlags.allergenRecipeFingerprint = allergenRecipeFingerprint(value)
  return value
}

test('pure audit distinguishes complete reviewed estimates from missing facts without changing inputs', () => {
  const recipes = [recipe(), recipe({ id: 2, nutrition: null, portion: null, ingredients: [], ingredientNames: [], allergens: [], cuisine: '待确认', metadataFlags: { allergensInferred: true, cuisineReviewStatus: 'pending', sourceContentUnverified: true } })]
  const before = structuredClone(recipes)
  const report = auditRecipeReadiness(recipes)
  assert.deepEqual(recipes, before)
  assert.equal(report.summary.total, 2)
  assert.equal(report.summary.nutritionUsable, 1)
  assert.equal(report.summary.nutritionReviewed, 1)
  assert.equal(report.summary.fatLossReviewedDataReady, 1)
  assert.equal(report.summary.missingIngredients, 1)
  assert.equal(report.summary.allergenReviewNeeded, 1)
  assert.equal(report.items[0].perServingNutrition.energyKcal, 300)
  assert.ok(codes(report.items[0]).includes('NUTRITION_ESTIMATED'))
  assert.equal(report.items[0].needsHumanReview, false)
  assert.equal(report.items[1].perServingNutrition, null)
  assert.deepEqual(report.items[1].missingNutritionFields, ['energyKcal', 'proteinG', 'fatG', 'carbsG', 'fiberG', 'sodiumMg'])
  assert.ok(codes(report.items[1]).includes('ALLERGENS_INFERRED'))
})

test('unknown, numeric-string and nonfinite nutrients never become zero or ready', () => {
  for (const unknown of [undefined, null, '', '0', NaN, Infinity, -1]) {
    const value = recipe()
    value.nutrition.sodiumMg = unknown
    const item = auditRecipeReadiness([value]).items[0]
    assert.equal(item.nutritionUsable, false)
    assert.equal(item.fatLossDataReady, false)
    assert.equal(item.perServingNutrition, null)
    assert.deepEqual(item.missingNutritionFields, ['sodiumMg'])
  }
  const value = recipe()
  value.nutrition.sodiumMg = 0
  assert.equal(auditRecipeReadiness([value]).items[0].perServingNutrition.sodiumMg, 0)
})

test('stale nutrition and pending drafts do not become reviewed formal values', () => {
  for (const flags of [
    { nutritionReviewStatus: 'needs-recalculation' },
    { nutritionReviewStatus: 'reviewed-estimate', nutritionEstimateDraft: { status: 'stale' } }
  ]) {
    const value = recipe(); Object.assign(value.metadataFlags, flags)
    const item = auditRecipeReadiness([value]).items[0]
    assert.equal(item.nutritionUsable, false)
    assert.equal(item.nutritionReviewed, false)
    assert.ok(codes(item).includes('NUTRITION_STALE'))
  }
  const value = recipe({ nutrition: null, metadataFlags: { nutritionReviewStatus: 'pending', nutritionEstimateDraft: { status: 'pending', nutrition: { energyKcal: 100 } } } })
  const item = auditRecipeReadiness([value]).items[0]
  assert.equal(item.perServingNutrition, null)
  assert.equal(item.nutritionReviewed, false)
  assert.ok(codes(item).includes('NUTRITION_DRAFT_PENDING'))
})

test('runtime completeness does not assert human review or current recipe binding', () => {
  const value = recipe()
  value.metadataFlags.nutritionReviewStatus = 'pending'
  value.metadataFlags.nutritionRecipeFingerprint = 'a'.repeat(64)
  value.nutrition.source = '管理员录入，待核验'
  const item = auditRecipeReadiness([value]).items[0]
  assert.equal(item.nutritionUsable, true)
  assert.equal(item.fatLossDataReady, true)
  assert.equal(item.nutritionReviewed, false)
  assert.equal(item.fatLossReviewedDataReady, false)
  for (const code of ['NUTRITION_REVIEW_UNCONFIRMED', 'NUTRITION_BINDING_UNCONFIRMED', 'NUTRITION_SOURCE_MISSING']) assert.ok(codes(item).includes(code))
})

test('inferred or empty unreviewed allergen labels cannot count as manual review', () => {
  for (const inferred of [true, undefined, false]) {
    const value = recipe()
    value.metadataFlags.allergensInferred = inferred
    if (inferred !== true) delete value.metadataFlags.allergenReviewStatus
    const item = auditRecipeReadiness([value]).items[0]
    assert.equal(item.allergenReviewNeeded, true)
    assert.equal(item.fatLossReviewedDataReady, false)
  }
  const value = recipe({ allergens: ['未知标签'] })
  assert.ok(codes(auditRecipeReadiness([value]).items[0]).includes('ALLERGEN_LABELS_INVALID'))
  value.allergens = []
  value.ingredients = []
  assert.equal(auditRecipeReadiness([value]).items[0].allergenReviewNeeded, true)
})

test('enabled, browse-only, meal-role and default thresholds are reported separately', () => {
  const disabled = recipe({ id: 2, enabled: false })
  const browse = recipe({ id: 3 }); browse.metadataFlags.browseOnly = true
  const soup = recipe({ id: 4, mealRole: '汤品' })
  const highSodium = recipe({ id: 5 }); highSodium.nutrition.sodiumMg = 2000
  const zeroEnergy = recipe({ id: 6 }); zeroEnergy.nutrition.energyKcal = 0
  const deleted = recipe({ id: 7, deletedAt: '2026-10-25T00:00:00Z' })
  const report = auditRecipeReadiness([recipe(), disabled, browse, soup, highSodium, zeroEnergy, deleted])
  assert.equal(report.summary.total, 6)
  assert.equal(report.enabledSummary.total, 5)
  assert.equal(report.excludedDeletedCount, 1)
  assert.equal(report.summary.fatLossDataReady, 2)
  assert.equal(report.summary.matchesDefaultNutritionRules, 1)
  assert.equal(report.items[4].fatLossDataReady, true)
  assert.equal(report.items[4].matchesDefaultNutritionRules, false)
  assert.equal(report.items[5].fatLossDataReady, false)
})

test('source and classification uncertainty remain explicit and are never inferred from dish names', () => {
  const value = recipe({ name: '四川火辣鸡', cuisine: '待确认', cuisineGroup: undefined, source: '管理员录入，待复核', sourceLicense: undefined })
  value.metadataFlags.cuisineReviewStatus = 'pending'
  value.metadataFlags.sourceContentUnverified = true
  const item = auditRecipeReadiness([value]).items[0]
  assert.equal(item.sourceReviewNeeded, true)
  assert.equal(item.classificationReviewNeeded, true)
  for (const code of ['SOURCE_MISSING', 'SOURCE_RIGHTS_UNCONFIRMED', 'SOURCE_CONTENT_UNVERIFIED', 'CUISINE_UNCONFIRMED', 'CUISINE_GROUP_UNCONFIRMED']) assert.ok(codes(item).includes(code))
  assert.equal(value.cuisine, '待确认')
})

test('public catalog entries with no status are not assumed to be enabled in the live system', () => {
  const value = recipe(); delete value.enabled
  const report = auditRecipeReadiness([value])
  assert.equal(report.items[0].enabled, null)
  assert.equal(report.unknownEnabledCount, 1)
  assert.equal(report.enabledSummary.total, 0)
  assert.equal(report.items[0].recommendationAvailable, false)
  assert.equal(report.items[0].nutritionUsable, true)
  assert.equal(report.items[0].fatLossDataReady, false)
})

test('arguments require one explicit source and never silently select the production database', () => {
  for (const args of [[], ['--database'], ['--catalog='], ['--database=a', '--catalog=b'], ['--database=a', '--database=b'], ['--apply'], ['--catalog', '--database=a']]) {
    assert.throws(() => parseAuditArguments(args))
  }
  assert.deepEqual(parseAuditArguments(['--catalog=public.json']), { '--catalog': 'public.json' })
  assert.deepEqual(parseAuditArguments(['--database', 'fixture.db']), { '--database': 'fixture.db' })
  const run = spawnSync(process.execPath, [cli], { encoding: 'utf8' })
  assert.equal(run.status, 1)
  assert.equal(run.stdout, '')
  assert.equal(JSON.parse(run.stderr.split('\n').find(line => line.startsWith('{'))).ok, false)
})

test('missing explicit database paths are never created', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-missing-db-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const filename = path.join(directory, 'absent.db')
  assert.throws(() => readRecipeDatabase(filename))
  assert.equal(fs.existsSync(filename), false)
})

test('explicit SQLite fixture stays byte-identical and only nondeleted recipe fields appear in safe JSON', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-readiness-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const filename = path.join(directory, 'fixture.db')
  const db = new DatabaseSync(filename)
  db.exec('CREATE TABLE recipes(id INTEGER PRIMARY KEY,name TEXT,content TEXT,enabled INTEGER,deleted_at TEXT); CREATE TABLE users(secret TEXT); CREATE TABLE interactions(secret TEXT);')
  db.prepare('INSERT INTO users VALUES(?)').run('PRIVATE_USER_RECORD_MUST_NOT_APPEAR')
  db.prepare('INSERT INTO interactions VALUES(?)').run('PRIVATE_BEHAVIOR_MUST_NOT_APPEAR')
  const insert = db.prepare('INSERT INTO recipes VALUES(?,?,?,?,?)')
  insert.run(1, '数据库审核菜', JSON.stringify({ ...recipe(), arbitrarySecret: 'PRIVATE_UNRELATED_RECIPE_FIELD' }), 1, null)
  insert.run(2, '下架菜', JSON.stringify(recipe()), 0, null)
  insert.run(3, '回收站菜', JSON.stringify(recipe()), 1, '2026-10-25')
  db.close()
  const before = hash(filename)
  assert.equal(readRecipeDatabase(filename).length, 2)
  const run = spawnSync(process.execPath, [cli, '--database', filename], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  const report = JSON.parse(run.stdout)
  assert.equal(report.mode, 'read-only')
  assert.equal(report.summary.total, 2)
  assert.equal(report.enabledSummary.total, 1)
  assert.equal(report.items[0].name, '数据库审核菜')
  assert.equal(report.items[1].enabled, false)
  assert.doesNotMatch(run.stdout, /PRIVATE_|回收站菜|credential|token|users|interactions/)
  assert.equal(hash(filename), before)
  assert.deepEqual(fs.readdirSync(directory), ['fixture.db'])
})

test('catalog CLI accepts an explicit public items file, leaves it unchanged and redacts bad input errors', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'recipe-catalog-readiness-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const filename = path.join(directory, 'public.json')
  fs.writeFileSync(filename, JSON.stringify({ items: [recipe()] }))
  const before = hash(filename)
  const run = spawnSync(process.execPath, [cli, `--catalog=${filename}`], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(JSON.parse(run.stdout).summary.total, 1)
  assert.equal(hash(filename), before)
  fs.writeFileSync(filename, '{ PRIVATE_BAD_JSON_CONTENT')
  const invalid = spawnSync(process.execPath, [cli, '--catalog', filename], { encoding: 'utf8' })
  assert.equal(invalid.status, 1)
  assert.doesNotMatch(invalid.stdout + invalid.stderr, /PRIVATE_BAD_JSON_CONTENT/)
})
