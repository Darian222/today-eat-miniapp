import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDatabase, getRecipe, saveRecipe } from '../src/database.js'
import { classificationChanges, runRequestedImport } from '../scripts/import-requested-sources.mjs'

const dataRoot = fileURLToPath(new URL('../data/', import.meta.url))
const source = JSON.parse(fs.readFileSync(new URL('../catalog/source-review-20261018/howtocook/recipes.json', import.meta.url), 'utf8')).items.find(item => item.name === '咖喱炒蟹')

test('来源分组只补未明确分类的匹配记录，人工分组及人工改配方优先', () => {
  const db = openDatabase()
  try {
    const { cuisineGroup, ...legacy } = source
    saveRecipe(db, legacy, 1)
    db.prepare('UPDATE recipes SET enabled=0 WHERE id=1').run()
    assert.equal(classificationChanges(db, [source]).length, 1)
    assert.equal(db.prepare('SELECT enabled FROM recipes WHERE id=1').get().enabled, 0)
    saveRecipe(db, { ...legacy, cuisineGroup: '中华菜谱' }, 1)
    assert.equal(classificationChanges(db, [source]).length, 0)
    saveRecipe(db, { ...legacy, metadataFlags: { ...legacy.metadataFlags, contentModified: true } }, 1)
    assert.equal(classificationChanges(db, [source]).length, 0)
  } finally { db.close() }
})

test('真实文件导入先备份、下架不复活、只补分组不改原文、重复执行不新增或改报告', t => {
  const directory = fs.mkdtempSync(path.join(dataRoot, 'source-import-test-'))
  const filename = path.join(directory, 'recipes.db')
  const db = openDatabase(filename)
  let backupPath
  t.after(() => {
    db.close()
    const relative = path.relative(fs.realpathSync(dataRoot), fs.realpathSync(directory))
    assert.ok(relative.startsWith('source-import-test-') && !relative.includes(path.sep))
    fs.rmSync(directory, { recursive: true, force: true })
    if (backupPath) {
      assert.equal(path.dirname(backupPath), path.join(dataRoot, 'backups'))
      for (const file of [backupPath, backupPath.replace(/\.db$/, '-import.json')]) fs.rmSync(file, { force: true })
    }
  })
  const { cuisineGroup, ...legacy } = source
  saveRecipe(db, legacy, 1)
  db.prepare('UPDATE recipes SET enabled=0 WHERE id=1').run()
  const original = getRecipe(db, 1)
  const preview = runRequestedImport(filename)
  assert.equal(preview.mode, 'dry-run')
  assert.equal(getRecipe(db, 1).cuisineGroup, undefined)
  const result = runRequestedImport(filename, { apply: true })
  backupPath = result.backupPath
  assert.ok(backupPath && fs.existsSync(backupPath))
  assert.equal(result.integrity, 'ok')
  assert.equal(result.originalRecipesPreserved, true)
  assert.equal(result.userTableCountsUnchanged, true)
  const after = getRecipe(db, 1)
  assert.equal(after.enabled, false)
  assert.equal(after.cuisineGroup, '其他菜谱')
  delete after.cuisineGroup
  assert.deepEqual(after, original)
  const reportFile = path.join(directory, 'requested-sources-import-latest.json')
  const reportBefore = fs.readFileSync(reportFile, 'utf8')
  const repeat = runRequestedImport(filename, { apply: true })
  assert.equal(repeat.added, 0)
  assert.equal(repeat.repeatGroupChanges, 0)
  assert.equal(fs.readFileSync(reportFile, 'utf8'), reportBefore)
})
