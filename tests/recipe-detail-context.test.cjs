const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const BASE_A = 'http://service-a.test'
const BASE_B = 'http://service-b.test'

function deferred() {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function detailClient({ request, behavior, snapshot, recordFeedback, mirrorFeedbackState, writeHistory } = {}) {
  let page, base = BASE_A, epoch = 0, eventSequence = 0
  const recipe = { id: 90, name: 'A 的蒸蛋', emoji: '🥚', servings: 2, ingredients: ['鸡蛋2个'], steps: ['蒸熟'], sourceUrl: 'https://source.test/90' }
  const result = { recipe, people: 4, portionScale: 2, state: {} }
  const calls = { requests: [], behaviors: [], snapshots: [], navigations: [], writes: [], toasts: [], errors: [], mirrors: [], unifiedFeedback: [] }
  const history = [{ id: 'previous-record', name: '已有记录' }]
  const api = {
    captureContext: () => ({ base, epoch }),
    eventId: () => `detail-event-${++eventSequence}`,
    assertContext(context) {
      if (context.base === base && context.epoch === epoch) return
      const error = new Error('context changed')
      error.code = 'CLOUD_CONTEXT_CHANGED'
      throw error
    },
    // A successful local record must use the captured base, never a fresh lookup.
    getBaseUrl() { throw new Error('detail must use its captured context') },
    request(url) {
      calls.requests.push({ url, base, epoch })
      return request ? request(url, result) : Promise.resolve(result)
    },
    behavior(id, type, value) {
      calls.behaviors.push({ id, type, value, base, epoch })
      return behavior ? behavior(id, type, value) : Promise.resolve({ state: { [type]: value } })
    },
    showError(error) { calls.errors.push(error.message) }
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../pages/recipe-detail/recipe-detail.js'), 'utf8'), {
    Page: definition => { page = definition },
    wx: {
      navigateTo: options => calls.navigations.push(options.url),
      showToast: options => calls.toasts.push(options.title),
      setClipboardData() {}
    },
    require(name) {
      if (name.includes('recommendation-service')) return {
        async recordFeedback(id, type, value, options) {
          calls.unifiedFeedback.push({ id, type, value, context: options.context, eventId: options.eventId })
          if (recordFeedback) return recordFeedback(id, type, value, options)
          return { ...await api.behavior(id, type, value), sent: true }
        },
        mirrorFeedbackState(id, state, options) {
          calls.mirrors.push({ id, state: JSON.parse(JSON.stringify(state)), context: options.context })
          return mirrorFeedbackState ? mirrorFeedbackState(id, state, options) : state
        }
      }
      if (name.includes('recipe-catalog')) return { readSnapshot(source) { calls.snapshots.push(source); return snapshot || null } }
      if (name.includes('api')) return api
      if (name.includes('storage')) return {
        KEYS: { history: 'history' },
        readArray: () => history,
        writeStorage(key, value) { if (writeHistory) writeHistory(key, value); calls.writes.push({ key, value: JSON.parse(JSON.stringify(value)) }) },
        createLocalId: () => 'new-record',
        toDateKey: () => '2026-10-16'
      }
      throw new Error(name)
    }
  })
  page.data = JSON.parse(JSON.stringify(page.data))
  page.setData = patch => Object.assign(page.data, patch)
  page._id = 90
  page._people = 4
  return {
    page, calls, result,
    switchService(next = BASE_B) { base = next; epoch++ },
    revokeSession() { epoch++ }
  }
}

function assertInvalidated(c) {
  assert.equal(c.page.data.recipe, null)
  assert.deepEqual(JSON.parse(JSON.stringify(c.page.data.state)), {})
  assert.deepEqual(JSON.parse(JSON.stringify(c.page.data.checkedIngredients)), [])
  assert.equal(c.page.data.contextChanged, true)
  assert.equal(c.page.data.loading, false)
  assert.equal(c.page.data.busy, false)
  assert.equal(c.page.data.justCooked, false)
  assert.match(c.page.data.error, /重新打开/)
}

test('A 详情切换 B 后返回清除旧内容，反馈、制作、助手和重试均不请求 B 同号菜', async () => {
  const c = detailClient()
  await c.page.load()
  c.page.onIngredientTap({ currentTarget: { dataset: { index: 0 } } })
  c.page.setData({ justCooked: true, showOriginal: true })
  c.switchService()
  c.page.onShow()
  assertInvalidated(c)
  await c.page.onFavorite()
  await c.page.onDislike()
  await c.page.onRate({ currentTarget: { dataset: { value: 5 } } })
  await c.page.onCook()
  c.page.onAsk()
  c.page.onRetry()
  await c.page.load()
  assert.equal(c.calls.requests.length, 1)
  assert.equal(c.calls.behaviors.length, 1)
  assert.equal(c.calls.behaviors[0].type, 'view')
  assert.equal(c.calls.behaviors.every(call => call.base === BASE_A), true)
  assert.equal(c.calls.navigations.length, 0)
  assert.equal(c.calls.writes.length, 0)
})

test('未收到 onShow 时动作本身仍会拒绝旧详情，A→B→A 也不能恢复旧会话', async () => {
  for (const action of ['favorite', 'cook', 'ask', 'retry']) {
    const c = detailClient()
    await c.page.load()
    c.switchService()
    c.switchService(BASE_A)
    if (action === 'favorite') await c.page.onFavorite()
    if (action === 'cook') await c.page.onCook()
    if (action === 'ask') c.page.onAsk()
    if (action === 'retry') await c.page.load()
    assertInvalidated(c)
    assert.equal(c.calls.requests.length, 1)
    assert.equal(c.calls.behaviors.length, 1)
    assert.equal(c.calls.navigations.length, 0)
    assert.equal(c.calls.writes.length, 0)
  }
})

test('同地址注销使打开中的详情失效，不能继续发反馈', async () => {
  const c = detailClient()
  await c.page.load()
  c.revokeSession()
  c.page.onShow()
  assertInvalidated(c)
  assert.equal(await c.page.feedback('favorite', 1), false)
  assert.equal(c.calls.behaviors.length, 1)
})

test('切换后迟到的详情成功响应不显示旧内容，也不向新服务记录浏览', async () => {
  const pending = deferred()
  const c = detailClient({ request: () => pending.promise })
  const loading = c.page.load()
  c.switchService()
  pending.resolve(c.result)
  await loading
  assertInvalidated(c)
  assert.equal(c.calls.behaviors.length, 0)
  assert.equal(c.calls.snapshots.length, 0)
})

test('切换后迟到的网络错误不读取 B 缓存覆盖旧详情', async () => {
  const pending = deferred()
  const c = detailClient({ request: () => pending.promise, snapshot: { items: [{ id: 90, name: 'B 同号菜' }] } })
  const loading = c.page.load()
  c.switchService()
  pending.reject(new Error('无法连接菜谱服务，请检查服务地址与网络'))
  await loading
  assertInvalidated(c)
  assert.equal(c.calls.snapshots.length, 0)
  assert.equal(c.calls.behaviors.length, 0)
})

test('迟到的收藏与制作反馈不能恢复旧状态或写入本机记录', async () => {
  for (const type of ['favorite', 'cook']) {
    const pending = deferred()
    const c = detailClient({ behavior: (id, action) => action === type ? pending.promise : Promise.resolve({ state: {} }) })
    await c.page.load()
    const updating = type === 'cook' ? c.page.onCook() : c.page.onFavorite()
    assert.equal(c.page.data.busy, true)
    c.switchService()
    pending.resolve({ state: { favorite: true, cook: 1 } })
    await updating
    assertInvalidated(c)
    assert.equal(c.calls.writes.length, 0)
    assert.equal(c.calls.toasts.length, 0)
    assert.equal(c.calls.behaviors.every(call => call.base === BASE_A), true)
  }
})

test('浏览日志完成时也核对原会话，失效即清空已经显示的详情', async () => {
  const pending = deferred()
  const c = detailClient({ behavior: () => pending.promise })
  await c.page.load()
  assert.equal(c.page.data.recipe.name, 'A 的蒸蛋')
  c.revokeSession()
  pending.resolve({ state: {} })
  await pending.promise
  assertInvalidated(c)
})

test('同服务正常反馈、勾选、助手和制作可用，制作保存原地址与原份量', async () => {
  const c = detailClient()
  await c.page.load()
  c.page.onShow()
  assert.equal(await c.page.onFavorite(), true)
  assert.equal(c.page.data.state.favorite, 1)
  assert.equal(await c.page.onDislike(), true)
  assert.equal(c.page.data.state.dislike, 1)
  assert.equal(await c.page.onRate({ currentTarget: { dataset: { value: 5 } } }), true)
  assert.equal(c.page.data.state.rate, 5)
  c.page.onIngredientTap({ currentTarget: { dataset: { index: 0 } } })
  assert.equal(c.page.data.checkedIngredients[0], true)
  c.page.onAsk()
  assert.match(c.calls.navigations[0], /recipeId=90&name=/)
  await c.page.onCook()
  assert.equal(c.page.data.justCooked, true)
  assert.equal(c.calls.writes.length, 1)
  const saved = c.calls.writes[0].value
  assert.equal(saved[0].catalogBase, BASE_A)
  assert.equal(saved[0].name, 'A 的蒸蛋')
  assert.equal(saved[0].people, 4)
  assert.equal(saved[0].foodId, 'recipe:90')
  assert.equal(saved[1].id, 'previous-record')
  await c.page.onCook()
  assert.equal(c.calls.writes.length, 1)
})

test('同服务断网回退只读取绑定地址的缓存，并能重试连接', async () => {
  let attempts = 0
  const cached = { id: 90, name: 'A 离线蒸蛋', servings: 2, ingredients: [], steps: [] }
  const c = detailClient({
    request: (url, result) => ++attempts === 1 ? Promise.reject(new Error('无法连接菜谱服务，请检查服务地址与网络')) : Promise.resolve(result),
    snapshot: { items: [cached] }
  })
  await c.page.load()
  assert.equal(c.page.data.offlineCopy, true)
  assert.deepEqual(c.calls.snapshots, [BASE_A])
  assert.equal(await c.page.feedback('favorite', 1), false)
  c.page.onAsk()
  assert.equal(c.calls.navigations.length, 0)
  await c.page.load()
  assert.equal(c.page.data.offlineCopy, false)
  assert.equal(c.page.data.recipe.name, 'A 的蒸蛋')
  assert.equal(c.calls.behaviors[0].type, 'view')
})

test('同服务重载时较早响应不能覆盖较新的详情，卸载后也不落地', async () => {
  const first = deferred(), second = deferred()
  let requests = 0
  const c = detailClient({ request: () => ++requests === 1 ? first.promise : second.promise })
  const initial = c.page.load()
  const refreshed = c.page.load()
  second.resolve({ ...c.result, recipe: { ...c.result.recipe, name: '更新后的蒸蛋' } })
  await refreshed
  first.resolve(c.result)
  await initial
  assert.equal(c.page.data.recipe.name, '更新后的蒸蛋')
  assert.equal(c.calls.behaviors.length, 1)

  const pending = deferred()
  const unloaded = detailClient({ request: () => pending.promise })
  const loading = unloaded.page.load()
  unloaded.page.onUnload()
  pending.resolve(unloaded.result)
  await loading
  assert.equal(unloaded.page.data.recipe, null)
  assert.equal(unloaded.calls.behaviors.length, 0)
})

test('详情加载和成功反馈使用统一镜像，离线待同步动作优先于旧云状态', async () => {
  const c = detailClient({ mirrorFeedbackState: (id, state) => ({ ...state, favorite: false, dislike: true }) })
  c.result.state = { favorite: true, dislike: false }
  await c.page.load()
  assert.equal(c.page.data.state.favorite, false)
  assert.equal(c.page.data.state.dislike, true)
  assert.equal(c.calls.mirrors[0].id, 90)
  assert.equal(c.calls.mirrors[0].context.base, BASE_A)
  await c.page.feedback('favorite', 1)
  assert.equal(c.page.data.state.favorite, false)
  assert.equal(c.calls.unifiedFeedback.length, 1)
})

test('收藏暂时断网可保存待同步，但已经发送失败的制作不能重发或记为已做', async () => {
  const c = detailClient({ recordFeedback: async (id, type) => {
    if (type === 'favorite') return { state: { favorite: true }, pending: true, sent: true }
    throw new Error('无法连接菜谱服务，请检查服务地址与网络')
  } })
  await c.page.load()
  assert.equal(await c.page.onFavorite(), true)
  assert.equal(c.page.data.state.favorite, true)
  assert.match(c.calls.toasts[0], /联网后同步/)
  await c.page.onCook()
  assert.equal(c.calls.unifiedFeedback.filter(call => call.type === 'cook').length, 1)
  assert.equal(c.calls.behaviors.filter(call => call.type === 'cook').length, 0)
  assert.equal(c.calls.writes.length, 0)
  assert.equal(c.page.data.justCooked, false)
})

test('未发送的过期会话操作只主动回退一次，明确服务器确认制作后才写记录', async () => {
  const c = detailClient({ recordFeedback: async () => ({ skipped: true, sent: false }) })
  await c.page.load()
  await c.page.onCook()
  assert.equal(c.calls.unifiedFeedback.length, 1)
  assert.equal(c.calls.behaviors.filter(call => call.type === 'cook').length, 1)
  assert.equal(c.calls.writes.length, 1)
  assert.equal(c.page.data.justCooked, true)
})

test('伪成功或待同步制作不能写账目，换账号错误清空原详情', async () => {
  for (const response of [{ skipped: true, sent: true }, { state: { cooked: true }, pending: true, sent: true }, { state: { cooked: true }, localOnly: true, sent: true }]) {
    const c = detailClient({ recordFeedback: async () => response })
    await c.page.load(); await c.page.onCook()
    assert.equal(c.calls.writes.length, 0)
    assert.equal(c.page.data.justCooked, false)
  }
  const c = detailClient({ recordFeedback: async () => { throw Object.assign(new Error('账号变化'), { code: 'CLOUD_ACCOUNT_CHANGED' }) } })
  await c.page.load(); await c.page.onFavorite()
  assertInvalidated(c)
})

test('制作已确认但本机保存失败，可补写同一记录且不重复提交制作', async () => {
  let failed = false
  const c = detailClient({ writeHistory() { if (!failed) { failed = true; throw new Error('storage quota exceeded') } } })
  await c.page.load()
  await assert.doesNotReject(c.page.onCook())
  assert.equal(c.page.data.justCooked, false)
  assert.equal(c.page.data.cookSavePending, true)
  assert.match(c.page.data.cookSaveError, /本机保存失败/)
  const entry = JSON.parse(JSON.stringify(c.page._pendingCook))
  assert.equal(c.calls.writes.length,0)
  assert.equal(c.calls.unifiedFeedback.filter(call => call.type === 'cook').length,1)
  await c.page.onCook(); await c.page.onCook()
  assert.equal(c.page.data.justCooked,true)
  assert.equal(c.page.data.cookSavePending,false)
  assert.equal(c.calls.writes.length,1)
  assert.equal(c.calls.unifiedFeedback.filter(call => call.type === 'cook').length,1)
  assert.deepEqual(c.calls.writes[0].value[0],entry)
})

test('本机待保存制作不能在切换服务或会话后写入', async () => {
  const c = detailClient({ writeHistory() { throw new Error('storage full') } })
  await c.page.load(); await c.page.onCook()
  c.revokeSession(); await c.page.onCook()
  assert.equal(c.calls.writes.length,0)
  assert.equal(c.page._pendingCook,null)
  assert.equal(c.page.data.cookSavePending,false)
})
