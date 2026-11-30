// Read-only server acceptance. CLI paths are fixed; no credentials or raw model
// responses are included in the report. Tests inject operations without a server.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'

const installedRoot = '/opt/today-eat/app'
const installedDatabase = '/opt/today-eat/data/recipes.db'
const installedAppId = 'wx2906ad82d28162e7'
const record = value => value && typeof value === 'object' && !Array.isArray(value)
const nonnegative = value => Number.isSafeInteger(value) && value >= 0

export async function collectDeploymentAcceptance(operations) {
  const report = {
    version: 1, createdAt: new Date().toISOString(),
    automatedChecksPassed: false, fullAcceptanceComplete: false,
    checks: {},
    pending: ['微信真实登录与跨设备恢复', '微信开发者工具实际编译包大小及真机交互', '真实用户实验设计、采集与效果结论', '待补菜谱配方及营养/过敏原逐道人工复核'],
    modelRequestLimit: 5, realUserDataSentToModel: false
  }
  async function check(name, run, validate, sanitize = value => value) {
    try {
      const value = await run()
      if (!validate(value)) throw new Error('invalid_check_result')
      report.checks[name] = { passed: true, ...sanitize(value) }
      return true
    } catch {
      report.checks[name] = { passed: false, category: 'check_failed_details_not_exported' }
      return false
    }
  }
  const healthy = await check('service', operations.health, value => value?.ok === true && value.modelConfigured === true &&
    value.authMode === 'wechat' && value.loginReady === true && value.demoData === false && nonnegative(value.recipeCount),
  value => ({ recipeCount: value.recipeCount, modelConfigured: true, authMode: 'wechat', loginReady: true, demoData: false }))
  await check('anonymousAdminDenied', operations.adminStatus, value => value === 401, value => ({ status: value }))
  await check('anonymousUserDenied', operations.userStatus, value => value === 401, value => ({ status: value }))
  await check('recipeReadiness', operations.readiness, value => ['summary', 'enabledSummary'].every(key => record(value?.[key]) &&
    ['total', 'nutritionUsable', 'nutritionReviewed', 'allergenReviewNeeded', 'needsHumanReview'].every(field => nonnegative(value[key][field]))),
  value => ({ summary: value.summary, enabledSummary: value.enabledSummary }))
  await check('evaluation', operations.evaluate, value => value?.dataSource === 'REAL_BEHAVIORS' && value.dataScope?.identityType === 'wechat' &&
    value.dataScope?.appId === installedAppId && value.dataScope?.includesDemoUsers === false && value.dataScope?.includesLegacyGuests === false &&
    nonnegative(value.eligibleUsers), value => ({ eligibleUsers: value.eligibleUsers,
    researchEvidence: 'requires_real_user_study_review', dataScope: value.dataScope,
    sampleDiagnostics: value.sampleDiagnostics, notices: value.notices,
    metrics: (value.results || []).map(result => Object.fromEntries(['algorithm', 'users', 'precisionAtK', 'recallAtK', 'ndcgAtK',
      'coverage', 'cuisineDiversity', 'collaborativeUsers', 'fallbackUsers', 'effectiveAlgorithms'].map(key => [key, result[key]]))),
    status: value.eligibleUsers > 0 ? 'metrics_available_for_review' : 'insufficient_eligible_users' }))
  // A broken service is diagnosed first; no billable probes are sent in that case.
  if (healthy) {
    await check('anonymousAssistantModel', operations.assistantModel, value => value === true, () => ({ calls: 3, database: 'memory_only' }))
    await check('anonymousNutritionModel', operations.nutritionModel, value => value === true, () => ({ calls: 2, database: 'memory_only' }))
  } else {
    for (const key of ['anonymousAssistantModel', 'anonymousNutritionModel']) report.checks[key] = { passed: false, skipped: true, category: 'service_not_ready' }
  }
  report.automatedChecksPassed = Object.values(report.checks).every(check => check.passed)
  return report
}

function runFixedModelScript(name) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(installedRoot, 'server/scripts', name)], {
      cwd: path.join(installedRoot, 'server'), env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
    })
    let stdout = '', exceeded = false, timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 90000)
    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8')
      if (stdout.length > 65536) { exceeded = true; child.kill('SIGKILL') }
    })
    // Driver/provider details are intentionally discarded, never echoed.
    child.stderr.on('data', () => {})
    child.on('error', () => { clearTimeout(timer); resolve(false) })
    child.on('close', code => {
      clearTimeout(timer)
      if (code !== 0 || exceeded || timedOut) return resolve(false)
      const lines = stdout.trim().split(/\r?\n/)
      if (name === 'verify-model.js') {
        try {
          const result = JSON.parse(lines.at(-1))
          return resolve(result.passed === true && result.checksPassed === 3 && result.checksTotal === 3 && result.calls === 3 && result.database === 'memory_only')
        } catch { return resolve(false) }
      }
      try {
        const results = lines.filter(line => line.startsWith('{')).map(line => JSON.parse(line))
        resolve(results.length === 2 && results.every(result => result.passed === true && result.mode === 'model') && lines.at(-1).startsWith('PASS:'))
      } catch { resolve(false) }
    })
  })
}

async function localRequest(route, json = false) {
  const response = await fetch(`http://127.0.0.1:3000${route}`, { redirect: 'error', signal: AbortSignal.timeout(5000) })
  if (!json) { await response.body?.cancel(); return response.status }
  if (response.status !== 200) throw new Error('health_status')
  return response.json()
}

async function main() {
  if (process.platform !== 'linux' || process.getuid?.() !== 0 || process.argv.length !== 2) throw new Error('root_linux_fixed_paths_required')
  const ordinary = filename => {
    const stat = fs.lstatSync(filename)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('ordinary_file_required')
  }
  for (const name of ['audit-recipe-readiness.js', 'evaluate.js', 'verify-model.js', 'verify-nutrition-ai.js']) ordinary(path.join(installedRoot, 'server/scripts', name))
  ordinary(installedDatabase)
  // The shell command uses Node --env-file; this script never prints the env.
  if (process.env.WECHAT_APP_ID !== installedAppId) throw new Error('app_id_mismatch')
  console.log('开始只读验收：检查服务鉴权、统计菜谱缺口及本小程序反馈；随后最多发送5次固定匿名模型请求。')
  console.log('模型请求仅使用测试样例，可能产生少量调用费用；真机操作和真实用户实验仍需单独验收。')
  const { readRecipeDatabase, auditRecipeReadiness } = await import(pathToFileURL(path.join(installedRoot, 'server/scripts/audit-recipe-readiness.js')))
  const { evaluate } = await import(pathToFileURL(path.join(installedRoot, 'server/scripts/evaluate.js')))
  const { DatabaseSync } = await import('node:sqlite')
  const report = await collectDeploymentAcceptance({
    health: () => localRequest('/api/health', true), adminStatus: () => localRequest('/api/admin/stats'), userStatus: () => localRequest('/api/me'),
    readiness: () => auditRecipeReadiness(readRecipeDatabase(installedDatabase)),
    evaluate: () => {
      const db = new DatabaseSync(installedDatabase, { readOnly: true })
      try {
        db.exec('PRAGMA query_only=ON; BEGIN DEFERRED')
        try { return evaluate(db, { wechatAppId: installedAppId }) } finally { db.exec('ROLLBACK') }
      } finally { db.close() }
    },
    assistantModel: () => { console.log('正在验证需求识别、推荐解释、菜谱问答（3次匿名请求）…'); return runFixedModelScript('verify-model.js') },
    nutritionModel: () => { console.log('正在验证身体描述识别和搭配解释（2次匿名请求）…'); return runFixedModelScript('verify-nutrition-ai.js') }
  })
  const directory = fs.mkdtempSync('/opt/today-eat/acceptance-')
  fs.chmodSync(directory, 0o700)
  const filename = path.join(directory, 'summary.json')
  fs.writeFileSync(filename, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify(report, null, 2))
  console.log(`验收摘要已保存：${filename}（仅管理员可读）`)
  if (!report.automatedChecksPassed) process.exitCode = 1
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(() => {
    console.error('验收未完成：请确认已安装最新维护包、使用指定服务器Node和私有环境文件；未输出配置或驱动错误。')
    process.exitCode = 1
  })
}
