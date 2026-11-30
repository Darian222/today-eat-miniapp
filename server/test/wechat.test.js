import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { openDatabase, behaviorRows, seedDemo } from '../src/database.js'
import { createApp } from '../src/app.js'
import { wechatLogin } from '../src/wechat.js'
import { login } from '../src/auth.js'

const config = { authMode: 'wechat', wechatAppId: 'wx1234567890abcdef', wechatAppSecret: 'test-only-secret' }
async function fixture(t, fetcher, settings = config) {
  const db = openDatabase(), server = createApp(db, settings, { wechatFetch: fetcher })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); db.close() })
  async function request(route, body, token, method = body ? 'POST' : 'GET') {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api${route}`, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    })
    return { status: r.status, body: await r.json() }
  }
  return { db, request }
}

test('微信登录使用官方服务端交换：同账号跨设备恢复，用户隔离，删除级联', async t => {
  const used = new Set()
  const { db, request } = await fixture(t, async (url, options) => {
    assert.equal(url.origin, 'https://api.weixin.qq.com')
    assert.equal(url.pathname, '/sns/jscode2session')
    assert.equal(url.searchParams.get('secret'), config.wechatAppSecret)
    assert.equal(url.searchParams.get('grant_type'), 'authorization_code')
    assert.equal(options.redirect, 'error'); assert.ok(options.signal)
    const code = url.searchParams.get('js_code')
    if (used.has(code)) return { ok: true, json: async () => ({ errcode: 40163 }) }
    used.add(code)
    return { ok: true, json: async () => ({ openid: code.startsWith('alice') ? 'openid-alice' : 'openid-bob', session_key: 'secret-session-key' }) }
  })
  const a = (await request('/auth/wechat', { code: 'alice-1', openid: 'forged' })).body
  assert.equal(a.authMode, 'wechat')
  assert.ok(!JSON.stringify(a).includes('openid'))
  assert.ok(!JSON.stringify(a).includes('secret'))
  await request('/behaviors', { recipeId: 1, type: 'favorite', value: 1, eventId: 'favorite' }, a.token)
  const anotherDevice = (await request('/auth/wechat', { code: 'alice-2' })).body
  const b = (await request('/auth/wechat', { code: 'bob-1' })).body
  assert.equal(a.user.id, anotherDevice.user.id)
  assert.notEqual(a.user.id, b.user.id)
  assert.equal((await request('/me', null, a.token)).status, 200)
  assert.equal((await request('/me/library', null, anotherDevice.token)).body.favorites.length, 1)
  assert.equal((await request('/me/library', null, b.token)).body.favorites.length, 0)
  assert.equal((await request('/auth/wechat', { code: 'alice-1' })).status, 401)
  assert.equal((await request('/auth/guest', { credential: 'a'.repeat(64) })).status, 403)
  const guest = login(db, 'b'.repeat(64))
  assert.equal((await request('/me', null, guest.token)).status, 401)
  await request('/me', null, anotherDevice.token, 'DELETE')
  assert.equal((await request('/me', null, a.token)).status, 401)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM wechat_identities WHERE user_id=?').get(a.user.id).n, 0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions WHERE user_id=?').get(a.user.id).n, 0)
  assert.equal((await request('/me', null, b.token)).status, 200)
})

test('默认关闭访客登录；缺配置不创建账号、不降级', async t => {
  const { db, request } = await fixture(t, () => { throw new Error('must not call') }, {})
  const health = (await request('/health')).body
  assert.equal(health.authMode, 'wechat'); assert.equal(health.loginReady, false)
  assert.equal((await request('/auth/wechat', { code: 'valid' })).status, 503)
  assert.equal((await request('/auth/guest', { credential: 'a'.repeat(64) })).status, 403)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 0)
})

test('微信错误、异常响应和网络故障不泄露密钥、不创建用户', async () => {
  const cases = [
    [{ errcode: 40029, errmsg: config.wechatAppSecret }, 401],
    [{ errcode: 45011 }, 429], [{ errcode: 40013 }, 502], [null, 502],
    [{ openid: 'id' }, 502], [{ openid: {}, session_key: 's' }, 502]
  ]
  const db = openDatabase()
  try {
    for (const [data, status] of cases) await assert.rejects(wechatLogin(db, config, 'code', async () => ({ ok: true, json: async () => data })), e => e.status === status && !e.message.includes(config.wechatAppSecret))
    for (const fetcher of [async () => { throw new Error(config.wechatAppSecret) }, async () => ({ ok: false }), async () => ({ ok: true, json: async () => { throw new Error('json') } })]) {
      await assert.rejects(wechatLogin(db, config, 'code', fetcher), e => e.status === 502 && !e.message.includes(config.wechatAppSecret))
    }
    for (const code of ['', {}, ' ', 'x'.repeat(257)]) await assert.rejects(wechatLogin(db, config, code), e => e.status === 400)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 0)
  } finally { db.close() }
})

test('微信诊断只返回规范错误码和固定提示，不回传上游原文或创建账号', async t => {
  const upstreamPrivate = `https://api.weixin.qq.com/sns/jscode2session?secret=${config.wechatAppSecret}&js_code=private-login-code&session_key=private-session-key`
  const cases = [
    [40013, 502, 'AppID 无效'], [40125, 502, 'AppSecret 校验失败'],
    ['40164', 502, 'IP 白名单'], [40226, 502, '安全策略'],
    [40029, 401, '凭证已失效'], [40163, 401, '凭证已失效'],
    [45011, 429, '过于频繁'], [-1, 503, '服务繁忙'], [99999, 502, '核对错误码']
  ]
  let responseData
  const { db, request } = await fixture(t, async () => ({ ok: true, json: async () => responseData }))
  for (const [errcode, status, hint] of cases) {
    responseData = { errcode, errmsg: upstreamPrivate, openid: 'private-openid', session_key: 'private-session-key' }
    const response = await request('/auth/wechat', { code: 'private-login-code' })
    assert.equal(response.status, status)
    assert.ok(response.body.message.includes(`微信错误码：${Number(errcode)}`))
    assert.ok(response.body.message.includes(hint))
    const body = JSON.stringify(response.body)
    for (const privateValue of [config.wechatAppSecret, 'private-login-code', 'private-session-key', 'private-openid', 'api.weixin.qq.com']) assert.ok(!body.includes(privateValue))
  }
  for (const errcode of ['40125\nsecret', {}, [40125], true, null, 1.5, 1e30]) {
    responseData = { errcode, errmsg: upstreamPrivate }
    const response = await request('/auth/wechat', { code: 'private-login-code' })
    assert.equal(response.status, 502)
    assert.equal(response.body.message, '微信登录响应异常')
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM wechat_identities').get().n, 0)
})

test('微信成功响应的零错误码仍能登录，响应不返回微信会话密钥', async () => {
  const db = openDatabase()
  try {
    for (const errcode of [0, '0']) {
      const session = await wechatLogin(db, config, 'code', async () => ({ ok: true, json: async () => ({ errcode, openid: 'success-openid', session_key: 'private-session-key' }) }))
      assert.equal(session.authMode, 'wechat')
      assert.ok(!JSON.stringify(session).includes('private-session-key'))
    }
  } finally { db.close() }
})

test('相同 OpenID 在不同 AppID 下隔离，重复登录会话有上限', async () => {
  const db = openDatabase(), upstream = async () => ({ ok: true, json: async () => ({ openid: 'same', session_key: 's' }) })
  try {
    const a = await wechatLogin(db, config, 'code', upstream)
    const b = await wechatLogin(db, { ...config, wechatAppId: 'wxabcdef1234567890' }, 'code', upstream)
    assert.notEqual(a.user.id, b.user.id)
    for (let i = 0; i < 12; i++) await wechatLogin(db, config, 'code', upstream)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id=?').get(a.user.id).n, 10)
  } finally { db.close() }
})

test('微信推荐行为池排除旧访客、其他AppID和默认模拟用户', async () => {
  const db = openDatabase(), upstream = async () => ({ ok: true, json: async () => ({ openid: 'same', session_key: 's' }) })
  try {
    const a = await wechatLogin(db, config, 'code', upstream)
    const b = await wechatLogin(db, { ...config, wechatAppId: 'wxabcdef1234567890' }, 'code', upstream)
    const guest = login(db, 'a'.repeat(64))
    for (const user of [a, b, guest]) db.prepare('INSERT INTO interactions(user_id,recipe_id,type,value,event_id,created_at) VALUES(?,1,\'rate\',5,\'one\',?)').run(user.user.id, new Date().toISOString())
    seedDemo(db)
    assert.deepEqual(behaviorRows(db, false, config.wechatAppId).map(r => r.user_id), [a.user.id])
    const demo = behaviorRows(db, true, config.wechatAppId)
    assert.ok(demo.length > 1)
    assert.ok(!demo.some(r => r.user_id === b.user.id || r.user_id === guest.user.id))
  } finally { db.close() }
})
