import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { openDatabase } from '../src/database.js'
import { createApp } from '../src/app.js'
import { recipe } from '../src/validation.js'
import { seedRecipes } from '../src/seed-recipes.js'

const imported = () => ({ ...seedRecipes[0], name: '开放来源配方测试',
  ingredients: ['主料：' + '带定量与备料说明'.repeat(20), '盐2克'],
  steps: ['备料：' + '保留原文的温度、时间和火候。'.repeat(25), '另起锅烧热。', '炒熟盛出。', '另起锅烧热。'],
  preparations: ['腌制说明，先完成备料再操作。'], notes: ['此条仅为自动化配方测试。'],
  source: 'HowToCook · 自动化测试', sourceUrl: 'https://github.com/Anduin2017/HowToCook', sourceLicense: 'Unlicense',
  sourceText: '# 测试原文\n保留全部来源资料。', sourceIdentity: 'HowToCook:test.md',
  sourceRevision: 'test-revision', sourceCategory: '荤菜', metadataFlags: { servingsEstimated: true, cookingTimeEstimated: true },
  nutrition: null
})

test('完整菜谱保留长用量、步骤、准备与原文；重复步骤保留顺序，非法来源与营养拒绝', () => {
  const input = imported(), value = recipe(input)
  assert.deepEqual(value.steps, input.steps)
  assert.deepEqual(value.ingredients, input.ingredients)
  assert.equal(value.sourceText, input.sourceText)
  assert.equal(value.nutrition, null)
  assert.equal(value.metadataFlags.servingsEstimated, true)
  assert.throws(() => recipe({ ...input, sourceUrl: 'javascript:alert(1)' }))
  assert.throws(() => recipe({ ...input, steps: ['字'.repeat(2001), '结束'] }))
  assert.throws(() => recipe({ ...input, nutrition: { energyKcal: 100 } }))
  assert.throws(() => recipe({ ...input, metadataFlags: { field: { nested: true } } }))
})

test('视频链接保留抖音/iesdouyin/B站 HTTPS 链接，非法域名与数量被拒绝', () => {
  const input = imported()
  const videoLinks = [
    {
      platform: '抖音', title: '麻婆豆腐家常做法', url: 'https://www.iesdouyin.com/share/video/7071206735993752836',
      likeCount: 1359268, commentCount: 19829, publishedAt: '2022-03-04', query: '麻婆豆腐 做法 教程', source: 'douyin-search'
    },
    {
      platform: 'B站', title: '烤鸡翅烤箱家常做法', url: 'https://www.bilibili.com/video/BV1sF41187AJ',
      author: '蔡煮婷', likeCount: 1488, commentCount: 15, publishedAt: '2021-12-02 20:47:33', query: '烤鸡翅', source: 'octoparse-bilibili-template-2886'
    }
  ]
  const value = recipe({ ...input, videoLinks })
  assert.deepEqual(value.videoLinks, videoLinks)
  assert.throws(() => recipe({ ...input, videoLinks: [{ title: 'x', url: 'https://example.com/video/1' }] }))
  assert.throws(() => recipe({ ...input, videoLinks: [{ title: 'x', url: 'http://www.iesdouyin.com/share/video/1' }] }))
  assert.throws(() => recipe({ ...input, videoLinks: [{ title: 'x', url: 'http://www.bilibili.com/video/BV1sF41187AJ' }] }))
  assert.throws(() => recipe({ ...input, videoLinks: Array.from({ length: 6 }, () => ({ title: 'x', url: 'https://www.bilibili.com/video/BV1sF41187AJ' })) }))
})

test('菜谱快照需登录，只含已上架内容，编辑保留来源且上下架改变版本，不记录用户行为', async t => {
  const db = openDatabase(), adminToken = 'catalog-api-admin-'.repeat(3)
  const server = createApp(db, { authMode: 'guest', adminToken })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const base = `http://127.0.0.1:${server.address().port}`
  async function request(route, method = 'GET', token, body) {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: response.status, data: await response.json() }
  }
  assert.equal((await request('/api/recipe-catalog')).status, 401)
  const { data: session } = await request('/api/auth/guest', 'POST', undefined, { credential: randomBytes(32).toString('hex') })
  const before = (await request('/api/recipe-catalog', 'GET', session.token)).data
  assert.equal(before.count, 32)
  const added = await request('/api/admin/recipes', 'POST', adminToken, imported())
  assert.equal(added.status, 201)
  const id = added.data.id
  const after = (await request('/api/recipe-catalog', 'GET', session.token)).data
  assert.equal(after.count, 33)
  assert.notEqual(after.revision, before.revision)
  assert.ok(after.items.every(item => item.enabled))
  assert.ok(!('sourceText' in after.items.find(item => item.id === id)))
  assert.ok(after.items.find(item => item.id === id).notes.length)
  const updated = await request(`/api/admin/recipes/${id}`, 'PUT', adminToken, { description: '管理员修改简介', cookingTime: 35 })
  assert.equal(updated.status, 200)
  const detail = (await request(`/api/recipes/${id}`, 'GET', session.token)).data.recipe
  assert.equal(detail.sourceText, imported().sourceText)
  assert.equal(detail.sourceIdentity, imported().sourceIdentity)
  assert.equal(detail.notes[0], imported().notes[0])
  assert.equal(detail.metadataFlags.cookingTimeEstimated, false)
  assert.equal(detail.metadataFlags.servingsEstimated, true)
  await request(`/api/admin/recipes/${id}/status`, 'PUT', adminToken, { enabled: false })
  const hidden = (await request('/api/recipe-catalog', 'GET', session.token)).data
  assert.equal(hidden.count, 32)
  assert.ok(!hidden.items.some(item => item.id === id))
  assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions').get().n, 0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recommendation_logs').get().n, 0)
})
