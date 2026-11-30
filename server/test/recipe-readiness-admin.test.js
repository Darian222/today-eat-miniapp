import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { createApp } from '../src/app.js'
import { auditRecipeReadiness } from '../src/recipe-readiness.js'
import { reconcileAllergenReview } from '../src/allergen-review.js'
import { nutritionRecipeFingerprint } from '../src/nutrition-drafts.js'

const adminToken = 'fixture-readiness-admin-token'
function recipe(id, overrides = {}) {
  const item = {
    id, name: `资料检查测试菜${id}`, enabled: true, cuisine: '家常菜', cuisineGroup: '中华菜谱', mealRole: '菜肴',
    ingredients: ['鸡肉200克', '西兰花200克'], ingredientNames: ['鸡肉', '西兰花'], steps: ['洗净切块', '加热烹熟'], preparations: [], notes: [], tastes: ['清淡'], servings: 2,
    portion: { label: '整份熟食', grams: 400, servings: 2 },
    nutrition: { energyKcal: 600, proteinG: 50, fatG: 18, carbsG: 50, fiberG: 10, sodiumMg: 600, estimated: true, source: '固定测试营养，非真实菜谱数据' },
    allergens: [], source: '测试作者自有内容', sourceLicense: '作者自有内容', metadataFlags: { nutritionReviewStatus: 'reviewed-estimate', sourceContentUnverified: false },
    ...overrides
  }
  item.metadataFlags.nutritionRecipeFingerprint = nutritionRecipeFingerprint(item)
  if (item.ingredients.length && item.steps.length >= 2) reconcileAllergenReview({}, { allergenReviewConfirmed: true }, item)
  return item
}
function fixtures() {
  const disabled = recipe(3, { enabled: false }); delete disabled.metadataFlags.nutritionReviewStatus
  return [recipe(1), recipe(2, { nutrition: null, portion: null, ingredients: [], ingredientNames: [], cuisine: '待确认', sourceLicense: '' }), disabled,
    recipe(4, { deletedAt: '2026-10-25T00:00:00Z' }), recipe(5, { metadataFlags: { browseOnly: true, nutritionReviewStatus: 'reviewed-estimate' } })]
}

async function apiFixture(t) {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE recipes(id INTEGER PRIMARY KEY,name TEXT,content TEXT,enabled INTEGER,updated_at TEXT,deleted_at TEXT)')
  for (const item of fixtures()) db.prepare('INSERT INTO recipes VALUES(?,?,?,?,?,?)').run(item.id, item.name, JSON.stringify({ ...item, unrelatedPrivateField: 'UNRELATED_RECORD_MUST_NOT_APPEAR' }), Number(item.enabled), 'fixture-created', item.deletedAt || null)
  const statements = []
  const readonly = { prepare(sql) {
    assert.match(sql, /^SELECT \* FROM recipes WHERE deleted_at IS NULL(?: AND enabled=1)? ORDER BY id$/)
    statements.push(sql)
    return db.prepare(sql)
  } }
  const server = createApp(readonly, { authMode: 'guest', adminToken })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const request = async (route, token = adminToken) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
    return { status: response.status, data: await response.json() }
  }
  return { db, statements, request }
}

test('admin readiness is authenticated, reads only recipe rows, separates enabled/all, and never writes', async t => {
  const { db, statements, request } = await apiFixture(t)
  const before = JSON.stringify(db.prepare('SELECT * FROM recipes ORDER BY id').all())
  assert.equal((await request('/api/admin/recipes/readiness', null)).status, 401)
  assert.equal((await request('/api/admin/recipes/readiness', 'fixture-user-token')).status, 401)
  assert.equal(statements.length, 0)
  const response = await request('/api/admin/recipes/readiness')
  assert.equal(response.status, 200)
  const report = response.data
  assert.equal(report.mode, 'read-only')
  assert.equal(report.scope, 'current-active-recipes')
  assert.equal(report.summary.total, 4)
  assert.equal(report.enabledSummary.total, 3)
  assert.equal(report.summary.missingNutrition, 1)
  assert.equal(report.enabledSummary.missingNutrition, 1)
  assert.equal(report.summary.nutritionReviewNeeded, 1)
  assert.equal(report.enabledSummary.nutritionReviewNeeded, 0)
  assert.equal(report.enabledSummary.fatLossDataReady, 1)
  assert.equal(report.unknownEnabledCount, 0)
  assert.deepEqual(report.items.map(item => item.id), [1, 2, 3, 5])
  assert.equal(report.items.find(item => item.id === 2).perServingNutrition, null)
  assert.equal(report.items.find(item => item.id === 2).allergenReviewNeeded, true)
  assert.doesNotMatch(JSON.stringify(report), /UNRELATED_RECORD_MUST_NOT_APPEAR|sourceText|credential|apiKey/)
  assert.equal(statements.length, 1)
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM recipes ORDER BY id').all()), before)
})

test('recipe and readiness revisions match the same snapshot and change with persisted recipe edits', async t => {
  const { db, request } = await apiFixture(t)
  const library = await request('/api/admin/recipes')
  const report = await request('/api/admin/recipes/readiness')
  assert.match(library.data.revision, /^[a-f0-9]{64}$/)
  assert.equal(report.data.catalogRevision, library.data.revision)
  const item = JSON.parse(db.prepare('SELECT content FROM recipes WHERE id=2').get().content)
  item.ingredients = ['测试鸡蛋100克']
  db.prepare('UPDATE recipes SET content=? WHERE id=2').run(JSON.stringify(item))
  const next = await request('/api/admin/recipes/readiness')
  assert.notEqual(next.data.catalogRevision, library.data.revision)
  assert.equal(next.data.enabledSummary.missingIngredients, 0)
  assert.equal(next.data.items.find(item => item.id === 2).allergenReviewNeeded, true, 'an ingredient edit must not imply manual allergen review')
})

function node(tag = 'div') {
  return {
    tagName: tag.toUpperCase(), value: '', children: [], dataset: {}, attributes: {}, textContent: '', hidden: false, disabled: false,
    append(...children) { this.children.push(...children) }, replaceChildren(...children) { this.children = children },
    setAttribute(name, value) { this.attributes[name] = value }, addEventListener(name, handler) { this[name] = handler },
    focus() { this.focused = true }, scrollIntoView() { this.scrolled = true }
  }
}
function uiFixture() {
  const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
  const libraryModule = { exports: {} }
  vm.runInNewContext(fs.readFileSync(new URL('../public/recipe-filters.js', import.meta.url), 'utf8'), { module: libraryModule })
  const controls = new Map()
  const $ = id => { if (!controls.has(id)) controls.set(id, node()); return controls.get(id) }
  for (const id of ['availability', 'recipe-cuisine-group', 'recipe-cuisine', 'recipe-diet', 'recipe-completeness']) $(id).value = 'all'
  $('recipe-readiness-scope').value = 'enabled'
  const library = libraryModule.exports
  const context = vm.createContext({ $, recipes: [], libraryView: 'active', recipeCategory: '全部', recipePage: 1, recipePageSize: 10, recipePagingKey: '',
    selectedRecipes: new Set(), recipeBusy: false, saving: false, libraryLoading: false, recipeReadinessLoading: false,
    recipeReadiness: null, recipeReadinessById: new Map(), recipeReadinessError: '',
    READINESS_FILTERS: library.READINESS_FILTERS, matchesReadiness: library.matchesReadiness,
    baseFilterRecipes: library.filterRecipes, baseCategoryCounts: library.categoryCounts, baseCuisineCounts: library.cuisineCounts,
    nutritionKeys: ['energyKcal', 'proteinG', 'fatG', 'carbsG', 'fiberG', 'sodiumMg'],
    element: (tag, text, className) => Object.assign(node(tag), { textContent: text ?? '', className }) })
  const extract = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)))
  vm.runInContext(extract('function recipeFilters(', 'function clearNutritionDraft('), context)
  vm.runInContext(extract('function resetRecipeFilters(', 'function updateRecipeControls('), context)
  vm.runInContext(extract('function pageRecipeItems(', 'function renderRecipes('), context)
  context.renderRecipes = () => {
    const filters = context.recipeFilters()
    context.filtered = context.filterRecipes(context.recipes, filters)
    context.visible = context.pageRecipeItems(context.filtered, JSON.stringify(filters))
    context.renderRecipeReadiness()
  }
  const set = (items = fixtures().filter(item => !item.deletedAt)) => {
    context.recipes = items
    const report = { ...auditRecipeReadiness(items), catalogRevision: 'fixture-revision' }
    assert.equal(context.setRecipeReadiness(report, 'fixture-revision'), true)
    context.renderRecipeReadiness()
    return report
  }
  return { $, context, set, source }
}

test('readiness cards show exact enabled/all counts and click clears unrelated filters before paging matching recipes', () => {
  const { $, context, set } = uiFixture()
  const items = Array.from({ length: 27 }, (_, index) => recipe(index + 1, { nutrition: null, portion: null, enabled: index < 23 }))
  const report = set(items)
  assert.match($('recipe-readiness-summary').textContent, /上架 23 道/)
  const card = $('recipe-readiness-actions').children.find(button => button.dataset.readinessFilter === 'missing-nutrition')
  assert.equal(card.children[1].textContent, '23')
  $('search').value = '不相干搜索'; $('recipe-cuisine').value = '不存在的菜系'; context.recipeCategory = '水产'
  context.recipePage = 7; context.selectedRecipes.add(999)
  card.click()
  assert.equal($('search').value, '')
  assert.equal($('recipe-cuisine').value, 'all')
  assert.equal(context.recipeCategory, '全部')
  assert.equal($('availability').value, 'enabled')
  assert.equal(context.recipePage, 1)
  assert.equal(context.selectedRecipes.size, 0)
  assert.equal(context.filtered.length, report.enabledSummary.missingNutrition)
  assert.equal(context.visible.length, 10)
  context.recipePage = 2; context.renderRecipes()
  assert.deepEqual(Array.from(context.visible, item => item.id), Array.from({ length: 10 }, (_, index) => index + 11))
  assert.match($('recipe-page-summary').textContent, /共 23 道 · 第 2 \/ 3 页/)
  $('recipe-readiness-scope').value = 'all'; context.onRecipeReadinessScopeChange()
  assert.match($('recipe-readiness-summary').textContent, /全部活动 27 道/)
  const allCard = $('recipe-readiness-actions').children.find(button => button.dataset.readinessFilter === 'missing-nutrition')
  allCard.click()
  assert.equal(context.filtered.length, 27)
  assert.equal($('availability').value, 'all')
  assert.equal(context.recipePage, 1)
})

test('failed or stale readiness clears old audit data and shows unavailable rather than misleading zero counts', () => {
  const { $, context, set } = uiFixture()
  const report = set()
  assert.equal(context.setRecipeReadiness(report, 'different-catalog-revision'), false)
  context.renderRecipeReadiness()
  assert.equal(context.recipeReadiness, null)
  assert.equal(context.recipeReadinessById.size, 0)
  assert.match($('recipe-readiness-summary').textContent, /发生变化/)
  assert.equal($('recipe-readiness-actions').children.length, 0)
  assert.equal($('recipe-readiness-scope').disabled, true)
  assert.equal(context.setRecipeReadiness(null, 'fixture-revision'), false)
  context.renderRecipeReadiness()
  assert.match($('recipe-readiness-summary').textContent, /暂不可用/)
  context.recipeReadinessLoading = true; context.renderRecipeReadiness()
  assert.match($('recipe-readiness-summary').textContent, /正在检查/)
})

test('each displayed gap count leads to the same rows for enabled and all scopes, including review-only gaps', () => {
  const { $, context, set } = uiFixture()
  const report = set()
  for (const scope of ['enabled', 'all']) {
    $('recipe-readiness-scope').value = scope
    context.onRecipeReadinessScopeChange()
    const cards = [...$('recipe-readiness-actions').children]
    for (const card of cards) {
      const expected = Number(card.children[1].textContent)
      if (!expected) { assert.equal(card.disabled, true); continue }
      card.click()
      assert.equal(context.filtered.length, expected, `${scope}: ${card.dataset.readinessFilter}`)
      assert.ok(context.filtered.every(item => scope === 'all' || item.enabled))
    }
    context.applyRecipeReadinessFilter('fat-loss-ready')
    assert.equal(context.filtered.length, (scope === 'all' ? report.summary : report.enabledSummary).fatLossDataReady)
  }
})

test('an unavailable readiness endpoint does not block the existing admin refresh/login data flow', async () => {
  const { $, context, source } = uiFixture()
  const calls = []
  const items = fixtures().filter(item => !item.deletedAt)
  Object.assign(context, { refreshRequest: 0, editingId: null, editingCandidateId: null, selectedUserId: null,
    pendingRecipeNames: [], applyCuisineMetadata() {}, async loadUsers() { calls.push('load-users') },
    async api(route) {
      calls.push(route)
      if (route === 'recipes/readiness') throw new Error('fixture-unavailable')
      return { stats: { recipes: items.length, deletedRecipes: 1, users: 0, behaviors: 0, recommendations: 0 }, recipes: { items, revision: 'fixture-revision' }, meta: {}, 'recipe-names': { items: [], count: 0 } }[route]
    } })
  vm.runInContext(source.slice(source.indexOf('async function refresh('), source.indexOf("$('login-form').addEventListener")), context)
  await assert.doesNotReject(() => context.refresh())
  assert.equal(context.recipes.length, 4)
  assert.equal(context.recipeReadinessLoading, false)
  assert.equal(context.recipeReadiness, null)
  assert.ok(calls.includes('load-users'))
  assert.match($('recipe-readiness-summary').textContent, /暂不可用/)
})

test('saved per-recipe issues start collapsed, contain specific causes, and stay hidden in draft-name/trash views', () => {
  const { $, context, set, source } = uiFixture()
  set()
  context.renderRecipeReadinessDetails(context.recipes.find(item => item.id === 2))
  assert.equal($('recipe-readiness-details').hidden, false)
  assert.equal($('recipe-readiness-details').open, false)
  assert.ok($('recipe-readiness-issues').children.some(item => /六项正式营养/.test(item.textContent)))
  assert.ok($('recipe-readiness-issues').children.some(item => /食材原文缺失/.test(item.textContent)))
  for (const view of ['trash', 'names']) {
    context.libraryView = view
    context.renderRecipeReadiness(); context.renderRecipeReadinessDetails(context.recipes[0])
    assert.equal($('recipe-readiness-panel').hidden, true)
    assert.equal($('recipe-readiness-details').hidden, true)
  }
  assert.match(source, /setRecipeReadiness\(readiness, library\.revision\)/)
  assert.match(source, /recipe-readiness-scope'\)\.addEventListener\('change', onRecipeReadinessScopeChange\)/)
})
