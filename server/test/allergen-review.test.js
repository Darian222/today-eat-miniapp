import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { once } from 'node:events'
import { openDatabase, getRecipe, saveRecipe } from '../src/database.js'
import { createApp } from '../src/app.js'
import { allergenRecipeFingerprint, hasCurrentAllergenReview, reconcileAllergenReview } from '../src/allergen-review.js'
import { planImport } from '../scripts/import-howtocook.mjs'
import { planMetadataEnrichment } from '../scripts/enrich-recipe-metadata.mjs'
import { planCuisineRepair, SOURCE_REVISION } from '../scripts/repair-recipe-cuisines.mjs'
import { recipe as validateRecipe } from '../src/validation.js'

const example = () => ({ name: '测试配方', ingredients: ['鸡蛋100克', '食用油5克'], ingredientNames: ['鸡蛋', '食用油'], steps: ['洗净并打散', '烹熟'], preparations: [], notes: [], allergens: ['鸡蛋'], servings: 2, metadataFlags: {} })
const reviewed = value => reconcileAllergenReview({}, { allergenReviewConfirmed: true }, structuredClone(value))
const merge = (existing, input) => ({ ...structuredClone(existing), ...structuredClone(input), metadataFlags: { ...existing.metadataFlags, ...input.metadataFlags } })

test('only an explicit request confirmation records a recipe-bound manual review, never the transient flag', () => {
  const source = example(), value = reviewed(source)
  assert.equal(hasCurrentAllergenReview(value), true)
  assert.equal(value.metadataFlags.allergensInferred, false)
  assert.equal(value.metadataFlags.allergenReviewStatus, 'manual')
  assert.equal(value.metadataFlags.allergenRecipeFingerprint, allergenRecipeFingerprint(value))
  assert.equal(value.allergenReviewConfirmed, undefined)
  assert.equal(source.metadataFlags.allergenReviewStatus, undefined)
  for (const invalid of ['true', 1, null]) assert.throws(() => reconcileAllergenReview({}, { allergenReviewConfirmed: invalid }, example()), error => error.status === 400)
  for (const patch of [{ ingredients: [] }, { steps: ['只有一步'] }, { allergens: ['系统未支持的新标签'] }]) {
    assert.throws(() => reviewed({ ...example(), ...patch }), error => error.status === 400)
  }
  const empty = reviewed({ ...example(), allergens: [] })
  assert.equal(hasCurrentAllergenReview(empty), true, 'explicit review may record that no current labels were identified; it is not a promise of no allergy risk')
})

test('metadata alone cannot create a review, preserve it after recipe changes, or recover invalidated evidence', () => {
  const source = example(), original = reviewed(source)
  const forgedNew = { ...source, metadataFlags: { allergensInferred: false, allergenReviewStatus: 'manual', allergenRecipeFingerprint: allergenRecipeFingerprint(source) } }
  reconcileAllergenReview({}, {}, forgedNew)
  assert.equal(hasCurrentAllergenReview(forgedNew), false)
  assert.equal(forgedNew.metadataFlags.allergenReviewStatus, 'pending')
  const changed = merge(original, { ingredients: ['加花生的新配方'] })
  changed.metadataFlags.allergenRecipeFingerprint = allergenRecipeFingerprint(changed)
  reconcileAllergenReview(original, changed, changed)
  assert.equal(hasCurrentAllergenReview(changed), false)
  assert.equal(changed.metadataFlags.allergenReviewStatus, 'pending')
  assert.equal(changed.metadataFlags.allergenRecipeFingerprint, undefined)
  const reverted = merge(changed, original)
  reconcileAllergenReview(changed, original, reverted)
  assert.equal(hasCurrentAllergenReview(reverted), false)
  reconcileAllergenReview(changed, { allergenReviewConfirmed: true }, reverted)
  assert.equal(hasCurrentAllergenReview(reverted), true)
})

test('all relevant recipe changes invalidate review while unrelated descriptions and nutrition preserve it', () => {
  const original = reviewed(example())
  for (const patch of [
    { name: '改名配方' }, { ingredients: ['另一种食材'] }, { ingredientNames: ['花生'] },
    { steps: ['洗净', '加入调味料烹熟'] }, { preparations: ['用牛奶浸泡'] }, { notes: ['另加芝麻'] },
    { allergens: ['鸡蛋', '芝麻'] }, { servings: 3 }, { cookingMethod: '炸' }, { sourceText: '补充原文：含花生' }
  ]) {
    const value = merge(original, patch)
    reconcileAllergenReview(original, {}, value)
    assert.equal(hasCurrentAllergenReview(value), false, JSON.stringify(patch))
    assert.equal(value.metadataFlags.allergenReviewStatus, 'pending')
  }
  const unchanged = merge(original, { description: '只修改展示简介', cuisine: '川菜', nutrition: { energyKcal: 100 } })
  reconcileAllergenReview(original, {}, unchanged)
  assert.equal(hasCurrentAllergenReview(unchanged), true)
  assert.equal(hasCurrentAllergenReview(original), true)
})

test('central saveRecipe protects direct saves and all automated import additions', t => {
  const db = openDatabase(); t.after(() => db.close())
  const base = { ...getRecipe(db, 1), ...example(), name: '中央保存复核测试菜', nutrition: null }
  const id = saveRecipe(db, base, undefined, { allergenReviewConfirmed: true })
  assert.equal(hasCurrentAllergenReview(getRecipe(db, id)), true)
  const edited = { ...getRecipe(db, id), notes: ['加入花生'] }
  edited.metadataFlags.allergenRecipeFingerprint = allergenRecipeFingerprint(edited)
  saveRecipe(db, edited, id)
  assert.equal(hasCurrentAllergenReview(getRecipe(db, id)), false)
  saveRecipe(db, edited, id, { allergenReviewConfirmed: true })
  assert.equal(hasCurrentAllergenReview(getRecipe(db, id)), true)
  const imported = reviewed({ ...base, name: '自动导入不能继承复核', sourceIdentity: 'Test:allergens' })
  imported.allergenReviewConfirmed = true
  const plan = planImport(db, [imported], { validateSource: () => {} })
  assert.equal(plan.additions.length, 1)
  assert.equal(hasCurrentAllergenReview(plan.additions[0]), false)
  assert.equal(plan.additions[0].allergenReviewConfirmed, undefined)
})

test('maintenance previews invalidate review when adding ingredient names or changing supplemental notes without writing the database', t => {
  const db = openDatabase(); t.after(() => db.close())
  const base = { ...getRecipe(db, 1), ...example(), name: '缺标准食材名的已复核测试菜', ingredientNames: [], nutrition: null }
  const id = saveRecipe(db, base, undefined, { allergenReviewConfirmed: true })
  const before = JSON.stringify(db.prepare('SELECT * FROM recipes ORDER BY id').all())
  const enriched = planMetadataEnrichment(db).changes.find(item => item.id === id)
  assert.ok(enriched)
  assert.equal(hasCurrentAllergenReview(JSON.parse(enriched.content)), false)
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM recipes ORDER BY id').all()), before)
  const repairBase = { ...base, name: '菜系修复复核测试菜', cuisine: '家常菜', sourceIdentity: 'HowToCook:dishes/test.md', sourceRevision: SOURCE_REVISION,
    sourceText: '# 测试菜的做法\n\n这是一道川菜。\n\n## 操作\n1. 洗净\n2. 烹熟', metadataFlags: { cuisineInferred: true } }
  const repairId = saveRecipe(db, repairBase, undefined, { allergenReviewConfirmed: true })
  const repair = planCuisineRepair(db).changes.find(item => item.id === repairId)
  assert.ok(repair)
  assert.equal(hasCurrentAllergenReview(JSON.parse(repair.content)), false)
  assert.equal(hasCurrentAllergenReview(getRecipe(db, repairId)), true)
})

test('source, nutrition and allergen evidence fit together and remain editable without dropping provenance', t => {
  const db = openDatabase(); t.after(() => db.close())
  const source = { ...getRecipe(db, 1), ...example(), name: '多来源证明测试菜', nutrition: null,
    metadataFlags: { ...Object.fromEntries(Array.from({ length: 18 }, (_, index) => [`sourceFlag${index}`, '来源证明'])), nutritionReviewStatus: 'reviewed-estimate', nutritionRecipeFingerprint: 'a'.repeat(64) } }
  const id = saveRecipe(db, validateRecipe(source), undefined, { allergenReviewConfirmed: true })
  const saved = getRecipe(db, id)
  assert.equal(Object.keys(saved.metadataFlags).length, 23)
  assert.equal(hasCurrentAllergenReview(saved), true)
  assert.equal(validateRecipe(saved).metadataFlags.sourceFlag17, '来源证明')
  const updated = { ...saved, notes: ['更新测试配方的补充说明'], metadataFlags: { ...saved.metadataFlags, contentModified: true } }
  saveRecipe(db, validateRecipe(updated), id, { allergenReviewConfirmed: true })
  assert.equal(hasCurrentAllergenReview(getRecipe(db, id)), true)
  assert.equal(Object.keys(getRecipe(db, id).metadataFlags).length, 24)
})

async function apiFixture(t) {
  const db = openDatabase(), token = 'allergen-test-admin-token-'.repeat(2)
  const server = createApp(db, { authMode: 'guest', adminToken: token })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const request = async (route, body, method = 'POST') => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
    return { status: response.status, data: await response.json() }
  }
  return { db, request, base: { ...getRecipe(db, 1), ...example(), nutrition: null } }
}

test('admin create/edit requests require explicit confirmation and recipe changes return an invalidation notice', async t => {
  const { db, request, base } = await apiFixture(t)
  const created = await request('/api/admin/recipes', { ...base, name: 'API复核配方', allergenReviewConfirmed: true })
  assert.equal(created.status, 201)
  const id = created.data.id, route = `/api/admin/recipes/${id}`
  assert.equal(hasCurrentAllergenReview(getRecipe(db, id)), true)
  assert.equal(getRecipe(db, id).allergenReviewConfirmed, undefined)
  assert.equal((await request(route, { description: '只修改简介' }, 'PUT')).status, 200)
  assert.equal(hasCurrentAllergenReview(getRecipe(db, id)), true)
  const reflected = { ...getRecipe(db, id), notes: ['含芝麻的新注意事项'] }
  reflected.metadataFlags.allergenRecipeFingerprint = allergenRecipeFingerprint(reflected)
  const changed = await request(route, reflected, 'PUT')
  assert.equal(changed.status, 200)
  assert.equal(changed.data.allergenReviewInvalidated, true)
  assert.equal(hasCurrentAllergenReview(getRecipe(db, id)), false)
  const prior = JSON.stringify(getRecipe(db, id))
  assert.equal((await request(route, { allergenReviewConfirmed: 'true' }, 'PUT')).status, 400)
  assert.equal(JSON.stringify(getRecipe(db, id)), prior)
  assert.equal((await request(route, { allergens: ['鸡蛋', '芝麻'], allergenReviewConfirmed: true }, 'PUT')).status, 200)
  assert.equal(hasCurrentAllergenReview(getRecipe(db, id)), true)
})

test('JSON import and name-candidate completion cannot trust copied manual metadata; explicit API confirmation is accepted', async t => {
  const { db, request, base } = await apiFixture(t)
  const forged = reviewed({ ...base, name: '导入伪造复核测试菜' })
  const unreviewed = await request('/api/admin/import', { items: [forged] })
  assert.equal(unreviewed.status, 201)
  assert.equal(hasCurrentAllergenReview(getRecipe(db, unreviewed.data.ids[0])), false)
  const confirmed = await request('/api/admin/import', { items: [{ ...base, name: '导入显式复核测试菜', allergenReviewConfirmed: true }] })
  assert.equal(confirmed.status, 201)
  assert.equal(hasCurrentAllergenReview(getRecipe(db, confirmed.data.ids[0])), true)
  const name = '待完善过敏原复核测试菜'
  const queued = await request('/api/admin/recipe-names/import', { items: [{ name, sourceUrl: 'https://home.meishichina.com/recipe-888898889.html' }] })
  const { sourceText, ...candidate } = base
  const completed = await request(`/api/admin/recipe-names/${queued.data.ids[0]}/recipe`, { ...candidate, name, allergenReviewConfirmed: true })
  assert.equal(completed.status, 201)
  assert.equal(hasCurrentAllergenReview(getRecipe(db, completed.data.id)), true)
  const previousCount = db.prepare('SELECT COUNT(*) n FROM recipes').get().n
  const failed = await request('/api/admin/import', { items: [{ ...base, name: '批次会回滚1', allergenReviewConfirmed: true }, { ...base, name: '批次会回滚2', allergenReviewConfirmed: 'true' }] })
  assert.equal(failed.status, 400)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes').get().n, previousCount)
})

test('admin checkbox resets for relevant edits, serializes explicit booleans, and imported/exported files do not auto-confirm', () => {
  const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
  assert.match(html, /type="checkbox" name="allergenReviewConfirmed"/)
  assert.match(html, /id="allergen-review-status"[^>]*role="status"/)
  const values = Object.fromEntries(['name','ingredients','ingredientNames','steps','preparations','notes','tags','allergens','tastes','portionLabel','portionGrams','portionServings','nutritionSource', 'energyKcal','proteinG','fatG','carbsG','fiberG','sodiumMg'].map(key => [key, '']))
  Object.assign(values, { name: 'UI测试菜', ingredients: '鸡蛋100克', steps: '洗净\n烹熟', servings: '2', cookingTime: '10', spicyLevel: '0' })
  const confirmation = { checked: false }, nutritionConfirmation = { checked: false }, status = { textContent: '' }
  const context = vm.createContext({ form: { elements: { namedItem: name => name === 'allergenReviewConfirmed' ? confirmation : nutritionConfirmation } },
    $: () => status, recipes: [], editingId: null, nutritionDraftApplied: false,
    nutritionKeys: ['energyKcal','proteinG','fatG','carbsG','fiberG','sodiumMg'],
    FormData: class { constructor() { return Object.entries(values) } } })
  vm.runInContext(source.slice(source.indexOf('function renderAllergenReview('), source.indexOf('async function refresh(')), context)
  vm.runInContext(source.slice(source.indexOf('function invalidateAllergenReviewConfirmation('), source.indexOf("form.addEventListener('change', invalidateAllergenReviewConfirmation)")), context)
  confirmation.checked = true
  context.renderAllergenReview(reviewed(example()))
  assert.equal(confirmation.checked, false, 'existing review must not precheck this request confirmation')
  assert.match(status.textContent, /已记录当前配方/)
  for (const name of ['ingredients', 'ingredientNames', 'steps', 'preparations', 'notes', 'allergens']) {
    confirmation.checked = true
    context.invalidateAllergenReviewConfirmation({ target: { name } })
    assert.equal(confirmation.checked, false)
  }
  confirmation.checked = true
  context.invalidateAllergenReviewConfirmation({ target: { name: 'description' } })
  assert.equal(confirmation.checked, true)
  assert.equal(context.formRecipe().allergenReviewConfirmed, true)
  confirmation.checked = false
  assert.equal(context.formRecipe().allergenReviewConfirmed, false)
  const imported = [{ ...reviewed(example()), allergenReviewConfirmed: true }]
  const cleared = context.clearImportedAllergenConfirmations(imported)
  assert.equal(cleared[0].allergenReviewConfirmed, undefined)
  assert.equal(imported[0].allergenReviewConfirmed, true)
  assert.match(source, /delete data\.allergenReviewConfirmed/)
  assert.match(source, /items = clearImportedAllergenConfirmations\(items\)/)
})
