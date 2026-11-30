const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const MAX_SOURCE_BYTES = 2 * 1024 * 1024

function packageCandidates() {
  const project = JSON.parse(fs.readFileSync(path.join(ROOT, 'project.config.json'), 'utf8'))
  const options = project.packOptions || {}
  assert.deepEqual(options.include || [], [], 'Update the local estimator before using packOptions.include overrides')
  const rules = (options.ignore || []).map(rule => {
    assert.ok(['file', 'folder'].includes(rule.type), `Unsupported package exclusion: ${rule.type}`)
    const value = rule.value.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/$/, '').toLowerCase()
    assert.ok(value && !value.startsWith('/') && !value.split('/').includes('..'), 'Package exclusions must be relative paths')
    return { type: rule.type, value }
  })
  const sourceRoot = path.resolve(ROOT, project.miniprogramRoot || '.')
  assert.ok(sourceRoot === ROOT || sourceRoot.startsWith(ROOT + path.sep), 'Miniapp source root must stay within this project')
  const ignored = (relative, isDirectory) => {
    const target = relative.toLowerCase()
    return rules.some(rule => rule.type === 'folder'
      ? (isDirectory && target === rule.value) || target.startsWith(rule.value + '/')
      : !isDirectory && target === rule.value)
  }
  const files = new Map()
  function walk(directory, relativeDirectory = '') {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const relative = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name
      if (ignored(relative, entry.isDirectory())) continue
      assert.ok(!/^\.env(?:\.|$)/i.test(entry.name), `Private environment file must not enter the package: ${relative}`)
      assert.ok(!entry.isSymbolicLink(), `Cannot estimate a package containing a symbolic link: ${relative}`)
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory()) walk(absolute, relative)
      else if (entry.isFile()) files.set(relative, { absolute, bytes: fs.statSync(absolute).size })
    }
  }
  walk(sourceRoot)
  return files
}

function assertPackaged(files, relative, reason) {
  assert.ok(relative && !relative.startsWith('../') && !path.posix.isAbsolute(relative), `${reason}: invalid package path ${relative}`)
  assert.ok(files.has(relative), `${reason}: ${relative} is missing or excluded from the package`)
}

test('local candidate source estimate stays below 2 MiB (not a WeChat compiled package measurement)', t => {
  const files = packageCandidates()
  const bytes = [...files.values()].reduce((sum, file) => sum + file.bytes, 0)
  t.diagnostic(`${files.size} candidate files, ${bytes} raw bytes; verify the actual package in WeChat Developer Tools`)
  assert.ok(bytes > 0 && bytes < MAX_SOURCE_BYTES, `Local source candidates use ${bytes} bytes; budget is below ${MAX_SOURCE_BYTES} bytes`)
})

test('local package candidates retain registered pages, navigation assets and literal runtime dependencies', t => {
  const files = packageCandidates()
  for (const entry of ['app.js', 'app.json', 'app.wxss']) assertPackaged(files, entry, 'Application entry')
  const app = JSON.parse(fs.readFileSync(files.get('app.json').absolute, 'utf8'))
  assert.ok(Array.isArray(app.pages) && app.pages.length > 0, 'At least one application page must be registered')
  const pages = [...app.pages]
  for (const subpackage of app.subPackages || app.subpackages || []) {
    for (const page of subpackage.pages || []) pages.push(path.posix.join(subpackage.root, page))
  }
  assert.ok(pages.includes(app.entryPagePath || app.pages[0]), 'The entry page must be registered')
  for (const page of pages) {
    for (const extension of ['js', 'json', 'wxml', 'wxss']) assertPackaged(files, `${page}.${extension}`, 'Registered page')
  }
  if (app.sitemapLocation) assertPackaged(files, app.sitemapLocation, 'Application sitemap')
  for (const tab of app.tabBar?.list || []) {
    assert.ok(app.pages.includes(tab.pagePath), `Tab page must be registered in the main package: ${tab.pagePath}`)
    for (const key of ['iconPath', 'selectedIconPath']) if (tab[key]) assertPackaged(files, tab[key], 'Tab bar icon')
  }
  let dependencyCount = 0
  for (const [relative, file] of files) {
    if (relative.endsWith('.js')) {
      const source = fs.readFileSync(file.absolute, 'utf8')
      for (const match of source.matchAll(/\brequire\s*\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g)) {
        const dependency = path.posix.normalize(path.posix.join(path.posix.dirname(relative), match[2]))
        const resolutions = path.posix.extname(dependency) ? [dependency] :
          [dependency, `${dependency}.js`, `${dependency}.json`, `${dependency}/index.js`, `${dependency}/index.json`]
        const resolved = resolutions.find(candidate => files.has(candidate))
        assert.ok(resolved, `${relative} requires ${match[2]}, but no packaged module resolves it`)
        assertPackaged(files, resolved, `Dependency of ${relative}`)
        dependencyCount++
      }
    } else if (relative.endsWith('.wxss')) {
      const source = fs.readFileSync(file.absolute, 'utf8')
      for (const match of source.matchAll(/@import\s+(['"])([^'"]+)\1\s*;/g)) {
        const dependency = match[2].startsWith('/') ? match[2].slice(1) :
          path.posix.normalize(path.posix.join(path.posix.dirname(relative), match[2]))
        assertPackaged(files, dependency, `Style import in ${relative}`)
        dependencyCount++
      }
    }
  }
  t.diagnostic(`${pages.length} pages and ${dependencyCount} literal JavaScript/style dependencies are present in the candidate package`)
})
