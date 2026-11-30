import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { recipe as validateRecipe } from '../src/validation.js'
import { parseWikibooksPage } from '../src/wikibooks-parser.js'
import { importCatalog } from './import-howtocook.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const catalogRoot = path.join(root, 'server/catalog/wikibooks')
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex')
const read = (directory, name) => JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'))

export function validateWikibooksSource(item) {
  if (!/^Wikibooks:zh:\d+$/.test(item.sourceIdentity || '') || !/^\d+$/.test(item.sourceRevision || '')) throw new Error(`Missing Wikibooks page/revision identity: ${item.name}`)
  if (item.sourceLicense !== 'CC BY-SA 4.0' || item.sourceLicenseUrl !== 'https://creativecommons.org/licenses/by-sa/4.0/') throw new Error(`Missing Wikibooks license: ${item.name}`)
  const source = new URL(item.sourceUrl)
  const history = new URL(item.sourceHistoryUrl)
  if (source.origin !== 'https://zh.wikibooks.org' || source.pathname !== '/w/index.php' || source.searchParams.get('oldid') !== item.sourceRevision) throw new Error(`Unpinned Wikibooks source: ${item.name}`)
  if (history.origin !== source.origin || history.searchParams.get('action') !== 'history' || !item.source.includes('贡献者') || !item.sourceChanges) throw new Error(`Missing Wikibooks attribution: ${item.name}`)
}

export function buildWikibooksCatalog(directory = catalogRoot) {
  const downloaded = read(directory, 'download-manifest.json')
  if (downloaded.status !== 'complete' || downloaded.failedCount !== 0 || downloaded.downloadedPageCount !== downloaded.uniqueCandidateCount) throw new Error('Incomplete Wikibooks source snapshot; refusing build.')
  if (downloaded.license !== 'CC BY-SA 4.0' || !downloaded.rightsInfo?.url?.startsWith('https://creativecommons.org/licenses/by-sa/4.0/')) throw new Error('Unexpected Wikimedia content license.')
  const raw = fs.readFileSync(path.join(directory, 'raw/pages.json'))
  const originals = JSON.parse(raw)
  const digest = originals.map(page => `${page.pageid}:${page.revid}:${page.sha256}`).join('\n')
  if (sha256(digest) !== downloaded.sourceDigestSha256) throw new Error('Wikibooks snapshot hash mismatch.')
  const pages = read(directory, 'prepared-pages.json')
  const normalization = read(directory, 'name-normalization.json')
  if (normalization.rawPagesSha256 !== sha256(raw) || pages.length !== downloaded.downloadedPageCount) throw new Error('Simplified preparation is stale; rerun prepare-wikibooks.py.')
  const names = new Set(), identities = new Set(), items = [], excluded = [], warnings = []
  const review = fs.existsSync(path.join(directory, 'review.json')) ? read(directory, 'review.json') : { excluded: {} }
  const normalizeName = value => normalization.names[value] || normalization.aliases[value] || value.trim().normalize('NFC')
  for (const page of pages) {
    if (sha256(page.text) !== page.sha256) throw new Error(`Source hash mismatch: ${page.title}`)
    if (review.excluded[String(page.pageid)]) { excluded.push({ title: page.title, pageid: page.pageid, reason: review.excluded[String(page.pageid)] }); continue }
    const result = parseWikibooksPage(page)
    warnings.push(...(result.warnings || []))
    if (result.exclusion) excluded.push({ title: page.title, ...result.exclusion })
    for (const sourceItem of result.items) {
      const item = validateRecipe(sourceItem)
      validateWikibooksSource(item)
      const name = normalizeName(item.name)
      if (names.has(name) || identities.has(item.sourceIdentity)) { excluded.push({ title: page.title, pageid: page.pageid, reason: '繁简或同名重复候选，保留首先收录的完整版本' }); continue }
      names.add(name); identities.add(item.sourceIdentity); items.push(item)
    }
  }
  if (!items.length) throw new Error('No complete Chinese recipes in Wikibooks snapshot.')
  const data = JSON.stringify({ catalog: '维基教科书开放中文食谱', license: downloaded.license, items }, null, 2) + '\n'
  const categoryCounts = {}, cuisineCounts = {}
  for (const item of items) {
    categoryCounts[item.mealRole] = (categoryCounts[item.mealRole] || 0) + 1
    cuisineCounts[item.cuisine] = (cuisineCounts[item.cuisine] || 0) + 1
  }
  const manifest = {
    catalog: '维基教科书开放中文食谱', builtAt: new Date().toISOString(), sourceSnapshotSha256: sha256(raw),
    license: downloaded.license, licenseUrl: downloaded.licenseUrl, sourceCandidateCount: pages.length,
    recipeCount: items.length, excludedCount: excluded.length, categoryCounts, cuisineCounts,
    recipesSha256: sha256(data), excluded, warnings,
    policy: {
      content: '仅收录有食材和至少两步完整做法的中华日常菜谱；排除索引、纯外链、外国菜和不适用的内容。原文固定修订可追溯，不下载图片。',
      attribution: '每条署名维基教科书贡献者，保留固定修订、贡献者历史、CC BY-SA 4.0许可链接和结构化/简繁改编说明；改编菜谱内容继续采用相同许可。',
      metadata: '菜系须有原文依据，缺失标待确认。人数、制作时间等整理估计明确标识，不能当作营养核验。',
      nutrition: '缺少统一可食份量与完整营养，新增portion/nutrition均为空，不参与减脂营养筛选。',
      deduplication: '繁简及明确别名归一化后跳过已有菜名和来源pageid，包括已下架及回收站条目；不覆盖原有ID和人工编辑。'
    }
  }
  fs.writeFileSync(path.join(directory, 'recipes.json'), data)
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  return { items, manifest, normalizeName }
}

export function importWikibooksCatalog(filename, items, { apply = false, normalizeName } = {}) {
  return importCatalog(filename, items, { apply, normalizeName, validateSource: validateWikibooksSource, backupLabel: 'wikibooks' })
}

export function main(args = process.argv.slice(2)) {
  if (args.some(arg => !['--dry-run', '--apply', '--build-only'].includes(arg) && !arg.startsWith('--database=')) || (args.includes('--apply') && args.includes('--dry-run'))) throw new Error('Usage: node server/scripts/import-wikibooks.mjs [--dry-run|--apply|--build-only] [--database=project/path/recipes.db]')
  const { items, manifest, normalizeName } = buildWikibooksCatalog()
  if (args.includes('--build-only')) return console.log(JSON.stringify({ mode: 'build-only', recipes: items.length, excluded: manifest.excludedCount, cuisines: manifest.cuisineCounts }, null, 2))
  const filename = args.find(arg => arg.startsWith('--database='))?.slice('--database='.length) || path.join(root, 'server/data/recipes.db')
  const result = importWikibooksCatalog(filename, items, { apply: args.includes('--apply'), normalizeName })
  const report = { ...result, catalogRecipeCount: items.length, catalogSnapshotSha256: manifest.sourceSnapshotSha256, completedAt: new Date().toISOString() }
  if (args.includes('--apply')) fs.writeFileSync(path.join(root, 'server/data/wikibooks-import-latest.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (error) { console.error(error.stack || error.message); process.exitCode = 1 }
}
