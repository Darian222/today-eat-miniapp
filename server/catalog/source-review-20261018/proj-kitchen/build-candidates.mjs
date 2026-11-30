import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { recipe as validateRecipe } from '../../../src/validation.js'

const directory = path.dirname(fileURLToPath(import.meta.url))
export const revision = 'faa89fa8008a87b45c264078a3c960deb5470f05'
export const repository = 'https://github.com/chenranj/proj.kitchen'
export const snapshot = path.join(directory, 'snapshot', `proj.kitchen-${revision}`)
const compatibilityNote = '原文未注明人数与总制作时间；servings=2、cookingTime=20 仅为现有数据结构兼容占位，实际人数/用时待核对，不代表食用份量、营养份量或真实制作时间。'
const entries = {
  'fanqiechaodan.json': { dietType: '蛋奶素', spicyLevel: 0, allergens: ['鸡蛋'], supplements: [] },
  'gongbaojiding.json': { dietType: '荤食', spicyLevel: 2, allergens: ['花生', '大豆', '小麦'], supplements: ['食用油（原文步骤提及，用量未注明）'] },
  'hongshaorou.json': { dietType: '荤食', spicyLevel: 0, allergens: ['大豆', '小麦'], supplements: ['食用油（原文步骤：少许）', '热水（原文步骤：没过肉）'] },
  'mapodoufu.json': { dietType: '荤食', spicyLevel: 2, allergens: ['大豆', '小麦'], supplements: ['盐（原文步骤提及，用量未注明）', '食用油（原文步骤提及，用量未注明）', '水（原文步骤：半碗）'] },
  'tangcupaigu.json': { dietType: '荤食', spicyLevel: 0, allergens: ['大豆', '小麦', '芝麻'], supplements: ['食用油（原文步骤：少许）', '热水（原文步骤：没过排骨）'] },
}

export function verifySourceHash(buffer, expected, label = 'source') {
  if (!Buffer.isBuffer(buffer) || !/^[a-f0-9]{64}$/.test(expected || '')) throw new Error(`Missing or invalid source SHA256: ${label}`)
  if (crypto.createHash('sha256').update(buffer).digest('hex') !== expected) throw new Error(`Source SHA256 mismatch: ${label}`)
  return buffer
}

function verifiedManifest(file) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'))
  if (manifest.repository !== repository || manifest.revision !== revision || !Array.isArray(manifest.files)) throw new Error(`Pinned source manifest mismatch: ${file}`)
  const map = new Map()
  for (const item of manifest.files) {
    if (typeof item.path !== 'string' || map.has(item.path) || !/^[a-f0-9]{64}$/.test(item.sha256 || '')) throw new Error(`Invalid pinned source manifest entry: ${file}`)
    map.set(item.path, item.sha256)
  }
  return map
}

export function buildCandidates() {
  // tree.json is our reviewed SHA256 material index, not a Git API tree.
  // Check bytes before interpreting source JSON or relying on a permission grant.
  const recipeHashes = verifiedManifest('tree.json')
  const licenseHashes = verifiedManifest('pinned-source-hashes.json')
  const readVerified = (file, hashes) => verifySourceHash(fs.readFileSync(path.join(snapshot, file)), hashes.get(file), file).toString('utf8')
  const guidelines = readVerified('src/pages/Guidelines.tsx', licenseHashes)
  const license = readVerified('LICENSE', licenseHashes)
  if (!guidelines.includes('出售本仓库中的菜谱') || !license.startsWith('MIT License')) throw new Error('Recipe-specific MIT grant and license required')
  const items = []
  const files = []
  for (const [file, review] of Object.entries(entries)) {
    const raw = readVerified(`recipes/${file}`, recipeHashes)
    const original = JSON.parse(raw)
    if (original.steps.length < 2 || !original.ingredients.length) throw new Error(`Incomplete source recipe: ${file}`)
    const notes = [
      ...(original.tips ? [original.tips] : []),
      compatibilityNote,
      '过敏原、荤素和辣度按文字整理，复合调味料配方可能不同，需核对实际包装；未补算营养资料。',
      ...(review.supplements.length ? ['以下漏列食材仅依据原文步骤补录，未编造用量：' + review.supplements.join('、')] : []),
      ...(review.dietType === '荤食' ? ['项目补充提示：肉类应充分熟透后食用；原文未提供中心温度核验。'] : []),
      'Copyright (c) 2026 Open Kitchen Contributors；MIT 许可，版权和许可全文保留于来源目录 LICENSE.txt。',
      '菜谱文字许可（MIT）：\n' + license.trim(),
    ]
    const item = validateRecipe({
      name: original.name,
      cuisine: original.category,
      cuisineGroup: '中华菜谱',
      cuisineEvidence: `固定版本原始 JSON category=${original.category}；保留来源分类，不新增地域推断。`,
      description: `厨房计划提供的${original.name}文字配方。${original.tips || '按原始 JSON 保留食材与步骤。'}`,
      emoji: file === 'fanqiechaodan.json' ? '🍅' : file === 'mapodoufu.json' ? '🥘' : '🍖',
      spicyLevel: review.spicyLevel,
      dietType: review.dietType,
      cookingTime: 20,
      servings: 2,
      difficulty: original.difficulty,
      ingredients: [...original.ingredients.map(value => `${value.name} ${value.amount}`), ...review.supplements],
      ingredientNames: [...original.ingredients.map(value => value.name), ...review.supplements.map(value => value.replace(/（.*$/, ''))],
      steps: original.steps,
      preparations: original.tools.map(tool => `工具：${tool}`),
      notes,
      tags: ['ProjKitchen', '中华菜谱', original.category],
      allergens: review.allergens,
      tastes: [],
      mealRole: '菜肴',
      source: '厨房计划 / Open Kitchen Contributors（MIT；已保留版权及许可声明）',
      sourceCategory: original.category,
      sourceIdentity: `ProjKitchen:${original.id}`,
      sourceRevision: revision,
      sourcePath: `recipes/${file}`,
      sourceUrl: `${repository}/blob/${revision}/recipes/${file}`,
      sourceHistoryUrl: `${repository}/commits/${revision}/recipes/${file}`,
      sourceLicense: 'MIT',
      sourceLicenseUrl: `${repository}/blob/${revision}/LICENSE`,
      sourceText: raw,
      sourceChanges: '原始 JSON 原封保存在 sourceText 和固定版本快照；展示时将食材对象合为文字、工具移到备料，菜名和步骤不改。' + (review.supplements.length ? '按原步骤补列食材：' + review.supplements.join('、') + '。' : '') + compatibilityNote + '荤素/辣度/过敏原按原文整理；复合调料大豆/小麦按保守过敏提示；熟透提示为项目补充。未补造营养资料。',
      portion: null,
      nutrition: null,
      metadataFlags: {
        servingsUnknown: true, cookingTimeUnknown: true, servingsEstimated: true, cookingTimeEstimated: true,
        nutritionUnavailable: true, sourceContentUnverified: true,
        allergensInferred: true, dietTypeInferred: true, spicyLevelInferred: true,
        recipeLicenseExplicit: true, sourceIngredientsSupplemented: review.supplements.length > 0,
        cuisineReviewStatus: 'source-explicit',
      },
    })
    if (item.sourceText !== raw || item.name !== original.name || JSON.stringify(item.steps) !== JSON.stringify(original.steps)) throw new Error('Source record changed')
    items.push(item)
    files.push({ path: item.sourcePath, sha256: crypto.createHash('sha256').update(raw).digest('hex'), recipeName: item.name, sourceIdentity: item.sourceIdentity, supplements: review.supplements })
  }
  return {
    catalog: '厨房计划独立文字菜谱增补', repository, revision, license: 'MIT',
    recipeLicenseEvidenceUrl: `${repository}/blob/${revision}/src/pages/Guidelines.tsx#L40-L42`,
    items, files,
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const catalog = buildCandidates()
  fs.writeFileSync(path.join(directory, 'recipes.json'), JSON.stringify(catalog, null, 2) + '\n')
  console.log(JSON.stringify({ candidates: catalog.items.length, names: catalog.items.map(item => item.name), nutritionAvailable: catalog.items.filter(item => item.nutrition).length }))
}
