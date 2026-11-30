import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { buildMaintenanceUpdate, knownDeploymentSources, maintenanceManifest, maintenanceSourceFiles } from './build-maintenance-update.mjs'
import { fixtureMarker, installMaintenanceUpdate } from './ubuntu/install-maintenance-update.mjs'

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const readinessName = 'maintenance-readiness-20261025.zip'
const readinessSha256 = '454c62e00d6d1a512a64c60c484e69ef0a73c6cb588e6b28ef976eed033da539'
const readinessArchive = path.join(projectRoot, 'output/deploy', readinessName)
const digest = contents => createHash('sha256').update(contents).digest('hex')
const normalizedHash = contents => digest(contents.toString('utf8').replace(/\r\n/g, '\n'))
const relative = filename => path.relative(projectRoot, filename).split(path.sep).join('/')

function archiveEntry(filename) {
  const result = spawnSync(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-xOf', readinessArchive, filename],
    { encoding:'utf8', windowsHide:true, maxBuffer:8*1024*1024 })
  assert.equal(result.status, 0, `Cannot read retained archive entry ${filename}: ${result.stderr}`)
  return result.stdout
}
function temporaryDirectory(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'today-eat-maintenance-fixture-'))
  t.after(() => {
    const actual = fs.realpathSync(root)
    assert.equal(path.dirname(actual).toLowerCase(), fs.realpathSync(os.tmpdir()).toLowerCase())
    assert.ok(path.basename(actual).startsWith('today-eat-maintenance-fixture-'))
    fs.rmSync(actual, { recursive:true })
  })
  return root
}
function write(root, filename, contents) {
  const target = path.join(root, ...filename.split('/'))
  fs.mkdirSync(path.dirname(target), { recursive:true })
  fs.writeFileSync(target, contents, { flag:'wx' })
}

test('家庭维护载荷包含运行模块及传递依赖，排除用户数据库、环境和密钥配置', () => {
  const files = maintenanceSourceFiles(projectRoot).map(relative)
  for (const filename of [
    'server/src/app.js', 'server/src/database.js', 'server/src/family-lifecycle.js',
    'utils/ingredient-matching.js', 'utils/account-constraints.js', 'utils/recommendation.js',
    'utils/storage.js', 'utils/service-config.js'
  ]) assert.ok(files.includes(filename), filename)
  assert.ok(files.every(filename => !/(?:^|\/)\.env(?:\.|$)|(?:^|\/)data\/|\.(?:db|sqlite|sqlite3)(?:$|-)|(?:^|\/)config\//i.test(filename)))
})

test('readiness历史兼容必须显式开启，并使用固定归档哈希和源代码允许值', () => {
  assert.equal(digest(fs.readFileSync(readinessArchive)), readinessSha256)
  const wanted = ['server/src/app.js', 'server/src/database.js']
  const original = knownDeploymentSources(projectRoot, wanted)
  assert.ok(!original.provenance.some(item => item.archive === readinessName))
  const optedIn = knownDeploymentSources(projectRoot, wanted, { includeReadiness:true })
  assert.ok(optedIn.provenance.some(item => item.archive === readinessName && item.sha256 === readinessSha256))
  const payload = wanted.map(filename => ({ path:filename, contents:fs.readFileSync(path.join(projectRoot, filename)) }))
  const manifest = maintenanceManifest(payload, optedIn, 'maintenance-family-20261104-test')
  for (const filename of wanted) {
    const oldSource = archiveEntry(filename)
    assert.ok(optedIn.known.get(filename).some(source => normalizedHash(source) === normalizedHash(oldSource)))
    assert.ok(manifest.files.find(file => file.path === filename).allowedInstalled.includes(normalizedHash(oldSource)))
  }
})

test('家庭包可从readiness隔离部署升级，保留环境和数据库哨兵并支持重复执行', async t => {
  const root = temporaryDirectory(t)
  write(root, '.today-eat-maintenance-fixture', fixtureMarker)
  const built = buildMaintenanceUpdate({ root:projectRoot, outputDirectory:path.join(root, 'delivery'), archive:false,
    archiveName:'maintenance-family-20261104-test.zip', includeReadiness:true })
  const manifest = JSON.parse(fs.readFileSync(path.join(built.stagingDirectory, 'maintenance-manifest.json'), 'utf8'))
  assert.equal(manifest.id, 'maintenance-family-20261104-test')
  const oldManifest = JSON.parse(archiveEntry('maintenance-manifest.json'))
  const target = path.join(root, 'app')
  for (const entry of oldManifest.files) write(target, entry.path, archiveEntry(entry.path))
  write(root, 'config/server.env', 'PRIVATE CONFIG SENTINEL\n')
  write(root, 'data/recipes.db', 'PRIVATE DATABASE SENTINEL\n')
  const privatePaths = ['config/server.env', 'data/recipes.db']
  const privateBefore = privatePaths.map(filename => digest(fs.readFileSync(path.join(root, filename))))
  let restarts = 0
  const health = { ok:true, recipeCount:427, authMode:'wechat', loginReady:true, demoData:false, modelConfigured:true }
  const operations = { isActive:async()=>{}, restart:async()=>{restarts++}, health:async()=>({...health}), adminStatus:async()=>401, sleep:async()=>{} }
  const result = await installMaintenanceUpdate({ packageDirectory:built.stagingDirectory, fixture:{ root, operations } })
  assert.equal(result.status, 'updated')
  assert.ok(result.changedFiles > 0)
  assert.equal(restarts, 1)
  for (const file of manifest.files) {
    assert.equal(normalizedHash(fs.readFileSync(path.join(target, file.path))), file.normalizedSha256, file.path)
  }
  assert.deepEqual(privatePaths.map(filename => digest(fs.readFileSync(path.join(root, filename)))), privateBefore)
  const repeat = await installMaintenanceUpdate({ packageDirectory:built.stagingDirectory, fixture:{ root, operations } })
  assert.equal(repeat.status, 'unchanged')
  assert.equal(restarts, 1)
  const readme = fs.readFileSync(path.join(built.stagingDirectory, 'README.txt'), 'utf8')
  assert.match(readme, /家庭健康膳食维护更新（2026-11-04）/)
  assert.match(readme, /maintenance-readiness-20261025/)
  assert.match(readme, /必须单独备份SQLite数据库/)
})

test('开启readiness兼容后拒绝复用历史包名和覆盖已交付文件，CLI严格识别标志', t => {
  const root = temporaryDirectory(t)
  for (const archiveName of [readinessName, 'maintenance-deepseek-20261025.zip']) {
    assert.throws(() => buildMaintenanceUpdate({ outputDirectory:root, archiveName, includeReadiness:true }), /new, unique/)
  }
  write(root, 'delivered.zip', 'DELIVERED ARCHIVE SENTINEL\n')
  assert.throws(() => buildMaintenanceUpdate({ outputDirectory:root, archiveName:'delivered.zip', includeReadiness:true }), /do not overwrite/)
  assert.equal(fs.readFileSync(path.join(root, 'delivered.zip'), 'utf8'), 'DELIVERED ARCHIVE SENTINEL\n')
  const cli = spawnSync(process.execPath, ['deploy/build-maintenance-update.mjs', `--name=${readinessName}`, '--include-readiness'],
    { cwd:projectRoot, encoding:'utf8', windowsHide:true })
  assert.notEqual(cli.status, 0)
  assert.match(cli.stderr, /new, unique/)
  assert.doesNotMatch(cli.stderr, /Usage:/)
  const duplicate = spawnSync(process.execPath, ['deploy/build-maintenance-update.mjs', '--include-readiness', '--include-readiness'],
    { cwd:projectRoot, encoding:'utf8', windowsHide:true })
  assert.notEqual(duplicate.status, 0)
  assert.match(duplicate.stderr, /Usage:/)
})
