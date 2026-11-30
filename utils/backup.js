const { KEYS, isRecipeFeedbackSnapshot, toDateKey } = require('./storage.js')
const KEY_NAMES = Object.keys(KEYS).filter(name => name !== 'recipeCatalogCache')
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const string = (value, max = 200) => typeof value === 'string' && value.length <= max
const number = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
const id = value => Number.isSafeInteger(value) && value > 0 || string(value, 160) && value.trim().length > 0
const list = (value, check, max = 5000) => Array.isArray(value) && value.length <= max && value.every(check)

function validHistory(row) {
  if (!object(row) || !id(row.id) || !string(row.name) || !row.name.trim() ||
      typeof row.confirmedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(row.confirmedAt) || !Number.isFinite(Date.parse(row.confirmedAt))) return false
  if (own(row, 'people') && (!Number.isInteger(row.people) || !number(row.people, 1, 99))) return false
  if (own(row, 'amount') && row.amount !== null && row.amount !== '' && !number(row.amount, 0, 999999)) return false
  for (const key of ['category', 'emoji', 'foodId', 'catalogBase']) {
    if (own(row, key) && !(key === 'foodId' && id(row[key])) && !string(row[key])) return false
  }
  if (own(row, 'dateKey')) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.dateKey) || toDateKey(`${row.dateKey}T12:00:00`) !== row.dateKey) return false
  }
  return true
}

function validField(name, value) {
  if (['favorites', 'excludedFoods'].includes(name)) return list(value, id)
  if (name === 'dislikeCounts') return object(value) && Object.entries(value).every(([key, count]) => id(key) && Number.isInteger(count) && number(count, 0, 20))
  if (name === 'recipeFeedback') return isRecipeFeedbackSnapshot(value)
  if (name === 'history') return list(value, validHistory) && new Set(value.map(row => String(row.id))).size === value.length
  if (name === 'customFoods') return list(value, row => object(row) && id(row.id) && string(row.name) && row.name.trim().length > 0)
  if (name === 'builtInOverrides') return object(value) && Object.values(value).every(object)
  if (!object(value)) return false
  if (name === 'preferences') return ['tastes', 'ingredients', 'cuisines', 'excludeIngredients'].every(key => !own(value, key) || list(value[key], item => string(item, 100) && item.trim().length > 0, 100))
  if (name === 'nutritionRules') return Object.entries(value).every(([key, item]) => !['maxEnergyKcal', 'minProteinG', 'minFiberG', 'maxSodiumMg'].includes(key) || number(item, 0, 100000))
  if (name === 'bodyProfile') {
    const enums = { sex: ['', 'male', 'female'], activityLevel: ['', 'sedentary', 'light', 'moderate', 'active'], goal: ['', 'maintain', 'gentle-loss'], specialStatus: ['', 'none', 'pregnant-or-breastfeeding'] }
    for (const [key, options] of Object.entries(enums)) if (own(value, key) && !options.includes(value[key])) return false
    return ['heightCm', 'weightKg', 'age', 'targetWeightKg'].every(key => !own(value, key) || value[key] === '' ||
      (typeof value[key] === 'number' || typeof value[key] === 'string' && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value[key])) && number(Number(value[key]), 0, 1000))
  }
  const meals = ['不限', '早餐', '午餐', '下午茶', '晚餐', '夜宵']
  if (name === 'settings') return (!own(value, 'avoidRecentDays') || Number.isInteger(value.avoidRecentDays) && number(value.avoidRecentDays, 0, 365)) &&
    (!own(value, 'defaultPeople') || Number.isInteger(value.defaultPeople) && number(value.defaultPeople, 1, 99)) &&
    (!own(value, 'defaultMealTime') || meals.includes(value.defaultMealTime)) &&
    (!own(value, 'weightedFeedback') || typeof value.weightedFeedback === 'boolean')
  if (name === 'filters') return (!own(value, 'people') || Number.isInteger(value.people) && number(value.people, 1, 99)) &&
    (!own(value, 'mode') || ['random', 'preference', 'fat-loss'].includes(value.mode)) &&
    (!own(value, 'maxSpicy') || ['all', '0', '1', '2', '3', 0, 1, 2, 3].includes(value.maxSpicy)) &&
    (!own(value, 'diet') || ['不限', '荤食', '素食'].includes(value.diet)) &&
    (!own(value, 'mealTime') || meals.includes(value.mealTime)) && (!own(value, 'category') || string(value.category, 40))
  return false
}

function parseBackup(text) {
  if (typeof text !== 'string' || !text || text.length > 2 * 1024 * 1024) throw new Error('备份内容为空或过大')
  const backup = JSON.parse(text)
  if (!object(backup) || backup.appId !== 'today-eat-what' || backup.version !== 1 || !object(backup.data)) throw new Error('备份格式不正确')
  // Reject prototype keys even in optional legacy fields retained for export.
  function safe(value, depth = 0) {
    if (depth > 30) throw new Error('备份结构过深')
    if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('备份包含无效字段')
      safe(child, depth + 1)
    }
  }
  safe(backup.data)
  const data = {}
  for (const name of KEY_NAMES) {
    if (!own(backup.data, name)) continue
    const value = backup.data[name]
    if (!validField(name, value)) throw new Error(`备份中的 ${name} 数据无效`)
    data[name] = value
  }
  // Older records may omit the date key; keep them usable on the history page.
  if (data.history) data.history = data.history.map(row => ({ ...row, id: String(row.id), dateKey: row.dateKey || toDateKey(row.confirmedAt) }))
  return data
}

// Snapshot every touched key before the first mutation, including migration.
// This rolls back caught storage failures; it is not crash-atomic storage.
function importBackup(data, finalize) {
  const keys = KEY_NAMES.map(name => KEYS[name])
  const available = wx.getStorageInfoSync && wx.getStorageInfoSync().keys
  const before = keys.map(key => {
    const value = wx.getStorageSync(key)
    return { key, value, exists: available ? available.includes(key) : value !== '' && value !== undefined && value !== null }
  })
  try {
    for (const name of KEY_NAMES) {
      if (own(data, name)) wx.setStorageSync(KEYS[name], data[name])
      else wx.removeStorageSync(KEYS[name])
    }
    finalize()
  } catch (cause) {
    let restored = true
    // Free newly imported values first so they cannot consume rollback space.
    for (const { key } of before) { try { wx.removeStorageSync(key) } catch (_) { restored = false } }
    for (const { key, value, exists } of before) if (exists) {
      try { wx.setStorageSync(key, value) } catch (_) { restored = false }
    }
    throw new Error(restored ? '导入失败，已恢复原数据，请检查存储空间后重试' : '导入失败，存储仍不可用，原数据未能完整恢复，请保留备份')
  }
}

module.exports = { parseBackup, importBackup }
