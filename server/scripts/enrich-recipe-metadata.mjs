import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { checkedDatabasePath } from './import-howtocook.mjs'
import { recipe as validateRecipe } from '../src/validation.js'
import { normalizeNutritionDraft, recipeNutritionFingerprint } from '../src/nutrition-drafts.js'
import { reconcileAllergenReview } from '../src/allergen-review.js'

const require = createRequire(import.meta.url)
const { normalizeIngredientName } = require('../../utils/ingredient-matching.js')
const root = fileURLToPath(new URL('../../', import.meta.url))
const FLAVORS = ['酸甜', '酸辣', '麻辣', '香辣', '咸鲜', '蒜香', '椒盐', '清淡', '甜辣', '鲜甜']

export function planMetadataEnrichment(db, drafts = []) {
  const byId = new Map(drafts.map(item => [item.recipeId, item]))
  const changes = [], missing = [], totals = { ingredientNames: 0, tastes: 0, nutritionDrafts: 0 }
  for (const row of db.prepare('SELECT * FROM recipes WHERE deleted_at IS NULL ORDER BY id').all()) {
    const existing = JSON.parse(row.content), updated = structuredClone(existing)
    if (!updated.ingredientNames?.length) {
      const names = [...new Set(updated.ingredients.map(normalizeIngredientName).filter(Boolean))]
      if (names.length) { updated.ingredientNames = names; totals.ingredientNames++ }
    }
    if (!updated.tastes?.length) {
      const tastes = FLAVORS.filter(flavor => updated.name.includes(flavor) || updated.tags?.includes(flavor))
      if (tastes.length) {
        updated.tastes = tastes
        updated.metadataFlags = { ...updated.metadataFlags, tasteReviewStatus: 'source-explicit', tasteEvidence: '原菜名或原标签明确标注：' + tastes.join('、') }
        totals.tastes++
      }
    }
    const item = byId.get(row.id)
    if (item && !existing.nutrition && !existing.metadataFlags?.nutritionEstimateDraft) {
      if (item.name !== row.name || item.draft.recipeFingerprint !== recipeNutritionFingerprint(existing)) throw new Error(`Recipe changed since estimate: ${row.id}`)
      updated.metadataFlags = { ...updated.metadataFlags, nutritionEstimateDraft: normalizeNutritionDraft(item.draft), nutritionReviewStatus: 'pending' }
      totals.nutritionDrafts++
    }
    if (!updated.nutrition && !updated.metadataFlags?.nutritionEstimateDraft) missing.push({ id: row.id, name: row.name })
    if (JSON.stringify(updated) !== row.content) {
      reconcileAllergenReview(existing, {}, updated)
      validateRecipe(updated)
      changes.push({ id: row.id, name: row.name, before: row.content, content: JSON.stringify(updated) })
    }
  }
  return { changes, missingNutrition: missing, totals }
}

export function enrichMetadata(filename, drafts = [], { apply = false } = {}) {
  const databasePath = checkedDatabasePath(filename)
  const db = new DatabaseSync(databasePath, { readOnly: !apply })
  try {
    db.exec('PRAGMA busy_timeout=10000')
    let plan = planMetadataEnrichment(db, drafts)
    const report = { mode: apply ? 'apply' : 'dry-run', changed: plan.changes.length, ...plan.totals, missingNutritionCount: plan.missingNutrition.length, backupPath: null }
    if (!apply || !plan.changes.length) return report
    const backups = path.join(root, 'server/data/backups')
    fs.mkdirSync(backups, { recursive: true })
    const relative = path.relative(fs.realpathSync(root), fs.realpathSync(backups))
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Backup path leaves this project.')
    report.backupPath = path.join(backups, `before-recipe-metadata-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(4).toString('hex')}.db`)
    db.prepare('VACUUM INTO ?').run(report.backupPath)
    const backup = new DatabaseSync(report.backupPath, { readOnly: true })
    try { if (backup.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Backup integrity failed.') } finally { backup.close() }
    db.exec('BEGIN IMMEDIATE')
    try {
      plan = planMetadataEnrichment(db, drafts)
      const update = db.prepare('UPDATE recipes SET content=?,updated_at=? WHERE id=? AND content=?')
      for (const item of plan.changes) {
        if (Number(update.run(item.content, new Date().toISOString(), item.id, item.before).changes) !== 1) throw new Error('Recipe changed during enrichment.')
      }
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    report.changed = plan.changes.length
    Object.assign(report, plan.totals, { integrity: db.prepare('PRAGMA integrity_check').get().integrity_check, repeatWouldChange: planMetadataEnrichment(db, drafts).changes.length })
    fs.writeFileSync(report.backupPath.replace(/\.db$/, '.json'), JSON.stringify(report, null, 2) + '\n')
    return report
  } finally { db.close() }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2)
    if (args.some(arg => arg !== '--apply' && arg !== '--dry-run' && !arg.startsWith('--drafts=')) || (args.includes('--apply') && args.includes('--dry-run'))) throw new Error('Use [--dry-run|--apply] [--drafts=path].')
    const filename = args.find(arg => arg.startsWith('--drafts='))?.slice(9)
    const drafts = filename ? JSON.parse(fs.readFileSync(path.resolve(filename), 'utf8')).items : []
    if (!Array.isArray(drafts)) throw new Error('Drafts must contain an items array.')
    const result = enrichMetadata(path.join(root, 'server/data/recipes.db'), drafts, { apply: args.includes('--apply') })
    if (args.includes('--apply') && result.changed) fs.writeFileSync(path.join(root, 'server/data/metadata-enrichment-latest.json'), JSON.stringify(result, null, 2) + '\n')
    console.log(JSON.stringify(result, null, 2))
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
