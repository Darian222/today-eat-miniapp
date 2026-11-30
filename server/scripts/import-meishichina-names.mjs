import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/database.js'
import { checkedDatabasePath } from './import-howtocook.mjs'
import { planRecipeNameImport, importRecipeNames, listRecipeNames } from '../src/recipe-name-candidates.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const catalogRoot = path.join(root, 'server/catalog/meishichina-names')
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex')

export function loadNameCatalog(directory = catalogRoot) {
  const raw = fs.readFileSync(path.join(directory, 'names.json'))
  const data = JSON.parse(raw)
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'))
  if (data.source !== '美食天下' || data.authorizationScope !== 'recipe-name-only') throw new Error('Name-only authorization scope is required.')
  if (sha256(raw) !== manifest.namesSha256) throw new Error('Name catalog hash mismatch.')
  if (!Array.isArray(data.items) || !data.items.length || data.items.length > 500) throw new Error('Expected 1–500 authorized recipe names.')
  for (const item of data.items) {
    if (!item || Object.keys(item).some(key => !['name', 'sourceUrl'].includes(key))) throw new Error('Only name and sourceUrl may be included; recipe text and images are outside this import scope.')
  }
  return { items: data.items, manifest }
}

function containedIn(rootPath, filename) {
  const relative = path.relative(rootPath, filename)
  return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

export function importNameCatalog(filename, items, { apply = false } = {}) {
  const databasePath = checkedDatabasePath(filename)
  let db = new DatabaseSync(databasePath, { readOnly: !apply })
  let backupPath = null
  try {
    db.exec('PRAGMA busy_timeout=10000')
    const beforeRecipes = db.prepare('SELECT * FROM recipes ORDER BY id').all()
    const plan = planRecipeNameImport(db, items)
    if (!apply) return { mode: 'dry-run', databasePath, wouldAdd: plan.additions.length, skipped: plan.skipped, backupPath: null }
    if (!plan.additions.length) return { mode: 'apply', databasePath, imported: 0, skipped: plan.skipped, backupPath: null }
    const backupDirectory = path.join(root, 'server/data/backups')
    fs.mkdirSync(backupDirectory, { recursive: true })
    if (!containedIn(fs.realpathSync(root), fs.realpathSync(backupDirectory))) throw new Error('Backup directory resolves outside this project.')
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    backupPath = path.join(backupDirectory, `before-meishichina-names-${stamp}-${crypto.randomBytes(5).toString('hex')}.db`)
    db.prepare('VACUUM INTO ?').run(backupPath)
    const backup = new DatabaseSync(backupPath, { readOnly: true })
    try {
      if (backup.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('SQLite backup integrity check failed.')
    } finally { backup.close() }
    const initial = db
    db = null
    initial.close()
    db = openDatabase(databasePath)
    const result = importRecipeNames(db, items)
    const afterRecipes = db.prepare('SELECT * FROM recipes ORDER BY id').all()
    if (JSON.stringify(afterRecipes) !== JSON.stringify(beforeRecipes)) throw new Error('Unexpected change to existing recipes; inspect the saved backup.')
    const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check
    if (integrity !== 'ok') throw new Error('Post-import SQLite integrity check failed.')
    const pending = listRecipeNames(db)
    const report = {
      mode: 'apply', databasePath, ...result, backupPath,
      pendingNameCount: Array.isArray(pending) ? pending.length : pending.count,
      existingRecipeCount: afterRecipes.filter(row => !row.deleted_at).length,
      existingEnabledCount: afterRecipes.filter(row => !row.deleted_at && row.enabled).length,
      existingRecipeRowsUnchanged: beforeRecipes.length, repeatWouldAdd: planRecipeNameImport(db, items).additions.length,
      authorizationScope: 'recipe-name-only', integrity, completedAt: new Date().toISOString()
    }
    fs.writeFileSync(backupPath.replace(/\.db$/, '-import.json'), JSON.stringify(report, null, 2) + '\n')
    return report
  } finally { db?.close() }
}

export function main(args = process.argv.slice(2)) {
  if (args.some(arg => !['--dry-run', '--apply'].includes(arg) && !arg.startsWith('--database=')) || (args.includes('--apply') && args.includes('--dry-run'))) throw new Error('Usage: node server/scripts/import-meishichina-names.mjs [--dry-run|--apply] [--database=project/path/recipes.db]')
  const { items } = loadNameCatalog()
  const filename = args.find(arg => arg.startsWith('--database='))?.slice('--database='.length) || path.join(root, 'server/data/recipes.db')
  const report = importNameCatalog(filename, items, { apply: args.includes('--apply') })
  if (args.includes('--apply') && report.imported > 0) fs.writeFileSync(path.join(root, 'server/data/meishichina-names-import-latest.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify({ ...report, skipped: Array.isArray(report.skipped) ? report.skipped.length : report.skipped }, null, 2))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (error) { console.error(error.stack || error.message); process.exitCode = 1 }
}
