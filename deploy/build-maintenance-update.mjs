import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { releaseSourceFiles } from './build-admin-release.mjs'
import { auditScripts, publicReferenceFiles } from './ubuntu/install-maintenance-update.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sha256 = value => createHash('sha256').update(value).digest('hex')
const normalizedHash = value => sha256(value.toString('utf8').replace(/\r\n/g, '\n'))
const rel = (root, filename) => path.relative(root, filename).split(path.sep).join('/')
const tar = process.platform === 'win32' ? 'tar.exe' : 'tar'
const archives = [
  ['today-eat-admin-20261022-v2.zip', 'de32bb1f9cd1c1ab5c1d115f8ade493a571fbae3aa9d82e293eeb4971856d0a8'],
  ['admin-page-navigation-20261023.zip', '7bd3a2c50c8f2a81a7f1aabd70411841421eaf3472d7284721cd364c3d8f9e64'],
  ['admin-recipe-pagination-20261023.zip', 'a4d813c5151c72c43e02bf9849a0229c3bdbdb9d102733f448921a552f8bd404'],
  ['admin-recipe-split-20261023.zip', '7fa24ad175005660be75fa082edb26fa75007f79e7a920143434f759fe9d169f'],
  ['maintenance-deepseek-20261025.zip', '35a5ee1801632303cb6dec3958ee365e7db714e5e0b5c33d92db721264f64a18']
]
const readinessArchive = ['maintenance-readiness-20261025.zip', '454c62e00d6d1a512a64c60c484e69ef0a73c6cb588e6b28ef976eed033da539']
const trackedRevision = '274f537b268a71af40acd33c920a3b6b454773c1'
function command(program, args, root) {
  const result = spawnSync(program, args, { cwd:root, encoding:'utf8', windowsHide:true, maxBuffer:16*1024*1024 })
  if (result.error || result.status !== 0) throw new Error(`Cannot read reviewed deployment code using ${program}`)
  return result.stdout
}
function secretPath(value) { return /(?:^|\/)(?:\.env(?:\.|$)|data(?:\/|$)|backups?(?:\/|$))|\.(?:db|sqlite|sqlite3)(?:$|-)/i.test(value) }
export function maintenanceSourceFiles(root = projectRoot) {
  const selected = new Set(releaseSourceFiles(root).filter(filename => /^(?:server\/(?:src|public)\/|utils\/)/.test(rel(root,filename))))
  for (const name of auditScripts) selected.add(path.join(root, 'server/scripts', name))
  for (const name of publicReferenceFiles) selected.add(path.join(root, ...name.split('/')))
  // Audit scripts can reference shared CommonJS modules absent from the normal
  // request-serving dependency graph; include their dependencies transitively.
  const queue = [...selected].filter(filename => filename.endsWith('.js'))
  while (queue.length) {
    const filename = queue.pop(), source = fs.readFileSync(filename, 'utf8')
    for (const match of source.matchAll(/['"]((?:\.\.\/)*utils\/[^'"\n]+\.js|\.\/[^'"\n]+\.js)['"]/g)) {
      const dependency = path.resolve(path.dirname(filename), match[1]), relative = rel(root,dependency)
      if (!relative.startsWith('utils/')) continue
      if (!/^utils\/[a-z0-9-]+\.js$/.test(relative)) throw new Error('Unexpected shared dependency path')
      if (!selected.has(dependency)) { selected.add(dependency); queue.push(dependency) }
    }
  }
  for (const filename of selected) {
    const relative = rel(root,filename), stat = fs.lstatSync(filename)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || secretPath(relative)) throw new Error('Invalid maintenance source')
  }
  return [...selected].sort()
}
function minimumVariants(filename, source) {
  const variants = [source]
  if (filename === 'server/src/auth.js') {
    const expression = 'configuredToken.length < 24)', message = '管理员入口未启用，请配置至少24位 ADMIN_TOKEN'
    if (source.includes(expression) && source.includes(message)) for (const minimum of [10,9]) variants.push(source.replace(expression, `configuredToken.length < ${minimum})`)
      .replace(message, `管理员入口未启用，请配置至少${minimum}个字符的 ADMIN_TOKEN`))
  }
  if (filename === 'server/public/index.html' && source.includes('placeholder="输入管理员口令" required minlength="24"')) {
    for (const minimum of [10,9]) variants.push(source.replace('placeholder="输入管理员口令" required minlength="24"',
      `placeholder="输入管理员口令（至少${minimum}个字符）" required minlength="${minimum}"`))
  }
  return variants
}
export function knownDeploymentSources(root, wanted, { includeReadiness = false } = {}) {
  const known = new Map(wanted.map(filename => [filename, []])), firstRelease = new Set(), provenance = []
  const historicalArchives = includeReadiness ? [...archives, readinessArchive] : archives
  for (const [index, [name, expected]] of historicalArchives.entries()) {
    const archive = path.join(root, 'output/deploy', name)
    if (sha256(fs.readFileSync(archive)) !== expected) throw new Error(`Retained archive has changed: ${name}`)
    const listing = new Set(command(tar, ['-tf', archive], root).split(/\r?\n/).map(value => value.replace(/\\/g,'/')))
    for (const filename of wanted) {
      const entry = index === 0 || name.startsWith('maintenance-') ? filename : filename.startsWith('server/public/') ? filename.slice('server/'.length) : null
      if (!entry || !listing.has(entry)) continue
      known.get(filename).push(...minimumVariants(filename, command(tar, ['-xOf', archive, entry], root)))
      if (index === 0) firstRelease.add(filename)
    }
    provenance.push({ archive:name, sha256:expected })
  }
  const revision = command('git', ['rev-parse', 'HEAD'], root).trim()
  if (revision !== trackedRevision) throw new Error('Review the tracked Git baseline before building for a different revision')
  const tracked = new Set(command('git', ['ls-tree','-r','--name-only',revision], root).split(/\r?\n/))
  for (const filename of wanted) if (tracked.has(filename)) known.get(filename).push(...minimumVariants(filename, command('git', ['show',`${revision}:${filename}`], root)))
  const diagnostics = fs.readFileSync(path.join(root, 'output/deploy/enable-wechat-diagnostics-20261023.sh'), 'utf8')
  const encoded = /const desired = Buffer\.from\("([A-Za-z0-9+/=]+)"/.exec(diagnostics)?.[1]
  if (!encoded) throw new Error('Cannot inspect the retained WeChat diagnostic payload')
  if (known.has('server/src/wechat.js')) known.get('server/src/wechat.js').push(Buffer.from(encoded,'base64').toString('utf8'))
  return { known, firstRelease, provenance:[...provenance,{ gitRevision:revision },{ script:'enable-wechat-diagnostics-20261023.sh', sha256:sha256(diagnostics) }] }
}
export function maintenanceManifest(files, historical, id = 'maintenance-readiness-20261025') {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error('Invalid maintenance identifier')
  return { format:'today-eat-code-maintenance-v1', version:1, id, provenance:historical.provenance,
    files:files.map(file => {
      const next = normalizedHash(file.contents)
      return { path:file.path, sha256:sha256(file.contents), normalizedSha256:next,
        allowedInstalled:[...new Set([...(historical.known.get(file.path) || []).map(normalizedHash),next])],
        allowMissing:!historical.firstRelease.has(file.path) }
    }) }
}
export function buildMaintenanceUpdate({ root = projectRoot, outputDirectory = path.join(root,'output/deploy'), archive = true,
  archiveName = 'maintenance-readiness-20261025.zip', includeReadiness = false } = {}) {
  const historicalArchives = includeReadiness ? [...archives, readinessArchive] : archives
  if (!/^[a-z0-9-]+\.zip$/.test(archiveName) || historicalArchives.some(([name]) => name === archiveName)) throw new Error('Use a new, unique maintenance ZIP name')
  const archivePath = path.join(outputDirectory,archiveName), directoryName = archiveName.slice(0,-4)
  if (archive && fs.existsSync(archivePath)) throw new Error('Maintenance archive exists; do not overwrite a delivered update')
  const sources = maintenanceSourceFiles(root), payload = sources.map(filename => ({ path:rel(root,filename), contents:fs.readFileSync(filename) }))
  const historical = knownDeploymentSources(root, payload.map(file => file.path), { includeReadiness })
  const manifest = maintenanceManifest(payload,historical,directoryName)
  fs.mkdirSync(outputDirectory,{recursive:true})
  const stagingDirectory = fs.mkdtempSync(path.join(outputDirectory,'maintenance-build-'))
  for (const file of payload) {
    const destination = path.join(stagingDirectory,...file.path.split('/'))
    fs.mkdirSync(path.dirname(destination),{recursive:true})
    fs.writeFileSync(destination,file.contents,{flag:'wx'})
  }
  fs.copyFileSync(path.join(root,'deploy/ubuntu/install-maintenance-update.mjs'),path.join(stagingDirectory,'install-maintenance-update.mjs'),fs.constants.COPYFILE_EXCL)
  fs.writeFileSync(path.join(stagingDirectory,'maintenance-manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'})
  const releaseDate = /(?:^|-)(\d{4})(\d{2})(\d{2})(?:-|$)/.exec(directoryName)
  const releaseLabel = releaseDate ? `${releaseDate[1]}-${releaseDate[2]}-${releaseDate[3]}` : '2026-10-25'
  const upgradeNote = includeReadiness ? '支持原v2加已知补丁、maintenance-deepseek和maintenance-readiness-20261025版本升级。\n家庭后端启动会自动升级数据库至v7。部署前必须单独备份SQLite数据库并验证备份；本代码安装器仅负责代码回滚，不会自动恢复数据库。' : '支持原v2加已知补丁、以及已交付maintenance-deepseek版本升级。'
  fs.writeFileSync(path.join(stagingDirectory,'README.txt'),`${includeReadiness ? '家庭健康膳食' : '今天吃食'}维护更新（${releaseLabel}）\n\n用于现有 /opt/today-eat 部署，包含代码、5个审计脚本和明确列出的公开USDA参考。\n不包含.env、密钥、用户/菜谱数据库、依赖、服务配置或既有备份。原DeepSeek与微信配置保留。\n\n1. 将 ${archiveName} 上传到 /home/ubuntu。\n2. 在服务器终端执行：\n\ncd /home/ubuntu\nunzip -n ${archiveName} -d ${directoryName}\nsudo -n /opt/today-eat/runtime/current/bin/node /home/ubuntu/${directoryName}/install-maintenance-update.mjs\n\n安装器先完整检查包与已装代码版本，再备份变更代码；遇到未知版本停止，不要绕过检查。\n${upgradeNote}\n原代码备份位于 /opt/today-eat/maintenance-code-backup-*，仅管理员可读。\n重启、健康信息或未登录管理接口检查失败时恢复原代码。\n应用正常启动可能运行原有数据库初始化逻辑；本安装器不打开数据库或环境配置文件。\n\nDeepSeek已配置时无需再次设置。若尚未配置，可单独运行configure-deepseek-20261025.sh，在服务器终端私下输入Key。\n不要发送密钥、环境文件或数据库。\n`,{flag:'wx'})
  if (archive) {
    command(tar,['-a','-cf',archivePath,'-C',stagingDirectory,...fs.readdirSync(stagingDirectory)],root)
    const actual = command(tar,['-tf',archivePath],root).split(/\r?\n/).map(value=>value.replace(/\\/g,'/')).filter(value=>value&&!value.endsWith('/'))
    const expected = new Set([...payload.map(file=>file.path),'maintenance-manifest.json','install-maintenance-update.mjs','README.txt'])
    if (actual.length !== expected.size || actual.some(filename=>!expected.has(filename))) throw new Error('Archive contains unexpected files')
  }
  return { stagingDirectory, ...(archive?{archivePath,archiveSha256:sha256(fs.readFileSync(archivePath))}:{}), payloadFileCount:payload.length }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args=process.argv.slice(2)
  const names = args.filter(arg=>arg.startsWith('--name='))
  if (names.length > 1 || args.filter(arg=>arg==='--include-readiness').length > 1 ||
    args.some(arg=>arg!=='--include-readiness'&&!arg.startsWith('--name='))) throw new Error('Usage: node deploy/build-maintenance-update.mjs [--name=new-unique-maintenance.zip] [--include-readiness]')
  console.log(JSON.stringify(buildMaintenanceUpdate({ ...(names.length ? {archiveName:names[0].slice(7)} : {}),
    includeReadiness:args.includes('--include-readiness') }),null,2))
}
