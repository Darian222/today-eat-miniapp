import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { seedRecipes } from '../src/seed-recipes.js'
import { inferRecipeCuisine } from '../src/recipe-cuisine.js'
import { SOURCE_REVISION, planCuisineRepair, repairRecipeCuisines, main } from '../scripts/repair-recipe-cuisines.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const oldNote = '营养值未核验；原文整份卡路里估计不视为每人份营养。菜系统一暂列家常菜，原文地方风格可见简介。过敏原和荤素类型仅按原料保守识别，调味料配方请核对包装。'

function placeholder(id, extra = {}) {
  return {
    ...seedRecipes[0], name: `待修菜谱${id}`, cuisine: '家常菜',
    sourceIdentity: `HowToCook:dishes/meat_dish/test-${id}.md`, sourceRevision: SOURCE_REVISION,
    sourceText: `# 待修菜谱${id}的做法\n\n这是一道经典川菜，口感咸鲜。\n\n## 必备原料和工具\n- 鸡肉\n\n## 操作\n1. 洗净切块。\n2. 完全煮熟。`,
    metadataFlags: { cuisineInferred: true, cookingTimeEstimated: true }, notes: [oldNote, '保留本条其他说明。'],
    portion: { label: '原始整份', grams: 400, servings: 2 },
    nutrition: { energyKcal: 500, proteinG: 30, fatG: 20, carbsG: 35, fiberG: 3, sodiumMg: 600, estimated: true, source: '原始营养来源' },
    privateAudit: { unrelated: ['管理员原有扩展', id] }, ...extra
  }
}

function fixture(t) {
  const dataDirectory = path.join(projectRoot, 'server/data')
  fs.mkdirSync(dataDirectory, { recursive: true })
  const directory = fs.mkdtempSync(path.join(dataDirectory, 'cuisine-test-'))
  const filename = path.join(directory, 'isolated.db')
  const db = new DatabaseSync(filename)
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE recipes(id INTEGER PRIMARY KEY,name TEXT UNIQUE NOT NULL,content TEXT NOT NULL,enabled INTEGER NOT NULL,updated_at TEXT NOT NULL,deleted_at TEXT);
    CREATE TABLE interactions(id INTEGER PRIMARY KEY,recipe_id INTEGER REFERENCES recipes(id),content TEXT);
    CREATE TABLE recommendation_logs(id INTEGER PRIMARY KEY,recipe_id INTEGER REFERENCES recipes(id),content TEXT);`)
  const put = (id, content, enabled = 1, deletedAt = null) => db.prepare('INSERT INTO recipes VALUES(?,?,?,?,?,?)').run(id, content.name, JSON.stringify(content), enabled, `original-${id}`, deletedAt)
  put(1, placeholder(1))
  put(2, placeholder(2, { cuisine: '粤菜' }))
  put(3, placeholder(3, { metadataFlags: { cuisineInferred: false, cuisineReviewStatus: 'manual' }, cuisineEvidence: '管理员手动指定菜系' }))
  put(4, placeholder(4, { sourceIdentity: 'Manual:dish-4' }))
  put(5, placeholder(5, { sourceRevision: 'a'.repeat(40) }))
  put(6, placeholder(6, { metadataFlags: { cuisineInferred: true, cuisineReviewStatus: 'general-home-style' }, cuisineEvidence: '已经审核过的家常菜依据' }))
  put(7, placeholder(7, { sourceText: '# 通用小菜的做法\n\n这是一道普通家常菜，口味清淡。\n\n## 操作\n1. 洗净。\n2. 煮熟。' }), 0)
  put(8, placeholder(8, { sourceText: '# 无明确归属的做法\n\n原文没有说明菜系地区。\n\n## 操作\n1. 洗净。\n2. 煮熟。' }), 0, '2025-01-01T00:00:00.000Z')
  db.prepare('INSERT INTO interactions VALUES(1,1,?)').run('原有制作收藏历史')
  db.prepare('INSERT INTO recommendation_logs VALUES(1,8,?)').run('原有回收站菜谱曝光')
  t.after(() => {
    db.close()
    const relative = path.relative(fs.realpathSync(projectRoot), fs.realpathSync(directory))
    assert.ok(relative.startsWith('server' + path.sep + 'data' + path.sep + 'cuisine-test-') && !relative.includes('..'))
    fs.rmSync(directory, { recursive: true, force: true })
  })
  return { db, filename }
}

function cleanBackup(t, result) {
  if (!result.backupPath) return
  t.after(() => {
    assert.equal(path.dirname(result.backupPath), path.join(projectRoot, 'server/data/backups'))
    fs.rmSync(result.backupPath, { force: true })
    fs.rmSync(result.backupPath.replace(/\.db$/, '-repair.json'), { force: true })
  })
}

test('菜系修复默认dry-run，只计划固定来源且未审核的旧家常占位；不改库不备份', t => {
  const { db, filename } = fixture(t)
  const before = db.prepare('SELECT * FROM recipes ORDER BY id').all()
  const planned = planCuisineRepair(db)
  assert.deepEqual(planned.changes.map(change => change.id), [1, 7, 8])
  assert.ok(planned.skipped.some(item => item.id === 2 && item.reason === 'not-placeholder-cuisine'))
  assert.ok(planned.skipped.some(item => item.id === 3 && item.reason === 'cuisine-is-not-original-placeholder'))
  assert.ok(planned.skipped.some(item => item.id === 4 && item.reason === 'different-source'))
  assert.ok(planned.skipped.some(item => item.id === 5 && item.reason === 'different-source-revision'))
  assert.ok(planned.skipped.some(item => item.id === 6 && item.reason === 'already-reviewed'))
  const result = repairRecipeCuisines(filename)
  assert.equal(result.mode, 'dry-run'); assert.equal(result.wouldRepair, 3); assert.equal(result.backupPath, null)
  assert.ok(result.changes.every(change => change.content === undefined))
  assert.deepEqual(db.prepare('SELECT * FROM recipes ORDER BY id').all(), before)
})

test('修复先备份WAL完整内容，事务更新来源依据；管理员字段、原文、营养、历史和回收站状态保留', t => {
  const { db, filename } = fixture(t)
  const before = db.prepare('SELECT * FROM recipes ORDER BY id').all()
  const history = db.prepare('SELECT * FROM interactions').all(), logs = db.prepare('SELECT * FROM recommendation_logs').all()
  assert.ok(fs.statSync(filename + '-wal').size > 0)
  const applied = repairRecipeCuisines(filename, { apply: true })
  cleanBackup(t, applied)
  assert.equal(applied.repaired, 3)
  const snapshot = new DatabaseSync(applied.backupPath, { readOnly: true })
  try {
    assert.deepEqual(snapshot.prepare('SELECT * FROM recipes ORDER BY id').all(), before)
    assert.deepEqual(snapshot.prepare('SELECT * FROM interactions').all(), history)
    assert.equal(snapshot.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  } finally { snapshot.close() }
  for (const row of before) {
    const after = db.prepare('SELECT * FROM recipes WHERE id=?').get(row.id)
    if (![1, 7, 8].includes(row.id)) { assert.deepEqual(after, row); continue }
    const original = JSON.parse(row.content), updated = JSON.parse(after.content)
    const expected = inferRecipeCuisine(original)
    assert.equal(updated.cuisine, expected.cuisine)
    assert.equal(updated.cuisineEvidence, expected.evidence)
    assert.equal(updated.metadataFlags.cuisineReviewStatus, expected.status)
    assert.equal(updated.metadataFlags.cuisineInferred, true)
    assert.ok(updated.notes.some(note => note.includes('菜系来源依据：')))
    assert.ok(!updated.notes.some(note => note.includes('菜系统一暂列家常菜')))
    for (const key of Object.keys(original).filter(key => !['cuisine', 'cuisineEvidence', 'metadataFlags', 'notes'].includes(key))) assert.deepEqual(updated[key], original[key], `${row.id}:${key}`)
    assert.deepEqual(updated.metadataFlags, { ...original.metadataFlags, cuisineReviewStatus: expected.status })
    assert.equal(after.id, row.id); assert.equal(after.name, row.name)
    assert.equal(after.enabled, row.enabled); assert.equal(after.deleted_at, row.deleted_at)
  }
  assert.deepEqual(db.prepare('SELECT * FROM interactions').all(), history)
  assert.deepEqual(db.prepare('SELECT * FROM recommendation_logs').all(), logs)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  const twice = repairRecipeCuisines(filename, { apply: true })
  assert.equal(twice.repaired, 0); assert.equal(twice.backupPath, null)
  assert.equal(planCuisineRepair(db).changes.length, 0)
})

test('脚本拒绝项目外数据库和冲突参数，不误创建数据库', () => {
  assert.throws(() => repairRecipeCuisines(path.join(path.parse(projectRoot).root, 'outside-cuisine.db'), { apply: true }), /inside this project/)
  assert.throws(() => main(['--dry-run', '--apply']), /Usage:/)
  assert.throws(() => main(['--permanent-delete']), /Usage:/)
})

test('修复途中数据库更新失败会回滚全部菜系更新，并保留操作前完整备份', t => {
  const { db, filename } = fixture(t)
  const before = db.prepare('SELECT * FROM recipes ORDER BY id').all()
  db.exec("CREATE TRIGGER fail_second_repair BEFORE UPDATE ON recipes WHEN NEW.id=7 BEGIN SELECT RAISE(ABORT, 'synthetic cuisine repair failure'); END")
  let failure
  assert.throws(() => repairRecipeCuisines(filename, { apply: true }), error => { failure = error; return error.message.includes('synthetic cuisine repair failure') })
  assert.ok(failure.backupPath)
  cleanBackup(t, failure)
  assert.deepEqual(db.prepare('SELECT * FROM recipes ORDER BY id').all(), before)
  const snapshot = new DatabaseSync(failure.backupPath, { readOnly: true })
  try { assert.deepEqual(snapshot.prepare('SELECT * FROM recipes ORDER BY id').all(), before) } finally { snapshot.close() }
})

test('重新构建的开放目录带逐条菜系依据和审核状态，原始Markdown哈希仍可审计', () => {
  const directory = path.join(projectRoot, 'server/catalog/howtocook')
  const catalog = JSON.parse(fs.readFileSync(path.join(directory, 'recipes.json'), 'utf8'))
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'))
  assert.equal(catalog.items.length, 277)
  assert.ok(catalog.items.some(item => item.cuisine === '川菜'))
  assert.ok(catalog.items.some(item => item.cuisine === '粤菜'))
  assert.ok(catalog.items.some(item => item.cuisine === '待确认'))
  assert.equal(Object.values(manifest.cuisineCounts).reduce((sum, count) => sum + count, 0), catalog.items.length)
  for (const item of catalog.items) {
    assert.ok(item.cuisineEvidence)
    assert.ok(['source-explicit', 'general-home-style', 'pending'].includes(item.metadataFlags.cuisineReviewStatus))
    assert.ok(!item.notes.some(note => note.includes('菜系统一暂列家常菜')))
  }
  assert.ok(manifest.policy.cuisine.includes('不明确或归属冲突标为待确认'))
})
