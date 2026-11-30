const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const root = path.resolve(__dirname, '..')
const A = 'http://service-a.test', B = 'http://service-b.test'
const copy = value => JSON.parse(JSON.stringify(value))
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const pause = () => new Promise(resolve => setImmediate(resolve))

function client() {
  const saved = new Map(), modules = new Map(), calls = []
  let handler = () => ({ statusCode: 200, data: {} })
  const wx = {
    getStorageSync: key => saved.has(key) ? copy(saved.get(key)) : '',
    setStorageSync: (key, value) => saved.set(key, copy(value)),
    removeStorageSync: key => saved.delete(key),
    request(options) {
      const url = new URL(options.url), call = { base: url.origin, path: url.pathname, data: copy(options.data || {}), token: options.header.Authorization }
      calls.push(call)
      Promise.resolve().then(() => handler(call)).then(result => {
        if (result && result.networkError) options.fail()
        else options.success(result || { statusCode: 200, data: {} })
      }, () => options.fail())
    }
  }
  function load(file) {
    const filename = path.resolve(root, file)
    if (filename === path.join(root, 'utils/service-config.js')) return { baseUrl: 'http://127.0.0.1:3000', allowDevelopmentOverride: true }
    if (modules.has(filename)) return modules.get(filename)
    const module = { exports: {} }
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { wx, module, exports: module.exports, require: name => load(path.resolve(path.dirname(filename), name)) }, { filename })
    modules.set(filename, module.exports)
    return module.exports
  }
  const api = load('utils/api.js'), storage = load('utils/storage.js'), service = load('utils/recommendation-service.js')
  api.setBaseUrl(A)
  function session(base = A, id = 1, extras = {}) {
    const value = { user: { id }, authMode: 'guest', token: `private-token-${id}`, expiresAt: new Date(Date.now() + 86400000).toISOString(), ...extras }
    saved.set(`recipe-cloud:${base}:session`, copy(value))
    saved.set(`recipe-cloud:${base}:consent-${value.authMode}-v3`, true)
    return value
  }
  function respond(value) { handler = value }
  const ok = data => ({ statusCode: 200, data })
  return { api, storage, service, saved, calls, session, respond, ok }
}

test('自动推荐仅复用已同意的有效账号，不登录、不弹窗或创建用户', async () => {
  const c = client()
  assert.equal(c.service.canUseOnline(), false)
  assert.equal(await c.service.requestRecommendation({ mode: 'random', candidateIds: [1] }), null)
  assert.equal(await c.service.loadOnlineSignals(), null)
  assert.equal(c.calls.length, 0)
  c.session()
  assert.equal(c.service.canUseOnline(), true)
  c.saved.delete(`recipe-cloud:${A}:consent-guest-v3`)
  assert.equal(c.service.canUseOnline(), false)
  c.session(A, 1, { expiresAt: 'not-a-date' })
  assert.equal(c.service.canUseOnline(), false)
})

test('限制核对状态按服务和会话识别账号历史，过期或退出不能退回从未登录状态', () => {
  const c = client()
  assert.equal(c.service.accountConstraintState().required, false)
  const session = c.session()
  const verified = c.service.accountConstraintState()
  assert.deepEqual(copy(verified), { required: true, usable: true, owner: 'guest:1', sessionExpiresAt: session.expiresAt })
  c.session(A, 2)
  assert.equal(c.service.accountConstraintState().owner, 'guest:2')
  c.session(A, 2, { expiresAt: new Date(Date.now() - 1).toISOString() })
  assert.deepEqual(copy(c.service.accountConstraintState()), { required: true, usable: false, owner: null, sessionExpiresAt: null })
  c.api.forget()
  assert.equal(c.service.accountConstraintState().required, true)
  assert.equal(c.service.accountConstraintState().usable, false)
  c.api.setBaseUrl(B)
  assert.equal(c.service.accountConstraintState().required, false)
  assert.equal(c.calls.length, 0)
  assert.equal(c.saved.has(c.service.SYNC_KEY), false, 'Checking history must not create a new sensitive preference cache')
})

test('统一请求发送当前候选、四类偏好及同源临时权重，保留服务器空候选结果', async () => {
  const c = client(); c.session()
  c.storage.toggleFavorite('recipe:1'); c.storage.addDislike('recipe:2')
  c.respond(() => c.ok({ item: null, candidateCount: 0, notice: '没有合格菜谱' }))
  const result = await c.service.requestRecommendation({ mode: 'preference', candidates: [{ id: 'recipe:1', recipeId: 1, catalogBase: A }, { id: 'recipe:2', recipeId: 2, catalogBase: A }], localPreferences: { tastes: ['清淡'], ingredients: ['豆腐'], cuisines: ['粤菜'], excludeIngredients: ['花生'] }, avoidRecentDays: 7, excludeId: 'recipe:2' })
  assert.equal(result.item, null)
  assert.equal(c.calls.length, 1)
  assert.equal(c.calls[0].path, '/api/recommendations/unified')
  assert.deepEqual(c.calls[0].data.candidateIds, [1, 2])
  assert.deepEqual(c.calls[0].data.localFavoriteIds, [1])
  assert.deepEqual(c.calls[0].data.localDislikeCounts, { 2: 1 })
  assert.deepEqual(c.calls[0].data.localPreferences.excludeIngredients, ['花生'])
  assert.equal(c.calls[0].data.excludeId, 2)
  assert.ok(!Object.hasOwn(c.calls[0].data, 'bodyProfile'))
})

test('推荐请求只上传四类文字偏好及四项数值营养限制，拒绝夹带身体资料或额外目标', async () => {
  const c = client(); c.session()
  c.storage.toggleFavorite('recipe:99'); c.storage.addDislike('recipe:98')
  const bodyProfile = { heightCm: 168, weightKg: 61, age: 28, sex: 'female' }
  c.respond(() => c.ok({ item: null }))
  await c.service.requestRecommendation({ mode: 'fat-loss', candidateIds: [1], bodyProfile,
    localPreferences: { tastes: ['清淡', { bodyProfile }, 123], ingredients: ['豆腐'], cuisines: ['粤菜'], excludeIngredients: ['花生'], bodyProfile, nickname: '私密昵称' },
    nutritionRules: { maxEnergyKcal: 500, minProteinG: 18, minFiberG: 3, maxSodiumMg: 600, bodyProfile, dailyEnergyKcal: 1800, targetWeightKg: 55, custom: { bodyProfile } },
    weightedFeedback: { bodyProfile }, avoidRecentDays: { bodyProfile }
  })
  const payload = c.calls[0].data
  assert.deepEqual(Object.keys(payload.localPreferences).sort(), ['tastes', 'ingredients', 'cuisines', 'excludeIngredients'].sort())
  assert.deepEqual(payload.localPreferences.tastes, ['清淡'])
  assert.deepEqual(payload.nutritionRules, { maxEnergyKcal: 500, minProteinG: 18, minFiberG: 3, maxSodiumMg: 600 })
  assert.deepEqual(payload.localFavoriteIds, [])
  assert.deepEqual(payload.localDislikeCounts, {})
  for (const privateField of ['bodyProfile', 'heightCm', 'weightKg', 'nickname', 'dailyEnergyKcal', 'targetWeightKg', 'weightedFeedback', 'avoidRecentDays']) assert.ok(!JSON.stringify(payload).includes(privateField), privateField)
})

test('网络和5xx可回退，401/403/筛选400不能伪装离线，越界菜谱不能采用', async () => {
  const c = client(); c.session()
  c.respond(() => ({ networkError: true }))
  assert.equal(await c.service.requestRecommendation({ candidateIds: [1] }), null)
  c.respond(() => ({ statusCode: 503, data: { message: '暂不可用' } }))
  assert.equal(await c.service.requestRecommendation({ candidateIds: [1] }), null)
  for (const status of [400, 401, 403]) {
    c.respond(() => ({ statusCode: status, data: { message: '失败' } }))
    await assert.rejects(c.service.requestRecommendation({ candidateIds: [1] }), error => error.status === status)
  }
  c.respond(() => c.ok({ item: { id: 99 } }))
  assert.equal(await c.service.requestRecommendation({ candidateIds: [1] }), null)
  await assert.rejects(c.service.requestRecommendation({ candidates: [{ recipeId: 1, catalogBase: B }] }), error => error.code === 'CLOUD_CONTEXT_CHANGED')
})

test('A→B→A 及同地址换账号均拒绝迟到推荐，不能采用相同编号结果', async () => {
  for (const switchAccount of [false, true]) {
    const c = client(); c.session()
    const response = deferred(); c.respond(() => response.promise)
    const request = c.service.requestRecommendation({ candidateIds: [1] })
    await pause()
    if (switchAccount) c.session(A, 2)
    else { c.api.setBaseUrl(B); c.api.setBaseUrl(A) }
    response.resolve(c.ok({ item: { id: 1 } }))
    await assert.rejects(request, error => c.service.isBlockingError(error))
  }
})

test('在线资料同步服务器忌口与收藏，保留仅本机旧反馈且不批量上传', async () => {
  const c = client(); c.session()
  c.storage.toggleFavorite('recipe:9'); c.storage.addDislike('recipe:8')
  let favorite = true
  c.respond(call => call.path === '/api/me' ? c.ok({ authMode: 'guest', user: { id: 1 }, preference: { allergies: ['花生'], cuisines: ['粤菜'] } }) : c.ok({ favorites: favorite ? [{ id: 1 }] : [], dislikes: [{ id: 2 }] }))
  const signals = await c.service.loadOnlineSignals()
  assert.deepEqual(copy(signals.preferences.allergies), ['花生'])
  assert.deepEqual(new Set(signals.favoriteIds), new Set(['recipe:9', 'recipe:1']))
  assert.deepEqual(copy(signals.dislikeCounts), { 'recipe:8': 1, 'recipe:2': 1 })
  assert.ok(c.calls.every(call => call.path !== '/api/behaviors'))
  favorite = false
  const changed = await c.service.loadOnlineSignals()
  assert.deepEqual(copy(changed.favoriteIds), ['recipe:9'])
})

test('离线取消收藏的pending覆盖旧云快照，复联仅重试明确动作并复用eventId', async () => {
  const c = client(); c.session()
  let online = false, serverFavorite = true
  c.respond(call => {
    if (call.path === '/api/behaviors') { if (!online) return { networkError: true }; serverFavorite = Boolean(call.data.value); return c.ok({ state: { favorite: serverFavorite, dislike: false } }) }
    if (call.path === '/api/me') return c.ok({ authMode: 'guest', user: { id: 1 }, preference: {} })
    return c.ok({ favorites: serverFavorite ? [{ id: 1 }] : [], dislikes: [] })
  })
  c.storage.toggleFavorite('recipe:1')
  const response = await c.service.recordFeedback(1, 'favorite', 0)
  assert.equal(response.pending, true)
  assert.equal(response.sent, true)
  assert.equal(c.storage.isFavorite('recipe:1'), false)
  const eventId = c.calls[0].data.eventId
  const stale = await c.service.loadOnlineSignals()
  assert.equal(stale.favoriteIds.includes('recipe:1'), false)
  assert.equal(stale.pendingCount, 1)
  assert.equal(c.service.mirrorFeedbackState(1, { favorite: true }).favorite, false)
  online = true
  const fresh = await c.service.loadOnlineSignals()
  assert.equal(fresh.pendingCount, 0)
  assert.equal(fresh.favoriteIds.includes('recipe:1'), false)
  assert.ok(c.calls.filter(call => call.path === '/api/behaviors').every(call => call.data.eventId === eventId))
  assert.ok(!JSON.stringify(c.saved.get(c.service.SYNC_KEY)).includes('private-token'))
})

test('同号菜谱按后台隔离，换账号丢弃旧队列及镜像，重新登录不重放旧会话', async () => {
  const c = client(); c.session()
  c.respond(() => ({ networkError: true }))
  await c.service.recordFeedback(1, 'favorite', 1)
  const firstCalls = c.calls.length
  c.api.setBaseUrl(B); c.session(B)
  c.respond(call => call.path === '/api/me' ? c.ok({ authMode: 'guest', user: { id: 1 }, preference: {} }) : c.ok({ favorites: [], dislikes: [] }))
  await c.service.loadOnlineSignals()
  assert.equal(c.storage.isFavorite('recipe:1'), false)
  assert.ok(c.calls.slice(firstCalls).every(call => call.path !== '/api/behaviors'))
  c.api.setBaseUrl(A); c.session(A, 2)
  const swapStart = c.calls.length
  c.respond(call => call.path === '/api/me' ? c.ok({ authMode: 'guest', user: { id: 2 }, preference: {} }) : c.ok({ favorites: [], dislikes: [] }))
  const other = await c.service.loadOnlineSignals()
  assert.equal(other.owner, 'guest:2')
  assert.equal(c.storage.isFavorite('recipe:1'), false)
  assert.ok(c.calls.slice(swapStart).every(call => call.path !== '/api/behaviors'))
  c.respond(() => ({ networkError: true }))
  await c.service.recordFeedback(2, 'dislike', 1)
  c.session(A, 2, { expiresAt: new Date(Date.now() + 2 * 86400000).toISOString() })
  const renewedStart = c.calls.length
  c.respond(call => call.path === '/api/me' ? c.ok({ authMode: 'guest', user: { id: 2 }, preference: {} }) : c.ok({ favorites: [], dislikes: [] }))
  assert.equal((await c.service.loadOnlineSignals()).pendingCount, 0)
  assert.ok(c.calls.slice(renewedStart).every(call => call.path !== '/api/behaviors'))
})

test('鉴权失败拒绝反馈且清除队列，cook网络失败明确抛错不允许假成功或自动重复', async () => {
  const c = client(); c.session()
  c.respond(() => ({ statusCode: 401, data: { code: 'SESSION_INVALID', message: '失效' } }))
  await assert.rejects(c.service.recordFeedback(1, 'favorite', 1), error => c.service.isBlockingError(error))
  assert.equal(Object.keys(c.saved.get(c.service.SYNC_KEY).scopes[A].pending).length, 0)
  c.respond(() => ({ networkError: true }))
  await assert.rejects(c.service.recordFeedback(1, 'cook', 1), /无法连接/)
  assert.equal(c.calls.filter(call => call.data.type === 'cook').length, 1)
  c.api.forget()
  assert.deepEqual(copy(await c.service.recordFeedback(1, 'cook', 1)), { skipped: true, sent: false })
})

test('旧资料快照不能覆盖期间成功的详情反馈；连续切换按用户顺序串行提交', async () => {
  const c = client(); c.session()
  const library = deferred(), first = deferred()
  let behaviors = 0
  c.respond(call => {
    if (call.path === '/api/me') return c.ok({ authMode: 'guest', user: { id: 1 }, preference: {} })
    if (call.path === '/api/me/library') return library.promise
    behaviors++
    if (behaviors === 1) return first.promise
    return c.ok({ state: { favorite: Boolean(call.data.value), dislike: false } })
  })
  const reading = c.service.loadOnlineSignals(); await pause()
  const add = c.service.recordFeedback(1, 'favorite', 1); await pause()
  const remove = c.service.recordFeedback(1, 'favorite', 0); await pause()
  assert.equal(behaviors, 1)
  first.resolve(c.ok({ state: { favorite: true, dislike: false } }))
  await add; await remove
  library.resolve(c.ok({ favorites: [{ id: 1 }], dislikes: [] }))
  const signals = await reading
  assert.equal(signals.favoriteIds.includes('recipe:1'), false)
  assert.equal(c.storage.isFavorite('recipe:1'), false)
  assert.deepEqual(c.calls.filter(call => call.path === '/api/behaviors').map(call => call.data.value), [1, 0])
})

test('重置当前服务反馈取消离线队列，其他服务队列保留，复联不恢复旧收藏', async () => {
  const c = client(); c.session()
  c.respond(() => ({ networkError: true }))
  await c.service.recordFeedback(1, 'favorite',1)
  c.api.setBaseUrl(B); c.session(B)
  await c.service.recordFeedback(2,'dislike',1)
  c.api.setBaseUrl(A)
  c.storage.resetRecipeFeedback(); c.service.resetFeedbackSync()
  let uploads = 0
  c.respond(call => {
    if (call.path === '/api/behaviors') { uploads++; return c.ok({state:{favorite:true,dislike:false}}) }
    if (call.path === '/api/me') return c.ok({authMode:'guest',user:{id:1},preference:{}})
    return c.ok({favorites:[],dislikes:[]})
  })
  await c.service.loadOnlineSignals()
  assert.equal(uploads,0)
  assert.deepEqual(copy(c.storage.getFavorites()),[])
  assert.equal(Object.keys(c.saved.get(c.service.SYNC_KEY).scopes[B].pending).length,1)
})

test('重置期间已发送收藏的迟到回执不能恢复本机收藏，新动作仍能提交', async () => {
  const c = client(); c.session()
  const gate = deferred(), entered = deferred()
  let count = 0
  c.respond(async () => {
    count++
    if (count === 1) { entered.resolve(); await gate.promise }
    return c.ok({state:{favorite:true,dislike:false}})
  })
  const old = c.service.recordFeedback(1,'favorite',1)
  await entered.promise
  c.storage.resetRecipeFeedback(); c.service.resetFeedbackSync()
  gate.resolve(); await old
  assert.deepEqual(copy(c.storage.getFavorites()),[])
  await c.service.recordFeedback(2,'favorite',1)
  assert.deepEqual(copy(c.storage.getFavorites()),['recipe:2'])
})
