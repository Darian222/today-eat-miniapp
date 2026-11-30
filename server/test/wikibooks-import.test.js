import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { recipe } from '../src/validation.js'
import { buildWikibooksCatalog, catalogRoot, importWikibooksCatalog, validateWikibooksSource } from '../scripts/import-wikibooks.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const built = buildWikibooksCatalog()
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex')

test('开放维基目录固定原文校验、归因许可完整；不编造营养，不导入索引', () => {
  const raw = fs.readFileSync(path.join(catalogRoot, 'raw/pages.json'))
  const pages = new Map(JSON.parse(raw).map(page => [String(page.pageid), page]))
  assert.equal(sha256(raw), built.manifest.sourceSnapshotSha256)
  assert.equal(built.items.length + built.manifest.excludedCount, pages.size)
  assert.ok(built.items.length >= 20)
  for (const item of built.items) {
    assert.deepEqual(recipe(item), item)
    validateWikibooksSource(item)
    const page = pages.get(item.sourceIdentity.split(':').at(-1))
    assert.equal(item.sourceRevision, String(page.revid))
    assert.equal(item.sourceText, page.text)
    assert.ok(item.ingredients.length && item.steps.length >= 2)
    assert.equal(item.nutrition, null)
    assert.equal(item.portion, null)
    assert.ok(!/\[\[|\{\{|\]\]/.test(item.ingredients.concat(item.steps).join('\n')), item.name)
  }
  assert.ok(built.manifest.excluded.some(item => /鲁菜|意大利/.test(item.title)))
})

test('维基许可链接仅接受HTTPS，来源验证拒绝不固定版本或缺少归因', () => {
  const item = built.items[0]
  assert.throws(() => recipe({ ...item, sourceLicenseUrl: 'javascript:alert(1)' }))
  assert.throws(() => recipe({ ...item, sourceHistoryUrl: 'http://example.com' }))
  assert.throws(() => validateWikibooksSource({ ...item, sourceUrl: 'https://zh.wikibooks.org/wiki/食谱' }), /Unpinned/)
  assert.throws(() => validateWikibooksSource({ ...item, sourceChanges: '' }), /attribution/)
})

test('增补繁简去重、备份完整；原有内容上下架和回收站保留，重复导入新增零条', t => {
  const directory = fs.mkdtempSync(path.join(root, 'server/data/wikibooks-test-'))
  const filename = path.join(directory, 'recipes.db')
  const db = new DatabaseSync(filename)
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE recipes(id INTEGER PRIMARY KEY,name TEXT UNIQUE NOT NULL,content TEXT NOT NULL,enabled INTEGER NOT NULL,updated_at TEXT NOT NULL,deleted_at TEXT)')
  const items = built.items.slice(0, 3)
  const original = { ...items[0], description: '人工修改的旧条目，保留全部原文和下架状态' }
  db.prepare('INSERT INTO recipes VALUES(67,?,?,0,?,?)').run(original.name, JSON.stringify(original), 'before', 'trashed')
  const before = db.prepare('SELECT * FROM recipes').all()
  const options = { normalizeName: built.normalizeName }
  const preview = importWikibooksCatalog(filename, items, options)
  assert.equal(preview.wouldAdd, 2)
  assert.deepEqual(db.prepare('SELECT * FROM recipes').all(), before)
  const applied = importWikibooksCatalog(filename, items, { ...options, apply: true })
  t.after(() => {
    db.close()
    assert.ok(path.resolve(directory).startsWith(path.join(root, 'server/data/wikibooks-test-')))
    fs.rmSync(directory, { recursive: true, force: true })
    fs.rmSync(applied.backupPath, { force: true })
    fs.rmSync(applied.backupPath.replace(/\.db$/, '-import.json'), { force: true })
  })
  assert.equal(applied.added, 2)
  assert.deepEqual(db.prepare('SELECT * FROM recipes WHERE id=67').get(), before[0])
  const backup = new DatabaseSync(applied.backupPath, { readOnly: true })
  try { assert.deepEqual(backup.prepare('SELECT * FROM recipes').all(), before) } finally { backup.close() }
  assert.equal(importWikibooksCatalog(filename, items, { ...options, apply: true }).added, 0)
  assert.equal(built.normalizeName('番茄雞蛋'), '番茄炒蛋')
})
