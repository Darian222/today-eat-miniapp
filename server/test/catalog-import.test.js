import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { parseHowToCook, splitPreserving, listIngredients } from '../src/howtocook-parser.js'
import { catalogRoot, importCatalog, planImport, checkedDatabasePath } from '../scripts/import-howtocook.mjs'
import { recipe as validateRecipe } from '../src/validation.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const manifest = JSON.parse(fs.readFileSync(path.join(catalogRoot, 'manifest.json'), 'utf8'))
const catalog = JSON.parse(fs.readFileSync(path.join(catalogRoot, 'recipes.json'), 'utf8'))
const raw = sourcePath => fs.readFileSync(path.join(catalogRoot, 'raw', ...sourcePath.split('/')), 'utf8')
const parse = sourcePath => parseHowToCook(raw(sourcePath), { sourcePath, revision: manifest.revision }).items
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex')

function isolatedDatabase(t) {
  const directory = fs.mkdtempSync(path.join(projectRoot, 'server/data/catalog-test-'))
  const filename = path.join(directory, 'recipes.db')
  const db = new DatabaseSync(filename)
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE recipes (id INTEGER PRIMARY KEY,name TEXT NOT NULL UNIQUE,content TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL)')
  t.after(() => {
    db.close()
    const relative = path.relative(fs.realpathSync(projectRoot), fs.realpathSync(directory))
    assert.ok(relative.startsWith('server' + path.sep + 'data' + path.sep + 'catalog-test-') && !relative.includes('..'))
    fs.rmSync(directory, { recursive: true, force: true })
  })
  return { db, filename }
}

test('开放目录来源完整、固定commit、许可和每份原文可校验；没有编造营养', () => {
  assert.ok(catalog.items.length >= 200)
  assert.match(manifest.revision, /^[a-f\d]{40}$/)
  assert.equal(catalog.items.length, manifest.recipeCount)
  assert.equal(manifest.includedSourceCount + manifest.excludedSourceCount, manifest.upstreamMarkdownCount)
  assert.equal(manifest.warnings.length, 0)
  assert.equal(manifest.license, 'Unlicense')
  assert.equal(sha256(fs.readFileSync(path.join(catalogRoot, 'LICENSE.txt'))), manifest.licenseSha256)
  assert.equal(sha256(fs.readFileSync(path.join(catalogRoot, 'recipes.json'))), manifest.recipesSha256)
  for (const file of manifest.files) assert.equal(sha256(raw(file.path)), file.sha256, file.path)
  for (const item of catalog.items) {
    assert.deepEqual(validateRecipe(item), item, item.name)
    assert.equal(item.nutrition, null, item.name)
    assert.ok(item.source.includes(manifest.revision), item.name)
    assert.ok(item.sourceUrl.includes(`/blob/${manifest.revision}/`), item.name)
    assert.equal(item.metadataFlags.cuisineInferred, true)
    assert.ok(item.steps.length >= 2)
    assert.ok(item.sourceText.includes('## 操作'))
  }
})

test('原文多版本各自可执行，不能将可替代方法串成连续流程', () => {
  const gongbao = parse('dishes/meat_dish/宫保鸡丁/宫保鸡丁.md')
  assert.equal(gongbao.length, 2)
  assert.deepEqual(gongbao.map(item => item.steps.length), [9, 12])
  assert.ok(gongbao[0].ingredients.some(value => /必须配料.*350g/.test(value)))
  assert.ok(gongbao[0].ingredients.some(value => /进阶配料.*芝麻油.*10g/.test(value)))
  assert.ok(gongbao[0].ingredients.some(value => /可选配料.*莴笋.*250g/.test(value)))
  const huiguo = parse('dishes/meat_dish/回锅肉/回锅肉.md')
  assert.deepEqual(huiguo.map(item => item.steps.length), [16, 7])
  assert.ok(!huiguo[0].steps.some(value => value.includes('【简易版本】')))
  const oats = parse('dishes/breakfast/牛奶燕麦.md')
  assert.deepEqual(oats.map(item => item.steps.length), [6, 6])
  assert.ok(!oats[0].steps.some(value => value.includes('快速方法')))
  assert.ok(oats[1].ingredients.some(value => value.includes('快煮燕麦')))
  const egg = parse('dishes/breakfast/太阳蛋.md')
  assert.deepEqual(egg.map(item => item.steps.length), [4, 5])
  assert.notEqual(egg[0].sourceIdentity, egg[1].sourceIdentity)
})

test('相关教程链接固定版本；嵌套用量与备料警示不丢失', () => {
  const [redMeat] = parse('dishes/meat_dish/红烧肉/南派红烧肉.md')
  assert.equal(redMeat.servings, 3)
  assert.ok(redMeat.notes.some(value => value.includes('2-3 人')))
  assert.ok(redMeat.steps.some(value => value.includes('A包（去腥用）') && value.includes('B包（炖煮用）')))
  assert.ok(redMeat.steps.some(value => value.includes(`/blob/${manifest.revision}/dishes/condiment/`)))
  assert.ok(!redMeat.steps.some(value => value.includes('](./')))
  assert.equal(redMeat.nutrition, null)
  const [stuffedPepper] = parse('dishes/meat_dish/青椒酿/青椒酿.md')
  assert.equal(stuffedPepper.steps.length, 16)
  assert.ok(stuffedPepper.notes.some(value => value.includes('虾滑 fork 版本')))
  assert.ok(!stuffedPepper.steps.some(value => value.includes('虾滑 fork 版本')))
  const long = '甲'.repeat(5000)
  const split = splitPreserving(long, 2000)
  assert.equal(split.join(''), long)
  assert.ok(split.every(value => value.length <= 2000))
})

test('荤素与过敏原按真实原料保守识别，不能按素菜目录误判', () => {
  const [cauliflower] = parse('dishes/vegetable_dish/干锅花菜/干锅花菜.md')
  assert.equal(cauliflower.dietType, '荤食')
  assert.ok(cauliflower.ingredients.some(value => /五花肉 100 g/.test(value)))
  assert.equal(parse('dishes/vegetable_dish/蚝油生菜.md')[0].dietType, '荤食')
  assert.ok(parse('dishes/vegetable_dish/蚝油生菜.md')[0].allergens.includes('贝类'))
  assert.ok(parse('dishes/vegetable_dish/金针菇日本豆腐煲.md')[0].allergens.includes('鸡蛋'))
  const excludedPaths = manifest.excluded.map(value => value.path)
  assert.ok(excludedPaths.some(value => value.includes('红芸豆拌饭')))
  assert.ok(excludedPaths.some(value => value.includes('螺蛳粉')))
  assert.ok(excludedPaths.some(value => value.includes('桂林十八酿')))
  assert.ok(excludedPaths.some(value => value.includes('虎皮肘子')))
})

test('食材表格、计算段缺失原料、附加制面配方、总份量等式与失效教程链接可审计', () => {
  const table = '|原料|数量|单位|\n|:---:|:---:|:---:|\n|猪前肘|1|个|\n|盐|1-2|茶匙|\n- 1 汤匙 = 15ml'
  assert.deepEqual(listIngredients(table), ['猪前肘 1 个', '盐 1-2 茶匙'])
  const [lamb] = parse('dishes/meat_dish/羊排焖面/羊排焖面.md')
  assert.equal(lamb.servings, 2)
  assert.ok(lamb.ingredients.some(value => value.includes('中筋面粉 300 g')))
  assert.ok(lamb.ingredients.some(value => value.includes('盐 3 g')))
  assert.ok(lamb.ingredients.some(value => value.includes('水 180 ml')))
  assert.ok(lamb.ingredients.some(value => value.includes('老抽')))
  assert.ok(lamb.allergens.includes('小麦'))
  assert.equal(lamb.mealRole, '主食')
  assert.ok(parse('dishes/aquatic/咖喱炒蟹.md')[0].ingredients.some(value => value.includes('生粉')))
  const correction = manifest.linkAudit.find(value => value.sourcePath.includes('/卤菜/'))
  assert.equal(correction.correctedPath, 'dishes/condiment/简易版炒糖色.md')
  assert.ok(catalog.items.find(item => item.name === '卤菜').sourceText.includes(`/blob/${manifest.revision}/dishes/condiment/`))
  assert.equal(manifest.linkAudit.filter(value => value.status === 'unresolved-upstream-link').length, 0)
})

test('导入默认只读预览，安全备份含WAL；保留旧ID、内容、下架状态；重入幂等', t => {
  const { db, filename } = isolatedDatabase(t)
  const old = catalog.items[0]
  const content = JSON.stringify({ ...old, description: '后台管理员原有编辑，禁止覆盖' })
  db.prepare('INSERT INTO recipes(id,name,content,enabled,updated_at) VALUES(51,?,?,0,?)').run(old.name, content, 'original-time')
  const before = db.prepare('SELECT * FROM recipes').all()
  const selected = catalog.items.slice(0, 4)
  const preview = importCatalog(filename, selected)
  assert.equal(preview.mode, 'dry-run'); assert.equal(preview.wouldAdd, 3)
  assert.deepEqual(db.prepare('SELECT * FROM recipes').all(), before)
  const applied = importCatalog(filename, selected, { apply: true })
  t.after(() => { fs.rmSync(applied.backupPath, { force: true }); fs.rmSync(applied.backupPath.replace(/\.db$/, '-import.json'), { force: true }) })
  assert.equal(applied.added, 3)
  assert.deepEqual(db.prepare('SELECT * FROM recipes WHERE id=51').get(), before[0])
  assert.ok(applied.inserted.every(item => item.id > 51))
  const backup = new DatabaseSync(applied.backupPath, { readOnly: true })
  try { assert.deepEqual(backup.prepare('SELECT * FROM recipes').all(), before) } finally { backup.close() }
  const again = importCatalog(filename, selected, { apply: true })
  assert.equal(again.added, 0); assert.equal(again.backupPath, null)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes').get().n, 4)
  db.prepare('UPDATE recipes SET name=? WHERE id=?').run('管理员重新命名', applied.inserted[0].id)
  const renamed = planImport(db, selected)
  assert.equal(renamed.additions.length, 0)
  assert.ok(renamed.skipped.some(value => value.reason === 'same-source-identity'))
})

test('外部数据库路径与重复导入输入被拒绝，不产生部分导入', t => {
  assert.throws(() => checkedDatabasePath(path.parse(projectRoot).root + 'outside-recipes.db'), /inside this project/)
  const { db } = isolatedDatabase(t)
  assert.throws(() => planImport(db, [catalog.items[0], catalog.items[0]]), /Duplicate input/)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes').get().n, 0)
})
