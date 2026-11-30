import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { reconcileAllergenReview } from '../src/allergen-review.js'
import { parseHowToCook } from '../src/howtocook-parser.js'
import { recipe as validateRecipe } from '../src/validation.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const catalogRoot = path.join(projectRoot, 'server/catalog/howtocook')
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex')
const normalizedName = name => name.trim().normalize('NFC')

export function buildCatalog(directory = catalogRoot, { scope = 'chinese' } = {}) {
  if (!['chinese', 'all'].includes(scope)) throw new Error('Unsupported HowToCook catalog scope.')
  if (scope === 'all' && path.resolve(directory) === path.resolve(catalogRoot)) throw new Error('Full-scope build requires a separate catalog directory; preserving the existing Chinese snapshot.')
  const downloaded = JSON.parse(fs.readFileSync(path.join(directory, 'download-manifest.json'), 'utf8'))
  const tree = JSON.parse(fs.readFileSync(path.join(directory, 'tree.json'), 'utf8'))
  const repositoryFiles = new Set((tree.repositoryFiles || tree.files).map(item => item.path))
  if (downloaded.failures.length || downloaded.files.length !== downloaded.upstreamMarkdownCount) throw new Error('Incomplete source download; refusing to build catalog.')
  const license = fs.readFileSync(path.join(directory, 'LICENSE.txt'), 'utf8')
  if (sha256(license) !== downloaded.licenseSha256 || !license.includes('public domain')) throw new Error('Source license hash mismatch.')
  const items = [], files = [], excluded = [], warnings = [], linkAudit = [], names = new Set(), identities = new Set()
  for (const source of downloaded.files) {
    if (!source.path.startsWith('dishes/') || source.path.split('/').includes('..')) throw new Error('Unsafe source file path.')
    const raw = fs.readFileSync(path.join(directory, 'raw', ...source.path.split('/')), 'utf8')
    if (sha256(raw) !== source.sha256) throw new Error(`Source hash mismatch: ${source.path}`)
    const parsed = parseHowToCook(raw, { sourcePath: source.path, revision: downloaded.revision, repositoryFiles, scope })
    if (parsed.exclusion) excluded.push(parsed.exclusion)
    warnings.push(...parsed.warnings)
    linkAudit.push(...(parsed.linkAudit || []))
    for (const item of parsed.items) {
      const name = normalizedName(item.name)
      if (names.has(name) || identities.has(item.sourceIdentity)) throw new Error(`Duplicate catalog recipe: ${item.name}`)
      // Validate every imported field with the same contract as admin-created
      // recipes. No truncation or silent fallback if the backend rejects data.
      const checked = validateRecipe(item)
      if (checked.sourceIdentity !== item.sourceIdentity || checked.sourceText !== item.sourceText) throw new Error('Backend recipe validation must retain sourceIdentity and sourceText before importing this catalog.')
      if (scope === 'all' && checked.cuisineGroup !== item.cuisineGroup) throw new Error('Backend recipe validation must retain cuisineGroup before importing the full catalog.')
      names.add(name); identities.add(item.sourceIdentity)
      items.push(checked)
    }
    files.push({ path: source.path, githubBlob: source.githubBlob, sha256: source.sha256, bytes: source.bytes, status: parsed.items.length ? 'included' : 'excluded', recipeNames: parsed.items.map(item => item.name) })
  }
  const recipes = { catalog: scope === 'all' ? 'HowToCook 全风味菜谱增补' : 'HowToCook 中华家常菜增补', revision: downloaded.revision, license: downloaded.license, items }
  const serialized = JSON.stringify(recipes, null, 2) + '\n'
  const categoryCounts = {}, dietCounts = {}, cuisineCounts = {}, cuisineReviewStatusCounts = {}, cuisineGroupCounts = {}
  for (const item of items) {
    categoryCounts[item.sourceCategory] = (categoryCounts[item.sourceCategory] || 0) + 1
    dietCounts[item.dietType] = (dietCounts[item.dietType] || 0) + 1
    cuisineCounts[item.cuisine] = (cuisineCounts[item.cuisine] || 0) + 1
    if (item.cuisineGroup) cuisineGroupCounts[item.cuisineGroup] = (cuisineGroupCounts[item.cuisineGroup] || 0) + 1
    const status = item.metadataFlags.cuisineReviewStatus
    cuisineReviewStatusCounts[status] = (cuisineReviewStatusCounts[status] || 0) + 1
  }
  const manifest = {
    catalog: recipes.catalog, repository: downloaded.repository, revision: downloaded.revision,
    license: downloaded.license, licenseUrl: downloaded.licenseUrl, licenseSha256: downloaded.licenseSha256,
    fetchedAt: downloaded.fetchedAt, builtAt: new Date().toISOString(), upstreamMarkdownCount: downloaded.upstreamMarkdownCount,
    includedSourceCount: files.filter(file => file.status === 'included').length, recipeCount: items.length,
    excludedSourceCount: excluded.length, categoryCounts, dietCounts, cuisineCounts, cuisineReviewStatusCounts, nutritionAvailableCount: items.filter(item => item.nutrition).length,
    ...(scope === 'all' ? { cuisineGroupCounts, browseOnlyCount: items.filter(item => item.metadataFlags.browseOnly).length, scope } : {}),
    recipesSha256: sha256(serialized), files, excluded, warnings, linkAudit,
    policy: {
      scope: scope === 'all' ? '全部风味、半成品加工及独立调味料；仍排除示例模板、明显用量异常、组合概念缺配方及无法完整解析原料或至少两步制作的条目。中华菜谱／其他菜谱为来源整理归组，非菜系起源核验。' : '中国家常／地方菜、水产、主食、汤粥、早餐和中式甜品饮料。保留家常融合菜；非中华全量食谱，也不冒充八大菜系覆盖。',
      unchangedRawSources: `raw/ 保存固定 commit 的全部 ${downloaded.files.length} 份 dishes Markdown 原文（含排除项供审计）；未下载或导入图片。`,
      variants: '宫保鸡丁、回锅肉、太阳蛋、牛奶燕麦的可替代流程分成独立版本；青椒酿、酒酿醪糟变法仅留在 notes，不串为必做步骤。',
      nutrition: '上游预估卡路里没有统一每人份和营养核验，因此所有新导入营养为 null，不套用本地同名估算。',
      cuisine: '菜系依据固定原文简介及明确菜名线索整理，cuisineEvidence 保存依据、cuisineReviewStatus 标记来源明确／通用家常／待确认；只有原文明说通用家常时保留家常菜，不明确或归属冲突标为待确认，不根据辣度、烹饪方式或食材强猜。',
      metadata: '制作时间、辣度、过敏原、荤素类型为源文字推断；人数缺失默认 2 人，时间缺失默认 20 分钟，并在 metadataFlags 和 notes 明示。菜系来源整理仍不等于人工核验。',
      preservation: '原料用量／步骤／备料工具／附加说明保留；不截断步骤。sourceText 只解析相对教程链接为固定版本绝对链接，raw 仍为原文。',
      publication: '导入跳过已有菜名和 sourceIdentity，不覆盖 ID、内容或上下架状态；新增按 enabled=1 导入，逐条来源可查。',
      ...(scope === 'all' ? { cuisineGroup: '优先使用标题／简介明确外国风味及原范围审查证据，中华通用菜延续既有整理范围；未确定的新增通用条目归其他。metadataFlags 保留归组依据和未复核状态。', browseOnly: '调味料目录、番茄红酱、披萨饼皮、牛油火锅底料仅可浏览，不进入正餐推荐。', portion: '未知可食克重 portion=null；servings 仅作为现有界面人数占位并有 servingsEstimated 标记，不视为营养对应份量。' } : {})
    }
  }
  fs.writeFileSync(path.join(directory, 'recipes.json'), serialized)
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  return { items, manifest }
}

function validateGitSource(item) {
  if (!item.sourceIdentity || !/^[a-f\d]{40}$/.test(item.sourceRevision || '')) throw new Error(`Missing pinned source identity: ${item.name}`)
}

export function planImport(db, items, { validateSource = validateGitSource, normalizeName = normalizedName } = {}) {
  const existing = db.prepare('SELECT id,name,content,enabled,updated_at FROM recipes ORDER BY id').all()
  const names = new Map(existing.map(row => [normalizeName(row.name), row]))
  const identities = new Map()
  for (const row of existing) {
    let item
    try { item = JSON.parse(row.content) } catch { throw new Error(`Existing recipe ${row.id} has invalid JSON; refusing import.`) }
    if (item.sourceIdentity) identities.set(item.sourceIdentity, row)
  }
  const additions = [], skipped = [], seenNames = new Set(), seenIdentities = new Set()
  for (const item of items) {
    const checked = validateRecipe(item)
    validateSource(checked)
    const name = normalizeName(checked.name)
    if (seenNames.has(name) || seenIdentities.has(checked.sourceIdentity)) throw new Error(`Duplicate input: ${item.name}`)
    seenNames.add(name); seenIdentities.add(checked.sourceIdentity)
    const sameIdentity = identities.get(checked.sourceIdentity)
    const sameName = names.get(name)
    if (sameIdentity || sameName) {
      const match = sameIdentity || sameName
      skipped.push({ name: checked.name, existingId: match.id, enabled: Boolean(match.enabled), reason: sameIdentity ? 'same-source-identity' : 'existing-name' })
    } else additions.push(reconcileAllergenReview({}, {}, checked))
  }
  return { existingCount: existing.length, existingEnabledCount: existing.filter(row => row.enabled).length, additions, skipped }
}

function containedIn(root, filename) {
  const relative = path.relative(root, filename)
  return relative !== '' && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)
}

export function checkedDatabasePath(filename) {
  const absolute = path.resolve(filename)
  if (!containedIn(projectRoot, absolute)) throw new Error('Database must be an explicitly named file inside this project; external paths are refused.')
  // Resolve symlinks/junctions as well as lexical components. The database must
  // already exist, so an accidental --apply never creates a new production DB.
  if (!fs.existsSync(absolute)) throw new Error('Database file does not exist. Initialize an isolated test database before importing.')
  const real = fs.realpathSync(absolute)
  if (!containedIn(fs.realpathSync(projectRoot), real)) throw new Error('Database resolves outside the project; refusing write.')
  return real
}

export function importCatalog(filename, items, { apply = false, validateSource = validateGitSource, normalizeName = normalizedName, backupLabel = 'howtocook' } = {}) {
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(backupLabel)) throw new Error('Invalid catalog backup label.')
  const databasePath = checkedDatabasePath(filename)
  const db = new DatabaseSync(databasePath, { readOnly: !apply })
  let backupPath = null
  try {
    db.exec('PRAGMA busy_timeout=10000')
    const before = planImport(db, items, { validateSource, normalizeName })
    if (!apply) return { mode: 'dry-run', databasePath, existingCount: before.existingCount, existingEnabledCount: before.existingEnabledCount, wouldAdd: before.additions.length, skipped: before.skipped, backupPath: null }
    if (!before.additions.length) return { mode: 'apply', databasePath, existingCount: before.existingCount, existingEnabledCount: before.existingEnabledCount, added: 0, skipped: before.skipped, backupPath: null }
    const backupDirectory = path.join(projectRoot, 'server/data/backups')
    fs.mkdirSync(backupDirectory, { recursive: true })
    if (!containedIn(fs.realpathSync(projectRoot), fs.realpathSync(backupDirectory))) throw new Error('Backup directory resolves outside this project.')
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    backupPath = path.join(backupDirectory, `before-${backupLabel}-${stamp}-${crypto.randomBytes(5).toString('hex')}.db`)
    // SQLite's online VACUUM snapshot includes WAL content, unlike copying only
    // recipes.db while the running server has uncheckpointed writes.
    db.prepare('VACUUM INTO ?').run(backupPath)
    const backup = new DatabaseSync(backupPath, { readOnly: true })
    try {
      if (backup.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('SQLite backup integrity check failed.')
    } finally { backup.close() }
    db.exec('BEGIN IMMEDIATE')
    let result
    try {
      // Re-evaluate under the write lock, preserving changes made between the
      // initial report and the final transaction.
      const plan = planImport(db, items, { validateSource, normalizeName })
      const statement = db.prepare('INSERT INTO recipes(name,content,enabled,updated_at) VALUES(?,?,1,?)')
      const timestamp = new Date().toISOString()
      const inserted = []
      for (const item of plan.additions) {
        const id = Number(statement.run(item.name, JSON.stringify(item), timestamp).lastInsertRowid)
        inserted.push({ id, name: item.name, sourceIdentity: item.sourceIdentity })
      }
      db.exec('COMMIT')
      result = { mode: 'apply', databasePath, existingCount: plan.existingCount, existingEnabledCount: plan.existingEnabledCount, added: inserted.length, skipped: plan.skipped, backupPath, inserted }
    } catch (error) { db.exec('ROLLBACK'); throw error }
    fs.writeFileSync(backupPath.replace(/\.db$/, '-import.json'), JSON.stringify({ ...result, completedAt: new Date().toISOString() }, null, 2) + '\n')
    return result
  } finally { db.close() }
}

export function main(args = process.argv.slice(2)) {
  const allowed = args.every(arg => ['--apply', '--dry-run', '--build-only'].includes(arg) || ['--database=', '--directory=', '--scope='].some(prefix => arg.startsWith(prefix)))
  if (!allowed || (args.includes('--apply') && args.includes('--dry-run'))) throw new Error('Usage: node scripts/import-howtocook.mjs [--dry-run|--apply|--build-only] [--database=project/path/recipes.db] [--directory=project/path/catalog] [--scope=chinese|all]')
  const directory = args.find(arg => arg.startsWith('--directory='))?.slice('--directory='.length)
  const scope = args.find(arg => arg.startsWith('--scope='))?.slice('--scope='.length) || 'chinese'
  const built = buildCatalog(directory ? path.resolve(directory) : catalogRoot, { scope })
  if (args.includes('--build-only')) {
    console.log(JSON.stringify({ mode: 'build-only', revision: built.manifest.revision, recipes: built.items.length, excluded: built.manifest.excludedSourceCount, warnings: built.manifest.warnings }, null, 2))
    return
  }
  const argument = args.find(arg => arg.startsWith('--database='))?.slice('--database='.length)
  const database = argument ? path.resolve(argument) : path.join(projectRoot, 'server/data/recipes.db')
  const result = importCatalog(database, built.items, { apply: args.includes('--apply') })
  console.log(JSON.stringify({ ...result, inserted: result.inserted?.map(item => ({ id: item.id, name: item.name })), catalogRevision: built.manifest.revision, catalogRecipeCount: built.items.length }, null, 2))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (error) { console.error(error.stack || error.message); process.exitCode = 1 }
}
