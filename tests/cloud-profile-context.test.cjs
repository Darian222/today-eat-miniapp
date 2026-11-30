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
function profileClient() {
  let page, base = BASE_A, epoch = 0, requestOverride, rawOverride, modalOverride
  const validSession = () => ({ authMode: 'guest', user: { id: 1 }, token: 'profile-fixture-token', expiresAt: new Date(Date.now() + 3600000).toISOString() })
  let session = validSession()
  const calls = { requests: [], raw: [], connections: [], behaviors: [], modals: [], navigations: [], toasts: [], errors: [], forgets: [] }
  const label = () => base === BASE_A ? 'A' : 'B'
  function response(url, options = {}) {
    const source = label()
    if (url === '/api/me' && options.method !== 'DELETE') return { authMode: 'guest', user: { id: 1, nickname: `${source} 昵称` }, preference: { cuisines: [`${source} 菜系`], allergies: [`${source} 忌口`], maxSpicy: 1, dietType: '不限', people: 2, avoidDays: 3 } }
    if (url === '/api/meta') return { cuisines: [`${source} 菜系`], allergens: [`${source} 忌口`] }
    if (url === '/api/me/library') return { favorites: [{ id: 90, name: `${source} 收藏` }], dislikes: [{ id: 90, name: `${source} 屏蔽` }], history: [{ id: 1, recipe: { id: 90, name: `${source} 制作` }, createdAt: '2026-10-16T00:00:00.000Z' }], behaviorCount: 3 }
    if (url === '/api/me/profile') return { user: { id: 1, nickname: options.data.nickname } }
    return {}
  }
  const api = {
    getSession: () => session,
    getBaseUrl: () => base,
    setBaseUrl(next) { if (next !== base) { base = next; epoch++ } },
    captureContext: () => ({ base, epoch }),
    assertContext(context) {
      if (context.base === base && context.epoch === epoch) return
      const error = new Error('context changed')
      error.code = 'CLOUD_CONTEXT_CHANGED'
      throw error
    },
    raw(url) {
      calls.raw.push({ url, base, epoch })
      const override = rawOverride && rawOverride(url, base)
      return override || Promise.resolve({ recipeCount: 10, modelConfigured: false })
    },
    connect() { calls.connections.push({ base, epoch }); return Promise.resolve({}) },
    request(url, options = {}) {
      calls.requests.push({ url, options: JSON.parse(JSON.stringify(options)), base, epoch })
      const override = requestOverride && requestOverride(url, options, base)
      return override || Promise.resolve(response(url, options))
    },
    behavior(id, type, value) { calls.behaviors.push({ id, type, value, base, epoch }); return Promise.resolve({}) },
    forget() { calls.forgets.push({ base, epoch }); session = null; epoch++ },
    showError(error) { calls.errors.push(error.message) }
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../pages/cloud-profile/cloud-profile.js'), 'utf8'), {
    Page: definition => { page = definition },
    require: () => api,
    wx: {
      showToast: options => calls.toasts.push(options.title),
      navigateTo: options => calls.navigations.push(options.url),
      showModal(options) {
        calls.modals.push(options)
        if (modalOverride) modalOverride(options)
        else options.success({ confirm: false })
      }
    }
  })
  page.data = JSON.parse(JSON.stringify(page.data))
  page.setData = patch => {
    for (const [key, value] of Object.entries(patch)) {
      const parts = key.split('.')
      let object = page.data
      for (const part of parts.slice(0, -1)) object = object[part]
      object[parts.at(-1)] = value
    }
  }
  page.onLoad()
  return {
    page, calls,
    switchService(next = BASE_B) { base = next; epoch++ },
    revokeSession() { session = null; epoch++ },
    setSession(value = validSession()) { session = value },
    setRequest(callback) { requestOverride = callback },
    setRaw(callback) { rawOverride = callback },
    setModal(callback) { modalOverride = callback }
  }
}
const recipeEvent = { currentTarget: { dataset: { id: 90 } } }
function assertEmpty(c) {
  assert.equal(c.page.data.connected, false)
  assert.equal(c.page.data.user, null)
  assert.equal(c.page.data.nickname, '')
  for (const name of ['favorites', 'dislikes', 'history', 'cuisineChoices', 'allergyChoices']) assert.equal(c.page.data[name].length, 0)
  assert.equal(c.page.data.preference.cuisines.length, 0)
  assert.equal(c.page.data.preference.allergies.length, 0)
  assert.equal(c.page.data.nicknameDirty, false)
  assert.equal(c.page.data.preferenceDirty, false)
  for (const name of ['busy', 'saving', 'profileSaving', 'deleting']) assert.equal(c.page.data[name], false)
  assert.match(c.page.data.error, /重新登录/)
}

test('已登录首次进入个人页自动读取资料和收藏，不重复建立账号或弹授权', async () => {
  const c = profileClient()
  await c.page.onShow()
  assert.equal(c.page.data.connected, true)
  assert.equal(c.page.data.user.nickname, 'A 昵称')
  assert.equal(c.page.data.favorites[0].name, 'A 收藏')
  assert.deepEqual(c.calls.requests.map(call => call.url), ['/api/me', '/api/meta', '/api/me/library'])
  assert.equal(c.calls.connections.length, 0)
  assert.equal(c.calls.raw.length, 0)
  assert.equal(c.calls.modals.length, 0)
  assert.equal(c.calls.navigations.length, 0)
})

test('未登录进入个人页不自动请求或授权，点击登录进入统一登录页', async () => {
  const c = profileClient()
  c.setSession(null)
  await c.page.onShow()
  assert.equal(c.page.data.connected, false)
  assert.equal(c.page.data.user, null)
  assert.equal(c.page.data.error, '')
  assert.equal(c.calls.requests.length, 0)
  assert.equal(c.calls.connections.length, 0)
  assert.equal(c.calls.raw.length, 0)
  assert.equal(c.calls.modals.length, 0)
  assert.equal(c.calls.navigations.length, 0)
  c.page.onLogin()
  assert.deepEqual(c.calls.navigations, ['/pages/login/login'])
  await c.page.onConnect()
  assert.equal(c.calls.requests.length, 0)
  assert.equal(c.calls.connections.length, 0)
  assert.deepEqual(c.calls.navigations, ['/pages/login/login', '/pages/login/login'])
})

test('旧 A 个人页返回时清空在线数据，所有提交和详情跳转不能操作 B', async () => {
  const c = profileClient()
  await c.page.onConnect()
  assert.equal(c.page.data.user.nickname, 'A 昵称')
  const requestCount = c.calls.requests.length
  c.switchService()
  c.page.onShow()
  assertEmpty(c)
  assert.equal(Object.hasOwn(c.page.data, 'baseUrl'), false)
  await c.page.onSave()
  await c.page.onSaveNickname()
  await c.page.onRestore(recipeEvent)
  await c.page.onDeleteAccount()
  await c.page.onRefreshLibrary()
  await c.page.loadLibrary()
  c.page.onDetail(recipeEvent)
  assert.equal(c.calls.requests.length, requestCount)
  assert.equal(c.calls.behaviors.length, 0)
  assert.equal(c.calls.modals.length, 0)
  assert.equal(c.calls.navigations.length, 0)
  assert.equal(c.calls.forgets.length, 0)
})

test('提交与跳转自身检查旧页来源，即使未收到 onShow 也不会把 A 页面数据交给 B', async () => {
  for (const action of ['onSave', 'onSaveNickname', 'onRestore', 'onDeleteAccount', 'onRefreshLibrary', 'loadLibrary', 'onDetail']) {
    const c = profileClient()
    await c.page.onConnect()
    const requestCount = c.calls.requests.length
    c.switchService()
    await c.page[action](recipeEvent)
    assertEmpty(c)
    assert.equal(c.calls.requests.length, requestCount)
    assert.equal(c.calls.behaviors.length, 0)
    assert.equal(c.calls.modals.length, 0)
    assert.equal(c.calls.navigations.length, 0)
  }
})

test('同地址注销或 A→B→A 不能恢复旧在线资料，登录后可读取当前会话', async () => {
  for (const change of ['logout', 'roundtrip']) {
    const c = profileClient()
    await c.page.onConnect()
    if (change === 'logout') c.revokeSession()
    else { c.switchService(); c.switchService(BASE_A) }
    c.page.onShow()
    assertEmpty(c)
    if (change === 'logout') {
      const requestCount = c.calls.requests.length
      await c.page.onConnect()
      assert.equal(c.calls.requests.length, requestCount)
      assert.deepEqual(c.calls.navigations, ['/pages/login/login'])
      c.setSession()
    }
    await c.page.onConnect()
    assert.equal(c.page.data.connected, true)
    assert.equal(c.page.data.user.nickname, 'A 昵称')
    assert.equal(c.page.data.error, '')
  }
})

test('A 迟到昵称保存不能覆盖已连接 B，也不能解除 B 正在保存的忙态', async () => {
  const c = profileClient(), aSave = deferred(), bSave = deferred()
  await c.page.onConnect()
  c.setRequest((url, options, base) => url === '/api/me/profile' ? (base === BASE_A ? aSave.promise : bSave.promise) : undefined)
  c.page.onNicknameInput({ detail: { value: 'A 保存中' } })
  const oldSaving = c.page.onSaveNickname()
  c.switchService()
  c.page.onShow()
  await c.page.onConnect()
  c.page.onNicknameInput({ detail: { value: 'B 保存中' } })
  const currentSaving = c.page.onSaveNickname()
  assert.equal(c.page.data.profileSaving, true)
  aSave.resolve({ user: { id: 1, nickname: 'A 迟到昵称' } })
  await oldSaving
  assert.equal(c.page.data.user.nickname, 'B 昵称')
  assert.equal(c.page.data.nickname, 'B 保存中')
  assert.equal(c.page.data.profileSaving, true)
  bSave.resolve({ user: { id: 1, nickname: 'B 已保存' } })
  await currentSaving
  assert.equal(c.page.data.user.nickname, 'B 已保存')
  assert.equal(c.page.data.profileSaving, false)
  assert.deepEqual(c.calls.toasts, ['昵称已保存'])
})

test('A 迟到收藏库不能覆盖 B 的收藏、记录与屏蔽', async () => {
  const c = profileClient(), oldLibrary = deferred()
  await c.page.onConnect()
  c.setRequest((url, options, base) => url === '/api/me/library' && base === BASE_A ? oldLibrary.promise : undefined)
  const refreshing = c.page.onRefreshLibrary()
  c.switchService()
  c.page.onShow()
  await c.page.onConnect()
  oldLibrary.resolve({ favorites: [{ id: 90, name: 'A 迟到收藏' }], dislikes: [], history: [], behaviorCount: 90 })
  await refreshing
  assert.equal(c.page.data.favorites[0].name, 'B 收藏')
  assert.equal(c.page.data.dislikes[0].name, 'B 屏蔽')
  assert.equal(c.page.data.history[0].recipe.name, 'B 制作')
  assert.equal(c.page.data.behaviorCount, 3)
})

test('A 首次个人资料读取迟到时停止后续步骤，不覆盖 B 当前资料', async () => {
  const c = profileClient(), me = deferred()
  c.setRequest((url, options, base) => url === '/api/me' && base === BASE_A ? me.promise : undefined)
  const connecting = c.page.onConnect()
  c.switchService()
  c.page.onShow()
  assertEmpty(c)
  await c.page.onConnect()
  me.resolve({ authMode: 'guest', user: { id: 1, nickname: 'A 迟到昵称' }, preference: { cuisines: [], allergies: [], maxSpicy: 3, dietType: '不限', people: 1, avoidDays: 3 } })
  await connecting
  assert.equal(c.page.data.user.nickname, 'B 昵称')
  assert.equal(c.page.data.busy, false)
  assert.deepEqual(c.calls.requests.filter(call => call.base === BASE_A).map(call => call.url), ['/api/me'])
  assert.equal(c.calls.connections.length, 0)
  assert.equal(c.calls.raw.length, 0)
})

test('A 删除确认或删除请求迟到都不会删除 B 或清掉 B 会话', async () => {
  for (const phase of ['modal', 'request']) {
    const c = profileClient(), deletingRequest = deferred()
    let modal
    await c.page.onConnect()
    c.setModal(options => { modal = options; if (phase === 'request') options.success({ confirm: true }) })
    c.setRequest((url, options) => options.method === 'DELETE' ? deletingRequest.promise : undefined)
    const deleting = c.page.onDeleteAccount()
    if (phase === 'request') {
      await Promise.resolve()
      assert.equal(c.calls.requests.filter(call => call.options.method === 'DELETE').length, 1)
    }
    c.switchService()
    c.page.onShow()
    await c.page.onConnect()
    if (phase === 'modal') modal.success({ confirm: true })
    else deletingRequest.resolve({})
    await deleting
    assert.equal(c.page.data.user.nickname, 'B 昵称')
    assert.equal(c.page.data.connected, true)
    assert.equal(c.page.data.deleting, false)
    assert.equal(c.calls.requests.filter(call => call.options.method === 'DELETE').every(call => call.base === BASE_A), true)
    assert.equal(c.calls.requests.filter(call => call.options.method === 'DELETE').length, phase === 'modal' ? 0 : 1)
    assert.equal(c.calls.forgets.length, 0)
  }
})

test('同服务正常修改偏好、昵称、恢复推荐、查看详情和删除流程保持可用', async () => {
  const c = profileClient()
  await c.page.onConnect()
  c.page.onPeople({ detail: { value: '4' } })
  c.page.onSpicy({ detail: { value: '0' } })
  await c.page.onSave()
  const preference = c.calls.requests.find(call => call.url === '/api/me/preferences')
  assert.equal(preference.options.data.people, 4)
  assert.equal(preference.options.data.maxSpicy, 0)
  c.page.onNicknameInput({ detail: { value: '新昵称' } })
  await c.page.onSaveNickname()
  assert.equal(c.page.data.user.nickname, '新昵称')
  await c.page.onRestore(recipeEvent)
  assert.equal(c.calls.behaviors[0].id, 90)
  assert.equal(c.calls.behaviors[0].type, 'dislike')
  assert.equal(c.calls.behaviors[0].value, 0)
  c.page.onDetail(recipeEvent)
  assert.deepEqual(c.calls.navigations, ['/pages/recipe-detail/recipe-detail?id=90'])
  await c.page.onDeleteAccount()
  assert.equal(c.page.data.connected, true)
  assert.equal(c.page.data.deleting, false)
  c.setModal(options => options.success({ confirm: true }))
  await c.page.onDeleteAccount()
  assert.equal(c.page.data.connected, false)
  assert.equal(c.page.data.user, null)
  assert.equal(c.page.data.error, '')
  assert.equal(c.calls.forgets.length, 1)
  assert.equal(c.calls.forgets[0].base, BASE_A)
})

test('看收藏详情返回与主动刷新均保留未保存昵称及全部偏好，同时读取最新收藏', async () => {
  const c = profileClient()
  await c.page.onShow()
  c.page.onToggleNickname()
  c.page.onNicknameInput({ detail: { value: '我的草稿昵称' } })
  c.page.onCuisines({ detail: { value: [] } })
  c.page.onAllergies({ detail: { value: [] } })
  c.page.onSpicy({ detail: { value: '0' } })
  c.page.onDiet({ detail: { value: '3' } })
  c.page.onPeople({ detail: { value: '4' } })
  c.page.onAvoid({ detail: { value: '4' } })
  const draft = JSON.parse(JSON.stringify(c.page.data.preference))
  c.page.onLibraryTab({ currentTarget: { dataset: { tab: 'history' } } })
  c.page.onToggleCuisines()
  c.page.onDetail(recipeEvent)
  c.setRequest(url => url === '/api/me/library' ? Promise.resolve({ favorites: [{ id: 91, name: '刚收藏的菜' }], dislikes: [], history: [], behaviorCount: 4 }) : undefined)
  const beforeReturn = c.calls.requests.length
  for (const refresh of ['onShow', 'onConnect']) {
    await c.page[refresh]()
    assert.equal(c.page.data.nickname, '我的草稿昵称')
    assert.equal(c.page.data.user.nickname, 'A 昵称')
    assert.deepEqual(JSON.parse(JSON.stringify(c.page.data.preference)), draft)
    assert.equal(c.page.data.nicknameDirty, true)
    assert.equal(c.page.data.preferenceDirty, true)
    assert.equal(c.page.data.editingNickname, true)
    assert.equal(c.page.data.libraryTab, 'history')
    assert.equal(c.page.data.cuisinesExpanded, true)
    assert.equal(c.page.data.dietIndex, 3)
    assert.equal(c.page.data.avoidIndex, 4)
    assert.equal(c.page.data.cuisineChoices[0].checked, false)
    assert.equal(c.page.data.allergyChoices[0].checked, false)
    assert.equal(c.page.data.favorites[0].name, '刚收藏的菜')
    assert.match(c.page.data.status, /未保存.*保留/)
  }
  assert.equal(c.calls.requests.slice(beforeReturn).every(call => !call.options.method), true)
  assert.deepEqual(c.calls.navigations, ['/pages/recipe-detail/recipe-detail?id=90'])
  assert.equal(c.calls.toasts.length, 0)
})

test('成功保存各自清除未保存标记，采用服务端结果，取消后恢复最近保存值', async () => {
  const c = profileClient()
  await c.page.onConnect()
  c.page.onPeople({ detail: { value: '99' } })
  c.page.onNicknameInput({ detail: { value: '  喜欢的称呼  ' } })
  const savedPreference = { cuisines: ['A 菜系'], allergies: ['A 忌口'], maxSpicy: 1, dietType: '不限', people: 10, avoidDays: 3 }
  c.setRequest((url, options) => {
    if (url === '/api/me/preferences') return Promise.resolve({ preference: savedPreference })
    if (url === '/api/me/profile') return Promise.resolve({ user: { id: 1, nickname: '喜欢的称呼' } })
  })
  await c.page.onSave()
  assert.equal(c.page.data.preference.people, 10)
  assert.equal(c.page.data.preferenceDirty, false)
  assert.equal(c.page.data.nicknameDirty, true)
  await c.page.onSaveNickname()
  assert.equal(c.page.data.nickname, '喜欢的称呼')
  assert.equal(c.page.data.nicknameDirty, false)
  assert.equal(c.calls.requests.find(call => call.url === '/api/me/preferences').options.data.people, 99)
  c.page.onPeople({ detail: { value: '3' } })
  c.page.onNicknameInput({ detail: { value: '改了又取消' } })
  const beforeCancel = c.calls.requests.length
  c.page.onCancelPreferenceEdit()
  assert.equal(c.page.data.preference.people, 10)
  assert.equal(c.page.data.preferenceDirty, false)
  assert.equal(c.page.data.nicknameDirty, true)
  c.page.onCancelNicknameEdit()
  assert.equal(c.page.data.nickname, '喜欢的称呼')
  assert.equal(c.page.data.nicknameDirty, false)
  assert.equal(c.page.data.editingNickname, false)
  assert.equal(c.calls.requests.length, beforeCancel)
  assert.deepEqual(c.calls.toasts, ['偏好已保存', '昵称已保存'])
})

test('保存和刷新网络失败都保留草稿，取消可恢复服务端当前资料', async () => {
  const c = profileClient()
  await c.page.onConnect()
  c.page.onPeople({ detail: { value: '5' } })
  c.page.onNicknameInput({ detail: { value: '仍未保存' } })
  c.setRequest(() => Promise.reject(new Error('暂时断网')))
  await c.page.onSave()
  await c.page.onSaveNickname()
  await c.page.onShow()
  assert.equal(c.page.data.connected, true)
  assert.equal(c.page.data.preference.people, 5)
  assert.equal(c.page.data.nickname, '仍未保存')
  assert.equal(c.page.data.preferenceDirty, true)
  assert.equal(c.page.data.nicknameDirty, true)
  assert.equal(c.page.data.saving, false)
  assert.equal(c.page.data.profileSaving, false)
  assert.equal(c.page.data.busy, false)
  assert.match(c.page.data.error, /断网/)
  assert.equal(c.calls.toasts.length, 0)
  c.setRequest(url => url === '/api/me' ? Promise.resolve({ authMode: 'guest', user: { id: 1, nickname: '另一设备的新昵称' }, preference: { cuisines: [], allergies: [], maxSpicy: 0, dietType: '纯素', people: 3, avoidDays: 7 } }) : undefined)
  await c.page.onConnect()
  assert.equal(c.page.data.nickname, '仍未保存')
  assert.equal(c.page.data.preference.people, 5)
  c.page.onCancelPreferenceEdit()
  c.page.onCancelNicknameEdit()
  assert.equal(c.page.data.nickname, '另一设备的新昵称')
  assert.equal(c.page.data.preference.people, 3)
  assert.equal(c.page.data.preference.dietType, '纯素')
  assert.equal(c.page.data.dietIndex, 3)
  assert.equal(c.page.data.avoidIndex, 2)
  assert.equal(c.page.data.cuisineChoices[0].checked, false)
  assert.equal(c.page.data.allergyChoices[0].checked, false)
  assert.equal(c.page.data.nicknameDirty, false)
  assert.equal(c.page.data.preferenceDirty, false)
})

test('无变更编辑不产生草稿，刷新只保护实际改过的字段', async () => {
  for (const edited of ['nickname', 'preference']) {
    const c = profileClient()
    await c.page.onConnect()
    c.page.onNicknameInput({ detail: { value: 'A 昵称' } })
    c.page.onPeople({ detail: { value: '2' } })
    assert.equal(c.page.data.nicknameDirty, false)
    assert.equal(c.page.data.preferenceDirty, false)
    if (edited === 'nickname') c.page.onNicknameInput({ detail: { value: '草稿昵称' } })
    else c.page.onPeople({ detail: { value: '6' } })
    c.setRequest(url => url === '/api/me' ? Promise.resolve({ authMode: 'guest', user: { id: 1, nickname: '服务端新昵称' }, preference: { cuisines: [], allergies: [], maxSpicy: 0, dietType: '不限', people: 3, avoidDays: 7 } }) : undefined)
    await c.page.onShow()
    assert.equal(c.page.data.nickname, edited === 'nickname' ? '草稿昵称' : '服务端新昵称')
    assert.equal(c.page.data.preference.people, edited === 'preference' ? 6 : 3)
    assert.equal(c.page.data.nicknameDirty, edited === 'nickname')
    assert.equal(c.page.data.preferenceDirty, edited === 'preference')
  }
})

test('换服务、会话撤销和删除账号会清除未保存资料，不向新身份继承草稿', async () => {
  for (const change of ['service', 'logout', 'delete']) {
    const c = profileClient()
    await c.page.onConnect()
    c.page.onPeople({ detail: { value: '8' } })
    c.page.onNicknameInput({ detail: { value: '旧账号私有草稿' } })
    if (change === 'service') { c.switchService(); await c.page.onShow() }
    else if (change === 'logout') { c.revokeSession(); await c.page.onShow() }
    else { c.setModal(options => options.success({ confirm: true })); await c.page.onDeleteAccount() }
    assert.equal(c.page.data.nickname, '')
    assert.equal(c.page.data.preference.people, 1)
    assert.equal(c.page.data.nicknameDirty, false)
    assert.equal(c.page.data.preferenceDirty, false)
    c.setSession()
    await c.page.onConnect()
    assert.equal(c.page.data.nickname, change === 'service' ? 'B 昵称' : 'A 昵称')
    assert.equal(c.page.data.preference.people, 2)
    assert.equal(c.page.data.nicknameDirty, false)
    assert.equal(c.page.data.preferenceDirty, false)
  }
})

test('返回页刷新收到不同账号资料时清除旧草稿，即使地址和本地上下文没变化', async () => {
  const c = profileClient()
  await c.page.onConnect()
  c.page.onNicknameInput({ detail: { value: '账号1草稿' } })
  c.page.onPeople({ detail: { value: '8' } })
  c.setRequest(url => url === '/api/me' ? Promise.resolve({ authMode: 'guest', user: { id: 2, nickname: '账号2' }, preference: { cuisines: [], allergies: [], maxSpicy: 3, dietType: '不限', people: 1, avoidDays: 3 } }) : undefined)
  await c.page.onShow()
  assert.equal(c.page.data.user.id, 2)
  assert.equal(c.page.data.nickname, '账号2')
  assert.equal(c.page.data.preference.people, 1)
  assert.equal(c.page.data.nicknameDirty, false)
  assert.equal(c.page.data.preferenceDirty, false)
})

test('旧账号迟到刷新不能覆盖新账号草稿或解除新操作的忙态', async () => {
  const c = profileClient(), oldMe = deferred(), currentSave = deferred()
  await c.page.onConnect()
  c.page.onPeople({ detail: { value: '8' } })
  c.page.onNicknameInput({ detail: { value: 'A 草稿' } })
  c.setRequest((url, options, base) => url === '/api/me' && base === BASE_A ? oldMe.promise : url === '/api/me/preferences' && base === BASE_B ? currentSave.promise : undefined)
  const refreshing = c.page.onShow()
  c.switchService()
  c.page.onShow()
  await c.page.onConnect()
  c.page.onPeople({ detail: { value: '6' } })
  c.page.onNicknameInput({ detail: { value: 'B 草稿' } })
  const saving = c.page.onSave()
  oldMe.resolve({ authMode: 'guest', user: { id: 1, nickname: 'A 迟到' }, preference: { cuisines: [], allergies: [], maxSpicy: 3, dietType: '不限', people: 8, avoidDays: 3 } })
  await refreshing
  assert.equal(c.page.data.nickname, 'B 草稿')
  assert.equal(c.page.data.preference.people, 6)
  assert.equal(c.page.data.nicknameDirty, true)
  assert.equal(c.page.data.preferenceDirty, true)
  assert.equal(c.page.data.saving, true)
  currentSave.resolve({})
  await saving
  assert.equal(c.page.data.preferenceDirty, false)
  assert.equal(c.page.data.nicknameDirty, true)
  assert.deepEqual(c.calls.toasts, ['偏好已保存'])
})

test('未保存资料在会话失效响应后清除，保存期间拒绝修改和取消', async () => {
  const c = profileClient(), save = deferred()
  await c.page.onConnect()
  c.page.onPeople({ detail: { value: '6' } })
  c.page.onNicknameInput({ detail: { value: '待保存昵称' } })
  c.setRequest(url => url === '/api/me/preferences' ? save.promise : undefined)
  const saving = c.page.onSave()
  const before = c.calls.requests.length
  c.page.onPeople({ detail: { value: '9' } })
  c.page.onNicknameInput({ detail: { value: '保存时不能修改' } })
  c.page.onCancelPreferenceEdit()
  c.page.onCancelNicknameEdit()
  await c.page.onConnect()
  assert.equal(c.calls.requests.length, before)
  assert.equal(c.page.data.preference.people, 6)
  assert.equal(c.page.data.nickname, '待保存昵称')
  save.reject(Object.assign(new Error('登录失效'), { status: 401, code: 'SESSION_INVALID' }))
  await saving
  assert.equal(c.page.data.connected, false)
  assert.equal(c.page.data.nickname, '')
  assert.equal(c.page.data.preference.people, 1)
  assert.equal(c.page.data.nicknameDirty, false)
  assert.equal(c.page.data.preferenceDirty, false)
  assert.equal(c.page.data.saving, false)
  assert.equal(c.calls.toasts.length, 0)
})

test('刷新已识别为另一账号时立即清除旧草稿，即使后续分类请求失败也不可提交给新账号', async () => {
  const c = profileClient()
  await c.page.onConnect()
  c.page.onNicknameInput({ detail: { value: '账号1私有草稿' } })
  c.page.onPeople({ detail: { value: '8' } })
  c.setRequest(url => {
    if (url === '/api/me') return Promise.resolve({ authMode: 'guest', user: { id: 2, nickname: '账号2' }, preference: { cuisines: [], allergies: [], maxSpicy: 3, dietType: '不限', people: 1, avoidDays: 3 } })
    if (url === '/api/meta') return Promise.reject(new Error('分类读取失败'))
  })
  await c.page.onShow()
  assert.equal(c.page.data.connected, false)
  assert.equal(c.page.data.user, null)
  assert.equal(c.page.data.nickname, '')
  assert.equal(c.page.data.preference.people, 1)
  assert.equal(c.page.data.nicknameDirty, false)
  assert.equal(c.page.data.preferenceDirty, false)
  assert.match(c.page.data.error, /分类读取失败/)
  const before = c.calls.requests.length
  await c.page.onSave()
  await c.page.onSaveNickname()
  assert.equal(c.calls.requests.length, before)
})
