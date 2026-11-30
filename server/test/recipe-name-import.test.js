import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/database.js'
import { listRecipeNames } from '../src/recipe-name-candidates.js'
import { catalogRoot, loadNameCatalog, importNameCatalog } from '../scripts/import-meishichina-names.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('授权清单只包含菜名和来源链接，保存的采集清单未请求详情或存储网页', () => {
  const { items, manifest } = loadNameCatalog()
  assert.equal(items.length, manifest.recipeCount)
  assert.ok(items.length > 0 && items.length <= 500)
  assert.equal(manifest.authorization.scope, 'recipe-name-only')
  assert.equal(manifest.policy.recipeDetailRequests, 0)
  assert.equal(manifest.policy.rawHtmlStored, false)
  assert.equal(new Set(items.map(item => item.name)).size, items.length)
  assert.equal(new Set(items.map(item => item.sourceUrl)).size, items.length)
  for (const item of items) assert.deepEqual(Object.keys(item).sort(), ['name', 'sourceUrl'])
  assert.equal(fs.existsSync(path.join(catalogRoot, 'raw')), false)
})

test('菜名导入预演不升级v4；实际先备份再升级且不改完整菜谱，复导新增零条', t => {
  const directory = fs.mkdtempSync(path.join(root, 'server/data/name-import-test-'))
  const filename = path.join(directory, 'recipes.db')
  const db = openDatabase(filename)
  db.exec('DROP TABLE recipe_name_candidates; PRAGMA user_version=4')
  db.prepare('UPDATE recipes SET enabled=0,deleted_at=? WHERE id=1').run('original-trash')
  const before = db.prepare('SELECT * FROM recipes ORDER BY id').all()
  const items = [
    { name: before[0].name, sourceUrl: 'https://home.meishichina.com/recipe-1000001.html' },
    { name: '只导入名字的测试菜', sourceUrl: 'https://home.meishichina.com/recipe-1000002.html' }
  ]
  const preview = importNameCatalog(filename, items)
  assert.equal(preview.wouldAdd, 1); assert.equal(preview.skipped, 1); assert.equal(preview.backupPath, null)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4)
  assert.deepEqual(db.prepare('SELECT * FROM recipes ORDER BY id').all(), before)
  const result = importNameCatalog(filename, items, { apply: true })
  t.after(() => {
    db.close()
    assert.ok(path.resolve(directory).startsWith(path.join(root, 'server/data/name-import-test-')))
    fs.rmSync(directory, { recursive: true, force: true })
    fs.rmSync(result.backupPath, { force: true })
    fs.rmSync(result.backupPath.replace(/\.db$/, '-import.json'), { force: true })
  })
  assert.equal(result.imported, 1); assert.equal(result.skipped, 1)
  assert.equal(result.pendingNameCount, 1)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 7)
  assert.deepEqual(db.prepare('SELECT * FROM recipes ORDER BY id').all(), before)
  assert.equal(listRecipeNames(db).items[0].name, items[1].name)
  const backup = new DatabaseSync(result.backupPath, { readOnly: true })
  try {
    assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 4)
    assert.deepEqual(backup.prepare('SELECT * FROM recipes ORDER BY id').all(), before)
  } finally { backup.close() }
  const again = importNameCatalog(filename, items, { apply: true })
  assert.equal(again.imported, 0); assert.equal(again.backupPath, null)
})
