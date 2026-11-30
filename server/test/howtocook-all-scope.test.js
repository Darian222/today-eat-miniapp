import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { parseHowToCook, exclusionReason, classifyHowToCookGroup } from '../src/howtocook-parser.js'
import { recipe as validateRecipe } from '../src/validation.js'
import { buildCatalog, catalogRoot } from '../scripts/import-howtocook.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const directory = path.join(root, 'catalog/source-review-20261018/howtocook')
const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'))
const downloaded = JSON.parse(fs.readFileSync(path.join(directory, 'download-manifest.json'), 'utf8'))
const catalog = JSON.parse(fs.readFileSync(path.join(directory, 'recipes.json'), 'utf8'))
const originalManifest = JSON.parse(fs.readFileSync(path.join(root, 'catalog/howtocook/download-manifest.json'), 'utf8'))
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex')
const parse = (sourcePath, scope) => parseHowToCook(fs.readFileSync(path.join(directory, 'raw', ...sourcePath.split('/')), 'utf8'), { sourcePath, revision: downloaded.revision, scope })

test('全风味快照原文与旧固定commit相同且哈希完整，不覆盖旧目录', () => {
  assert.throws(() => buildCatalog(catalogRoot, { scope: 'all' }), /separate catalog directory/)
  assert.equal(downloaded.revision, originalManifest.revision)
  assert.equal(downloaded.files.length, 373)
  assert.equal(downloaded.failures.length, 0)
  for (const file of downloaded.files) {
    const old = originalManifest.files.find(item => item.path === file.path)
    assert.equal(file.githubBlob, old.githubBlob, file.path)
    assert.equal(file.sha256, old.sha256, file.path)
    assert.equal(sha256(fs.readFileSync(path.join(directory, 'raw', ...file.path.split('/')))), file.sha256)
  }
  assert.equal(sha256(fs.readFileSync(path.join(directory, 'recipes.json'))), manifest.recipesSha256)
})

test('全风味374条均有完整食材步骤和来源身份；份量克重和营养保持未知', () => {
  assert.equal(catalog.items.length, 374)
  assert.equal(manifest.includedSourceCount + manifest.excludedSourceCount, downloaded.files.length)
  assert.deepEqual(manifest.warnings, [])
  const identities = new Set()
  for (const item of catalog.items) {
    assert.deepEqual(validateRecipe(item), item, item.name)
    assert.ok(item.ingredients.length && item.steps.length >= 2, item.name)
    assert.ok(['中华菜谱', '其他菜谱'].includes(item.cuisineGroup), item.name)
    assert.equal(item.portion, null, item.name)
    assert.equal(item.nutrition, null, item.name)
    assert.equal(item.sourceLicense, 'Unlicense')
    assert.equal(item.metadataFlags.sourceContentUnverified, true)
    assert.ok(item.metadataFlags.cuisineGroupEvidence)
    assert.ok(!identities.has(item.sourceIdentity))
    identities.add(item.sourceIdentity)
  }
})

test('默认中华范围仍排除外国菜和半成品；全风味只解除范围排除', () => {
  const foreign = 'dishes/staple/韩式拌饭/韩式拌饭.md'
  assert.equal(parse(foreign).items.length, 0)
  assert.equal(parse(foreign, 'all').items[0].cuisineGroup, '其他菜谱')
  const semiFinished = 'dishes/semi-finished/速冻水饺.md'
  assert.equal(parse(semiFinished).items.length, 0)
  assert.equal(parse(semiFinished, 'all').items[0].cuisineGroup, '中华菜谱')
  for (const file of manifest.excluded) assert.ok(exclusionReason(file.path, { scope: 'all' }))
  assert.deepEqual(manifest.excluded.map(item => path.posix.basename(item.path, '.md')).sort(), ['桂林十八酿', '示例菜', '虎皮肘子'].sort())
})

test('酱料与基础配料仅供浏览，正常外国主食仍可推荐', () => {
  const browseOnly = catalog.items.filter(item => item.metadataFlags.browseOnly)
  assert.equal(browseOnly.length, 12)
  assert.ok(catalog.items.filter(item => item.sourceCategory === '调味料').every(item => item.metadataFlags.browseOnly))
  for (const name of ['番茄红酱', '披萨饼皮', '牛油火锅底料']) assert.equal(catalog.items.find(item => item.name === name).metadataFlags.browseOnly, true)
  assert.equal(catalog.items.find(item => item.name === '韩式拌饭').metadataFlags.browseOnly, undefined)
})

test('归组读取新外国风味证据，不将日本豆腐食材误判为日式', () => {
  assert.equal(classifyHowToCookGroup('# 新菜\n这是一道韩式家常菜。\n## 操作\n', 'dishes/staple/新菜.md').cuisineGroup, '其他菜谱')
  assert.equal(classifyHowToCookGroup('# 家常日本豆腐\n这是一道川菜。\n## 操作\n', 'dishes/vegetable_dish/家常日本豆腐.md').cuisineGroup, '中华菜谱')
  const mixed = catalog.items.find(item => item.name === '咖喱炒蟹')
  assert.equal(mixed.cuisineGroup, '其他菜谱')
  assert.match(mixed.metadataFlags.cuisineGroupEvidence, /泰式/)
})
