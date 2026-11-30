const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const BASE_KEY = 'recipe-api-base-v1'
const A = 'http://127.0.0.1:3000'
const B = 'http://127.0.0.1:4000'
const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))

function client(initial = []) {
  const storage = new Map(initial.map(([key, value]) => [key, copy(value)]))
  let failingKey = ''
  const wx = {
    getStorageSync: key => copy(storage.get(key)) ?? '',
    setStorageSync(key, value) {
      if (key === failingKey) throw new Error('storage quota exceeded')
      storage.set(key, copy(value))
    },
    removeStorageSync: key => storage.delete(key)
  }
  const module = { exports: {} }
  const filename = path.resolve(__dirname, '../utils/storage.js')
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, wx,
    require(name) {
      assert.equal(name, './service-config.js', 'Storage may only require static service configuration')
      return { baseUrl: A, allowDevelopmentOverride: true }
    }
  }, { filename })
  return { storage, s: module.exports, fail: key => { failingKey = key }, switchTo: base => storage.set(BASE_KEY, base) }
}

test('相同菜谱编号的收藏与降权按服务保存，取消与清除只影响当前服务', () => {
  const c = client(), s = c.s
  s.toggleFavorite('recipe:1')
  s.addDislike('recipe:1')
  s.addDislike('recipe:1')
  c.switchTo(B)
  assert.deepEqual(copy(s.getFavorites()), [])
  assert.deepEqual(copy(s.getDislikeCounts()), {})
  assert.equal(s.isFavorite('recipe:1'), false)
  s.toggleFavorite('recipe:1')
  s.addDislike('recipe:1')
  assert.deepEqual(copy(s.getFavorites()), ['recipe:1'])
  s.toggleFavorite('recipe:1')
  s.clearDislike('recipe:1')
  assert.deepEqual(copy(s.getFavorites()), [])
  assert.deepEqual(copy(s.getDislikeCounts()), {})
  c.switchTo(A)
  assert.deepEqual(copy(s.getFavorites()), ['recipe:1'])
  assert.deepEqual(copy(s.getDislikeCounts()), { 'recipe:1': 2 })
})

test('服务配置来源与 API 一致，显式作用域不受当前服务改变影响', () => {
  const c = client(), s = c.s
  assert.equal(s.getFeedbackScope(), A)
  c.switchTo(` ${B}/// `)
  assert.equal(s.getFeedbackScope(), B)
  s.toggleFavorite('recipe:7', A)
  s.addDislike('recipe:7', A)
  assert.deepEqual(copy(s.getFavorites()), [])
  assert.deepEqual(copy(s.getFavorites(A)), ['recipe:7'])
  assert.deepEqual(copy(s.getDislikeCounts(A)), { 'recipe:7': 1 })
  assert.throws(() => s.getFeedbackScope('invalid'), /服务地址/)
})

test('升级迁移仅认领一次原服务，旧数字与自定义 ID 不转换成后台菜谱', () => {
  const c = client(), s = c.s, k = s.KEYS
  c.storage.set(k.favorites, [1, '1', 'custom-old', 'recipe:1', 'recipe:1'])
  c.storage.set(k.dislikeCounts, { 1: 2, 'custom-old': 3, 'recipe:1': 4 })
  s.migrateLegacyFeedback(A)
  assert.deepEqual(c.storage.get(k.favorites), [1, '1', 'custom-old'])
  assert.deepEqual(c.storage.get(k.dislikeCounts), { 1: 2, 'custom-old': 3 })
  assert.deepEqual(copy(s.getFavorites()), ['recipe:1', 1, 'custom-old'])
  c.switchTo(B)
  assert.deepEqual(copy(s.getFavorites()), [1, 'custom-old'])
  assert.deepEqual(copy(s.getDislikeCounts()), { 1: 2, 'custom-old': 3 })
  assert.deepEqual(copy(s.getFavorites(A)), ['recipe:1', 1, 'custom-old'])
  assert.equal(s.isRecipeFeedbackSnapshot(c.storage.get(k.recipeFeedback)), true)
})

test('已认领后再出现的无来源菜谱数据进入隔离区，不复制到另一个后台', () => {
  const c = client(), s = c.s, k = s.KEYS
  c.storage.set(k.favorites, ['recipe:1'])
  s.migrateLegacyFeedback(A)
  c.switchTo(B)
  c.storage.set(k.favorites, ['recipe:9'])
  c.storage.set(k.dislikeCounts, { 'recipe:9': 3 })
  assert.deepEqual(copy(s.getFavorites()), [])
  assert.deepEqual(copy(s.getDislikeCounts()), {})
  assert.deepEqual(c.storage.get(k.recipeFeedback).unassigned, { favorites: ['recipe:9'], dislikeCounts: { 'recipe:9': 3 } })
  assert.deepEqual(copy(s.getFavorites(A)), ['recipe:1'])
})

test('无来源旧备份导入只隔离 recipe ID，原始数据可继续备份但不参与任何服务', () => {
  const c = client([[BASE_KEY, B]]), s = c.s, k = s.KEYS
  c.storage.set(k.favorites, ['recipe:1', 5, 'custom-old'])
  c.storage.set(k.dislikeCounts, { 'recipe:1': 6, 5: 2 })
  s.quarantineLegacyRecipeFeedback()
  assert.deepEqual(copy(s.getFavorites()), [5, 'custom-old'])
  assert.deepEqual(copy(s.getDislikeCounts()), { 5: 2 })
  assert.deepEqual(copy(s.getFavorites(A)), [5, 'custom-old'])
  assert.deepEqual(c.storage.get(k.recipeFeedback).unassigned, { favorites: ['recipe:1'], dislikeCounts: { 'recipe:1': 6 } })
  assert.equal(s.isRecipeFeedbackSnapshot(c.storage.get(k.recipeFeedback)), true)
})

test('带来源的新备份在另一个当前服务恢复后仍保留每个后台的归属', () => {
  const c = client(), s = c.s, k = s.KEYS
  s.toggleFavorite('recipe:1', A)
  s.addDislike('recipe:1', A)
  s.toggleFavorite('recipe:2', B)
  s.addDislike('recipe:2', B)
  const snapshot = c.storage.get(k.recipeFeedback)
  const restored = client([[BASE_KEY, B], [k.recipeFeedback, snapshot]])
  assert.equal(restored.s.isRecipeFeedbackSnapshot(snapshot), true)
  assert.deepEqual(copy(restored.s.getFavorites()), ['recipe:2'])
  assert.deepEqual(copy(restored.s.getDislikeCounts()), { 'recipe:2': 1 })
  assert.deepEqual(copy(restored.s.getFavorites(A)), ['recipe:1'])
  assert.deepEqual(copy(restored.s.getDislikeCounts(A)), { 'recipe:1': 1 })
})

test('重置当前后台反馈保留另一后台，全清后不会重新认领已隔离记录', () => {
  const c = client(), s = c.s, k = s.KEYS
  s.toggleFavorite('recipe:1', A)
  s.addDislike('recipe:1', A)
  s.toggleFavorite('recipe:2', B)
  s.addDislike('recipe:2', B)
  s.resetRecipeFeedback(A)
  assert.deepEqual(copy(s.getFavorites(A)), [])
  assert.deepEqual(copy(s.getDislikeCounts(A)), {})
  assert.deepEqual(copy(s.getFavorites(B)), ['recipe:2'])
  s.clearAllRecipeFeedback()
  assert.deepEqual(copy(s.getFavorites(B)), [])
  assert.deepEqual(copy(s.getDislikeCounts(B)), {})
  c.storage.set(k.favorites, ['recipe:8'])
  assert.deepEqual(copy(s.getFavorites(B)), [])
  assert.deepEqual(c.storage.get(k.recipeFeedback).unassigned.favorites, ['recipe:8'])
})

test('降权上限保留，显式保存和删除不会覆盖其他服务', () => {
  const c = client(), s = c.s
  for (let index = 0; index < 25; index++) s.addDislike('recipe:1', A)
  s.saveDislikeCounts({ 'recipe:2': 7 }, B)
  assert.deepEqual(copy(s.getDislikeCounts(A)), { 'recipe:1': 20 })
  assert.deepEqual(copy(s.getDislikeCounts(B)), { 'recipe:2': 7 })
  s.clearDislike('recipe:2', B)
  assert.deepEqual(copy(s.getDislikeCounts(B)), {})
  assert.deepEqual(copy(s.getDislikeCounts(A)), { 'recipe:1': 20 })
})

test('迁移目标写入失败时保留旧数据，重试后归属不丢失', () => {
  const c = client(), s = c.s, k = s.KEYS
  c.storage.set(k.favorites, ['recipe:1'])
  c.storage.set(k.dislikeCounts, { 'recipe:1': 3 })
  c.fail(k.recipeFeedback)
  assert.throws(() => s.migrateLegacyFeedback(A), /quota/)
  assert.deepEqual(c.storage.get(k.favorites), ['recipe:1'])
  assert.deepEqual(c.storage.get(k.dislikeCounts), { 'recipe:1': 3 })
  c.fail('')
  assert.deepEqual(copy(s.getFavorites(A)), ['recipe:1'])
  assert.deepEqual(copy(s.getDislikeCounts(A)), { 'recipe:1': 3 })
})

test('旧 key 清理失败后的重试不会把原后台记录归给新后台', () => {
  const c = client(), s = c.s, k = s.KEYS
  c.storage.set(k.favorites, ['recipe:1'])
  c.fail(k.favorites)
  assert.throws(() => s.migrateLegacyFeedback(A), /quota/)
  c.fail('')
  c.switchTo(B)
  assert.deepEqual(copy(s.getFavorites(B)), [])
  assert.deepEqual(copy(s.getFavorites(A)), ['recipe:1'])
})

test('导入信封校验拒绝缺少归属、错误版本、非菜谱 ID 和非法计数', () => {
  const s = client().s
  const valid = { version: 1, legacyClaimed: true, scopes: { [A]: { favorites: ['recipe:1'], dislikeCounts: { 'recipe:1': 2 } } } }
  assert.equal(s.isRecipeFeedbackSnapshot(valid), true)
  assert.equal(s.isRecipeFeedbackSnapshot({ ...valid, legacyClaimed: false }), false)
  assert.equal(s.isRecipeFeedbackSnapshot({ ...valid, version: 2 }), false)
  assert.equal(s.isRecipeFeedbackSnapshot({ ...valid, scopes: { unknown: valid.scopes[A] } }), false)
  assert.equal(s.isRecipeFeedbackSnapshot({ ...valid, scopes: { [A]: { favorites: [1], dislikeCounts: {} } } }), false)
  assert.equal(s.isRecipeFeedbackSnapshot({ ...valid, scopes: { [A]: { favorites: [], dislikeCounts: { 'recipe:1': -2 } } } }), false)
})

test('无效备份信封中貌似带服务名的记录也只隔离保存', () => {
  const c = client(), s = c.s, k = s.KEYS
  c.storage.set(k.recipeFeedback, { version: 1, legacyClaimed: false, scopes: {
    [A]: { favorites: ['recipe:1'], dislikeCounts: { 'recipe:1': 3 } }
  } })
  s.quarantineLegacyRecipeFeedback()
  assert.deepEqual(copy(s.getFavorites(A)), [])
  assert.deepEqual(copy(s.getDislikeCounts(A)), {})
  assert.deepEqual(c.storage.get(k.recipeFeedback).unassigned, { favorites: ['recipe:1'], dislikeCounts: { 'recipe:1': 3 } })
})
