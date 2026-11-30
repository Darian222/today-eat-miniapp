// Run only on the existing Ubuntu installation, with its private EnvironmentFile.
// Private snapshots stay on the server. No credentials or user records are logged.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync, backup } from 'node:sqlite'
import { createHash, randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const root = '/opt/today-eat'
const app = `${root}/app`
const packageRoot = path.resolve(process.argv[2] || '')
const sha = value => createHash('sha256').update(value).digest('hex')
const normalized = value => sha(value.toString('utf8').replace(/\r\n/g, '\n'))
const log = (phase, detail = {}) => console.log(JSON.stringify({ phase, ...detail }))
const sqlName = name => '"' + name.replaceAll('"', '""') + '"'
const service = action => {
  const result = spawnSync('systemctl', [action, 'today-eat-admin.service'], { encoding: 'utf8', timeout: 60000 })
  assert.equal(result.status, 0, `Service ${action} failed`)
}
function ordinary(filename, directory = false) {
  const stat = fs.lstatSync(filename)
  assert.ok(!stat.isSymbolicLink() && (directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1), `Unexpected file type: ${filename}`)
  return stat
}
function treeFiles(directory) {
  ordinary(directory, true)
  return fs.readdirSync(directory).flatMap(name => {
    const filename = path.join(directory, name), stat = fs.lstatSync(filename)
    assert.ok(!stat.isSymbolicLink(), 'Application/package links require manual review')
    return stat.isDirectory() ? treeFiles(filename) : (ordinary(filename), [filename])
  })
}
function readPackage() {
  ordinary(packageRoot, true)
  const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'maintenance-manifest.json'), 'utf8'))
  assert.equal(manifest.format, 'today-eat-code-maintenance-v1')
  assert.equal(manifest.id, 'maintenance-family-20261104')
  const seen = new Set()
  for (const entry of manifest.files) {
    assert.ok(/^(?:server\/(?:src|public|scripts)\/[a-z0-9/.-]+\.(?:js|html|css)|server\/catalog\/nutrition-reference\/(?:raw\/)?[a-z0-9.-]+\.json|utils\/[a-z0-9-]+\.js)$/.test(entry.path))
    assert.ok(!entry.path.split('/').includes('..') && !seen.has(entry.path))
    seen.add(entry.path)
    const filename = path.join(packageRoot, entry.path)
    ordinary(filename)
    entry.contents = fs.readFileSync(filename)
    assert.equal(sha(entry.contents), entry.sha256, `Payload checksum: ${entry.path}`)
    assert.equal(normalized(entry.contents), entry.normalizedSha256)
    assert.ok(entry.allowedInstalled.includes(entry.normalizedSha256))
    const target = path.join(app, entry.path)
    if (fs.existsSync(target)) {
      ordinary(target)
      assert.ok(entry.allowedInstalled.includes(normalized(fs.readFileSync(target))), `Unknown installed version: ${entry.path}`)
    } else assert.equal(entry.allowMissing, true, `Missing required source: ${entry.path}`)
  }
  const expected = new Set([...seen, 'maintenance-manifest.json', 'install-maintenance-update.mjs', 'README.txt'])
  const actual = treeFiles(packageRoot).map(name => path.relative(packageRoot, name).split(path.sep).join('/'))
  assert.deepEqual(new Set(actual), expected)
  return manifest
}
function records(db) {
  return db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(({ name }) => {
    const columns = db.prepare(`PRAGMA table_info(${sqlName(name)})`).all().map(item => item.name)
    const rows = db.prepare(`SELECT ${columns.map(sqlName).join(',')} FROM ${sqlName(name)} ORDER BY ${columns.map(sqlName).join(',')}`).all()
    return { name, columns, count: rows.length, digest: sha(JSON.stringify(rows)) }
  })
}
function unchangedRecords(db, baseline) {
  for (const table of baseline) {
    const rows = db.prepare(`SELECT ${table.columns.map(sqlName).join(',')} FROM ${sqlName(table.name)} ORDER BY ${table.columns.map(sqlName).join(',')}`).all()
    assert.equal(sha(JSON.stringify(rows)), table.digest, `Migration changed existing rows: ${table.name}`)
  }
}
function integrity(db) {
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0)
}
function preserveDatabaseOwner(database, owner) {
  for (const filename of [database, `${database}-wal`, `${database}-shm`]) {
    if (!fs.existsSync(filename)) continue
    ordinary(filename)
    fs.chownSync(filename, owner.uid, owner.gid)
    fs.chmodSync(filename, owner.mode & 0o777)
  }
}
async function snapshot(database, destination) {
  const owner = ordinary(database)
  const source = new DatabaseSync(database, { readOnly: true })
  try { await backup(source, destination) } finally {
    source.close()
    preserveDatabaseOwner(database, owner)
  }
  fs.chmodSync(destination, 0o600)
  const saved = new DatabaseSync(destination, { readOnly: true })
  try {
    integrity(saved)
    assert.ok(saved.prepare('PRAGMA user_version').get().user_version <= 7, 'A newer database schema must not be downgraded')
    return records(saved)
  } finally { saved.close() }
}
async function request(base, route, { token, method = 'GET', data, expected = 200 } = {}) {
  const response = await fetch(base + route, {
    method, signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(data === undefined ? {} : { body: JSON.stringify(data) })
  })
  assert.equal(response.status, expected, `${method} ${route}: HTTP ${response.status}`)
  return response.json()
}
async function waitHealthy(previous) {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const current = await request('http://127.0.0.1:3000', '/api/health')
      assert.deepEqual(current, previous)
      return current
    } catch (error) {
      if (attempt === 19) throw error
      await new Promise(resolve => setTimeout(resolve, 300))
    }
  }
}
async function testFamilyFlows(candidate, database) {
  const { openDatabase } = await import(pathToFileURL(path.join(candidate, 'server/src/database.js')))
  const { createApp } = await import(pathToFileURL(path.join(candidate, 'server/src/app.js')))
  const db = openDatabase(database)
  const server = createApp(db, { authMode: 'guest' })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  // Node fetch restricts a small number of ports; bind a fresh one if necessary.
  const base = `http://127.0.0.1:${server.address().port}`
  let checks = 0
  const call = async (route, options) => { const result = await request(base, route, options); checks++; return result }
  try {
    const login = () => call('/api/auth/guest', { method: 'POST', data: { credential: randomBytes(32).toString('hex') } })
    const owner = await login(), member = await login()
    assert.equal((await call('/api/family/dashboard', { token: owner.token })).household, null)
    const family = await call('/api/family', { token: owner.token, method: 'POST', data: { name: '升级验证临时家庭' }, expected: 201 })
    await call('/api/family/join', { token: member.token, method: 'POST', data: { inviteCode: family.household.inviteCode }, expected: 201 })
    await call('/api/family/members', { token: owner.token, method: 'POST', data: { name: '测试成员', relation: '家庭成员', ageGroup: '成年人', healthTags: ['控盐'], allergies: [] }, expected: 201 })
    await call('/api/family/members', { token: member.token, method: 'POST', data: { name: '越权测试' }, expected: 403 })
    const pantry = await call('/api/pantry/items', { token: owner.token, method: 'POST', data: { name: '鸡蛋', category: '蛋奶', quantity: 10, unit: '个', purchasedOn: '2026-11-04', expiresOn: '2099-01-01', cost: 12 }, expected: 201 })
    const used = await call(`/api/pantry/items/${pantry.item.id}/use`, { token: owner.token, method: 'POST', data: { eventType: 'consumed', quantity: 1 } })
    assert.equal(used.item.quantity, 9)
    const recipeId = db.prepare('SELECT id FROM recipes WHERE enabled=1 AND deleted_at IS NULL ORDER BY id LIMIT 1').get().id
    const plan = await call('/api/meal-plans', { token: owner.token, method: 'POST', data: { recipeId, date: '2026-11-04', mealType: '晚餐', servings: 2 }, expected: 201 })
    const preview = await call(`/api/meal-plans/${plan.plan.id}/deductions`, { token: owner.token })
    await call(`/api/meal-plans/${plan.plan.id}/complete`, { token: owner.token, method: 'POST', data: { actualServings: 2, deductions: preview.deductions.map(item => ({ itemId: item.itemId, quantity: item.quantity })) } })
    const shopping = await call('/api/shopping-list/items', { token: owner.token, method: 'POST', data: { name: '测试牛奶', quantityText: '2盒', category: '蛋奶', estimatedCost: 10 }, expected: 201 })
    await call(`/api/shopping-list/items/${shopping.item.id}/purchase`, { token: owner.token, method: 'POST', data: { quantity: 2, unit: '盒', purchasedOn: '2026-11-04' }, expected: 201 })
    const recommendation = await call('/api/family/recommendations', { token: owner.token })
    assert.ok(Array.isArray(recommendation.items))
    const dashboard = await call('/api/family/dashboard', { token: member.token })
    assert.equal(dashboard.members.length, 1)
    assert.equal(dashboard.stats.completedMeals, 1)
    await call('/api/family/membership', { token: member.token, method: 'DELETE' })
    await call('/api/family/membership', { token: owner.token, method: 'DELETE' })
    assert.equal((await call('/api/family/dashboard', { token: owner.token })).household, null)
    integrity(db)
    return checks
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    db.close()
  }
}
async function authenticatedReadCheck(database, appId) {
  const owner = ordinary(database)
  const db = new DatabaseSync(database)
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000')
  const token = randomBytes(32).toString('hex'), digest = sha(token)
  let inserted = false
  try {
    const identity = db.prepare('SELECT user_id FROM wechat_identities WHERE app_id=? ORDER BY user_id LIMIT 1').get(appId)
    assert.ok(identity, 'No existing WeChat identity is available for authenticated read checks')
    db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(digest, identity.user_id, new Date(Date.now() + 60000).toISOString())
    inserted = true
    for (const base of ['http://127.0.0.1:3000', 'https://admin.darianhome.cn']) {
      const dashboard = await request(base, '/api/family/dashboard', { token })
      assert.ok(Array.isArray(dashboard.members) && Array.isArray(dashboard.pantry))
      const recipes = await request(base, '/api/recipes?page=1&pageSize=1', { token })
      assert.ok(Array.isArray(recipes.items))
      await request(base, '/api/family/dashboard', { expected: 401 })
      await request(base, '/api/admin/stats', { expected: 401 })
    }
    return { familyDashboard: 200, recipeCatalog: 200, anonymousFamily: 401, anonymousAdmin: 401, publicHttpsChecked: true }
  } finally {
    if (inserted) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(digest)
    db.close()
    preserveDatabaseOwner(database, owner)
  }
}

assert.equal(process.platform, 'linux')
assert.equal(process.getuid(), 0)
assert.equal(process.argv.length, 3, 'Usage: sudo node --env-file=<existing environment> apply-family-update.mjs <verified package directory>')
ordinary(root, true); ordinary(app, true)
assert.ok(!fs.existsSync(`${root}/.maintenance-code-update.lock`), 'A code maintenance task is already running')
const lock = `${root}/.maintenance-code-update.lock`
const lockFd = fs.openSync(lock, 'wx', 0o600)
let work, candidate, oldApp, previous, swapped = false, stopped = false
try {
  const manifest = readPackage()
  treeFiles(app)
  const { config } = await import(pathToFileURL(`${app}/server/src/config.js`))
  const database = path.resolve(config.databasePath)
  assert.ok(database.startsWith(`${root}/data/`), 'Expected the existing external database under /opt/today-eat/data')
  ordinary(database)
  const envFile = `${root}/config/server.env`, envDigest = sha(fs.readFileSync(envFile))
  service('is-active')
  previous = await request('http://127.0.0.1:3000', '/api/health')
  assert.equal(previous.ok, true); assert.equal(previous.authMode, 'wechat'); assert.equal(previous.loginReady, true)
  work = fs.mkdtempSync(`${root}/family-upgrade-20261104-`)
  fs.chmodSync(work, 0o700)
  candidate = path.join(work, 'candidate-app'); oldApp = path.join(work, 'original-app')
  fs.cpSync(app, candidate, { recursive: true, preserveTimestamps: true })
  const before = await snapshot(database, path.join(work, 'database-online-before.sqlite'))
  for (const entry of manifest.files) {
    const target = path.join(candidate, entry.path)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, entry.contents, { mode: 0o644 })
  }
  const testDb = path.join(work, 'database-test-copy.sqlite')
  fs.copyFileSync(path.join(work, 'database-online-before.sqlite'), testDb)
  const { openDatabase } = await import(pathToFileURL(path.join(candidate, 'server/src/database.js')))
  const migrated = openDatabase(testDb)
  unchangedRecords(migrated, before); integrity(migrated)
  assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 7)
  migrated.close()
  log('snapshot-migration-preserved', { tables: before.length, recipeCount: previous.recipeCount })
  const checks = await testFamilyFlows(candidate, testDb)
  log('isolated-family-flow-passed', { checks })
  // Revalidate installed hashes immediately before taking the final stopped snapshot.
  readPackage()
  service('stop'); stopped = true
  const finalBefore = await snapshot(database, path.join(work, 'database-stopped-before.sqlite'))
  const finalCopy = path.join(work, 'database-final-migration-copy.sqlite')
  fs.copyFileSync(path.join(work, 'database-stopped-before.sqlite'), finalCopy)
  const finalMigration = openDatabase(finalCopy)
  unchangedRecords(finalMigration, finalBefore); integrity(finalMigration); finalMigration.close()
  assert.equal(sha(fs.readFileSync(envFile)), envDigest, 'Private configuration changed during preparation')
  fs.renameSync(app, oldApp)
  try { fs.renameSync(candidate, app); swapped = true } catch (error) { fs.renameSync(oldApp, app); throw error }
  service('start'); stopped = false
  const health = await waitHealthy(previous)
  const actualDb = new DatabaseSync(database, { readOnly: true })
  try {
    integrity(actualDb)
    assert.equal(actualDb.prepare('PRAGMA user_version').get().user_version, 7)
    for (const table of finalBefore) assert.ok(actualDb.prepare(`SELECT COUNT(*) n FROM ${sqlName(table.name)}`).get().n >= table.count, `Existing records lost: ${table.name}`)
  } finally { actualDb.close() }
  const authenticated = await authenticatedReadCheck(database, config.wechatAppId)
  assert.equal(sha(fs.readFileSync(envFile)), envDigest)
  const receipt = { update: manifest.id, completedAt: new Date().toISOString(), backupDirectory: work, databaseSnapshot: 'database-stopped-before.sqlite', health, isolatedFamilyChecks: checks, authenticated, configurationPreserved: true, existingRecordsPreserved: true }
  fs.writeFileSync(path.join(work, 'deployment-receipt.json'), JSON.stringify(receipt, null, 2), { mode: 0o600, flag: 'wx' })
  log('deployed-and-verified', receipt)
} catch (error) {
  if (swapped) {
    try {
      service('stop'); stopped = true
      fs.renameSync(app, path.join(work, 'failed-app'))
      fs.renameSync(oldApp, app)
      service('start'); stopped = false
      await waitHealthy(previous)
      log('original-code-restored', { backupDirectory: work })
    } catch { log('rollback-needs-attention', { backupDirectory: work }) }
  } else if (stopped) {
    try { service('start'); stopped = false } catch { log('service-restart-needs-attention') }
  }
  throw error
} finally {
  fs.closeSync(lockFd)
  fs.unlinkSync(lock)
}
