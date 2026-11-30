import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { openDatabase, transaction } from '../server/src/database.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const catalogTables = {
  recipes: ['id', 'name', 'content', 'enabled', 'updated_at', 'deleted_at'],
  recipe_name_candidates: ['id', 'name', 'source_url', 'source_identity', 'source_name', 'status', 'recipe_id', 'created_at', 'updated_at']
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const relative = (root, filename) => path.relative(root, filename).split(path.sep).join('/')

function assertWithin(root, filename) {
  const rel = path.relative(root, filename)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error('Expected a path strictly inside the release directory')
}

function ordinaryFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const filename = path.join(directory, entry.name)
    if (entry.isSymbolicLink()) throw new Error(`Symlinks are not accepted: ${entry.name}`)
    if (entry.isDirectory()) return ordinaryFiles(filename)
    if (!entry.isFile()) throw new Error(`Not an ordinary file: ${entry.name}`)
    return [filename]
  }).sort()
}

// Never opens the source through openDatabase: that helper performs migrations.
// Only these two catalog tables are read; no user rows enter memory or the bundle.
export function createCatalogSnapshot(sourceFilename, targetFilename) {
  if (!fs.existsSync(sourceFilename)) throw new Error('Source catalog database is missing')
  if (path.resolve(sourceFilename) === path.resolve(targetFilename) || fs.existsSync(targetFilename)) throw new Error('Snapshot target must be a new database')
  fs.mkdirSync(path.dirname(targetFilename), { recursive: true })
  const source = new DatabaseSync(sourceFilename, { readOnly: true })
  let target
  try {
    source.exec('PRAGMA query_only=ON; BEGIN')
    const rows = {}
    for (const [table, columns] of Object.entries(catalogTables)) {
      const actualColumns = source.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name)
      if (actualColumns.length !== columns.length || columns.some(column => !actualColumns.includes(column))) throw new Error(`Unsupported catalog schema: ${table}`)
      rows[table] = source.prepare(`SELECT ${columns.join(',')} FROM ${table} ORDER BY id`).all()
    }
    target = openDatabase(targetFilename, false)
    transaction(target, () => {
      target.exec('DELETE FROM recipe_name_candidates; DELETE FROM recipes')
      for (const [table, columns] of Object.entries(catalogTables)) {
        const insert = target.prepare(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`)
        for (const row of rows[table]) insert.run(...columns.map(column => row[column]))
      }
    })
    const tableCounts = {}
    for (const { name } of target.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()) {
      if (!/^[a-z_]+$/.test(name)) throw new Error('Unexpected destination table name')
      tableCounts[name] = target.prepare(`SELECT COUNT(*) AS count FROM ${name}`).get().count
      if (!(name in catalogTables) && tableCounts[name] !== 0) throw new Error('Non-catalog data was generated')
    }
    for (const [table, columns] of Object.entries(catalogTables)) {
      const copied = target.prepare(`SELECT ${columns.join(',')} FROM ${table} ORDER BY id`).all()
      if (JSON.stringify(copied) !== JSON.stringify(rows[table])) throw new Error(`Catalog preservation check failed: ${table}`)
    }
    const recipeCounts = target.prepare(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN enabled=1 AND deleted_at IS NULL THEN 1 ELSE 0 END) AS enabled,
      SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS trashed FROM recipes`).get()
    if (target.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' || target.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Snapshot database integrity failed')
    target.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE')
    source.exec('COMMIT')
    return { tableCounts, recipeCounts }
  } finally {
    target?.close()
    source.close()
  }
}

const requiredUbuntuFiles = ['install-runtime.sh', 'install-service.sh', 'enable-miniapp-api.sh', 'configure-wechat-login.sh', 'today-eat-admin.service', 'README.md']

export function releaseSourceFiles(root = projectRoot) {
  const files = [
    ...ordinaryFiles(path.join(root, 'server/src')).filter(file => file.endsWith('.js')),
    ...ordinaryFiles(path.join(root, 'server/public')).filter(file => /\.(?:js|css|html)$/.test(file)),
    path.join(root, 'server/package.json'),
    path.join(root, 'server/catalog/nutrition-reference/references.json'),
    path.join(root, 'deploy/nginx/admin.darianhome.cn.conf.example'),
    ...requiredUbuntuFiles.map(file => path.join(root, 'deploy/ubuntu', file))
  ]
  // Include only shared CommonJS modules referenced by the server, transitively.
  const queue = files.filter(file => file.endsWith('.js'))
  const seen = new Set(files)
  while (queue.length) {
    const filename = queue.pop()
    const contents = fs.readFileSync(filename, 'utf8')
    const literals = [...contents.matchAll(/['"]((?:\.\.\/)*utils\/[^'"\n]+\.js|\.\/[^'"\n]+\.js)['"]/g)]
    for (const match of literals) {
      const dependency = path.resolve(path.dirname(filename), match[1])
      const rel = relative(root, dependency)
      if (!rel.startsWith('utils/')) continue
      if (!/^utils\/[a-z0-9-]+\.js$/.test(rel)) throw new Error('Unexpected shared module path')
      if (!seen.has(dependency)) { seen.add(dependency); files.push(dependency); queue.push(dependency) }
    }
  }
  for (const filename of files) {
    const rel = relative(root, filename)
    if (!fs.lstatSync(filename).isFile() || fs.lstatSync(filename).isSymbolicLink() || /(^|\/)\.env(?:\.|$)/i.test(rel)) throw new Error('Invalid release source file')
  }
  return [...new Set(files)].sort()
}

export function buildRelease({ root = projectRoot, outputDirectory = path.join(root, 'output/deploy'), archiveName = 'today-eat-admin-20261022.zip', archive = true } = {}) {
  if (!/^[a-z0-9-]+\.zip$/.test(archiveName)) throw new Error('Invalid ZIP name')
  const sources = releaseSourceFiles(root)
  fs.mkdirSync(outputDirectory, { recursive: true })
  const archivePath = path.join(outputDirectory, archiveName)
  if (archive && fs.existsSync(archivePath)) throw new Error('ZIP already exists; choose a new --name instead of overwriting it')
  const stagingDirectory = fs.mkdtempSync(path.join(outputDirectory, 'build-'))
  for (const source of sources) {
    const target = path.join(stagingDirectory, relative(root, source))
    assertWithin(stagingDirectory, target)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL)
  }
  const catalog = createCatalogSnapshot(path.join(root, 'server/data/recipes.db'), path.join(stagingDirectory, 'server/data/recipes.db'))
  const payloadFiles = ordinaryFiles(stagingDirectory).map(filename => ({ path: relative(stagingDirectory, filename), bytes: fs.statSync(filename).size, sha256: sha256(fs.readFileSync(filename)) }))
  const manifest = { version: 1, catalog, files: payloadFiles }
  fs.writeFileSync(path.join(stagingDirectory, 'release-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' })
  if (archive) {
    const result = spawnSync('tar.exe', ['-a', '-cf', archivePath, '-C', stagingDirectory, 'server', 'utils', 'deploy', 'release-manifest.json'], { windowsHide: true, encoding: 'utf8' })
    if (result.status !== 0) throw new Error(`ZIP creation failed: ${(result.stderr || result.error?.message || '').slice(0, 400)}`)
    const list = spawnSync('tar.exe', ['-tf', archivePath], { windowsHide: true, encoding: 'utf8' })
    if (list.status !== 0) throw new Error('Cannot inspect the ZIP')
    const expected = new Set([...payloadFiles.map(file => file.path), 'release-manifest.json'])
    const actual = list.stdout.split(/\r?\n/).map(file => file.replace(/\\/g, '/')).filter(file => file && !file.endsWith('/'))
    if (actual.length !== expected.size || actual.some(file => !expected.has(file))) throw new Error('ZIP payload differs from the reviewed manifest')
  }
  return { stagingDirectory, ...(archive ? { archivePath, archiveSha256: sha256(fs.readFileSync(archivePath)) } : {}), catalog, payloadFileCount: payloadFiles.length }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2)
  if (args.some(arg => !arg.startsWith('--name=')) || args.length > 1) throw new Error('Usage: node deploy/build-admin-release.mjs [--name=today-eat-admin-YYYYMMDD.zip]')
  const result = buildRelease({ ...(args[0] ? { archiveName: args[0].slice(7) } : {}) })
  console.log(JSON.stringify(result, null, 2))
}
