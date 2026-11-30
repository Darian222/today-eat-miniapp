import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { openDatabase, allRecipes, behaviorRows, defaultPreference } from '../src/database.js'
import { rankRecipes } from '../src/recommender.js'
const { accountConstraintViolation } = createRequire(import.meta.url)('../../utils/account-constraints.js')

// Scope-wide time cutoff per target prevents future events of other users from leaking in.
function temporalAttempt(rows, uid) {
  const positives = rows.filter(r => r.user_id === uid && (r.type === 'cook' || (r.type === 'favorite' && r.value === 1) || (r.type === 'rate' && r.value >= 4)))
    .sort((a,b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id)
  if (new Set(positives.map(r => r.recipe_id)).size < 4) return { excluded:'insufficientDistinctPositives' }
  const holdout = positives.at(-1)
  const cutoff = Date.parse(holdout.created_at)
  const train = rows.filter(r => Date.parse(r.created_at) < cutoff)
  const seen = new Set(train.filter(r => r.user_id === uid).map(r => r.recipe_id))
  if (seen.has(holdout.recipe_id)) return { excluded:'holdoutAlreadySeen' }
  return { split:{ train, holdout, seen, cutoff } }
}
export function splitTemporal(rows, uid) {
  return temporalAttempt(rows, uid).split || null
}
function seededRandom(seed) {
  let state = seed >>> 0
  return () => { state = (1664525 * state + 1013904223) >>> 0; return state / 4294967296 }
}
function evaluationOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('请显式选择模拟评估 { demoData: true } 或真实微信评估 { wechatAppId: 小程序AppID }。')
  const { demoData = false, wechatAppId, k = 5 } = options
  if (typeof demoData !== 'boolean') throw new Error('demoData 必须为布尔值。')
  if (!Number.isInteger(k) || k < 1 || k > 100) throw new Error('评估 k 必须为 1～100 的整数。')
  if (demoData && wechatAppId !== undefined) throw new Error('模拟评估不能同时指定真实小程序 AppID。')
  if (!demoData && (typeof wechatAppId !== 'string' || !/^wx[0-9a-f]{16}$/i.test(wechatAppId))) throw new Error('真实评估必须明确指定有效的小程序 AppID（--app-id=wx后跟16位十六进制字符），仅使用该小程序的微信账号反馈。')
  return { demoData, wechatAppId, k }
}
export function evaluate(db, options = {}) {
  const { demoData, wechatAppId, k } = evaluationOptions(options)
  const recipes = allRecipes(db)
  // A demo run never absorbs real users from a mixed database. A real run is
  // restricted to verified identities of one explicitly selected mini program.
  const rows = demoData ? db.prepare(`SELECT i.* FROM interactions i JOIN users u ON u.id=i.user_id
    WHERE u.is_demo=1 ORDER BY i.created_at,i.id`).all() : behaviorRows(db, false, wechatAppId)
  if (rows.some(row => !Number.isFinite(Date.parse(row.created_at)))) throw new Error('所选范围存在无效行为时间，未生成评估结果；请先核对原始记录。')
  const users = [...new Set(rows.map(r => r.user_id))]
  const preference = { ...defaultPreference(), avoidDays:0 }
  const excludedUsers = { insufficientDistinctPositives:0, holdoutAlreadySeen:0, holdoutUnavailable:0 }
  const splits = []
  for (const uid of users) {
    const attempt = temporalAttempt(rows,uid)
    if (attempt.excluded) { excludedUsers[attempt.excluded]++; continue }
    const recipe = recipes.find(recipe => recipe.id === attempt.split.holdout.recipe_id)
    if (!recipe || accountConstraintViolation(recipe,preference)) { excludedUsers.holdoutUnavailable++; continue }
    splits.push({ uid, split:attempt.split })
  }
  const results = []
  for (const algorithm of ['random','popularity','usercf','hybrid']) {
    let hits = 0, ndcg = 0, elapsedMs = 0, diversity = 0, collaborativeUsers = 0, fallbackUsers = 0
    const effectiveAlgorithms = {}
    const exposure = new Set()
    for (const { uid, split } of splits) {
      const started = performance.now()
      const calculation = rankRecipes({ recipes, excludeIds: [...split.seen], rows: split.train, userId: uid,
        preference, algorithm, at: split.cutoff, limit: k, random: seededRandom(uid) })
      const ranked = calculation.items
      elapsedMs += performance.now() - started
      effectiveAlgorithms[calculation.algorithm] = (effectiveAlgorithms[calculation.algorithm] || 0) + 1
      if (calculation.weights.cf > 0) collaborativeUsers++
      else if (algorithm === 'usercf' || algorithm === 'hybrid') fallbackUsers++
      ranked.forEach(r => exposure.add(r.id))
      const index = ranked.findIndex(r => r.id === split.holdout.recipe_id)
      if (index >= 0) { hits++; ndcg += 1 / Math.log2(index + 2) }
      diversity += ranked.length ? new Set(ranked.map(r => r.cuisine)).size / ranked.length : 0
    }
    const n = splits.length
    results.push({ algorithm, users: n, precisionAtK: n ? hits / (n * k) : null, recallAtK: n ? hits / n : null,
      ndcgAtK: n ? ndcg / n : null, coverage: n && recipes.length ? exposure.size / recipes.length : null,
      cuisineDiversity: n ? diversity / n : null, meanLatencyMs: n ? elapsedMs / n : null,
      collaborativeUsers, fallbackUsers, effectiveAlgorithms })
  }
  return { dataSource: demoData ? 'SYNTHETIC_DEMO_NOT_RESEARCH_EVIDENCE' : 'REAL_BEHAVIORS', k, eligibleUsers: splits.length,
    evaluationStatus:splits.length ? 'SAMPLES_AVAILABLE' : 'NO_ELIGIBLE_USERS',
    sampleDiagnostics:{ behaviorUsers:users.length, excludedUsers },
    dataScope: { identityType: demoData ? 'synthetic-demo' : 'wechat', appId: demoData ? null : wechatAppId,
      includesDemoUsers: demoData, includesLegacyGuests: false, behaviorUserCount: users.length,
      behaviorCount: rows.length, candidateRecipeCount: recipes.length },
    notices:[...(!splits.length ? ['没有满足留出条件的真实/模拟样本；所有效果指标均不可计算，不代表效果为零。'] : []),
      ...(splits.length && results.find(result => result.algorithm === 'usercf').collaborativeUsers === 0 ? ['本次UserCF全部采用热门回退，不能据此宣称验证了协同过滤效果。'] : []),
      '菜谱内容与上下架状态使用当前目录快照，不是历史时刻的目录复原；未评估大模型效果。'],
    protocol: '每用户留出最后一次正反馈；训练仅使用所选身份范围内该时刻之前的用户行为（同一时刻的事件也不进入训练）；留出必须为当前可推荐的未见项目；所有算法排除目标用户已见项目；随机基线固定种子；无大模型效果结论。', results }
}
function cliOptions(args) {
  let filename, wechatAppId, demoData = false
  for (const argument of args) {
    if (argument === '--demo' && !demoData) demoData = true
    else if (argument.startsWith('--database=') && filename === undefined) filename = argument.slice('--database='.length)
    else if (argument.startsWith('--app-id=') && wechatAppId === undefined) wechatAppId = argument.slice('--app-id='.length)
    else throw new Error('参数无效或重复；仅支持 --demo，或 --database=数据库路径 --app-id=小程序AppID。')
  }
  if (demoData && (filename !== undefined || wechatAppId !== undefined)) throw new Error('--demo 不能与 --database 或 --app-id 同时使用。')
  if (!demoData && (typeof filename !== 'string' || !filename.trim())) throw new Error('请明确选择 --demo（模拟流程验证），或 --database=数据库路径 --app-id=小程序AppID（真实微信行为评估）。')
  const options = evaluationOptions({ demoData, ...(wechatAppId === undefined ? {} : { wechatAppId }) })
  return { filename, options }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    // Deliberately do not import config or load .env: scope is an explicit CLI choice.
    const { filename, options } = cliOptions(process.argv.slice(2))
    const db = filename ? new DatabaseSync(filename, { readOnly: true }) : openDatabase(':memory:', true)
    try {
      // Pin catalog and behavior SELECTs to one read snapshot during this run.
      db.exec('PRAGMA query_only=ON; BEGIN DEFERRED')
      try { console.log(JSON.stringify(evaluate(db, options), null, 2)) } finally { db.exec('ROLLBACK') }
    } finally { db.close() }
  } catch (error) {
    console.error(`评估失败：${error.message}`)
    process.exitCode = 1
  }
}
