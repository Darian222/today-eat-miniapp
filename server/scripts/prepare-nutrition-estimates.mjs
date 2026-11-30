import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { estimateRecipeNutrition, nutritionReferenceIssues } from '../src/nutrition-estimation.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const options = {}
for (let index = 2; index < process.argv.length; index += 2) {
  const name = process.argv[index]
  if (!['--database', '--output-dir', '--measurements'].includes(name) || !process.argv[index + 1]) {
    throw new Error('用法：node scripts/prepare-nutrition-estimates.mjs [--database 路径] [--output-dir 目录] [--measurements 实测JSON路径]')
  }
  options[name] = process.argv[index + 1]
}
const directory = options['--output-dir'] ? path.resolve(options['--output-dir']) : path.join(root, 'catalog/nutrition-reference')
const referenceDirectory = path.join(root, 'catalog/nutrition-reference')
const references = JSON.parse(fs.readFileSync(path.join(referenceDirectory, 'references.json'), 'utf8'))
const referenceIssues = references.items.flatMap(nutritionReferenceIssues)
if (referenceIssues.length) throw new Error(`营养参考未通过检查：${JSON.stringify(referenceIssues)}`)
const plans = options['--measurements']
  ? JSON.parse(fs.readFileSync(path.resolve(options['--measurements']), 'utf8'))
  : JSON.parse(fs.readFileSync(path.join(referenceDirectory, 'review-candidates.json'), 'utf8'))
if (!Array.isArray(plans.items)) throw new Error('实测JSON须为 {items:[{recipeId,measurements,excluded,cookedGrams,servings,assumptions}]}')

const db = new DatabaseSync(options['--database'] ? path.resolve(options['--database']) : path.join(root, 'data/recipes.db'), { readOnly: true })
const computedAt = new Date().toISOString()
const items = []
const issues = []
let recipeCount = 0
try {
  recipeCount = db.prepare('SELECT COUNT(*) AS count FROM recipes WHERE deleted_at IS NULL').get().count
  for (const plan of plans.items) {
    const row = db.prepare('SELECT id,name,content FROM recipes WHERE id=? AND deleted_at IS NULL').get(plan.recipeId)
    if (!row) { issues.push({ recipeId: plan.recipeId, issues: [{ code: 'RECIPE_NOT_FOUND', message: '原菜谱不存在或已删除' }] }); continue }
    const recipe = { ...JSON.parse(row.content), id: row.id }
    const result = estimateRecipeNutrition({ ...plan, recipe, references, computedAt })
    if (result.draft) items.push({ recipeId: row.id, name: row.name, draft: result.draft })
    else issues.push({ recipeId: row.id, name: row.name, issues: [...(plan.reviewIssues || []), ...result.issues] })
  }
} finally { db.close() }

fs.mkdirSync(directory, { recursive: true })
const source = '按具体配方的实际可食克重估算；USDA FoodData Central公开数据；未经人工复核不得作为正式营养采用'
fs.writeFileSync(path.join(directory, 'drafts.json'), `${JSON.stringify({ version: 1, source, computedAt, items, issues }, null, 2)}\n`)
fs.writeFileSync(path.join(directory, 'report.json'), `${JSON.stringify({
  version: 1, source, computedAt, databaseMode: 'read-only', recipeCount,
  auditedRecipeCount: plans.items.length, completeDraftCount: items.length, blockedRecipeCount: issues.length,
  referenceCount: references.items.length, referencesSource: references.source,
  limitations: [
    '仅审核显式列入本次输入的候选，未声称其余菜谱已完成营养匹配。',
    '不读取既有菜名营养，不调用模型，不将适量或未知单位补0，不根据菜名推断克重。',
    '量勺/个/毫升须由管理员称为实际可食克重，成品熟重另行填写；缺项只报告issues。',
    '草稿只写本目录JSON，没有写入真实数据库。'
  ], issues
}, null, 2)}\n`)
console.log(JSON.stringify({ audited: plans.items.length, completeDrafts: items.length, blocked: issues.length, referenceCount: references.items.length, outputDirectory: directory }))
