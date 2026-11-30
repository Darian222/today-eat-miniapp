const api = require('./api.js')
const storage = require('./storage.js')

// A small outbox for explicit favorite/dislike actions only. It contains no
// credentials, preferences, body measurements, or historical recipe content.
const SYNC_KEY = 'today-eat-what-recommendation-sync-v1'
const STATE_TYPES = ['favorite', 'dislike']
const AUTH_CODES = ['CLOUD_CONTEXT_CHANGED', 'CLOUD_ACCOUNT_CHANGED', 'SESSION_INVALID', 'SESSION_EXPIRED']
const PREFERENCE_FIELDS = ['tastes', 'ingredients', 'cuisines', 'excludeIngredients']
const NUTRITION_FIELDS = ['maxEnergyKcal', 'minProteinG', 'minFiberG', 'maxSodiumMg']
const stateSends = new Map()
const feedbackEpochs = new Map()

// A reset/import replaces local intent. Cancel queued actions and make responses
// from already-sent actions unable to restore the previous local state.
function resetFeedbackSync(context = api.captureContext()) {
  api.assertContext(context)
  const saved = readSync(), scope = saved.scopes[context.base]
  if (scope) {
    scope.pending = {}
    scope.localFavorites = favoriteKeys(context.base)
    scope.localDislikes = recipeDislikes(context.base)
    scope.revision = (scope.revision || 0) + 1
    writeSync(saved)
  }
  feedbackEpochs.set(context.base, (feedbackEpochs.get(context.base) || 0) + 1)
}

function isBlockingError(error) {
  return Boolean(error && (AUTH_CODES.includes(error.code) || error.status === 401 || error.status === 403))
}

function errorWithCode(message, code) { const error = new Error(message); error.code = code; return error }
function prefix(context) { return `recipe-cloud:${context.base}:` }
function sessionFor(context) {
  api.assertContext(context)
  const session = api.getSession()
  if (!session || Date.parse(session.expiresAt) <= Date.now() + 60000) return null
  return session
}

function ownerFor(session) { return `${session.authMode}:${session.user.id}` }
// Only identity/history markers are inspected here. Account allergies and other
// hard constraints remain in memory and must be confirmed again after launch.
function accountConstraintState(context = api.captureContext()) {
  api.assertContext(context)
  const root = prefix(context), saved = wx.getStorageSync(`${root}session`)
  const scope = readSync().scopes[context.base]
  const session = sessionFor(context)
  return {
    required: Boolean(saved || scope || wx.getStorageSync(`${root}reconnect-required`) || wx.getStorageSync(`${root}credential`)),
    usable: Boolean(session),
    owner: session ? ownerFor(session) : null,
    sessionExpiresAt: session ? session.expiresAt : null
  }
}
function canUseOnline(context = api.captureContext()) {
  try { return Boolean(sessionFor(context)) } catch (_) { return false }
}

function assertOwner(context, owner) {
  api.assertContext(context)
  const session = sessionFor(context)
  if (!session || ownerFor(session) !== owner) throw errorWithCode('在线账号已改变，请重新连接后推荐', 'CLOUD_ACCOUNT_CHANGED')
  return session
}

async function authenticated(path, options, context, owner) {
  const session = assertOwner(context, owner)
  // Background home-page actions never create an account or prompt for consent.
  // Using the captured account's token also prevents an expired request from
  // being replayed automatically under a newly authenticated identity.
  try {
    const result = await api.raw(path, { ...options, token: session.token, context })
    assertOwner(context, owner)
    return result
  } catch (error) {
    api.assertContext(context)
    assertOwner(context, owner)
    throw error
  }
}

function readSync() {
  const value = wx.getStorageSync(SYNC_KEY)
  return value && value.version === 1 && value.scopes && typeof value.scopes === 'object' && !Array.isArray(value.scopes)
    ? JSON.parse(JSON.stringify(value)) : { version: 1, scopes: {} }
}
function writeSync(value) { wx.setStorageSync(SYNC_KEY, value) }
function recipeId(value) {
  if (typeof value === 'string' && /^recipe:[1-9]\d*$/.test(value)) return Number(value.slice(7))
  return Number.isInteger(value) && value > 0 ? value : null
}
function ids(value) { return [...new Set((Array.isArray(value) ? value : []).map(recipeId).filter(Boolean))] }
function preferencePayload(source = {}) {
  return Object.fromEntries(PREFERENCE_FIELDS.map(key => [key, Array.isArray(source && source[key])
    ? [...new Set(source[key].filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean))] : []]))
}
function nutritionPayload(source = {}) {
  return Object.fromEntries(NUTRITION_FIELDS.filter(key => source && Number.isFinite(source[key])).map(key => [key, source[key]]))
}
function favoriteKeys(base) { return storage.getFavorites(base).filter(id => typeof id === 'string' && /^recipe:[1-9]\d*$/.test(id)) }
function recipeDislikes(base) {
  return Object.fromEntries(Object.entries(storage.getDislikeCounts(base)).filter(([id, count]) => /^recipe:[1-9]\d*$/.test(id) && Number(count) > 0))
}
function setFavorites(favorites, base) {
  const desired = new Set(favorites)
  const previous = favoriteKeys(base)
  previous.forEach(id => { if (!desired.has(id)) storage.toggleFavorite(id, base) })
  const known = new Set(previous)
  favorites.forEach(id => { if (!known.has(id)) storage.toggleFavorite(id, base) })
}
function setDislikes(dislikeCounts, base) {
  const previous = storage.getDislikeCounts(base)
  Object.keys(previous).filter(id => /^recipe:[1-9]\d*$/.test(id)).forEach(id => { delete previous[id] })
  storage.saveDislikeCounts({ ...previous, ...dislikeCounts }, base)
}
function initialScope(owner, sessionExpiresAt) { return { owner, sessionExpiresAt, revision: 0, remoteFavorites: [], remoteDislikes: {}, localFavorites: [], localDislikes: {}, pending: {} } }
function scopeFor(context, owner) {
  const session = assertOwner(context, owner)
  const saved = readSync()
  let scope = saved.scopes[context.base]
  if (!scope || scope.owner !== owner) {
    // The same service may be used by another account. Never carry its outbox
    // or online mirrors into the new identity, even after a process restart.
    if (scope && scope.owner !== owner) { setFavorites([], context.base); setDislikes({}, context.base) }
    scope = initialScope(owner, session.expiresAt)
    scope.localFavorites = favoriteKeys(context.base)
    scope.localDislikes = recipeDislikes(context.base)
    saved.scopes[context.base] = scope
    writeSync(saved)
  } else if (scope.sessionExpiresAt !== session.expiresAt) {
    // Re-authentication is not permission to replay actions from a previous
    // revoked or logged-out session, even when it belongs to the same user.
    scope.pending = {}
    scope.sessionExpiresAt = session.expiresAt
    writeSync(saved)
  }
  return scope
}
function updateScope(context, owner, mutate) {
  assertOwner(context, owner)
  scopeFor(context, owner)
  const saved = readSync(), scope = saved.scopes[context.base]
  mutate(scope)
  assertOwner(context, owner)
  writeSync(saved)
  return scope
}
function localState(id, base) {
  const key = `recipe:${id}`
  return { favorite: storage.getFavorites(base).includes(key), dislike: Number(storage.getDislikeCounts(base)[key] || 0) > 0 }
}
function applyLocalState(id, state, base) {
  const key = `recipe:${id}`
  if (typeof state.favorite === 'boolean' && storage.getFavorites(base).includes(key) !== state.favorite) storage.toggleFavorite(key, base)
  if (typeof state.dislike === 'boolean') {
    const counts = storage.getDislikeCounts(base)
    if (state.dislike) counts[key] = Math.max(1, Number(counts[key] || 0))
    else delete counts[key]
    storage.saveDislikeCounts(counts, base)
  }
}

function applyFeedbackState(id, state, { context = api.captureContext(), owner } = {}) {
  api.assertContext(context)
  if (owner) assertOwner(context, owner)
  id = recipeId(id)
  if (!id || !state || typeof state !== 'object') throw new Error('菜谱反馈格式不正确')
  const session = sessionFor(context)
  if (session) scopeFor(context, owner || ownerFor(session))
  applyLocalState(id, state, context.base)
  if (session) {
    const currentOwner = owner || ownerFor(session)
    updateScope(context, currentOwner, scope => {
      scope.localFavorites = favoriteKeys(context.base)
      scope.localDislikes = recipeDislikes(context.base)
    })
  }
  return localState(id, context.base)
}

function mirrorFeedbackState(id, state, { context = api.captureContext() } = {}) {
  api.assertContext(context)
  id = recipeId(id)
  if (!id || !state || typeof state !== 'object') throw new Error('菜谱反馈格式不正确')
  const session = sessionFor(context)
  const merged = { ...state }
  if (session) {
    const owner = ownerFor(session), scope = scopeFor(context, owner)
    Object.values(scope.pending || {}).filter(action => action.recipeId === id).forEach(action => { merged[action.type] = Boolean(action.value) })
    updateScope(context, owner, current => {
      current.revision = (current.revision || 0) + 1
      const key = `recipe:${id}`
      if (typeof state.favorite === 'boolean') current.remoteFavorites = state.favorite ? [...new Set([...current.remoteFavorites, key])] : current.remoteFavorites.filter(value => value !== key)
      if (typeof state.dislike === 'boolean') { if (state.dislike) current.remoteDislikes[key] = 1; else delete current.remoteDislikes[key] }
    })
  }
  applyFeedbackState(id, merged, { context })
  return merged
}

function discardPending(context, owner, action) {
  try {
    updateScope(context, owner, scope => {
      if (!action) { scope.pending = {}; return }
      const key = `${action.recipeId}:${action.type}`
      if (scope.pending[key] && scope.pending[key].eventId === action.eventId) delete scope.pending[key]
    })
  } catch (_) { /* A different account or context owns its own independent box. */ }
}

async function sendStateAction(action, context, owner) {
  const epoch = feedbackEpochs.get(context.base) || 0
  const before = scopeFor(context, owner).pending[`${action.recipeId}:${action.type}`]
  if (!before || before.eventId !== action.eventId) return { state: localState(action.recipeId, context.base) }
  const result = await authenticated('/api/behaviors', { method: 'POST', data: action }, context, owner)
  if ((feedbackEpochs.get(context.base) || 0) !== epoch) return { state: localState(action.recipeId, context.base), superseded: true }
  if (!result || !result.state || typeof result.state[action.type] !== 'boolean') throw new Error('菜谱反馈数据格式不正确')
  const current = updateScope(context, owner, scope => {
    const key = `${action.recipeId}:${action.type}`
    // A slower earlier response cannot undo the user's newer toggle.
    if (scope.pending[key] && scope.pending[key].eventId === action.eventId) delete scope.pending[key]
  })
  const state = { ...result.state }
  Object.values(current.pending).filter(latest => latest.recipeId === action.recipeId).forEach(latest => { state[latest.type] = Boolean(latest.value) })
  mirrorFeedbackState(action.recipeId, state, { context })
  return { ...result, state }
}

function queueStateAction(action, context, owner) {
  const key = `${context.base}|${owner}`
  const previous = stateSends.get(key) || Promise.resolve()
  const task = previous.catch(() => {}).then(() => sendStateAction(action, context, owner))
  stateSends.set(key, task)
  task.then(() => { if (stateSends.get(key) === task) stateSends.delete(key) }, () => { if (stateSends.get(key) === task) stateSends.delete(key) })
  return task
}

async function flushPending(context, owner) {
  const pending = Object.values(scopeFor(context, owner).pending || {})
  for (const action of pending) {
    assertOwner(context, owner)
    const latest = scopeFor(context, owner).pending[`${action.recipeId}:${action.type}`]
    if (!latest || latest.eventId !== action.eventId) continue
    try { await queueStateAction(action, context, owner) }
    catch (error) { if (isBlockingError(error)) { discardPending(context, owner); throw error }; if (error.status && error.status < 500) discardPending(context, owner, action); return false }
  }
  return true
}

async function recordFeedback(id, type, value = 1, { context = api.captureContext(), eventId } = {}) {
  api.assertContext(context)
  id = recipeId(id)
  if (!id || !['favorite', 'dislike', 'view', 'cook', 'rate'].includes(type)) throw new Error('菜谱反馈格式不正确')
  if (eventId !== undefined && (typeof eventId !== 'string' || !eventId.trim() || eventId.length > 80)) throw new Error('反馈请求编号不正确')
  const session = sessionFor(context)
  const isState = STATE_TYPES.includes(type)
  if (isState && ![0, 1, false, true].includes(value)) throw new Error('菜谱反馈状态不正确')
  if (isState) value = Number(value)
  if (!session) {
    if (isState) applyLocalState(id, { [type]: Boolean(value) }, context.base)
    return isState ? { state: localState(id, context.base), pending: false, localOnly: true, sent: false } : { skipped: true, sent: false }
  }
  const owner = ownerFor(session)
  scopeFor(context, owner)
  const action = { recipeId: id, type, value, eventId: eventId === undefined ? api.eventId() : eventId }
  const epoch = feedbackEpochs.get(context.base) || 0
  if (!isState) {
    return { ...await authenticated('/api/behaviors', { method: 'POST', data: action }, context, owner), sent: true }
  }
  applyLocalState(id, { [type]: Boolean(value) }, context.base)
  updateScope(context, owner, scope => {
    scope.revision = (scope.revision || 0) + 1
    scope.pending[`${id}:${type}`] = action
    scope.localFavorites = favoriteKeys(context.base)
    scope.localDislikes = recipeDislikes(context.base)
  })
  try { return { ...await queueStateAction(action, context, owner), pending: false, sent: true } }
  catch (error) {
    if ((feedbackEpochs.get(context.base) || 0) !== epoch) return { state: localState(id, context.base), pending: false, superseded: true, sent: true }
    if (isBlockingError(error)) { discardPending(context, owner); throw error }
    if (error.status && error.status < 500) { discardPending(context, owner, action); throw error }
    return { state: localState(id, context.base), pending: true, sent: true }
  }
}

function mergeSignals(scope, library, base) {
  const serverFavorites = ids((library.favorites || []).map(item => item.id)).map(id => `recipe:${id}`)
  const serverDislikes = Object.fromEntries(ids((library.dislikes || []).map(item => item.id)).map(id => [`recipe:${id}`, 1]))
  const localFavorites = favoriteKeys(base), currentDislikes = recipeDislikes(base)
  // Keep local-only legacy entries, but permit server-side removals of previous
  // online mirrors. An explicit local toggle or queued action takes priority.
  const favorites = new Set([...localFavorites.filter(id => !scope.remoteFavorites.includes(id)), ...serverFavorites])
  scope.localFavorites.filter(id => !localFavorites.includes(id)).forEach(id => favorites.delete(id))
  localFavorites.filter(id => !scope.localFavorites.includes(id)).forEach(id => favorites.add(id))
  const dislikes = { ...Object.fromEntries(Object.entries(currentDislikes).filter(([id]) => !scope.remoteDislikes[id])), ...serverDislikes }
  Object.keys(scope.localDislikes).filter(id => !currentDislikes[id]).forEach(id => { delete dislikes[id] })
  Object.entries(currentDislikes).forEach(([id, count]) => { if (count !== scope.localDislikes[id]) dislikes[id] = count })
  Object.values(scope.pending || {}).forEach(action => {
    const id = `recipe:${action.recipeId}`
    if (action.type === 'favorite') { if (action.value) favorites.add(id); else favorites.delete(id) }
    if (action.type === 'dislike') { if (action.value) dislikes[id] = Math.max(1, currentDislikes[id] || 1); else delete dislikes[id] }
  })
  return { favoriteIds: [...favorites], dislikeCounts: dislikes, remoteFavorites: serverFavorites, remoteDislikes: serverDislikes }
}

async function loadOnlineSignals({ context = api.captureContext() } = {}) {
  api.assertContext(context)
  const session = sessionFor(context)
  if (!session) return null
  const owner = ownerFor(session)
  scopeFor(context, owner)
  try {
    await flushPending(context, owner)
    const revision = scopeFor(context, owner).revision || 0
    const me = await authenticated('/api/me', {}, context, owner)
    if (!me || !me.user || `${me.authMode}:${me.user.id}` !== owner) throw errorWithCode('在线账号已改变，请重新连接后推荐', 'CLOUD_ACCOUNT_CHANGED')
    const library = await authenticated('/api/me/library', {}, context, owner)
    if (!library || !Array.isArray(library.favorites) || !Array.isArray(library.dislikes)) throw new Error('在线偏好数据格式不正确')
    const scope = scopeFor(context, owner)
    // A library read that started before a successful toggle is an older
    // snapshot. Do not let it undo newer detail/home feedback.
    if ((scope.revision || 0) !== revision) return { context, owner, sessionExpiresAt: session.expiresAt, preferences: me.preference || {}, favoriteIds: favoriteKeys(context.base), dislikeCounts: recipeDislikes(context.base), pendingCount: Object.keys(scope.pending).length }
    const merged = mergeSignals(scope, library, context.base)
    assertOwner(context, owner)
    setFavorites(merged.favoriteIds, context.base)
    setDislikes(merged.dislikeCounts, context.base)
    const saved = updateScope(context, owner, current => {
      current.remoteFavorites = merged.remoteFavorites; current.remoteDislikes = merged.remoteDislikes
      current.localFavorites = merged.favoriteIds; current.localDislikes = merged.dislikeCounts
    })
    return { context, owner, sessionExpiresAt: session.expiresAt, preferences: me.preference || {}, favoriteIds: merged.favoriteIds, dislikeCounts: merged.dislikeCounts, pendingCount: Object.keys(saved.pending).length }
  } catch (error) {
    if (isBlockingError(error)) { discardPending(context, owner); throw error }
    if (error.status && error.status < 500) throw error
    return null
  }
}

async function requestRecommendation(options = {}) {
  const context = options.context || api.captureContext()
  api.assertContext(context)
  const session = sessionFor(context)
  if (!session) return null
  const owner = ownerFor(session)
  scopeFor(context, owner)
  const candidates = options.candidates || []
  if (candidates.some(food => food.catalogBase && food.catalogBase !== context.base)) throw errorWithCode('菜谱来源已改变，请重新选择', 'CLOUD_CONTEXT_CHANGED')
  const candidateIds = ids(options.candidateIds || candidates.map(food => food.recipeId || food.id))
  if (candidateIds.length > 5000) throw new Error('候选菜谱过多，请缩小筛选条件')
  const candidateSet = new Set(candidateIds)
  const localFavoriteIds = ids(storage.getFavorites(context.base).filter(id => typeof id === 'string' && id.startsWith('recipe:'))).filter(id => candidateSet.has(id))
  const localDislikeCounts = Object.fromEntries(Object.entries(recipeDislikes(context.base)).filter(([id]) => candidateSet.has(recipeId(id))).map(([id, count]) => [String(recipeId(id)), count]))
  const data = { candidateIds, localPreferences: preferencePayload(options.localPreferences), localFavoriteIds, localDislikeCounts }
  if (typeof options.mode === 'string') data.mode = options.mode
  // Derived meal plans may contain body measurements and many additional
  // targets. Only these four dish-selection limits may cross the API boundary.
  if (options.nutritionRules !== undefined) data.nutritionRules = nutritionPayload(options.nutritionRules)
  if (typeof options.weightedFeedback === 'boolean') data.weightedFeedback = options.weightedFeedback
  if (Number.isFinite(options.avoidRecentDays)) data.avoidRecentDays = options.avoidRecentDays
  if (options.excludeId !== undefined && options.excludeId !== null) data.excludeId = recipeId(options.excludeId)
  try {
    const result = await authenticated('/api/recommendations/unified', { method: 'POST', data }, context, owner)
    if (!result || !Object.prototype.hasOwnProperty.call(result, 'item')) throw new Error('推荐结果格式不正确')
    if (result.item !== null && (!result.item || !Number.isInteger(result.item.id) || !candidateIds.includes(result.item.id))) throw new Error('推荐结果不在本次筛选范围内')
    return result
  } catch (error) {
    if (isBlockingError(error)) { discardPending(context, owner); throw error }
    if (error.status && error.status < 500) throw error
    return null
  }
}

module.exports = { SYNC_KEY, resetFeedbackSync, accountConstraintState, canUseOnline, isBlockingError, requestRecommendation, loadOnlineSignals, recordFeedback, applyFeedbackState, mirrorFeedbackState }
