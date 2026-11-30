import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { buildCandidates, snapshot, revision, verifySourceHash } from './build-candidates.mjs'
import { recipe as validateRecipe } from '../../../src/validation.js'
import { planImport } from '../../../scripts/import-howtocook.mjs'
import accountConstraints from '../../../../utils/account-constraints.js'

test('source material SHA256 verification rejects a fabricated hash and missing expected value', () => {
  assert.throws(() => verifySourceHash(Buffer.from('recipe source'), '0'.repeat(64), 'fake.json'), /SHA256 mismatch/)
  assert.throws(() => verifySourceHash(Buffer.from('recipe source'), undefined, 'missing.json'), /Missing or invalid source SHA256/)
  assert.throws(() => verifySourceHash(Buffer.from('recipe source'), '1234', 'invalid.json'), /Missing or invalid source SHA256/)
})

test('all five independently worded recipes have recipe-specific permission and pass backend validation', () => {
  const catalog = buildCandidates()
  assert.equal(catalog.items.length, 5)
  const guidelines = fs.readFileSync(path.join(snapshot, 'src/pages/Guidelines.tsx'), 'utf8')
  const license = fs.readFileSync(path.join(snapshot, 'LICENSE'), 'utf8')
  assert.ok(guidelines.includes('出售本仓库中的菜谱'))
  for (const item of catalog.items) {
    assert.deepEqual(validateRecipe(item), item)
    assert.match(item.sourceIdentity, /^ProjKitchen:/)
    assert.equal(item.sourceRevision, revision)
    assert.equal(item.sourceLicense, 'MIT')
    assert.ok(item.notes.includes('菜谱文字许可（MIT）：\n' + license.trim()))
    assert.equal(item.cuisineGroup, '中华菜谱')
    assert.match(item.sourceUrl, new RegExp(`/blob/${revision}/recipes/`))
  }
})

test('recipe names, instructions, and source snapshot remain exact while source-step ingredients are supplemented', () => {
  const catalog = buildCandidates()
  for (const item of catalog.items) {
    const raw = fs.readFileSync(path.join(snapshot, item.sourcePath), 'utf8')
    const original = JSON.parse(raw)
    assert.equal(item.sourceText, raw)
    assert.equal(item.name, original.name)
    assert.deepEqual(item.steps, original.steps)
    for (const ingredient of original.ingredients) assert.ok(item.ingredients.includes(`${ingredient.name} ${ingredient.amount}`))
  }
  const chicken = catalog.items.find(item => item.sourceIdentity === 'ProjKitchen:gongbaojiding')
  assert.ok(chicken.ingredients.includes('食用油（原文步骤提及，用量未注明）'))
  const tofu = catalog.items.find(item => item.sourceIdentity === 'ProjKitchen:mapodoufu')
  assert.ok(tofu.ingredients.includes('水（原文步骤：半碗）'))
  assert.ok(tofu.ingredients.includes('盐（原文步骤提及，用量未注明）'))
})

test('unknown time and yield stay explicitly unknown with no nutrition or portion fabrication', () => {
  for (const item of buildCandidates().items) {
    assert.equal(item.nutrition, null)
    assert.equal(item.portion, null)
    assert.equal(item.metadataFlags.servingsUnknown, true)
    assert.equal(item.metadataFlags.cookingTimeUnknown, true)
    assert.equal(item.metadataFlags.servingsEstimated, true)
    assert.equal(item.metadataFlags.cookingTimeEstimated, true)
    assert.ok(item.notes.some(note => note.includes('仅为现有数据结构兼容占位')))
  }
})

test('ingredient and labelled constraints reject peanut, soy and sesame source recipes', () => {
  const catalog = buildCandidates()
  const get = id => catalog.items.find(item => item.sourceIdentity === `ProjKitchen:${id}`)
  assert.equal(accountConstraints.accountAllowsRecipe(get('gongbaojiding'), { allergies: ['花生'] }), false)
  assert.equal(accountConstraints.accountAllowsRecipe(get('mapodoufu'), { allergies: ['大豆'] }), false)
  assert.equal(accountConstraints.accountAllowsRecipe(get('tangcupaigu'), { allergies: ['芝麻'] }), false)
  assert.equal(accountConstraints.accountAllowsRecipe(get('fanqiechaodan'), { dietType: '纯素' }), false)
})

test('import plan skips an existing disabled exact title and preserves its state', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE recipes(id INTEGER PRIMARY KEY, name TEXT, content TEXT, enabled INTEGER, updated_at TEXT)')
    const existing = { ...buildCandidates().items[0], sourceIdentity: 'existing:tomato' }
    db.prepare('INSERT INTO recipes VALUES(?,?,?,?,?)').run(29, '番茄炒蛋', JSON.stringify(existing), 0, '2026-10-18')
    const plan = planImport(db, buildCandidates().items)
    assert.equal(plan.additions.length, 4)
    assert.equal(plan.skipped.length, 1)
    assert.equal(plan.skipped[0].name, '番茄炒蛋')
    assert.equal(plan.skipped[0].enabled, false)
    assert.equal(db.prepare('SELECT enabled FROM recipes WHERE id=29').get().enabled, 0)
  } finally {
    db.close()
  }
})
