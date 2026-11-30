import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export async function verifyArchive(archivePath) {
  const listing = spawnSync('tar.exe', ['-tf', archivePath], { windowsHide: true, encoding: 'utf8' })
  assert.equal(listing.status, 0, 'ZIP must be readable')
  const members = listing.stdout.split(/\r?\n/).filter(Boolean).map(member => member.replace(/\\/g, '/'))
  assert.ok(members.every(member => !member.startsWith('/') && !member.includes(':') && !member.split('/').includes('..')), 'ZIP paths must be relative')
  const directory = fs.mkdtempSync(path.join(path.dirname(archivePath), 'verify-'))
  const extracted = spawnSync('tar.exe', ['-xf', archivePath, '-C', directory], { windowsHide: true, encoding: 'utf8' })
  assert.equal(extracted.status, 0, 'ZIP extraction must succeed')
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'release-manifest.json'), 'utf8'))
  for (const file of manifest.files) {
    const filename = path.resolve(directory, file.path)
    assert.ok(filename.startsWith(`${directory}${path.sep}`), 'Manifest paths must stay inside extracted directory')
    const bytes = fs.readFileSync(filename)
    assert.equal(bytes.length, file.bytes, `Payload size: ${file.path}`)
    assert.equal(sha256(bytes), file.sha256, `Payload hash: ${file.path}`)
  }
  assert.equal(members.filter(member => !member.endsWith('/')).length, manifest.files.length + 1)
  assert.ok(!members.some(member => /(^|\/)\.env(?:\.|$)|\.(?:log|db-wal|db-shm)$/i.test(member)), 'ZIP cannot include local secrets, logs or WAL files')
  const snapshot = path.join(directory, 'server/data/recipes.db')
  const db = new DatabaseSync(snapshot, { readOnly: true })
  try {
    for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
      assert.match(name, /^[a-z_]+$/)
      if (!['recipes', 'recipe_name_candidates'].includes(name)) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get().n, 0, `${name} must contain no copied user data`)
    }
  } finally { db.close() }
  const expectedReferenceCount = JSON.parse(fs.readFileSync(path.join(directory, 'server/catalog/nutrition-reference/references.json'), 'utf8')).items.length
  const token = randomBytes(32).toString('hex')
  const environment = {}
  for (const key of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'WINDIR']) if (process.env[key]) environment[key] = process.env[key]
  Object.assign(environment, { HOST: '127.0.0.1', PORT: '0', DATABASE_PATH: snapshot, AUTH_MODE: 'wechat', DEMO_DATA: 'false', ADMIN_TOKEN: token })
  const child = spawn(process.execPath, ['src/index.js'], { cwd: path.join(directory, 'server'), env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  // This is a fresh isolated process with a test-only token supplied by env.
  // No original service logs or persisted credentials are read.
  child.stderr.resume()
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill(); reject(new Error('Isolated release did not start in time')) }, 10000)
    child.once('error', error => { clearTimeout(timeout); reject(error) })
    child.once('exit', () => { clearTimeout(timeout); reject(new Error('Isolated release exited before startup')) })
    child.stdout.on('data', chunk => {
      output = `${output}${chunk}`.slice(-2000)
      const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)/)
      if (match) { clearTimeout(timeout); resolve(Number(match[1])) }
    })
  })
  let result
  try {
    const healthResponse = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(5000) })
    assert.equal(healthResponse.status, 200)
    const health = await healthResponse.json()
    assert.equal(health.ok, true)
    assert.equal(health.recipeCount, manifest.catalog.recipeCounts.enabled)
    assert.equal(health.modelConfigured, false)
    assert.equal(health.demoData, false)
    const denied = await fetch(`http://127.0.0.1:${port}/api/admin/nutrition-references`, { signal: AbortSignal.timeout(5000) })
    assert.equal(denied.status, 401, 'Nutrition references require admin authentication')
    const referencesResponse = await fetch(`http://127.0.0.1:${port}/api/admin/nutrition-references`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) })
    assert.equal(referencesResponse.status, 200)
    const references = await referencesResponse.json()
    assert.equal(references.items.length, expectedReferenceCount)
    const adminResponse = await fetch(`http://127.0.0.1:${port}/admin`, { signal: AbortSignal.timeout(5000) })
    assert.equal(adminResponse.status, 200)
    assert.match(adminResponse.headers.get('content-type'), /text\/html/)
    result = { catalog: manifest.catalog, nutritionReferenceCount: references.items.length, adminPageReady: true, unauthorizedAccessRejected: true, isolatedStart: true }
  } finally {
    if (child.exitCode === null) { const stopped = once(child, 'exit'); child.kill(); await stopped }
  }
  const after = new DatabaseSync(snapshot, { readOnly: true })
  try {
    for (const table of ['users', 'sessions', 'interactions', 'recommendation_logs', 'ai_messages', 'wechat_identities']) assert.equal(after.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0)
  } finally { after.close() }
  return result
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv.length > 3) throw new Error('Usage: node deploy/verify-admin-release.mjs [archive.zip]')
  const result = await verifyArchive(path.resolve(process.argv[2] || path.join(root, 'output/deploy/today-eat-admin-20261022-v2.zip')))
  console.log(JSON.stringify(result, null, 2))
}
