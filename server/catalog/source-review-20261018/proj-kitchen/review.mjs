import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

// Local review code. It reads downloaded JSON/Markdown as data and never runs
// the external repository's build or import scripts.
const directory = path.dirname(fileURLToPath(import.meta.url))
const revision = 'faa89fa8008a87b45c264078a3c960deb5470f05'
const repository = 'https://github.com/chenranj/proj.kitchen'
const snapshot = path.join(directory, 'snapshot', `proj.kitchen-${revision}`)
const upstream = path.resolve(directory, '../../howtocook')
const hash = value => crypto.createHash('sha256').update(value).digest('hex')
const normalize = value => value.replace(/的做法$/, '').replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase()
const textKey = value => value.replace(/[`\s*\-]/g, '')
const sourceManifest = JSON.parse(fs.readFileSync(path.join(upstream, 'download-manifest.json'), 'utf8'))
const sourceFiles = sourceManifest.files.map(item => {
  const raw = fs.readFileSync(path.join(upstream, 'raw', item.path), 'utf8')
  const h1 = raw.split(/\r?\n/).find(line => /^#\s/.test(line)) || ''
  return { path: item.path, raw, key: textKey(raw), names: [normalize(path.basename(item.path, '.md')), normalize(h1.replace(/^#\s+/, ''))] }
})
const seedFiles = ['fanqiechaodan.json', 'gongbaojiding.json', 'hongshaorou.json', 'mapodoufu.json', 'tangcupaigu.json']
const items = fs.readdirSync(path.join(snapshot, 'recipes')).filter(name => name.endsWith('.json')).sort().map(file => {
  const raw = fs.readFileSync(path.join(snapshot, 'recipes', file), 'utf8')
  const recipe = JSON.parse(raw)
  const stem = normalize(path.basename(file, '.json'))
  const candidates = sourceFiles.filter(source => source.names.includes(stem) || source.names.includes(normalize(recipe.name)))
  const scored = candidates.map(source => ({ source, hits: recipe.steps.filter(step => source.key.includes(textKey(step))).length })).sort((a, b) => b.hits - a.hits)
  const match = !seedFiles.includes(file) && scored.length ? scored[0] : null
  return {
    id: recipe.id, name: recipe.name, file: `recipes/${file}`, sha256: hash(raw), sourceCategory: recipe.category,
    ingredientCount: recipe.ingredients.length, stepCount: recipe.steps.length,
    substantiveStepCount: recipe.steps.filter(step => !/^!\[/.test(step.trim())).length,
    markdownImageStepCount: recipe.steps.filter(step => /^!\[/.test(step.trim())).length,
    originReview: match ? 'howtocook-transformation' : seedFiles.includes(file) ? 'independent-json-candidate' : 'unmatched-review-required',
    upstreamPath: match?.source.path || null, identicalSourceStepCount: match?.hits || 0,
    originEvidence: match ? match.hits > 0 ? 'Matching source title/path and verbatim source steps; repository import-howtocook.ts provides transformation provenance.' : 'Matching source title/path and bulk importer provenance, but recipe wording has changed between snapshots.' : 'Separate Latin-ID JSON absent from bulk importer name convention; preserve as separately worded source recipe.',
  }
})
const live = JSON.parse(fs.readFileSync(path.join(directory, 'live-all-recipes.json'), 'utf8').replace(/^\ufeff/, ''))
const snapshotRecipes = fs.readdirSync(path.join(snapshot, 'recipes')).filter(name => name.endsWith('.json')).map(file => JSON.parse(fs.readFileSync(path.join(snapshot, 'recipes', file), 'utf8')))
const stable = list => JSON.stringify(list.slice().sort((a, b) => a.id.localeCompare(b.id)))
const categoryCounts = {}
for (const item of items) categoryCounts[item.sourceCategory] = (categoryCounts[item.sourceCategory] || 0) + 1
const license = fs.readFileSync(path.join(snapshot, 'LICENSE'), 'utf8')
const guidelines = fs.readFileSync(path.join(snapshot, 'src/pages/Guidelines.tsx'), 'utf8')
if (!guidelines.includes('出售本仓库中的菜谱') || !license.startsWith('MIT License')) throw new Error('Expected recipe-specific license evidence missing')
const candidates = seedFiles.map(file => ({
  file: `recipes/${file}`,
  recipe: JSON.parse(fs.readFileSync(path.join(snapshot, 'recipes', file), 'utf8')),
  cuisineGroup: '中华菜谱',
  cuisineGroupEvidence: `原始 JSON category: ${JSON.parse(fs.readFileSync(path.join(snapshot, 'recipes', file), 'utf8')).category}`,
  sourceUrl: `${repository}/blob/${revision}/recipes/${file}`,
  license: 'MIT', licenseUrl: `${repository}/blob/${revision}/LICENSE`,
  recipeLicenseEvidenceUrl: `${repository}/blob/${revision}/src/pages/Guidelines.tsx#L40-L42`,
  supplementIngredientsFromSteps: {
    'fanqiechaodan.json': [],
    'gongbaojiding.json': ['食用油（原文步骤提及，用量未注明）'],
    'hongshaorou.json': ['食用油（原文步骤：少许）', '热水（原文步骤：没过肉）'],
    'mapodoufu.json': ['盐（原文步骤提及，用量未注明）', '食用油（原文步骤提及，用量未注明）', '水（原文步骤：半碗）'],
    'tangcupaigu.json': ['食用油（原文步骤：少许）', '热水（原文步骤：没过排骨）'],
  }[file],
  nutrition: null,
  reviewNote: '仅保留源文字，不推算时间、人数、份量或营养；导入前应按现有菜名/变体/下架状态去重，并复核常规熟食步骤。',
}))
const review = {
  checkedAt: new Date().toISOString(), website: 'https://proj.kitchen/', repository, revision,
  recipeCount: items.length, liveRecipeCount: live.length, liveMatchesPinnedRecipeObjects: stable(live) === stable(snapshotRecipes),
  softwareLicense: 'MIT', recipeContentLicense: 'MIT, explicitly applies to repository recipes in Guidelines.tsx',
  licenseUrl: `${repository}/blob/${revision}/LICENSE`, licenseSha256: hash(license),
  recipeLicenseEvidenceUrl: `${repository}/blob/${revision}/src/pages/Guidelines.tsx#L40-L42`,
  attribution: 'Copyright (c) 2026 Open Kitchen Contributors. Preserve MIT copyright and permission text.',
  publicDataEndpoints: ['https://proj.kitchen/api/recipes', 'https://proj.kitchen/api/recipes/{id}', 'https://proj.kitchen/api/all-recipes.json'],
  pinnedDataPath: `${repository}/tree/${revision}/recipes`,
  howtocookSourceRevisionCompared: sourceManifest.revision,
  howtocookTransformationCount: items.filter(item => item.originReview === 'howtocook-transformation').length,
  independentJsonCandidateCount: candidates.length,
  unmatchedCount: items.filter(item => item.originReview === 'unmatched-review-required').length,
  categoryCounts,
  dataCautions: [
    '336 JSON derive from HowToCook; use original Markdown and existing stronger importer instead of importing this mirror again.',
    'Mirror categories are dish types, not reliable diet types: 上汤娃娃菜 is labeled 素菜 but contains luncheon meat.',
    'Mirror parser may omit ingredients appearing outside calculation section, and includes Markdown image references as steps.',
    'Five independently worded JSON candidates have an explicit recipe-content MIT grant, but four omit oil/water/salt appearing in their own steps; supplement only from original text, never invent quantities.',
    'No nutrition data in these five candidates. None should be made eligible for nutrition-based selection without separate complete formulation review.',
    'The footer calls upstream HowToCook MIT; that is inaccurate for the compared upstream snapshot, whose own LICENSE is Unlicense. Preserve upstream licensing separately.',
  ],
}
fs.writeFileSync(path.join(directory, 'review.json'), JSON.stringify(review, null, 2) + '\n')
fs.writeFileSync(path.join(directory, 'recipe-index.json'), JSON.stringify(items, null, 2) + '\n')
fs.writeFileSync(path.join(directory, 'independent-candidates.json'), JSON.stringify({ repository, revision, license: 'MIT', items: candidates }, null, 2) + '\n')
fs.writeFileSync(path.join(directory, 'LICENSE.txt'), license)
fs.writeFileSync(path.join(directory, 'commit.json'), JSON.stringify({ repository, revision, checkedAt: review.checkedAt, verification: 'Public GitHub repository page currentOid; downloaded codeload archive pinned to this SHA' }, null, 2) + '\n')
fs.writeFileSync(path.join(directory, 'repo.json'), JSON.stringify({ repository, website: review.website, softwareLicense: 'MIT', recipeContentLicense: review.recipeContentLicense }, null, 2) + '\n')
fs.writeFileSync(path.join(directory, 'tree.json'), JSON.stringify({ repository, revision, files: items.map(item => ({ path: item.file, sha256: item.sha256 })) }, null, 2) + '\n')
console.log(JSON.stringify({ recipeCount: review.recipeCount, howtocookTransformationCount: review.howtocookTransformationCount, independentJsonCandidateCount: review.independentJsonCandidateCount, unmatchedCount: review.unmatchedCount, liveMatchesPinnedRecipeObjects: review.liveMatchesPinnedRecipeObjects }))
