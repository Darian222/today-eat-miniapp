import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const fixtureMarker = 'ISOLATED_TODAY_EAT_MAINTENANCE_FIXTURE_V1\n'
export const auditScripts = ['evaluate.js', 'audit-recipe-readiness.js', 'check-model.js', 'verify-model.js', 'verify-nutrition-ai.js']
export const publicReferenceFiles = ['server/catalog/nutrition-reference/references.json',
  'server/catalog/nutrition-reference/raw/foods-sr-legacy.json',
  'server/catalog/nutrition-reference/raw/foods-sr-legacy-20261025.json',
  'server/catalog/nutrition-reference/download-manifest.json',
  'server/catalog/nutrition-reference/download-manifest-20261025.json']
const format = 'today-eat-code-maintenance-v1'
const sha256 = value => createHash('sha256').update(value).digest('hex')
const normalizedHash = value => sha256(value.toString('utf8').replace(/\r\n/g, '\n'))
const fail = message => { throw new Error(message) }
const codePath = value => typeof value === 'string' && (
  /^server\/src\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.js$/.test(value) ||
  /^server\/public\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(?:js|css|html)$/.test(value) ||
  /^utils\/[a-z0-9-]+\.js$/.test(value) ||
  auditScripts.some(name => value === `server/scripts/${name}`) || publicReferenceFiles.includes(value))

function ordinaryFile(filename) {
  const stat = fs.lstatSync(filename)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail('文件不是独立普通文件，已停止更新。')
  return stat
}
function directoryChain(directory, { missing = false } = {}) {
  const absolute = path.resolve(directory), parsed = path.parse(absolute)
  let current = parsed.root
  for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    let stat
    try { stat = fs.lstatSync(current) } catch (error) {
      if (missing && error.code === 'ENOENT') continue
      throw error
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail('目录包含链接或异常路径，已停止更新。')
  }
}
function filesBelow(directory) {
  return fs.readdirSync(directory, { withFileTypes:true }).flatMap(entry => {
    const filename = path.join(directory, entry.name)
    if (entry.isSymbolicLink()) fail('更新包包含链接，已停止更新。')
    if (entry.isDirectory()) return filesBelow(filename)
    if (!entry.isFile()) fail('更新包包含异常文件，已停止更新。')
    ordinaryFile(filename)
    return [filename]
  })
}
function loadPackage(packageDirectory) {
  if (!path.isAbsolute(packageDirectory || '')) fail('需要更新包的绝对目录。')
  const root = path.resolve(packageDirectory)
  directoryChain(root)
  const manifestPath = path.join(root, 'maintenance-manifest.json')
  ordinaryFile(manifestPath)
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  if (manifest.format !== format || manifest.version !== 1 || !/^[a-z0-9-]+$/.test(manifest.id) ||
    !Array.isArray(manifest.files) || !manifest.files.length || manifest.files.length > 300) fail('更新清单格式不受支持。')
  const seen = new Set()
  const files = manifest.files.map(entry => {
    if (!codePath(entry.path) || seen.has(entry.path) || !/^[0-9a-f]{64}$/.test(entry.sha256) ||
      !/^[0-9a-f]{64}$/.test(entry.normalizedSha256) || typeof entry.allowMissing !== 'boolean' ||
      !Array.isArray(entry.allowedInstalled) || !entry.allowedInstalled.length ||
      entry.allowedInstalled.some(hash => !/^[0-9a-f]{64}$/.test(hash)) ||
      !entry.allowedInstalled.includes(entry.normalizedSha256)) fail('更新清单含无效路径或版本。')
    seen.add(entry.path)
    const filename = path.join(root, ...entry.path.split('/'))
    ordinaryFile(filename)
    const contents = fs.readFileSync(filename)
    if (sha256(contents) !== entry.sha256 || normalizedHash(contents) !== entry.normalizedSha256) fail(`更新包代码校验失败：${entry.path}`)
    return { ...entry, contents }
  })
  const expected = new Set(['maintenance-manifest.json', 'install-maintenance-update.mjs', 'README.txt', ...seen])
  const actual = filesBelow(root).map(filename => path.relative(root, filename).split(path.sep).join('/'))
  if (actual.length !== expected.size || actual.some(filename => !expected.has(filename))) fail('更新包包含清单之外的文件，已停止更新。')
  return { root, manifest, files }
}
function syntaxCheck(files) {
  for (const file of files.filter(file => file.path.endsWith('.json'))) {
    try { JSON.parse(file.contents.toString('utf8')) } catch { fail(`公共参考 JSON 校验失败：${file.path}`) }
  }
  for (const file of files.filter(file => file.path.endsWith('.js'))) {
    const type = file.path.startsWith('server/src/') || file.path.startsWith('server/scripts/') ? 'module' : 'commonjs'
    const checked = spawnSync(process.execPath, [`--input-type=${type}`, '--check'], { input:file.contents, timeout:10000, windowsHide:true, encoding:'utf8' })
    if (checked.error || checked.status !== 0) fail(`代码语法检查失败：${file.path}`)
  }
}
function requestLocal(route, json = false) {
  return new Promise((resolve, reject) => {
    const request = http.get({ hostname:'127.0.0.1', port:3000, path:route, timeout:3000 }, response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', chunk => {
        body += chunk
        if (body.length > 65536) response.destroy(new Error('health_size'))
      })
      response.on('error', reject)
      response.on('end', () => {
        if (!json) return resolve(response.statusCode)
        try { if (response.statusCode !== 200) throw new Error('health_http'); resolve(JSON.parse(body)) } catch { reject(new Error('health_response')) }
      })
    })
    request.on('timeout', () => request.destroy(new Error('health_timeout')))
    request.on('error', reject)
  })
}
function productionOperations() {
  const service = args => {
    const result = spawnSync('systemctl', [...args, 'today-eat-admin.service'], { timeout:60000, encoding:'utf8' })
    if (result.error || result.status !== 0) fail('服务状态或重启检查失败。')
  }
  return {
    isActive: () => service(['is-active', '--quiet']),
    restart: () => service(['restart']),
    health: () => requestLocal('/api/health', true),
    adminStatus: () => requestLocal('/api/admin/stats'),
    sleep: () => new Promise(resolve => setTimeout(resolve, 500))
  }
}
function context(fixture) {
  if (fixture !== undefined) {
    const root = path.resolve(fixture.root || '')
    directoryChain(root)
    const actual = fs.realpathSync(root), parent = fs.realpathSync(os.tmpdir())
    if (path.dirname(actual).toLowerCase() !== parent.toLowerCase() || !path.basename(actual).startsWith('today-eat-maintenance-fixture-')) fail('仅允许带标记的隔离临时测试目录。')
    const marker = path.join(actual, '.today-eat-maintenance-fixture')
    ordinaryFile(marker)
    if (fs.readFileSync(marker, 'utf8') !== fixtureMarker || !fixture.operations ||
      ['isActive', 'restart', 'health', 'adminStatus', 'sleep'].some(name => typeof fixture.operations[name] !== 'function')) fail('隔离测试标记或替身操作无效。')
    return { target:path.join(actual, 'app'), backupParent:actual, operations:fixture.operations }
  }
  if (process.platform !== 'linux' || process.getuid?.() !== 0) fail('请在 Ubuntu 服务器用 sudo -n 和专用 Node 运行安装器。')
  return { target:'/opt/today-eat/app', backupParent:'/opt/today-eat', operations:productionOperations() }
}
function targetPlans(target, files) {
  directoryChain(target)
  return files.map(file => {
    const filename = path.join(target, ...file.path.split('/'))
    directoryChain(path.dirname(filename), { missing:true })
    let stat, before
    try { stat = ordinaryFile(filename); before = fs.readFileSync(filename) } catch (error) {
      if (error.code !== 'ENOENT') throw error
      if (!file.allowMissing) fail(`必要旧代码缺失：${file.path}；未覆盖代码。`)
    }
    if (before && !file.allowedInstalled.includes(normalizedHash(before))) fail(`未知已安装版本：${file.path}；未覆盖代码。`)
    return { ...file, filename, stat, before, changed:before === undefined || normalizedHash(before) !== file.normalizedSha256 }
  })
}
function unchangedPlan(plan) {
  directoryChain(path.dirname(plan.filename), { missing:true })
  if (plan.before === undefined) {
    if (fs.existsSync(plan.filename)) fail('更新期间文件已由其他操作改变，未继续覆盖。')
  } else {
    ordinaryFile(plan.filename)
    if (sha256(fs.readFileSync(plan.filename)) !== sha256(plan.before)) fail('更新期间文件已由其他操作改变，未继续覆盖。')
  }
}
function healthMatches(previous, current) {
  return previous?.ok === true && current?.ok === true &&
    ['recipeCount', 'authMode', 'loginReady', 'demoData', 'modelConfigured'].every(key => previous[key] === current[key])
}
function validHealth(value) {
  return value?.ok === true && Number.isInteger(value.recipeCount) && value.recipeCount >= 0 &&
    ['wechat','guest'].includes(value.authMode) && ['loginReady','demoData','modelConfigured'].every(key => typeof value[key] === 'boolean')
}
async function waitHealthy(operations, previous) {
  for (let attempt = 0; attempt < 15; attempt++) {
    try { if (healthMatches(previous, await operations.health())) return } catch {}
    if (attempt < 14) await operations.sleep()
  }
  fail('重启后的健康状态发生变化或接口不可达。')
}
function ensureParents(filename, made) {
  const parent = path.dirname(filename)
  if (fs.existsSync(parent)) { directoryChain(parent); return }
  ensureParents(parent, made)
  fs.mkdirSync(parent, { mode:0o755 })
  made.push(parent)
}
function atomicWrite(filename, contents, stat) {
  const stage = path.join(path.dirname(filename), `.maintenance-stage-${randomBytes(12).toString('hex')}`)
  try {
    fs.writeFileSync(stage, contents, { flag:'wx', mode:0o600 })
    const owner = stat || fs.statSync(path.dirname(filename))
    if (process.platform !== 'win32') fs.chownSync(stage, owner.uid, owner.gid)
    fs.chmodSync(stage, stat ? stat.mode & 0o777 : 0o644)
    fs.renameSync(stage, filename)
  } finally { if (fs.existsSync(stage)) fs.unlinkSync(stage) }
}

// Only fixed code paths and the explicitly listed public USDA references are
// opened. No environment, user database, service config or existing backup.
export async function installMaintenanceUpdate({ packageDirectory, fixture } = {}) {
  const { target, backupParent, operations } = context(fixture)
  const delivery = loadPackage(packageDirectory)
  const plans = targetPlans(target, delivery.files)
  syntaxCheck(delivery.files)
  const lock = path.join(backupParent, '.maintenance-code-update.lock')
  let lockHandle
  try { lockHandle = fs.openSync(lock, 'wx', 0o600) } catch { fail('另一项维护更新正在执行，或有待检查的维护锁；未覆盖代码。') }
  try {
  await operations.isActive()
  const previous = await operations.health()
  if (!validHealth(previous) || await operations.adminStatus() !== 401) fail('原服务健康或管理员鉴权检查未通过，未覆盖代码。')
  const changes = plans.filter(plan => plan.changed)
  if (!changes.length) return { status:'unchanged', changedFiles:0, backup:null }
  plans.forEach(unchangedPlan)
  const backup = fs.mkdtempSync(path.join(backupParent, 'maintenance-code-backup-'))
  fs.chmodSync(backup, 0o700)
  const receipt = []
  for (const plan of changes) {
    if (plan.before !== undefined) {
      const saved = path.join(backup, ...plan.path.split('/'))
      fs.mkdirSync(path.dirname(saved), { recursive:true, mode:0o700 })
      fs.writeFileSync(saved, plan.before, { flag:'wx', mode:0o600 })
    }
    receipt.push({ path:plan.path, existed:plan.before !== undefined,
      ...(plan.stat ? { mode:plan.stat.mode & 0o777, uid:plan.stat.uid, gid:plan.stat.gid, sha256:sha256(plan.before) } : {}) })
  }
  fs.writeFileSync(path.join(backup, 'code-backup-manifest.json'), JSON.stringify({ update:delivery.manifest.id, files:receipt }, null, 2)+'\n', { flag:'wx', mode:0o600 })
  const applied = [], made = []
  try {
    // Re-check all old files after backups, before changing the first code file.
    plans.forEach(unchangedPlan)
    for (const plan of changes) {
      unchangedPlan(plan)
      ensureParents(plan.filename, made)
      atomicWrite(plan.filename, plan.contents, plan.stat)
      applied.push(plan)
    }
    await operations.restart()
    await waitHealthy(operations, previous)
    if (await operations.adminStatus() !== 401) fail('更新后未登录管理接口鉴权检查失败。')
    return { status:'updated', changedFiles:changes.length, backup }
  } catch {
    let restored = true
    for (const plan of applied.reverse()) {
      try {
        ordinaryFile(plan.filename)
        if (normalizedHash(fs.readFileSync(plan.filename)) !== plan.normalizedSha256) fail('文件在恢复期间被其他操作改变。')
        if (plan.before === undefined) fs.unlinkSync(plan.filename)
        else atomicWrite(plan.filename, plan.before, plan.stat)
      } catch { restored = false }
    }
    for (const directory of made.reverse()) {
      try { fs.rmdirSync(directory) } catch { restored = false }
    }
    if (applied.length) try {
      await operations.restart()
      await waitHealthy(operations, previous)
      if (await operations.adminStatus() !== 401) restored = false
    } catch { restored = false }
    fail(`${restored ? '更新检查失败，已恢复原代码。' : '自动恢复未完成，请保留现场并检查代码备份。'}代码备份：${backup}`)
  }
  } finally {
    fs.closeSync(lockHandle)
    fs.unlinkSync(lock)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 2) fail('安装器不接受路径覆盖或测试参数。')
    const result = await installMaintenanceUpdate({ packageDirectory:path.dirname(fileURLToPath(import.meta.url)) })
    console.log(result.status === 'unchanged' ? '代码已是本更新版本，健康与鉴权检查通过。' : `代码更新完成（${result.changedFiles} 个文件），健康与鉴权检查通过。`)
    if (result.backup) console.log(`原代码备份：${result.backup}`)
    console.log('本安装器未读取或改写密钥配置、数据库、Nginx和既有备份。')
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
