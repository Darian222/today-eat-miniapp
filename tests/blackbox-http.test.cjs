// Public HTTP contracts only: no application imports, database inspection,
// implementation mocks, or access to the developer's real data/configuration.
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { mkdtemp, rm } = require('node:fs/promises')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const path = require('node:path')
const os = require('node:os')

const ROOT = path.resolve(__dirname, '..')
const admin = `blackbox-${randomBytes(24).toString('hex')}`
async function launch(database, authMode = 'guest') {
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: path.join(ROOT, 'server'), windowsHide: true,
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', DATABASE_PATH: database,
      ADMIN_TOKEN: admin, AUTH_MODE: authMode, DEMO_DATA: 'false', TRUSTED_PROXIES: '',
      WECHAT_APP_ID: '', WECHAT_APP_SECRET: '', LLM_BASE_URL: '', LLM_API_KEY: '', LLM_MODEL: '', CORS_ORIGIN: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const base = await new Promise((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error('Isolated server startup timed out')) }, 15000)
    child.stdout.on('data', chunk => {
      output += chunk.toString()
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/)
      if (match) { clearTimeout(timer); resolve(match[0]) }
    })
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`Isolated server exited: ${code}`)) })
    child.stderr.resume()
  })
  return { base, async stop() {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit'); child.kill(); await exited
  } }
}
async function request(server, route, { method = 'GET', token, data, raw, contentType = 'application/json' } = {}) {
  const response = await fetch(server.base + route, { method, signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': contentType, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(raw !== undefined ? { body: raw } : data !== undefined ? { body: JSON.stringify(data) } : {}) })
  const text = await response.text()
  let body
  try { body = JSON.parse(text) } catch { body = text }
  return { status: response.status, body, headers: response.headers }
}
const recipe = name => ({ name, description: '独立黑盒测试资料', cuisine: '家常菜', cuisineGroup: '中华菜谱',
  dietType: '纯素', spicyLevel: 0, cookingTime: 15, servings: 2, difficulty: '简单',
  ingredients: ['米饭200克', '青菜100克'], ingredientNames: ['米饭', '青菜'],
  steps: ['清洗并切好青菜。', '将米饭与青菜炒至熟透。'], mealRole: '主食',
  mealTimes: ['早餐', '午餐', '晚餐'], tags: ['主食'], tastes: ['清淡'], allergens: [], source: '黑盒测试夹具' })
const preference = { cuisines: [], maxSpicy: 3, dietType: '不限', allergies: [], people: 1, avoidDays: 0 }

test('独立进程 HTTP 黑盒验收', { timeout: 60000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'today-eat-blackbox-'))
  const database = path.join(directory, 'isolated.db')
  let server = await launch(database)
  t.after(async () => {
    await server.stop()
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()))
    assert.ok(path.basename(directory).startsWith('today-eat-blackbox-'))
    await rm(directory, { recursive: true, force: true })
  })
  let a, b, veganId, shrimpId, originalRevision
  const call = (route, options) => request(server, route, options)
  const user = (route, options = {}) => call(route, { token: a.token, ...options })
  const management = (route, options = {}) => call(`/api/admin/${route}`, { token: admin, ...options })

  await t.test('01 启动健康与管理登录页：状态真实且无密钥泄露', async () => {
    const health = await call('/api/health')
    assert.equal(health.status, 200); assert.equal(health.body.ok, true)
    assert.equal(health.body.authMode, 'guest'); assert.equal(health.body.modelConfigured, false)
    assert.ok(!JSON.stringify(health.body).includes(admin))
    const page = await call('/admin/')
    assert.equal(page.status, 200); assert.match(page.body, /<html/i)
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  })
  await t.test('02 未登录不能读取菜谱、个人资料或管理资料', async () => {
    for (const route of ['/api/me', '/api/recipe-catalog', '/api/admin/recipes']) assert.equal((await call(route)).status, 401)
  })
  await t.test('03 两个独立账号可登录，用户令牌不能充当管理员口令', async () => {
    const login = () => call('/api/auth/guest', { method: 'POST', data: { credential: randomBytes(32).toString('hex') } })
    const first = await login(), second = await login()
    assert.equal(first.status, 200); assert.equal(second.status, 200)
    a = first.body; b = second.body
    assert.notEqual(a.user.id, b.user.id); assert.equal(a.role, 'user')
    assert.equal((await user('/api/admin/recipes')).status, 401)
    assert.equal((await management('recipes')).status, 200)
  })
  await t.test('04 非法JSON、错误媒体类型、超长昵称和无效页码均返回4xx', async () => {
    assert.equal((await user('/api/me/profile', { method: 'PUT', raw: '{' })).status, 400)
    assert.equal((await user('/api/me/profile', { method: 'PUT', raw: '{}', contentType: 'text/plain' })).status, 415)
    assert.equal((await user('/api/me/profile', { method: 'PUT', data: { nickname: '长'.repeat(25) } })).status, 400)
    assert.equal((await user('/api/recipes?page=0')).status, 400)
    assert.equal((await user('/api/me/preferences', { method: 'PUT', data: { ...preference, people: -1 } })).status, 400)
  })
  await t.test('05 昵称仅保存给当前账号，伪造userId不能修改另一个账号', async () => {
    assert.equal((await user('/api/me/profile', { method: 'PUT', data: { nickname: '黑盒账号甲', userId: b.user.id } })).status, 200)
    assert.equal((await user('/api/me')).body.user.nickname, '黑盒账号甲')
    assert.notEqual((await call('/api/me', { token: b.token })).body.user.nickname, '黑盒账号甲')
  })
  await t.test('06 管理员创建菜谱后，菜单搜索与快照能看到相同编号', async () => {
    const vegan = await management('recipes', { method: 'POST', data: recipe('黑盒青菜饭') })
    const shrimp = await management('recipes', { method: 'POST', data: { ...recipe('黑盒虾仁饭'), dietType: '荤食', ingredients: ['虾仁100克', '米饭200克'], ingredientNames: ['虾仁', '米饭'], allergens: [] } })
    assert.equal(vegan.status, 201); assert.equal(shrimp.status, 201)
    veganId = vegan.body.id; shrimpId = shrimp.body.id
    const catalog = await user('/api/recipe-catalog'); originalRevision = catalog.body.revision
    assert.ok(catalog.body.items.some(item => item.id === veganId))
    const search = await user(`/api/recipes?keyword=${encodeURIComponent('黑盒青菜饭')}`)
    assert.equal(search.body.total, 1); assert.equal(search.body.items[0].id, veganId)
  })
  await t.test('07 三种统一模式执行过敏/营养约束，空候选不擅自扩大', async () => {
    assert.equal((await user('/api/me/preferences', { method: 'PUT', data: { ...preference, allergies: ['甲壳类'] } })).status, 200)
    for (const mode of ['random', 'preference']) {
      const result = await user('/api/recommendations/unified', { method: 'POST', data: { mode, candidateIds: [veganId, shrimpId] } })
      assert.equal(result.status, 200); assert.equal(result.body.item.id, veganId)
    }
    const fatLoss = await user('/api/recommendations/unified', { method: 'POST', data: { mode: 'fat-loss', candidateIds: [veganId], nutritionRules: { maxEnergyKcal: 600, minProteinG: 15, minFiberG: 3, maxSodiumMg: 800 } } })
    assert.equal(fatLoss.status, 200); assert.equal(fatLoss.body.item, null)
    const empty = await user('/api/recommendations/unified', { method: 'POST', data: { mode: 'random', candidateIds: [] } })
    assert.equal(empty.status, 200); assert.equal(empty.body.item, null)
  })
  await t.test('08 制作行为串行/并发重试幂等，冲突eventId被拒绝', async () => {
    const action = { recipeId: veganId, type: 'cook', value: 1, eventId: 'blackbox-cook-once' }
    for (const result of await Promise.all(Array.from({ length: 5 }, () => user('/api/behaviors', { method: 'POST', data: action })))) assert.equal(result.status, 200)
    const library = await user('/api/me/library')
    assert.equal(library.body.history.length, 1)
    assert.equal((await user('/api/behaviors', { method: 'POST', data: { ...action, recipeId: shrimpId } })).status, 409)
    assert.equal((await call('/api/me/library', { token: b.token })).body.history.length, 0)
  })
  await t.test('09 收藏与取消收藏能从详情、收藏夹同步观察', async () => {
    for (const value of [1, 0]) {
      assert.equal((await user('/api/behaviors', { method: 'POST', data: { recipeId: veganId, type: 'favorite', value, eventId: `favorite-${value}` } })).status, 200)
      assert.equal((await user(`/api/recipes/${veganId}`)).body.state.favorite, Boolean(value))
      assert.equal((await user('/api/me/library')).body.favorites.some(item => item.id === veganId), Boolean(value))
    }
  })
  await t.test('10 无模型时助手如实返回规则结果，历史与账号隔离', async () => {
    const parsed = await user('/api/ai/parse', { method: 'POST', data: { message: '两个人，不辣，半小时内' } })
    assert.equal(parsed.status, 200); assert.equal(parsed.body.mode, 'rules'); assert.equal(parsed.body.filters.maxTime, 30)
    const answer = await user('/api/ai/recommend', { method: 'POST', data: { message: '怎么做', recipeId: veganId } })
    assert.equal(answer.status, 200); assert.equal(answer.body.mode, 'rules'); assert.match(answer.body.answer, /青菜/)
    assert.equal((await user('/api/ai/messages')).body.items.length, 2)
    assert.equal((await call('/api/ai/messages', { token: b.token })).body.items.length, 0)
  })
  await t.test('11 下架后详情与快照立即移除，回收站恢复后仍需手动上架', async () => {
    assert.equal((await management(`recipes/${veganId}/status`, { method: 'PUT', data: { enabled: false } })).status, 200)
    assert.equal((await user(`/api/recipes/${veganId}`)).status, 404)
    let catalog = await user('/api/recipe-catalog')
    assert.notEqual(catalog.body.revision, originalRevision); assert.ok(!catalog.body.items.some(item => item.id === veganId))
    assert.equal((await management(`recipes/${veganId}`, { method: 'DELETE' })).status, 200)
    assert.ok((await management('recipes/trash')).body.items.some(item => item.id === veganId))
    assert.equal((await management('recipes/restore', { method: 'POST', data: { ids: [veganId] } })).status, 200)
    assert.equal((await user(`/api/recipes/${veganId}`)).status, 404)
    assert.equal((await management(`recipes/${veganId}/status`, { method: 'PUT', data: { enabled: true } })).status, 200)
    assert.equal((await user('/api/me/library')).body.history[0].recipe.id, veganId)
  })
  await t.test('12 批量导入中任一菜谱非法，整个批次不落地', async () => {
    const result = await management('import', { method: 'POST', data: { items: [recipe('不应出现的黑盒菜'), { ...recipe('非法步骤'), steps: [] }] } })
    assert.equal(result.status, 400)
    assert.ok(!(await management('recipes')).body.items.some(item => item.name === '不应出现的黑盒菜'))
  })
  await t.test('13 独立服务重启后账号、菜谱与制作历史保持', async () => {
    await server.stop(); server = await launch(database)
    assert.equal((await user('/api/me')).body.user.nickname, '黑盒账号甲')
    assert.equal((await user(`/api/recipes/${veganId}`)).status, 200)
    assert.equal((await user('/api/me/library')).body.history.length, 1)
  })
  await t.test('14 删除账号后旧令牌失效，不影响另一账号或菜谱', async () => {
    assert.equal((await user('/api/me', { method: 'DELETE' })).status, 200)
    for (const route of ['/api/me', '/api/me/library', '/api/ai/messages']) {
      const result = await user(route); assert.equal(result.status, 401); assert.equal(result.body.code, 'SESSION_INVALID')
    }
    assert.equal((await call('/api/me', { token: b.token })).status, 200)
    assert.equal((await call(`/api/recipes/${veganId}`, { token: b.token })).status, 200)
  })
  await t.test('15 正式微信模式未配置时明确不可登录，不降级为访客', async () => {
    const production = await launch(path.join(directory, 'wechat.db'), 'wechat')
    try {
      const health = await request(production, '/api/health')
      assert.equal(health.body.authMode, 'wechat'); assert.equal(health.body.loginReady, false)
      assert.equal((await request(production, '/api/auth/wechat', { method: 'POST', data: { code: 'blackbox-only' } })).status, 503)
      assert.equal((await request(production, '/api/auth/guest', { method: 'POST', data: { credential: 'a'.repeat(64) } })).status, 403)
    } finally { await production.stop() }
  })
})
