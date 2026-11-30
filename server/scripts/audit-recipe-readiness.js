import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { auditRecipeReadiness } from '../src/recipe-readiness.js'
export { auditRecipeReadiness }

const text = value => typeof value === 'string' && Boolean(value.trim())
const record = value => value && typeof value === 'object' && !Array.isArray(value)

export function readRecipeDatabase(filename) {
  if (!text(filename) || filename === ':memory:' || !fs.statSync(filename).isFile()) throw new Error('须显式提供已存在的菜谱数据库文件')
  const db = new DatabaseSync(filename, { readOnly: true })
  try {
    return db.prepare('SELECT id, name, content, enabled FROM recipes WHERE deleted_at IS NULL ORDER BY id').all().map(row => {
      let content
      try { content = JSON.parse(row.content) } catch { throw new Error('菜谱记录的JSON无效；未输出原始内容') }
      if (!record(content)) throw new Error('菜谱记录须为JSON对象')
      return { ...content, id: row.id, name: row.name, enabled: Boolean(row.enabled) }
    })
  } finally { db.close() }
}

export function parseAuditArguments(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true }
  const options = {}
  for (let index = 0; index < args.length; index++) {
    const match = args[index].match(/^(--database|--catalog)(?:=(.*))?$/)
    if (!match) throw new Error('仅支持 --database 路径 或 --catalog 路径，且须二选一')
    const value = match[2] === undefined ? args[++index] : match[2]
    if (!text(value) || value.startsWith('--') || options[match[1]]) throw new Error('输入路径缺失或重复')
    options[match[1]] = value
  }
  if (Object.keys(options).length !== 1) throw new Error('须显式指定且仅指定一个 --database 或 --catalog；不会自动读取正式数据库')
  return options
}

const usage = '用法：node server/scripts/audit-recipe-readiness.js --catalog 公开菜谱JSON路径 | --database 菜谱数据库路径'
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseAuditArguments(process.argv.slice(2))
    if (options.help) console.log(usage)
    else {
      let recipes
      if (options['--database']) recipes = readRecipeDatabase(path.resolve(options['--database']))
      else {
        const catalog = JSON.parse(fs.readFileSync(path.resolve(options['--catalog']), 'utf8'))
        recipes = Array.isArray(catalog) ? catalog : catalog.items
      }
      console.log(JSON.stringify(auditRecipeReadiness(recipes), null, 2))
    }
  } catch {
    // Do not reflect arbitrary file contents, private paths or driver errors.
    console.error(JSON.stringify({ ok: false, error: '输入参数、文件格式或菜谱数据库不符合要求；未写入任何资料', usage }))
    process.exitCode = 1
  }
}
