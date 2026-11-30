const test = require('node:test')
const assert = require('node:assert/strict')
const { homePresentation } = require('../utils/home-presentation.js')

const ready = Object.freeze({
  mode: 'random', catalogConnected: true, catalogLoading: false,
  onlineSignalsLoading: false, accountConstraintsBlocked: false,
  hasSession: true, bodyReady: true, bodyEditing: false,
  candidateCount: 415, nutritionMissingCount: 0
})
const modes = ['random', 'preference', 'fat-loss']

test('资料仍在读取时，任何模式都等待，不能凭已有菜谱数量开始推荐', () => {
  for (const mode of modes) {
    for (const pending of [{ catalogLoading: true }, { onlineSignalsLoading: true }]) {
      const result = homePresentation({ ...ready, mode, ...pending, accountConstraintsBlocked: true })
      assert.equal(result.busy, true)
      assert.notEqual(result.action, 'start')
    }
  }
})

test('账号限制未知时，已有大量菜谱、完整身体资料也不能开始或调整条件绕过', () => {
  for (const mode of modes) {
    for (const hasSession of [true, false]) {
      const result = homePresentation({ ...ready, mode, accountConstraintsBlocked: true, hasSession })
      assert.equal(result.action, hasSession ? 'retry' : 'login')
      assert.equal(result.busy, false)
      assert.equal(result.needsAttention, true)
      assert.match(result.description, /过敏|忌口/)
      assert.doesNotMatch(`${result.title}${result.description}`, /415|合适选项/)
    }
  }
})

test('未取得菜谱时，有会话重试，无会话登录，不直接开始', () => {
  for (const hasSession of [true, false]) {
    const result = homePresentation({ ...ready, catalogConnected: false, hasSession })
    assert.equal(result.action, hasSession ? 'retry' : 'login')
    assert.equal(result.needsAttention, true)
  }
})

test('减脂资料未准备好或正在编辑时，必须先核对身体资料', () => {
  for (const draft of [{ bodyReady: false }, { bodyReady: true, bodyEditing: true }]) {
    const result = homePresentation({ ...ready, mode: 'fat-loss', ...draft })
    assert.equal(result.action, 'body')
    assert.equal(result.needsAttention, true)
  }
  assert.equal(homePresentation({ ...ready, mode: 'fat-loss', bodyReady: false, accountConstraintsBlocked: true }).action, 'retry')
})

test('没有可用菜谱时仅引导调整条件，营养资料缺失不伪装成准备就绪', () => {
  for (const candidateCount of [0, -1, NaN, Infinity, undefined]) {
    assert.equal(homePresentation({ ...ready, candidateCount }).action, 'filters')
  }
  const result = homePresentation({ ...ready, mode: 'fat-loss', candidateCount: 0, nutritionMissingCount: 23 })
  assert.equal(result.action, 'filters')
  assert.match(result.description, /营养资料还不完整/)
})

test('限制已核对且已有菜谱可用时，无会话也保留原有的离线推荐能力', () => {
  for (const mode of modes) {
    const result = homePresentation({ ...ready, mode, hasSession: false })
    assert.equal(result.action, 'start')
    assert.equal(result.busy, false)
    assert.equal(result.needsAttention, false)
  }
})

test('三种模式的主操作自然区分，未知模式回到随机推荐', () => {
  const presentations = modes.map(mode => homePresentation({ ...ready, mode }))
  assert.equal(new Set(presentations.map(result => result.actionLabel)).size, modes.length)
  for (const result of presentations) {
    assert.equal(result.action, 'start')
    assert.doesNotMatch(`${result.title}${result.description}${result.actionLabel}`, /后台|算法|候选|同步/)
  }
  assert.deepEqual(homePresentation({ ...ready, mode: 'unknown' }), homePresentation(ready))
})

test('纯展示函数不修改传入状态，也不依赖微信接口或网络', () => {
  const before = JSON.stringify(ready)
  assert.deepEqual(homePresentation(ready), homePresentation(ready))
  assert.equal(JSON.stringify(ready), before)
  assert.equal(homePresentation().action, 'login')
})
