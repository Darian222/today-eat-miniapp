const serviceConfig = require('./service-config.js')

const KEYS = Object.freeze({
  customFoods: 'today-eat-what-custom-foods',
  builtInOverrides: 'today-eat-what-built-in-overrides',
  excludedFoods: 'today-eat-what-exclude-foods',
  favorites: 'today-eat-what-favorites',
  dislikeCounts: 'today-eat-what-dislike-counts',
  recipeFeedback: 'today-eat-what-recipe-feedback-v1',
  history: 'today-eat-what-history',
  filters: 'today-eat-what-filters-v2',
  preferences: 'today-eat-what-preferences-v1',
  nutritionRules: 'today-eat-what-nutrition-rules-v1',
  bodyProfile: 'today-eat-what-body-profile-v1',
  recipeCatalogCache: 'today-eat-what-recipe-catalog-v1',
  settings: 'today-eat-what-settings-v2'
})

const DEFAULT_SETTINGS = Object.freeze({
  avoidRecentDays: 7,
  defaultPeople: 1,
  defaultMealTime: '不限',
  weightedFeedback: true
})

const MAX_DISLIKE_COUNT = 20
const API_BASE_KEY = 'recipe-api-base-v1'
const SERVICE_MIGRATION_KEY = 'today-eat-what-fixed-service-v1'
const LEGACY_DEFAULT_API_BASE = 'http://127.0.0.1:3000'
let lastIdTimestamp = 0
let sameMillisecondCounter = 0

function normalizeId(id) {
  if (typeof id === 'string' && /^\d+$/.test(id)) {
    return Number(id)
  }
  return id
}

function idKey(id) {
  return String(normalizeId(id))
}

function readStorage(key, fallback) {
  const value = wx.getStorageSync(key)
  return value === undefined || value === null || value === '' ? fallback : value
}

function readArray(key) {
  const value = readStorage(key, [])
  return Array.isArray(value) ? value : []
}

function readObject(key) {
  const value = readStorage(key, {})
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function writeStorage(key, value) {
  wx.setStorageSync(key, value)
  return value
}

function uniqueIds(ids) {
  const seen = new Set()
  return ids.map(normalizeId).filter(id => {
    const key = idKey(id)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function isRecipeId(id) {
  return typeof id === 'string' && /^recipe:[1-9]\d*$/.test(id)
}

function validBase(base) {
  return typeof base === 'string' && /^https?:\/\/[a-zA-Z0-9.:-]+$/.test(base)
}

function normalizeBase(base) {
  const value = typeof base === 'string' ? base.trim().replace(/\/+$/, '') : ''
  if (!validBase(value)) throw new Error('菜谱反馈的服务地址不正确')
  return value
}

function getServiceBase() {
  const destination = normalizeBase(serviceConfig.baseUrl)
  if (serviceConfig.allowDevelopmentOverride === true) return normalizeBase(readStorage(API_BASE_KEY, destination))
  const saved = readStorage(API_BASE_KEY, null)
  if (saved === destination && readStorage(SERVICE_MIGRATION_KEY, '') === destination) return destination
  let previous
  try { previous = normalizeBase(saved === null ? LEGACY_DEFAULT_API_BASE : saved) } catch (_) { previous = null }
  // Claim pre-upgrade recipe IDs under their original backend before switching.
  // Invalid origins are quarantined. Sessions, consent, cache and outboxes stay
  // in their existing namespaces; no recipe IDs or identities move to the cloud.
  moveLegacyRecipeFeedback(previous || destination, previous === null)
  writeStorage(API_BASE_KEY, destination)
  writeStorage(SERVICE_MIGRATION_KEY, destination)
  return destination
}

function setDevelopmentServiceBase(base) {
  if (serviceConfig.allowDevelopmentOverride !== true) throw new Error('服务地址由应用统一配置')
  const destination = normalizeBase(base)
  migrateLegacyFeedback(getServiceBase())
  return writeStorage(API_BASE_KEY, destination)
}

function getFeedbackScope(base) {
  if (base === undefined) return getServiceBase()
  // Explicit scopes must not bypass the initial legacy-origin migration.
  if (serviceConfig.allowDevelopmentOverride !== true) getServiceBase()
  return normalizeBase(base)
}

function objectValue(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
}

function cleanRecipeFeedback(value) {
  const source = objectValue(value) ? value : {}
  const favorites = uniqueIds(Array.isArray(source.favorites) ? source.favorites.filter(isRecipeId) : [])
  const dislikeCounts = {}
  if (objectValue(source.dislikeCounts)) {
    Object.keys(source.dislikeCounts).filter(isRecipeId).forEach(id => {
      const count = Number(source.dislikeCounts[id])
      if (Number.isFinite(count) && count >= 1) dislikeCounts[id] = Math.min(MAX_DISLIKE_COUNT, Math.floor(count))
    })
  }
  return { favorites, dislikeCounts }
}

function validRecipeFeedback(value) {
  return objectValue(value) && Array.isArray(value.favorites) && value.favorites.every(isRecipeId) &&
    objectValue(value.dislikeCounts) && Object.keys(value.dislikeCounts).every(id =>
      isRecipeId(id) && Number.isInteger(value.dislikeCounts[id]) && value.dislikeCounts[id] > 0 && value.dislikeCounts[id] <= MAX_DISLIKE_COUNT)
}

// Backups without this envelope cannot prove which backend owns recipe IDs.
function isRecipeFeedbackSnapshot(value) {
  return !!(objectValue(value) && value.version === 1 && value.legacyClaimed === true && objectValue(value.scopes) &&
    Object.keys(value.scopes).every(base => validBase(base) && validRecipeFeedback(value.scopes[base])) &&
    (value.unassigned === undefined || validRecipeFeedback(value.unassigned)))
}

function readFeedbackSnapshot() {
  const saved = readObject(KEYS.recipeFeedback)
  const snapshot = { version: 1, legacyClaimed: saved.version === 1 && saved.legacyClaimed === true, scopes: {} }
  if (saved.version !== 1) return snapshot
  if (objectValue(saved.scopes)) {
    Object.keys(saved.scopes).filter(validBase).forEach(base => { snapshot.scopes[base] = cleanRecipeFeedback(saved.scopes[base]) })
  }
  if (objectValue(saved.unassigned)) snapshot.unassigned = cleanRecipeFeedback(saved.unassigned)
  return snapshot
}

function mergeRecipeFeedback(previous, incoming) {
  const left = cleanRecipeFeedback(previous), right = cleanRecipeFeedback(incoming)
  const dislikeCounts = { ...left.dislikeCounts }
  Object.keys(right.dislikeCounts).forEach(id => {
    dislikeCounts[id] = Math.max(dislikeCounts[id] || 0, right.dislikeCounts[id])
  })
  return { favorites: uniqueIds([...left.favorites, ...right.favorites]), dislikeCounts }
}

function moveLegacyRecipeFeedback(base, quarantine) {
  const snapshot = readFeedbackSnapshot()
  if (quarantine && !isRecipeFeedbackSnapshot(readObject(KEYS.recipeFeedback))) {
    // An invalid imported envelope cannot establish the origin of its IDs,
    // including the entries nested under apparently valid service names.
    Object.keys(snapshot.scopes).forEach(scope => {
      snapshot.unassigned = mergeRecipeFeedback(snapshot.unassigned, snapshot.scopes[scope])
    })
    snapshot.scopes = {}
    snapshot.legacyClaimed = false
  }
  const favorites = readArray(KEYS.favorites)
  const dislikeCounts = readObject(KEYS.dislikeCounts)
  const incoming = cleanRecipeFeedback({ favorites, dislikeCounts })
  const hasLegacy = incoming.favorites.length || Object.keys(incoming.dislikeCounts).length
  if (!snapshot.legacyClaimed || hasLegacy) {
    // A later unscoped import must never be claimed by another backend. Keep it
    // recoverable in backups, but exclude it from every active service.
    if (hasLegacy) {
      if (quarantine || snapshot.legacyClaimed) snapshot.unassigned = mergeRecipeFeedback(snapshot.unassigned, incoming)
      else snapshot.scopes[base] = mergeRecipeFeedback(snapshot.scopes[base], incoming)
    }
    snapshot.legacyClaimed = true
    // Commit the destination before removing old values, so an interrupted
    // migration cannot erase feedback. Repeated reads cannot reassign it.
    writeStorage(KEYS.recipeFeedback, snapshot)
  }
  if (favorites.some(isRecipeId)) writeStorage(KEYS.favorites, favorites.filter(id => !isRecipeId(id)))
  if (Object.keys(dislikeCounts).some(isRecipeId)) {
    const remaining = { ...dislikeCounts }
    Object.keys(remaining).filter(isRecipeId).forEach(id => { delete remaining[id] })
    writeStorage(KEYS.dislikeCounts, remaining)
  }
  return snapshot
}

function migrateLegacyFeedback(base = getFeedbackScope()) {
  return moveLegacyRecipeFeedback(getFeedbackScope(base), false)
}

function quarantineLegacyRecipeFeedback() {
  return moveLegacyRecipeFeedback(getFeedbackScope(), true)
}

function getFavorites(base = getFeedbackScope()) {
  const scope = getFeedbackScope(base)
  const snapshot = migrateLegacyFeedback(scope)
  const local = readArray(KEYS.favorites).filter(id => !isRecipeId(id))
  const recipes = cleanRecipeFeedback(snapshot.scopes[scope]).favorites
  return uniqueIds([...recipes, ...local])
}

function isFavorite(id, favorites = getFavorites()) {
  const key = idKey(id)
  return favorites.some(item => idKey(item) === key)
}

function toggleFavorite(id, base = getFeedbackScope()) {
  const scope = getFeedbackScope(base)
  const favorites = getFavorites(scope)
  const key = idKey(id)
  const exists = favorites.some(item => idKey(item) === key)
  const next = exists
    ? favorites.filter(item => idKey(item) !== key)
    : [normalizeId(id), ...favorites]
  if (isRecipeId(id)) {
    const snapshot = migrateLegacyFeedback(scope)
    snapshot.scopes[scope] = { ...cleanRecipeFeedback(snapshot.scopes[scope]), favorites: next.filter(isRecipeId) }
    writeStorage(KEYS.recipeFeedback, snapshot)
  } else writeStorage(KEYS.favorites, next.filter(item => !isRecipeId(item)))
  return next
}

function getDislikeCounts(base = getFeedbackScope()) {
  const scope = getFeedbackScope(base)
  const snapshot = migrateLegacyFeedback(scope)
  const local = { ...readObject(KEYS.dislikeCounts) }
  Object.keys(local).filter(isRecipeId).forEach(id => { delete local[id] })
  return { ...local, ...cleanRecipeFeedback(snapshot.scopes[scope]).dislikeCounts }
}

function saveDislikeCounts(counts, base = getFeedbackScope()) {
  const scope = getFeedbackScope(base)
  const snapshot = migrateLegacyFeedback(scope)
  const source = objectValue(counts) ? counts : {}
  const local = { ...source }
  Object.keys(local).filter(isRecipeId).forEach(id => { delete local[id] })
  snapshot.scopes[scope] = { ...cleanRecipeFeedback(snapshot.scopes[scope]), dislikeCounts: cleanRecipeFeedback({ dislikeCounts: source }).dislikeCounts }
  writeStorage(KEYS.recipeFeedback, snapshot)
  writeStorage(KEYS.dislikeCounts, local)
  return getDislikeCounts(scope)
}

function addDislike(id, base = getFeedbackScope()) {
  const scope = getFeedbackScope(base)
  const counts = getDislikeCounts(scope)
  const key = idKey(id)
  counts[key] = Math.min(MAX_DISLIKE_COUNT, Number(counts[key] || 0) + 1)
  return saveDislikeCounts(counts, scope)
}

function clearDislike(id, base = getFeedbackScope()) {
  const counts = getDislikeCounts(base)
  delete counts[idKey(id)]
  return saveDislikeCounts(counts, base)
}

function resetRecipeFeedback(base = getFeedbackScope()) {
  const scope = getFeedbackScope(base)
  const snapshot = migrateLegacyFeedback(scope)
  delete snapshot.scopes[scope]
  return writeStorage(KEYS.recipeFeedback, snapshot)
}

function clearAllRecipeFeedback() {
  // Keep the migration marker until the next deliberate import; old data cannot
  // become active again after a reset or an interrupted legacy cleanup.
  const snapshot = { version: 1, legacyClaimed: true, scopes: {} }
  writeStorage(KEYS.recipeFeedback, snapshot)
  const favorites = readArray(KEYS.favorites).filter(id => !isRecipeId(id))
  const counts = { ...readObject(KEYS.dislikeCounts) }
  Object.keys(counts).filter(isRecipeId).forEach(id => { delete counts[id] })
  writeStorage(KEYS.favorites, favorites)
  writeStorage(KEYS.dislikeCounts, counts)
  return snapshot
}

function createLocalId(prefix = 'item') {
  const timestamp = Date.now()
  sameMillisecondCounter = timestamp === lastIdTimestamp ? sameMillisecondCounter + 1 : 0
  lastIdTimestamp = timestamp
  const randomPart = Math.random().toString(36).slice(2, 10)
  return `${prefix}-${timestamp.toString(36)}-${sameMillisecondCounter.toString(36)}-${randomPart}`
}

function getSettings() {
  return {
    ...DEFAULT_SETTINGS,
    ...readObject(KEYS.settings)
  }
}

function saveSettings(settings) {
  return writeStorage(KEYS.settings, {
    ...getSettings(),
    ...settings
  })
}

function pad(value) {
  return String(value).padStart(2, '0')
}

function toDateKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function startOfDay(value = new Date()) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value)
  date.setHours(0, 0, 0, 0)
  return date
}

function startOfWeek(value = new Date()) {
  const date = startOfDay(value)
  const day = date.getDay() || 7
  date.setDate(date.getDate() - day + 1)
  return date
}

function dayDifference(a, b) {
  return Math.round((startOfDay(a) - startOfDay(b)) / 86400000)
}

function formatDateLabel(dateKey, now = new Date()) {
  const date = new Date(`${dateKey}T00:00:00`)
  const diff = dayDifference(now, date)
  if (diff === 0) return '今天'
  if (diff === 1) return '昨天'
  if (date.getFullYear() !== now.getFullYear()) {
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
  }
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

module.exports = {
  KEYS,
  DEFAULT_SETTINGS,
  normalizeId,
  idKey,
  readStorage,
  readArray,
  readObject,
  writeStorage,
  uniqueIds,
  getServiceBase,
  setDevelopmentServiceBase,
  getFeedbackScope,
  isRecipeFeedbackSnapshot,
  migrateLegacyFeedback,
  quarantineLegacyRecipeFeedback,
  getFavorites,
  isFavorite,
  toggleFavorite,
  getDislikeCounts,
  saveDislikeCounts,
  addDislike,
  clearDislike,
  resetRecipeFeedback,
  clearAllRecipeFeedback,
  createLocalId,
  getSettings,
  saveSettings,
  toDateKey,
  startOfDay,
  startOfWeek,
  dayDifference,
  formatDateLabel
}
