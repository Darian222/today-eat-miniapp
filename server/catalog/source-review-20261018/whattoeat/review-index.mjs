// Offline source review only. This script never opens a database or imports data.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const directory = path.dirname(fileURLToPath(import.meta.url))
const howToCookDirectory = path.resolve(directory, '../../howtocook')
const revision = '346c78e24e6fa09fe6e0b18de59c33bf6e1279f7'
const hash = raw => crypto.createHash('sha256').update(raw).digest('hex')
const read = name => fs.readFileSync(path.join(directory, name))
const index = JSON.parse(read('recipes.json'))
const live = JSON.parse(read('live-recipes.json'))
const upstream = JSON.parse(fs.readFileSync(path.join(howToCookDirectory, 'download-manifest.json'), 'utf8'))
const upstreamPaths = new Set(upstream.files.map(file => file.path))
const aliases = new Map([['dishes/soup/陈皮排骨汤.md', 'dishes/soup/陈皮排骨汤/陈皮排骨汤.md']])
if (!Array.isArray(index) || !Array.isArray(live)) throw new Error('Expected recipe index arrays')
const seen = new Set()
const mappings = index.map(item => {
  if (!item.name || typeof item.source_path !== 'string' || seen.has(item.source_path)) throw new Error('Invalid or duplicate index entry')
  seen.add(item.source_path)
  const canonicalPath = aliases.get(item.source_path) || item.source_path
  return { name: item.name, indexCategory: item.category, indexPath: item.source_path,
    canonicalPath, upstreamSnapshotMatch: upstreamPaths.has(canonicalPath),
    sourceIdentity: `HowToCook:${canonicalPath}`,
    sourceUrl: `https://github.com/Anduin2017/HowToCook/blob/${upstream.revision}/${canonicalPath.split('/').map(encodeURIComponent).join('/')}`,
    pathAlias: canonicalPath !== item.source_path }
})
const report = {
  reviewedAt: '2026-10-18', repository: 'https://github.com/ryanuo/whatToEat', revision,
  revisionEvidence: 'git ls-remote https://github.com/ryanuo/whatToEat.git refs/heads/main',
  pinnedIndexUrl: `https://raw.githubusercontent.com/ryanuo/whatToEat/${revision}/public/recipes.json`,
  liveIndexUrl: 'https://eat.ryanuo.cc/recipes.json',
  applicationLicense: { spdx: 'MIT', retainedFile: 'LICENSE', scope: 'Application and associated documentation; no independent attribution of third-party recipe prose is inferred.' },
  recipeOrigin: { repository: upstream.repository, revision: upstream.revision, license: upstream.license,
    licenseUrl: upstream.licenseUrl, licenseSha256: upstream.licenseSha256,
    evidence: 'Pinned README references Anduin2017/HowToCook; all index source paths match that snapshot after one documented path move.' },
  snapshot: Object.fromEntries(['README.md', 'LICENSE', 'recipes-route.ts', 'recipes.json', 'live-recipes.json'].map(name => [name, { bytes: read(name).length, sha256: hash(read(name)) }])),
  indexCount: index.length, liveIndexCount: live.length,
  liveMatchesPinnedBytes: hash(read('recipes.json')) === hash(read('live-recipes.json')),
  fields: [...new Set(index.flatMap(item => Object.keys(item)))].sort(),
  directSourcePathMatches: mappings.filter(item => item.upstreamSnapshotMatch && !item.pathAlias).length,
  aliasedSourcePathMatches: mappings.filter(item => item.upstreamSnapshotMatch && item.pathAlias).length,
  unmatched: mappings.filter(item => !item.upstreamSnapshotMatch),
  completeRecipesInIndex: 0, independentRecipeAdditions: 0,
  importDisposition: 'Do not import this index as another catalog. It contains names and links only. Canonical HowToCook originals are built once by the HowToCook importer, which handles complete recipe validation and deduplication.',
  nutritionPolicy: 'No calories, portions, nutrient panels, cuisine, or ingredients inferred from this index.',
  imagesDownloaded: 0,
  mappings
}
fs.writeFileSync(path.join(directory, 'source-review.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify({ indexCount: report.indexCount, directMatches: report.directSourcePathMatches,
  aliasMatches: report.aliasedSourcePathMatches, unmatched: report.unmatched.length,
  liveMatchesPinnedBytes: report.liveMatchesPinnedBytes, independentRecipeAdditions: report.independentRecipeAdditions }, null, 2))
