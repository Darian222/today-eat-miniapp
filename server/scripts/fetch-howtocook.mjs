import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const catalogRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../catalog/howtocook')
const repository = 'Anduin2017/HowToCook'
const headers = { 'User-Agent': 'TodayEatRecipeCatalog/1.0', Accept: 'application/vnd.github+json' }
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex')

async function request(url, json = false) {
  let lastError
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(45000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`)
      return json ? response.json() : response.text()
    } catch (error) {
      lastError = error
      if (attempt < 3) await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 750))
    }
  }
  throw lastError
}

export async function fetchCatalog({ revision = process.env.HOWTOCOOK_REVISION || 'master', concurrency = 8, directory = catalogRoot } = {}) {
  const targetDirectory = path.resolve(directory)
  await fs.mkdir(targetDirectory, { recursive: true })
  const commit = await request(`https://api.github.com/repos/${repository}/commits/${encodeURIComponent(revision)}`, true)
  const revisionSha = commit.sha
  const tree = await request(`https://api.github.com/repos/${repository}/git/trees/${revisionSha}?recursive=1`, true)
  if (tree.truncated) throw new Error('GitHub tree is truncated; refusing an incomplete inventory.')
  const sources = tree.tree.filter(item => item.type === 'blob' && /^dishes\/.+\.md$/i.test(item.path))
  const license = await request(`https://raw.githubusercontent.com/${repository}/${revisionSha}/LICENSE`)
  if (!license.includes('free and unencumbered software released into the public domain')) throw new Error('Unexpected upstream license; review required before import.')
  await fs.writeFile(path.join(targetDirectory, 'LICENSE.txt'), license)
  await fs.writeFile(path.join(targetDirectory, 'tree.json'), JSON.stringify({ revision: revisionSha, truncated: false, files: sources, repositoryFiles: tree.tree.filter(item => item.type === 'blob').map(item => ({ path: item.path, sha: item.sha })) }, null, 2) + '\n')
  let previous
  try { previous = JSON.parse(await fs.readFile(path.join(targetDirectory, 'download-manifest.json'), 'utf8')) } catch {}
  const cached = new Map(previous?.revision === revisionSha ? previous.files.map(file => [file.path, file]) : [])
  const inventory = new Array(sources.length)
  let cursor = 0, completed = 0
  const failures = []
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (;;) {
      const index = cursor++
      if (index >= sources.length) return
      const source = sources[index]
      const relative = source.path.replaceAll('\\', '/')
      if (!relative.startsWith('dishes/') || relative.split('/').includes('..')) throw new Error('Unsafe upstream path')
      const filename = path.join(targetDirectory, 'raw', ...relative.split('/'))
      const url = `https://raw.githubusercontent.com/${repository}/${revisionSha}/${relative.split('/').map(encodeURIComponent).join('/')}`
      try {
        let content
        // Reuse only files already known to belong to this exact commit.
        try {
          const prior = cached.get(relative)
          if (prior) {
            const candidate = await fs.readFile(filename, 'utf8')
            if (sha256(candidate) === prior.sha256 && prior.githubBlob === source.sha) content = candidate
          }
        } catch {}
        if (content === undefined) content = await request(url)
        await fs.mkdir(path.dirname(filename), { recursive: true })
        await fs.writeFile(filename, content)
        inventory[index] = { path: relative, githubBlob: source.sha, bytes: Buffer.byteLength(content), sha256: sha256(content), sourceUrl: `https://github.com/${repository}/blob/${revisionSha}/${relative.split('/').map(encodeURIComponent).join('/')}` }
      } catch (error) { failures.push({ path: relative, message: error.message }) }
      completed++
      if (completed % 50 === 0 || completed === sources.length) process.stdout.write(`Downloaded ${completed}/${sources.length}; failed ${failures.length}\n`)
    }
  }))
  const manifest = { repository: `https://github.com/${repository}`, revision: revisionSha, fetchedAt: new Date().toISOString(), license: 'Unlicense', licenseUrl: `https://github.com/${repository}/blob/${revisionSha}/LICENSE`, licenseSha256: sha256(license), upstreamMarkdownCount: sources.length, files: inventory.filter(Boolean), failures }
  await fs.writeFile(path.join(targetDirectory, 'download-manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  if (failures.length) throw new Error(`${failures.length} source files failed; download-manifest.json records every failure.`)
  return manifest
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const revisionArgument = process.argv.find(arg => arg.startsWith('--revision='))?.slice('--revision='.length)
  const directoryArgument = process.argv.find(arg => arg.startsWith('--directory='))?.slice('--directory='.length)
  fetchCatalog({ revision: revisionArgument || undefined, directory: directoryArgument || undefined }).then(manifest => console.log(JSON.stringify({ revision: manifest.revision, downloaded: manifest.files.length }))).catch(error => { console.error(error.message); process.exitCode = 1 })
}
