import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { nutritionReferenceIssues } from '../../src/nutrition-estimation.js'

// Offline integrity check only. No network, database access, or writes.
const read = name => fs.readFileSync(new URL(name, import.meta.url))
const json = name => JSON.parse(read(name).toString('utf8'))
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const references = json('references.json')
const manifest = json('download-manifest-20261025.json')
const rawBytes = read(manifest.rawFile)
const raw = JSON.parse(rawBytes.toString('utf8'))
const newIds = new Set(manifest.fdcIds.map(String))
const nutrientMap = {
  energyKcal: [1008, 'kcal'], proteinG: [1003, 'g'], fatG: [1004, 'g'],
  carbsG: [1005, 'g'], fiberG: [1079, 'g'], sodiumMg: [1093, 'mg']
}

assert.equal(rawBytes.length, manifest.rawFileBytes)
assert.equal(sha256(rawBytes), manifest.rawFileSha256)
assert.equal(references.items.length, manifest.totalReferenceCount)
assert.equal(new Set(references.items.map(item => item.id)).size, references.items.length)
assert.equal(newIds.size, manifest.addedReferenceCount)
assert.equal(raw.length, manifest.addedReferenceCount)
assert.equal(
  sha256(JSON.stringify(references.items.slice(0, manifest.previousReferenceCount))),
  manifest.retainedOriginalItemsCanonicalSha256,
  'The original six reference objects must remain unchanged'
)

function checkEvidence(food, evidence, nutrientId, unit) {
  const matches = food.foodNutrients.filter(item => item.nutrient.id === nutrientId)
  assert.equal(matches.length, 1, `${food.fdcId}: nutrient ${nutrientId} must occur exactly once`)
  const source = matches[0]
  assert.equal(Object.hasOwn(source, 'amount'), true, 'Missing nutrient amounts must not be filled')
  assert.equal(typeof source.amount, 'number')
  assert.equal(Number.isFinite(source.amount) && source.amount >= 0, true)
  assert.equal(source.nutrient.unitName, unit)
  assert.equal(evidence.nutrientId, nutrientId)
  assert.equal(evidence.foodNutrientId, source.id)
  assert.equal(evidence.name, source.nutrient.name)
  assert.equal(evidence.amount, source.amount)
  assert.equal(evidence.unit, unit)
  assert.equal(evidence.derivation, source.foodNutrientDerivation?.description || 'Not specified in source')
  assert.equal(evidence.dataPoints, source.dataPoints ?? null)
}

let verified = 0
for (const item of references.items) {
  assert.deepEqual(nutritionReferenceIssues(item), [])
  assert.equal(item.license, 'CC0 1.0')
  assert.equal(sha256(read(item.rawFile)), item.rawFileSha256)
  if (!newIds.has(item.sourceId)) continue
  const matches = raw.filter(food => String(food.fdcId) === item.sourceId)
  assert.equal(matches.length, 1)
  const food = matches[0]
  assert.equal(food.dataType, 'SR Legacy')
  assert.equal(food.publicationDate, '4/1/2019')
  assert.equal(item.sourceVersion, '2019-04-01')
  assert.equal(item.description, food.description)
  assert.equal(item.sourceUrl, `https://fdc.nal.usda.gov/food-details/${food.fdcId}/nutrients`)
  assert.equal(item.rawFile, manifest.rawFile)
  assert.equal(item.nutrientBasis.grams, 100)
  assert.equal(item.nutrientBasis.portion, 'edible portion')
  assert.equal(item.nutrientBasis.documentationUrl, manifest.officialNutrientBasisDocumentation)
  assert.deepEqual(Object.keys(item.nutrientsPer100g).sort(), Object.keys(nutrientMap).sort())
  for (const [key, [nutrientId, unit]] of Object.entries(nutrientMap)) {
    checkEvidence(food, item.nutrientEvidence[key], nutrientId, unit)
    assert.equal(item.nutrientsPer100g[key], item.nutrientEvidence[key].amount)
  }
  if ([172475, 172476].includes(food.fdcId)) {
    checkEvidence(food, item.waterEvidence, 1051, 'g')
    assert.match(item.description, /prepared with calcium sulfate/)
    assert.equal(item.state.includes(`${item.waterEvidence.amount} g/100g`), true)
  }
  verified++
}
assert.equal(verified, manifest.addedReferenceCount)
console.log(JSON.stringify({
  ok: true, previousReferencesUnchanged: manifest.previousReferenceCount,
  newReferencesVerified: verified, totalReferences: references.items.length,
  nutrientValuesVerifiedAgainstRaw: verified * Object.keys(nutrientMap).length,
  rawSha256: manifest.rawFileSha256, databaseModified: false, networkRequests: 0
}))
