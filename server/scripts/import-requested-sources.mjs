import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { checkedDatabasePath, importCatalog, planImport } from './import-howtocook.mjs'
import { buildCandidates } from '../catalog/source-review-20261018/proj-kitchen/build-candidates.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const directory = path.join(root, 'server/catalog/source-review-20261018')
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')
const checksum = value => crypto.createHash('sha256').update(value).digest('hex')
const tables = ['users', 'sessions', 'interactions', 'recommendation_logs', 'ai_messages', 'wechat_identities', 'recipe_name_candidates']
const rows = db => db.prepare('SELECT id,name,content,enabled,updated_at,deleted_at FROM recipes ORDER BY id').all()
const counts = db => Object.fromEntries(tables.filter(name => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)).map(name => [name, db.prepare(`SELECT COUNT(*) count FROM ${name}`).get().count]))

export function classificationChanges(db, items) {
  const sources = new Map(items.map(item => [item.sourceIdentity, item]))
  return rows(db).flatMap(row => {
    const current = JSON.parse(row.content), source = sources.get(current.sourceIdentity)
    // Existing explicit/manual grouping and administrator recipe changes win.
    if (current.cuisineGroup || current.metadataFlags?.contentModified || !source ||
        current.sourceRevision !== source.sourceRevision || source.cuisineGroup !== '其他菜谱') return []
    return [{ id: row.id, name: row.name, before: row.content, content: JSON.stringify({ ...current, cuisineGroup: '其他菜谱' }) }]
  })
}

export function runRequestedImport(filename, { apply = false } = {}) {
  const howDirectory = path.join(directory, 'howtocook')
  const manifest = JSON.parse(fs.readFileSync(path.join(howDirectory, 'manifest.json'), 'utf8'))
  const serialized = fs.readFileSync(path.join(howDirectory, 'recipes.json'))
  if (manifest.scope !== 'all' || manifest.license !== 'Unlicense' || checksum(serialized) !== manifest.recipesSha256 ||
      checksum(fs.readFileSync(path.join(howDirectory, 'LICENSE.txt'))) !== manifest.licenseSha256) throw new Error('HowToCook catalog or license hash changed; rebuild and review first.')
  for (const file of manifest.files) {
    if (!file.path.startsWith('dishes/') || file.path.split('/').includes('..') || checksum(fs.readFileSync(path.join(howDirectory, 'raw', ...file.path.split('/')))) !== file.sha256) throw new Error('Pinned source snapshot changed.')
  }
  const how = JSON.parse(serialized)
  const proj = buildCandidates()
  const normalization = JSON.parse(fs.readFileSync(path.join(root, 'server/catalog/wikibooks/name-normalization.json'), 'utf8'))
  const normalizeName = value => normalization.names[value] || normalization.aliases[value] || value.trim().normalize('NFC')
  const items = [], sourceDuplicates = [], names = new Map(), identities = new Set()
  for (const item of [...how.items, ...proj.items]) {
    const name = normalizeName(item.name)
    if (names.has(name) || identities.has(item.sourceIdentity)) {
      sourceDuplicates.push({ name: item.name, sourceIdentity: item.sourceIdentity, retained: names.get(name)?.sourceIdentity || item.sourceIdentity })
      continue
    }
    names.set(name, item); identities.add(item.sourceIdentity); items.push(item)
  }
  const validateSource = item => {
    const source = items.find(candidate => candidate.sourceIdentity === item.sourceIdentity)
    if (!source || !/^[a-f0-9]{40}$/.test(item.sourceRevision || '') || hash(item) !== hash(source) ||
        !['Unlicense', 'MIT'].includes(item.sourceLicense) || item.nutrition !== null || item.portion !== null) throw new Error('Source revision, license, content or unknown nutrition contract changed.')
  }
  const databasePath = checkedDatabasePath(filename)
  const db = new DatabaseSync(databasePath, { readOnly: true })
  let originalRows, originalCounts, changes, preview
  try {
    originalRows = rows(db); originalCounts = counts(db)
    changes = classificationChanges(db, how.items)
    preview = planImport(db, items, { validateSource, normalizeName })
  } finally { db.close() }
  const summary = { scope: 'all', originalCount: originalRows.length,
    wouldAdd: preview.additions.length, skipped: preview.skipped.length,
    duplicateSourceCandidates: sourceDuplicates,
    additionsByGroup: preview.additions.reduce((result, item) => ({ ...result, [item.cuisineGroup]: (result[item.cuisineGroup] || 0) + 1 }), {}),
    additionsBySource: { HowToCook: preview.additions.filter(item => item.sourceIdentity.startsWith('HowToCook:')).length, ProjKitchen: preview.additions.filter(item => item.sourceIdentity.startsWith('ProjKitchen:')).length },
    groupOnlyChanges: changes.map(item => ({ id: item.id, name: item.name })),
    browseOnlyAdditions: preview.additions.filter(item => item.metadataFlags?.browseOnly).length }
  if (!apply) return { mode: 'dry-run', ...summary }
  const imported = importCatalog(databasePath, items, { apply: true, validateSource, normalizeName, backupLabel: 'requested-sources-20261018' })
  if (changes.length && !imported.backupPath) throw new Error('Group changes require a verified backup; stop and review before applying.')
  const writable = new DatabaseSync(databasePath)
  try {
    writable.exec('PRAGMA busy_timeout=10000; BEGIN IMMEDIATE')
    try {
      const current = classificationChanges(writable, how.items)
      const update = writable.prepare('UPDATE recipes SET content=?,updated_at=? WHERE id=? AND content=?')
      const timestamp = new Date().toISOString()
      for (const item of current) {
        if (update.run(item.content, timestamp, item.id, item.before).changes !== 1) throw new Error('Recipe changed while grouping; refusing overwrite.')
      }
      changes = current
      writable.exec('COMMIT')
    } catch (error) { writable.exec('ROLLBACK'); throw error }
    const after = rows(writable), afterById = new Map(after.map(row => [row.id, row])), regrouped = new Set(changes.map(item => item.id))
    for (const old of originalRows) {
      const current = afterById.get(old.id)
      if (!current || old.name !== current.name || old.enabled !== current.enabled || old.deleted_at !== current.deleted_at) throw new Error('Original identity or availability changed.')
      if (regrouped.has(old.id)) {
        const { cuisineGroup, ...content } = JSON.parse(current.content)
        if (cuisineGroup !== '其他菜谱' || hash(content) !== hash(JSON.parse(old.content))) throw new Error('Grouping changed original recipe facts.')
      } else if (hash(current) !== hash(old)) throw new Error('Original recipe row changed.')
    }
    if (hash(counts(writable)) !== hash(originalCounts)) throw new Error('User table counts changed during import; inspect concurrent activity.')
    const integrity = writable.prepare('PRAGMA integrity_check').get().integrity_check
    if (integrity !== 'ok') throw new Error('Database integrity check failed.')
    const report = { mode: 'apply', ...summary, added: imported.added, backupPath: imported.backupPath,
      completedAt: new Date().toISOString(), total: after.length,
      enabled: after.filter(row => row.enabled && !row.deleted_at).length,
      groups: after.reduce((result, row) => { const group = JSON.parse(row.content).cuisineGroup || '中华菜谱'; result[group] = (result[group] || 0) + 1; return result }, {}),
      originalRecipesPreserved: true, userTableCountsUnchanged: true, integrity,
      repeatWouldAdd: planImport(writable, items, { validateSource, normalizeName }).additions.length,
      repeatGroupChanges: classificationChanges(writable, how.items).length }
    const reportFile = path.join(path.dirname(databasePath), 'requested-sources-import-latest.json')
    if (imported.added || changes.length || !fs.existsSync(reportFile)) fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n')
    return report
  } finally { writable.close() }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2)
    if (args.some(arg => !['--apply', '--dry-run'].includes(arg)) || (args.includes('--apply') && args.includes('--dry-run'))) throw new Error('Use --dry-run or --apply.')
    console.log(JSON.stringify(runRequestedImport(path.join(root, 'server/data/recipes.db'), { apply: args.includes('--apply') }), null, 2))
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
