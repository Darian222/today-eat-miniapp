import { now, saveRecipe, transaction } from './database.js'
import { HttpError, object, recipe } from './validation.js'
import { reconcileNutritionDraft } from './nutrition-drafts.js'

export const RECIPE_NAME_SOURCE = '美食天下'
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key)

export function normalizeRecipeName(value) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>]/u.test(value)) throw new HttpError(400, '菜名须为不含控制字符或 HTML 的纯文本')
  const name = value.trim().normalize('NFC')
  if (!name || name.length > 60) throw new HttpError(400, '菜名须为1～60个字符')
  return name
}

export function recipeNameSource(value) {
  if (typeof value !== 'string') throw new HttpError(400, '菜名来源链接格式不正确')
  const match = value.match(/^https:\/\/home\.meishichina\.com\/recipe-(\d+)\.html$/)
  if (!match) throw new HttpError(400, '菜名来源仅支持 https://home.meishichina.com/recipe-数字.html，不能附带参数')
  const sourceId = match[1].replace(/^0+(?=\d)/, '')
  return { sourceUrl: `https://home.meishichina.com/recipe-${sourceId}.html`, sourceIdentity: `Meishichina:name:${sourceId}` }
}

function existingRecipeNames(db) {
  // Includes unpublished dishes and trash. Normalizing in JS also catches old
  // records saved before candidate names acquired NFC normalization.
  return new Set(db.prepare('SELECT name FROM recipes').all().map(row => row.name.trim().normalize('NFC')))
}

export function listRecipeNames(db) {
  const names = existingRecipeNames(db)
  const items = db.prepare("SELECT id,name,source_url,source_name,created_at FROM recipe_name_candidates WHERE status='pending' ORDER BY id DESC").all()
    .filter(row => !names.has(row.name))
    .map(row => ({ id: row.id, name: row.name, sourceUrl: row.source_url, sourceName: row.source_name, createdAt: row.created_at }))
  return { items, count: items.length }
}

export function planRecipeNameImport(db, items) {
  if (!Array.isArray(items) || !items.length || items.length > 500) throw new HttpError(400, '每次导入1～500个待完善菜名')
  const values = items.map(item => {
    object(item)
    if (Object.keys(item).some(key => !['name', 'sourceUrl'].includes(key))) throw new HttpError(400, '待完善清单仅接收菜名和来源链接，不接收食材、步骤或图片')
    return { name: normalizeRecipeName(item.name), ...recipeNameSource(item.sourceUrl) }
  })
  const names = existingRecipeNames(db)
  const urls = new Set(), identities = new Set()
  const hasCandidates = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='recipe_name_candidates'").get()
  for (const row of hasCandidates ? db.prepare('SELECT name,source_url,source_identity FROM recipe_name_candidates').all() : []) {
    names.add(row.name.trim().normalize('NFC')); urls.add(row.source_url); identities.add(row.source_identity)
  }
  const additions = []
  let skipped = 0
  for (const value of values) {
    if (names.has(value.name) || urls.has(value.sourceUrl) || identities.has(value.sourceIdentity)) { skipped++; continue }
    additions.push(value)
    names.add(value.name); urls.add(value.sourceUrl); identities.add(value.sourceIdentity)
  }
  return { additions, skipped }
}

export function importRecipeNames(db, items) {
  return transaction(db, () => {
    const plan = planRecipeNameImport(db, items)
    const timestamp = now()
    const insert = db.prepare('INSERT INTO recipe_name_candidates(name,source_url,source_identity,source_name,created_at,updated_at) VALUES(?,?,?,?,?,?)')
    const ids = plan.additions.map(item => Number(insert.run(item.name, item.sourceUrl, item.sourceIdentity, RECIPE_NAME_SOURCE, timestamp, timestamp).lastInsertRowid))
    return { imported: ids.length, skipped: plan.skipped, ids }
  })
}

export function ignoreRecipeName(db, id) {
  return transaction(db, () => {
    const candidate = db.prepare('SELECT status FROM recipe_name_candidates WHERE id=?').get(id)
    if (!candidate) throw new HttpError(404, '待完善菜名不存在')
    if (candidate.status === 'completed') throw new HttpError(409, '该菜名已完善为菜谱，请在菜谱内容库中管理')
    db.prepare("UPDATE recipe_name_candidates SET status='ignored',updated_at=? WHERE id=? AND status='pending'").run(now(), id)
    return { ok: true }
  })
}

export function completeRecipeName(db, id, input) {
  object(input)
  if (own(input, 'sourceText')) throw new HttpError(400, '待完善菜名仅获准展示菜名，不能提交原站完整原文')
  return transaction(db, () => {
    const candidate = db.prepare('SELECT * FROM recipe_name_candidates WHERE id=?').get(id)
    if (!candidate) throw new HttpError(404, '待完善菜名不存在')
    if (candidate.status !== 'pending') throw new HttpError(409, '该菜名已忽略或已完善，请刷新列表')
    if (input.name !== undefined && normalizeRecipeName(input.name) !== candidate.name) throw new HttpError(400, '完善菜谱时不能修改候选菜名')
    if (existingRecipeNames(db).has(candidate.name)) throw new HttpError(409, '已有同名菜谱，包括下架或回收站中的记录')
    const submitted = { ...input }
    for (const key of ['sourceText', 'sourceLicenseUrl', 'sourceHistoryUrl', 'sourceRevision', 'sourcePath']) delete submitted[key]
    const value = recipe({
      ...submitted, name: candidate.name,
      source: '美食天下仅菜名已获授权展示；食材、做法由管理员独立录入',
      sourceUrl: candidate.source_url, sourceIdentity: candidate.source_identity,
      sourceLicense: '菜名已获授权展示；做法由管理员录入',
      sourceChanges: '仅菜名及原页面链接来自美食天下；食材、份量和制作步骤由管理员独立录入，未导入原站食材、步骤、图片或全文，未声称原站完整菜谱已获授权。营养资料需另行核验。',
      metadataFlags: { ...(input.metadataFlags || {}), nameOnlySource: true, sourceContentEnteredByAdmin: true, sourceContentUnverified: true }
    })
    try { reconcileNutritionDraft({}, input, value) } catch (error) { throw new HttpError(400, error.message) }
    const recipeId = saveRecipe(db, value, undefined, input)
    db.prepare("UPDATE recipe_name_candidates SET status='completed',recipe_id=?,updated_at=? WHERE id=?").run(recipeId, now(), id)
    return { id: recipeId }
  })
}
