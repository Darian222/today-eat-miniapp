import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { checkedDatabasePath } from './import-howtocook.mjs'
import { inferRecipeCuisine } from '../src/recipe-cuisine.js'
import { recipe as validateRecipe } from '../src/validation.js'
import { reconcileAllergenReview } from '../src/allergen-review.js'

export const SOURCE_REVISION = '743d7f46b7644c43673e0b2e255c745f6fa8ca5e'
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const oldCuisineNote = '菜系统一暂列家常菜，原文地方风格可见简介。'
const ownNotePrefix = '菜系来源依据：'

function repairedNotes(notes, result) {
  const explanation = `${ownNotePrefix}${result.evidence}`
  let replaced = false
  const updated = (Array.isArray(notes) ? notes : []).map(note => {
    if (note.includes(oldCuisineNote)) { replaced = true; return note.replace(oldCuisineNote, explanation + '。') }
    if (note.startsWith(ownNotePrefix)) { replaced = true; return explanation }
    return note
  })
  if (!replaced) updated.push(explanation)
  return updated
}

export function planCuisineRepair(db) {
  const rows = db.prepare('SELECT id,name,content,enabled,updated_at,deleted_at FROM recipes ORDER BY id').all()
  const changes = [], skipped = [], cuisineCounts = {}, statusCounts = {}
  for (const row of rows) {
    let original
    try { original = JSON.parse(row.content) } catch { throw new Error(`Recipe ${row.id} has invalid JSON; refusing any repair.`) }
    const flags = original.metadataFlags || {}
    const skip = reason => skipped.push({ id: row.id, name: row.name, reason })
    if (typeof original.sourceIdentity !== 'string' || !original.sourceIdentity.startsWith('HowToCook:')) { skip('different-source'); continue }
    if (original.sourceRevision !== SOURCE_REVISION) { skip('different-source-revision'); continue }
    if (original.cuisine !== '家常菜') { skip('not-placeholder-cuisine'); continue }
    if (flags.cuisineInferred !== true) { skip('cuisine-is-not-original-placeholder'); continue }
    if (flags.cuisineReviewStatus !== undefined) { skip('already-reviewed'); continue }
    const result = inferRecipeCuisine(original)
    const updated = {
      ...original,
      cuisine: result.cuisine,
      cuisineEvidence: result.evidence,
      metadataFlags: { ...flags, cuisineReviewStatus: result.status },
      notes: repairedNotes(original.notes, result)
    }
    reconcileAllergenReview(original, {}, updated)
    const checked = validateRecipe(updated)
    if (checked.cuisineEvidence !== result.evidence || checked.metadataFlags.cuisineReviewStatus !== result.status) throw new Error('Backend validation must retain cuisine evidence and review status before applying repairs.')
    const content = JSON.stringify(updated)
    if (JSON.stringify(original) === content) { skip('already-reviewed'); continue }
    changes.push({ id: row.id, name: row.name, from: original.cuisine, to: result.cuisine, evidence: result.evidence, status: result.status, enabled: Boolean(row.enabled), deletedAt: row.deleted_at, content })
    cuisineCounts[result.cuisine] = (cuisineCounts[result.cuisine] || 0) + 1
    statusCounts[result.status] = (statusCounts[result.status] || 0) + 1
  }
  return { existingCount: rows.length, changes, skipped, cuisineCounts, statusCounts }
}

function report(plan) {
  return { existingCount: plan.existingCount, changes: plan.changes.map(({ content, ...change }) => change), skipped: plan.skipped, cuisineCounts: plan.cuisineCounts, statusCounts: plan.statusCounts }
}

function backupDatabase(db) {
  const directory = path.join(projectRoot, 'server/data/backups')
  fs.mkdirSync(directory, { recursive: true })
  const relative = path.relative(fs.realpathSync(projectRoot), fs.realpathSync(directory))
  if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) throw new Error('Backup directory resolves outside the project; refusing repair.')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const filename = path.join(directory, `before-cuisine-repair-${stamp}-${crypto.randomBytes(5).toString('hex')}.db`)
  db.prepare('VACUUM INTO ?').run(filename)
  const backup = new DatabaseSync(filename, { readOnly: true })
  try {
    if (backup.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('SQLite backup integrity check failed; repair cancelled.')
  } finally { backup.close() }
  return filename
}

export function repairRecipeCuisines(filename, { apply = false } = {}) {
  const databasePath = checkedDatabasePath(filename)
  const db = new DatabaseSync(databasePath, { readOnly: !apply })
  let backupPath = null
  try {
    db.exec('PRAGMA busy_timeout=10000')
    const initial = planCuisineRepair(db)
    if (!apply) return { mode: 'dry-run', databasePath, wouldRepair: initial.changes.length, backupPath: null, ...report(initial) }
    if (!initial.changes.length) return { mode: 'apply', databasePath, repaired: 0, backupPath: null, ...report(initial) }
    backupPath = backupDatabase(db)
    db.exec('BEGIN IMMEDIATE')
    let plan
    try {
      // Re-evaluate after acquiring the write lock. A concurrent administrator
      // may have edited a cuisine after the preview or while backup ran.
      plan = planCuisineRepair(db)
      const statement = db.prepare('UPDATE recipes SET content=?,updated_at=? WHERE id=?')
      const timestamp = new Date().toISOString()
      for (const change of plan.changes) statement.run(change.content, timestamp, change.id)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      error.backupPath = backupPath
      throw error
    }
    const result = { mode: 'apply', databasePath, repaired: plan.changes.length, backupPath, ...report(plan) }
    fs.writeFileSync(backupPath.replace(/\.db$/, '-repair.json'), JSON.stringify({ ...result, sourceRevision: SOURCE_REVISION, completedAt: new Date().toISOString() }, null, 2) + '\n')
    return result
  } finally { db.close() }
}

export function main(args = process.argv.slice(2)) {
  if (args.some(arg => !['--apply', '--dry-run'].includes(arg) && !arg.startsWith('--database=')) || (args.includes('--apply') && args.includes('--dry-run'))) throw new Error('Usage: node server/scripts/repair-recipe-cuisines.mjs [--dry-run|--apply] [--database=project/path/recipes.db]')
  const argument = args.find(arg => arg.startsWith('--database='))?.slice('--database='.length)
  const filename = argument ? path.resolve(argument) : path.join(projectRoot, 'server/data/recipes.db')
  console.log(JSON.stringify(repairRecipeCuisines(filename, { apply: args.includes('--apply') }), null, 2))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (error) {
    console.error(error.stack || error.message)
    if (error.backupPath) console.error(`Repair transaction rolled back; pre-repair backup: ${error.backupPath}`)
    process.exitCode = 1
  }
}
