import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { openDatabase, getRecipe, saveRecipe } from '../src/database.js'
import { createApp } from '../src/app.js'
import { recipe as validateRecipe } from '../src/validation.js'
import { recipeNutritionFingerprint, nutritionRecipeFingerprint, normalizeNutritionDraft, reconcileNutritionDraft } from '../src/nutrition-drafts.js'
import { planMetadataEnrichment } from '../scripts/enrich-recipe-metadata.mjs'

function exampleDraft(recipe) {
  return { version: 1, recipeFingerprint: recipeNutritionFingerprint(recipe), status: 'pending',
    portion: { label: '自动化测试份量，非真实食谱', grams: 400, servings: 2 },
    nutrition: { energyKcal: 300, proteinG: 20, fatG: 10, carbsG: 32, fiberG: 6, sodiumMg: 800, estimated: true, source: '自动化测试数据，非实际营养' },
    ingredients: [{ original: '测试食材400克', name: '测试食材', grams: 400, referenceId: 'test-only', sourceUrl: 'https://fdc.nal.usda.gov/' }],
    assumptions: ['仅用于自动化流程测试'], computedAt: '2026-10-16T00:00:00.000Z' }
}

function manualRecipe() {
  return { name: '自动化测试菜，不是真实营养', ingredients: ['测试食材400克'], steps: ['清洗测试食材', '按测试步骤制作'],
    preparations: [], servings: 2, cookingMethod: '煮',
    portion: { label: '测试成品400克，2人份', grams: 400, servings: 2 },
    nutrition: { energyKcal: 300, proteinG: 20, fatG: 10, carbsG: 32, fiberG: 6, sodiumMg: 800, estimated: true, source: '人工复核测试数据，非实际营养' },
    metadataFlags: { nutritionReviewStatus: 'reviewed-estimate' } }
}

function reconcile(existing, input) {
  const merged = { ...structuredClone(existing), ...structuredClone(input), metadataFlags: { ...existing.metadataFlags, ...input.metadataFlags } }
  reconcileNutritionDraft(existing, input, merged)
  return merged
}

test('无草稿人工营养在普通编辑时保留并绑定，配方、人数或营养对应份量变化后失效', () => {
  const original = manualRecipe()
  const bound = reconcile(original, { description: '仅修改简介' })
  assert.deepEqual(bound.nutrition, original.nutrition)
  assert.equal(bound.metadataFlags.nutritionRecipeFingerprint, nutritionRecipeFingerprint(bound))
  const patches = [
    { ingredients: ['测试食材800克'] }, { steps: [...original.steps, '加入测试油'] },
    { preparations: ['测试食材另加盐腌制'] }, { servings: 4 }, { cookingMethod: '炸' },
    { portion: { ...original.portion, grams: 500 } }, { portion: { ...original.portion, servings: 3 } }
  ]
  for (const existing of [original, bound]) for (const patch of patches) {
    const result = reconcile(existing, patch)
    assert.equal(result.nutrition, null)
    assert.equal(result.metadataFlags.nutritionReviewStatus, 'needs-recalculation')
    assert.equal(result.metadataFlags.nutritionRecipeFingerprint, undefined)
    assert.deepEqual(existing.nutrition, original.nutrition)
  }
})

test('回传完整旧表单或伪造营养已复核标记不能将旧值用于新配方', () => {
  const original = manualRecipe(), bound = reconcile(original, {})
  for (const existing of [original, bound]) {
    const submitted = { ...structuredClone(existing), ingredients: ['新的测试配方900克'] }
    submitted.metadataFlags = { ...submitted.metadataFlags, nutritionReviewStatus: 'reviewed-estimate', nutritionRecipeFingerprint: nutritionRecipeFingerprint(submitted) }
    const result = reconcile(existing, submitted)
    assert.equal(result.nutrition, null)
    assert.equal(result.metadataFlags.nutritionReviewStatus, 'needs-recalculation')
  }
})

test('新录入、修改营养须显式复核，复核可将同值营养绑定当前新配方', () => {
  const original = manualRecipe()
  assert.throws(() => reconcile({}, original), /须先确认已复核/)
  assert.throws(() => reconcile(original, { nutrition: { ...original.nutrition, energyKcal: 301 } }), /须先确认已复核/)
  assert.throws(() => reconcile(original, { nutrition: { ...original.nutrition, source: '新测试来源' } }), /须先确认已复核/)
  assert.throws(() => reconcile(original, { nutritionReviewConfirmed: 'true' }), /须为布尔值/)
  const created = reconcile({}, { ...original, nutritionReviewConfirmed: true })
  assert.equal(created.metadataFlags.nutritionRecipeFingerprint, nutritionRecipeFingerprint(created))
  const updated = reconcile(created, { ingredients: ['新复核配方800克'], nutrition: original.nutrition, nutritionReviewConfirmed: true })
  assert.deepEqual(updated.nutrition, original.nutrition)
  assert.equal(updated.metadataFlags.nutritionRecipeFingerprint, nutritionRecipeFingerprint(updated))
  assert.notEqual(updated.metadataFlags.nutritionRecipeFingerprint, created.metadataFlags.nutritionRecipeFingerprint)
  assert.equal(updated.metadataFlags.nutritionReviewStatus, 'reviewed-estimate')
})

test('人工重新录入可修复失效草稿，旧草稿及旧复核状态不能阻止恢复或自行恢复', () => {
  const original = manualRecipe(), draft = exampleDraft(original)
  original.metadataFlags = { nutritionEstimateDraft: { ...draft, status: 'applied' }, nutritionReviewStatus: 'reviewed-estimate' }
  const changed = reconcile(original, { steps: [...original.steps, '更改测试做法'] })
  assert.equal(changed.nutrition, null)
  assert.equal(changed.metadataFlags.nutritionEstimateDraft.status, 'stale')
  assert.throws(() => reconcile(changed, { nutrition: original.nutrition, metadataFlags: { nutritionReviewStatus: 'reviewed-estimate' } }), /须先确认已复核/)
  const recovered = reconcile(changed, { nutrition: original.nutrition, nutritionReviewConfirmed: true })
  assert.deepEqual(recovered.nutrition, original.nutrition)
  assert.equal(recovered.metadataFlags.nutritionEstimateDraft, undefined)
  assert.equal(recovered.metadataFlags.nutritionReviewStatus, 'reviewed-estimate')
  assert.equal(recovered.metadataFlags.nutritionRecipeFingerprint, nutritionRecipeFingerprint(recovered))
  assert.deepEqual(reconcile(recovered, { description: '恢复后的普通保存' }).nutrition, original.nutrition)
})

test('重新估算并明确采用当前配方草稿可替换旧应用草稿，保留新来源', () => {
  const original = manualRecipe(), oldDraft = exampleDraft(original)
  original.metadataFlags = { nutritionEstimateDraft: { ...oldDraft, status: 'applied' }, nutritionReviewStatus: 'reviewed-estimate' }
  const next = { ...original, ingredients: ['已重新估算的新配方500克'] }, draft = exampleDraft(next)
  const result = reconcile(original, { ...next, nutrition: draft.nutrition, portion: draft.portion,
    metadataFlags: { nutritionEstimateDraft: { ...draft, status: 'applied' } } })
  assert.equal(result.metadataFlags.nutritionEstimateDraft.recipeFingerprint, recipeNutritionFingerprint(next))
  assert.equal(result.metadataFlags.nutritionEstimateDraft.status, 'applied')
  assert.equal(result.metadataFlags.nutritionRecipeFingerprint, nutritionRecipeFingerprint(result))
  assert.equal(result.metadataFlags.nutritionReviewStatus, 'reviewed-estimate')
  // A second estimate can correct weights while the written recipe is intact.
  const revised = { ...draft, status: 'applied', portion: { ...draft.portion, grams: 450 },
    nutrition: { ...draft.nutrition, energyKcal: 350 } }
  const reestimated = reconcile(result, { portion: revised.portion, nutrition: revised.nutrition,
    metadataFlags: { nutritionEstimateDraft: revised } })
  assert.equal(reestimated.metadataFlags.nutritionEstimateDraft.portion.grams, 450)
  assert.equal(reestimated.nutrition.energyKcal, 350)
  assert.equal(reestimated.metadataFlags.nutritionRecipeFingerprint, nutritionRecipeFingerprint(reestimated))
})

test('估算草稿严格区分未知值与零值，禁止实测标记及任意嵌套来源标记', () => {
  const db = openDatabase()
  try {
    const recipe = getRecipe(db, 1), draft = exampleDraft(recipe)
    assert.equal(normalizeNutritionDraft(draft).status, 'pending')
    for (const patch of [{ nutrition: { ...draft.nutrition, estimated: false } }, { nutrition: { ...draft.nutrition, sodiumMg: null } }, { portion: { ...draft.portion, grams: 0 } }]) assert.throws(() => normalizeNutritionDraft({ ...draft, ...patch }))
    assert.throws(() => validateRecipe({ ...recipe, metadataFlags: { unexpectedObject: {} } }))
    assert.equal(validateRecipe({ ...recipe, nutrition: null, metadataFlags: { nutritionEstimateDraft: draft } }).nutrition, null)
  } finally { db.close() }
})

test('自动回填只提取明确标签，保留正式营养和原始配方，重复执行无变更', () => {
  const db = openDatabase()
  try {
    const recipe = getRecipe(db, 1), draft = exampleDraft(recipe)
    const before = db.prepare('SELECT * FROM recipes ORDER BY id').all()
    const plan = planMetadataEnrichment(db, [{ recipeId: 1, name: recipe.name, draft }])
    assert.ok(plan.totals.ingredientNames > 0); assert.ok(plan.totals.tastes > 0); assert.equal(plan.totals.nutritionDrafts, 1)
    for (const item of plan.changes) {
      const original = JSON.parse(item.before), updated = JSON.parse(item.content)
      for (const key of ['ingredients', 'steps', 'sourceText', 'cuisine', 'nutrition', 'portion']) assert.deepEqual(updated[key], original[key])
      db.prepare('UPDATE recipes SET content=? WHERE id=?').run(item.content, item.id)
    }
    assert.equal(planMetadataEnrichment(db, [{ recipeId: 1, name: recipe.name, draft }]).changes.length, 0)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes').get().n, before.length)
  } finally { db.close() }
})

test('待复核草稿不进入同步快照；采用后为估算，配方变更会使旧估算失效', async t => {
  const db = openDatabase(), token = 'nutrition-draft-test-admin-'.repeat(3)
  const original = getRecipe(db, 1), draft = exampleDraft(original)
  saveRecipe(db, { ...original, nutrition: null, portion: null, metadataFlags: { nutritionEstimateDraft: draft, nutritionReviewStatus: 'pending' } }, 1)
  const server = createApp(db, { authMode: 'guest', adminToken: token })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const base = `http://127.0.0.1:${server.address().port}`
  const request = async (route, method, auth, body) => {
    const result = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth}` }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: result.status, body: await result.json() }
  }
  const login = await request('/api/auth/guest', 'POST', '', { credential: 'b'.repeat(64) })
  const catalog = await request('/api/recipe-catalog', 'GET', login.body.token)
  assert.equal(catalog.body.items[0].nutrition, null)
  assert.equal(catalog.body.items[0].metadataFlags.nutritionEstimateDraft, undefined)
  const adoption = { portion: draft.portion, nutrition: draft.nutrition, metadataFlags: { nutritionEstimateDraft: { ...draft, status: 'applied' }, nutritionReviewStatus: 'reviewed-estimate' } }
  assert.equal((await request('/api/admin/recipes/1', 'PUT', token, { ...adoption, ingredients: ['不同配方100克'] })).status, 400)
  assert.equal(getRecipe(db, 1).nutrition, null)
  assert.equal((await request('/api/admin/recipes/1', 'PUT', token, adoption)).status, 200)
  assert.equal(getRecipe(db, 1).nutrition.estimated, true)
  assert.equal((await request('/api/admin/recipes/1', 'PUT', token, { ingredients: ['新的独立配方200克'] })).status, 200)
  assert.equal(getRecipe(db, 1).metadataFlags.nutritionEstimateDraft.status, 'stale')
  assert.equal(getRecipe(db, 1).nutrition, null)
})

test('管理API为人工营养绑定当前配方；创建与导入须复核，旧全表单不能绕过失效且可重新恢复', async t => {
  const db = openDatabase(), token = 'manual-nutrition-test-admin-'.repeat(3)
  const server = createApp(db, { authMode: 'guest', adminToken: token })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const base = `http://127.0.0.1:${server.address().port}`
  const request = async (route, body, method = 'POST') => {
    const result = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
    return { status: result.status, body: await result.json() }
  }
  const nutrition = manualRecipe()
  const source = { ...getRecipe(db, 1), name: 'API人工营养测试菜', portion: nutrition.portion, nutrition: nutrition.nutrition, metadataFlags: {} }
  assert.equal((await request('/api/admin/recipes', source)).status, 400)
  const created = await request('/api/admin/recipes', { ...source, nutritionReviewConfirmed: true })
  assert.equal(created.status, 201)
  const route = `/api/admin/recipes/${created.body.id}`
  const first = getRecipe(db, created.body.id)
  assert.equal(first.metadataFlags.nutritionRecipeFingerprint, nutritionRecipeFingerprint(first))
  assert.equal((await request(route, { description: '仅改简介保留已复核营养' }, 'PUT')).status, 200)
  assert.deepEqual(getRecipe(db, first.id).nutrition, first.nutrition)
  const fullForm = { ...getRecipe(db, first.id), ingredients: ['改变测试配方1000克'] }
  fullForm.metadataFlags = { ...fullForm.metadataFlags, nutritionReviewStatus: 'reviewed-estimate', nutritionRecipeFingerprint: nutritionRecipeFingerprint(fullForm) }
  assert.equal((await request(route, fullForm, 'PUT')).status, 200)
  const stale = getRecipe(db, first.id)
  assert.equal(stale.nutrition, null)
  assert.equal(stale.metadataFlags.nutritionReviewStatus, 'needs-recalculation')
  assert.equal((await request(route, { portion: first.portion, nutrition: first.nutrition }, 'PUT')).status, 400)
  assert.equal((await request(route, { portion: first.portion, nutrition: first.nutrition, nutritionReviewConfirmed: true }, 'PUT')).status, 200)
  const restored = getRecipe(db, first.id)
  assert.deepEqual(restored.nutrition, first.nutrition)
  assert.equal(restored.metadataFlags.nutritionRecipeFingerprint, nutritionRecipeFingerprint(restored))
  const modified = { nutrition: { ...first.nutrition, energyKcal: first.nutrition.energyKcal + 1 } }
  assert.equal((await request(route, modified, 'PUT')).status, 400)
  assert.equal((await request(route, { ...modified, nutritionReviewConfirmed: true }, 'PUT')).status, 200)
  const imported = { ...source, name: 'API导入人工营养测试菜' }
  assert.equal((await request('/api/admin/import', { items: [imported] })).status, 400)
  const accepted = await request('/api/admin/import', { items: [{ ...imported, nutritionReviewConfirmed: true }] })
  assert.equal(accepted.status, 201)
  const savedImport = getRecipe(db, accepted.body.ids[0])
  assert.equal(savedImport.metadataFlags.nutritionRecipeFingerprint, nutritionRecipeFingerprint(savedImport))
  const candidateName = 'API待完善人工营养测试菜'
  const queued = await request('/api/admin/recipe-names/import', { items: [{ name: candidateName, sourceUrl: 'https://home.meishichina.com/recipe-876543210.html' }] })
  assert.equal(queued.status, 201)
  const candidateId = queued.body.ids[0], candidateRoute = `/api/admin/recipe-names/${candidateId}/recipe`
  const { sourceText, ...candidateRecipe } = source
  candidateRecipe.name = candidateName
  const previousCount = db.prepare('SELECT COUNT(*) n FROM recipes').get().n
  assert.equal((await request(candidateRoute, candidateRecipe)).status, 400)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes').get().n, previousCount)
  assert.equal(db.prepare('SELECT status FROM recipe_name_candidates WHERE id=?').get(candidateId).status, 'pending')
  const completed = await request(candidateRoute, { ...candidateRecipe, nutritionReviewConfirmed: true })
  assert.equal(completed.status, 201)
  const promoted = getRecipe(db, completed.body.id)
  assert.equal(promoted.metadataFlags.nutritionRecipeFingerprint, nutritionRecipeFingerprint(promoted))
  assert.deepEqual(promoted.nutrition, source.nutrition)
  assert.equal(db.prepare('SELECT status FROM recipe_name_candidates WHERE id=?').get(candidateId).status, 'completed')
})
