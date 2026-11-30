const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function detailClient(error) {
  const cached = { id: 90, name: '来源配方', servings: 2, ingredients: ['鸡蛋2个', '水120毫升'], steps: ['打散蛋液', '蒸至熟透'], preparations: ['蒸锅先预热'], notes: ['按步骤控制火候'], sourceUrl: 'https://github.com/Anduin2017/HowToCook' }
  let page, reads = 0
  const behaviors = [], clipboard = []
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../pages/recipe-detail/recipe-detail.js'), 'utf8'), {
    Page: definition => { page = definition },
    wx: { setClipboardData: options => clipboard.push(options.data) },
    require: name => {
      if (name.includes('recommendation-service')) return { mirrorFeedbackState: (id, state) => state, recordFeedback: async () => ({ skipped: true, sent: false }) }
      if (name.includes('recipe-catalog')) return { readSnapshot() { reads++; return { items: [cached] } } }
      if (name.includes('api')) return { captureContext: () => ({ base: 'http://service-a.test', epoch: 0 }), assertContext() {}, request: async () => { if (error) throw error; return { recipe: cached, people: 4, portionScale: 2, state: { favorite: true } } }, behavior: async (...args) => { behaviors.push(args); return { state: {} } } }
      if (name.includes('storage')) return {}
      throw new Error(name)
    }
  })
  page.data = JSON.parse(JSON.stringify(page.data))
  page.setData = patch => Object.assign(page.data, patch)
  page._id = 90; page._people = 4
  return { page, behaviors, clipboard, cached, reads: () => reads }
}

test('详情仅在断网时读取当前服务缓存，保留完整配方并禁止离线提交反馈', async () => {
  const c = detailClient(new Error('无法连接菜谱服务，请检查服务地址与网络'))
  await c.page.load()
  assert.equal(c.page.data.offlineCopy, true)
  assert.equal(c.page.data.portionScale, 2)
  assert.equal(c.page.data.recipe.steps.length, 2)
  assert.equal(c.page.data.recipe.preparations[0], '蒸锅先预热')
  assert.equal(await c.page.feedback('favorite', 1), false)
  await c.page.onCook()
  assert.equal(c.behaviors.length, 0)
  c.page.onCopySource()
  assert.deepEqual(c.clipboard, [c.cached.sourceUrl])
})

test('下架、登录失效和服务切换错误不能用旧缓存遮掩', async () => {
  for (const fields of [{ status: 404 }, { status: 401 }, { code: 'CLOUD_CONTEXT_CHANGED' }]) {
    const c = detailClient(Object.assign(new Error('无法连接菜谱服务'), fields))
    await c.page.load()
    assert.equal(c.reads(), 0)
    assert.equal(c.page.data.recipe, null)
    assert.equal(c.page.data.offlineCopy, false)
    assert.equal(c.page.data.error, fields.code === 'CLOUD_CONTEXT_CHANGED' ? '登录状态或服务地址已改变，请返回当前菜谱列表重新打开' : '无法连接菜谱服务')
  }
})

test('在线详情使用最新配方与反馈状态，浏览记录不依赖缓存', async () => {
  const c = detailClient()
  await c.page.load()
  assert.equal(c.reads(), 0)
  assert.equal(c.page.data.offlineCopy, false)
  assert.equal(c.page.data.state.favorite, true)
  assert.equal(c.behaviors[0][1], 'view')
  c.page.onToggleOriginal()
  assert.equal(c.page.data.showOriginal, true)
})

test('来源未注明或仅估计人数时，离线详情不把兼容占位值用于食材倍数', async () => {
  for (const flag of ['servingsUnknown', 'servingsEstimated']) {
    const c = detailClient(new Error('无法连接菜谱服务，请检查服务地址与网络'))
    c.cached.metadataFlags = { [flag]: true }
    await c.page.load()
    assert.equal(c.page.data.offlineCopy, true)
    assert.equal(c.page.data.people, 4)
    assert.equal(c.page.data.portionScale, null)
    assert.deepEqual(c.page.data.recipe.ingredients, ['鸡蛋2个', '水120毫升'])
  }
})
