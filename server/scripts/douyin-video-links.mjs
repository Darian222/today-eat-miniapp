import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { checkedDatabasePath } from './import-howtocook.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const defaultDb = path.join(projectRoot, 'server/data/recipes.db')
const defaultLinks = path.join(projectRoot, 'output/douyin-videos-20261123/video-links.json')

const VIDEO_LINK_ALLOWED_HOSTS = ['douyin.com', 'iesdouyin.com', 'bilibili.com']
const MAX_LINKS_PER_RECIPE = 5

function allowedVideoHost(hostname) {
  const root = hostname.replace(/^www\./, '')
  return VIDEO_LINK_ALLOWED_HOSTS.some(allowed => root === allowed || root.endsWith(`.${allowed}`))
}

function parseArgs(argv) {
  const args = { apply: false }
  for (const arg of argv) {
    if (arg === '--apply') args.apply = true
    else if (arg.startsWith('--db=')) args.db = arg.slice('--db='.length)
    else if (arg.startsWith('--links=')) args.links = arg.slice('--links='.length)
    else if (arg.startsWith('--out=')) args.out = arg.slice('--out='.length)
  }
  return args
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function normalizeHost(url) {
  try { return new URL(url).hostname } catch { return null }
}

function validateLink(link, recipeById, problems) {
  if (!link || typeof link !== 'object') { problems.push('链接条目不是对象'); return false }
  const id = Number(link.recipeId)
  if (!Number.isInteger(id) || !recipeById.has(id)) { problems.push(`recipeId ${link.recipeId} 不在已上架菜谱中`); return false }
  const recipe = recipeById.get(id)
  if (recipe.name !== link.recipeName) { problems.push(`菜谱编号 ${id} 名称不匹配：库内「${recipe.name}」，映射「${link.recipeName}」`); return false }
  if (typeof link.title !== 'string' || !link.title.trim() || link.title.length > 120) { problems.push(`菜谱 ${id} 视频标题缺失或超长`); return false }
  if (typeof link.url !== 'string' || link.url.length > 2000) { problems.push(`菜谱 ${id} 视频链接缺失或超长`); return false }
  let url
  try { url = new URL(link.url) } catch { problems.push(`菜谱 ${id} 视频链接无法解析`); return false }
  if (url.protocol !== 'https:' || !allowedVideoHost(url.hostname)) { problems.push(`菜谱 ${id} 视频链接不是允许平台的 HTTPS 地址：${url.hostname}`); return false }
  if (link.likeCount !== undefined && (!Number.isInteger(link.likeCount) || link.likeCount < 0)) { problems.push(`菜谱 ${id} 点赞数非法`); return false }
  if (link.commentCount !== undefined && (!Number.isInteger(link.commentCount) || link.commentCount < 0)) { problems.push(`菜谱 ${id} 评论数非法`); return false }
  return true
}

function loadRecipes(db) {
  const rows = db.prepare('SELECT id,name,content,enabled,deleted_at FROM recipes WHERE enabled=1 AND deleted_at IS NULL ORDER BY id').all()
  const byId = new Map()
  for (const row of rows) byId.set(row.id, { id: row.id, name: row.name, content: JSON.parse(row.content) })
  return byId
}

function planMerge(recipeById, linksDoc) {
  const links = Array.isArray(linksDoc.links) ? linksDoc.links : []
  const problems = []
  const byRecipe = new Map()
  const seenUrl = new Set()
  for (const link of links) {
    if (!validateLink(link, recipeById, problems)) continue
    const recipe = recipeById.get(link.recipeId)
    const existing = Array.isArray(recipe.content.videoLinks) ? recipe.content.videoLinks : []
    const existingUrls = new Set(existing.map(item => item.url))
    if (existingUrls.has(link.url)) continue
    if (seenUrl.has(link.url)) { problems.push(`链接重复：${link.url}`); continue }
    seenUrl.add(link.url)
    const list = byRecipe.get(link.recipeId) || []
    list.push(link)
    byRecipe.set(link.recipeId, list)
  }
  for (const [id, list] of byRecipe) {
    const existing = Array.isArray(recipeById.get(id).content.videoLinks) ? recipeById.get(id).content.videoLinks : []
    if (existing.length + list.length > MAX_LINKS_PER_RECIPE) problems.push(`菜谱 ${id} 视频链接合并后超过 ${MAX_LINKS_PER_RECIPE} 条`)
  }
  const changes = [...byRecipe.entries()].map(([id, list]) => ({ id, name: recipeById.get(id).name, links: list.slice(0, MAX_LINKS_PER_RECIPE) }))
  return { problems, changes, totalLinks: links.length, matchedRecipes: changes.length }
}

function backupDatabase(db, stamp) {
  const backupDirectory = path.join(projectRoot, 'server/data/backups')
  fs.mkdirSync(backupDirectory, { recursive: true })
  if (!fs.realpathSync(backupDirectory).startsWith(fs.realpathSync(projectRoot))) throw new Error('备份目录解析到项目外')
  const backupPath = path.join(backupDirectory, `before-douyin-videos-${stamp}-${crypto.randomBytes(5).toString('hex')}.db`)
  db.prepare('VACUUM INTO ?').run(backupPath)
  const backup = new DatabaseSync(backupPath, { readOnly: true })
  try {
    if (backup.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('SQLite 备份完整性校验失败')
  } finally { backup.close() }
  return backupPath
}

function cmdList(args) {
  const dbPath = checkedDatabasePath(args.db || defaultDb)
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const byId = loadRecipes(db)
    const items = [...byId.values()].map(({ id, name, content }) => ({
      id, name, cuisine: content.cuisine || '', mealRole: content.mealRole || '',
      existingVideoLinks: Array.isArray(content.videoLinks) ? content.videoLinks.length : 0
    }))
    const out = path.resolve(args.out || path.join(projectRoot, 'output/douyin-videos-20261123/recipes-enabled.json'))
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), count: items.length, items }, null, 2) + '\n')
    return { mode: 'list', out, count: items.length }
  } finally { db.close() }
}

function cmdValidate(args) {
  const dbPath = checkedDatabasePath(args.db || defaultDb)
  const linksPath = path.resolve(args.links || defaultLinks)
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const plan = planMerge(loadRecipes(db), readJson(linksPath))
    return { mode: 'validate', databasePath: dbPath, linksPath, ...plan }
  } finally { db.close() }
}

function cmdMerge(args) {
  const dbPath = checkedDatabasePath(args.db || defaultDb)
  const linksPath = path.resolve(args.links || defaultLinks)
  const db = new DatabaseSync(dbPath, { readOnly: !args.apply })
  let backupPath = null
  try {
    const plan = planMerge(loadRecipes(db), readJson(linksPath))
    if (plan.problems.length) return { mode: args.apply ? 'aborted' : 'dry-run', databasePath: dbPath, ...plan }
    if (!args.apply) return { mode: 'dry-run', databasePath: dbPath, ...plan }
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
    backupPath = backupDatabase(db, stamp)
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const change of plan.changes) {
        const row = db.prepare('SELECT content FROM recipes WHERE id=?').get(change.id)
        const content = JSON.parse(row.content)
        const existing = Array.isArray(content.videoLinks) ? content.videoLinks : []
        const incoming = change.links.map(link => ({
          platform: link.platform || '抖音',
          title: link.title.trim(),
          url: link.url,
          ...(link.author ? { author: link.author } : {}),
          ...(link.likeCount !== undefined ? { likeCount: link.likeCount } : {}),
          ...(link.commentCount !== undefined ? { commentCount: link.commentCount } : {}),
          ...(link.publishedAt ? { publishedAt: link.publishedAt } : {}),
          ...(link.query ? { query: link.query } : {}),
          source: link.source || 'douyin-search'
        }))
        const seenUrls = new Set(existing.map(link => link.url))
        const merged = [...existing]
        for (const link of incoming) {
          if (!seenUrls.has(link.url)) {
            seenUrls.add(link.url)
            merged.push(link)
          }
        }
        content.videoLinks = merged.slice(0, MAX_LINKS_PER_RECIPE)
        db.prepare('UPDATE recipes SET content=?, updated_at=? WHERE id=?').run(JSON.stringify(content), new Date().toISOString(), change.id)
      }
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    const result = { mode: 'apply', databasePath: dbPath, backupPath, ...plan }
    fs.writeFileSync(backupPath.replace(/\.db$/, '-douyin-videos.json'), JSON.stringify({ ...result, completedAt: new Date().toISOString() }, null, 2) + '\n')
    return result
  } finally { db.close() }
}

const command = process.argv[2]
const args = parseArgs(process.argv.slice(3))
const result = command === 'list' ? cmdList(args) : command === 'validate' ? cmdValidate(args) : command === 'merge' ? cmdMerge(args) : null
if (!result) {
  console.error('用法: node scripts/douyin-video-links.mjs list|validate|merge [--db=...] [--links=...] [--out=...] [--apply]')
  process.exit(2)
}
console.log(JSON.stringify(result, null, 2))
