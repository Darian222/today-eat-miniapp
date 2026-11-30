import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { openDatabase, allRecipes } from '../src/database.js'
import { createApp } from '../src/app.js'

async function fixture(t, config = {}) {
  const db = openDatabase()
  const server = createApp(db, { authMode: 'guest', ...config })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const base = `http://127.0.0.1:${server.address().port}`
  async function request(route, { method = 'GET', body, token } = {}) {
    const response = await fetch(base+route, {method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(body !== undefined ? {body:JSON.stringify(body)}:{})})
    return { status: response.status, data: await response.json() }
  }
  async function user() { return (await request('/api/auth/guest', {method:'POST',body:{credential:randomBytes(32).toString('hex')}})).data }
  return { db, server, request, user, base }
}
test('完整 API 路径：登录→偏好→推荐→做法→收藏/评分/制作→历史', async t => {
  const { request, user } = await fixture(t)
  assert.equal((await request('/api/health')).data.recipeCount,32)
  const session = await user(), token = session.token
  assert.equal((await request('/api/me/preferences',{method:'PUT',token,body:{cuisines:['粤菜'],maxSpicy:0,dietType:'不限',allergies:[],people:2,avoidDays:3}})).status,200)
  const recs = await request('/api/recommendations',{method:'POST',token,body:{filters:{maxTime:30}}})
  assert.equal(recs.status,200); assert.equal(recs.data.items[0].cuisine,'粤菜')
  const rid = recs.data.items[0].id
  const detail = await request(`/api/recipes/${rid}`,{token})
  assert.ok(detail.data.recipe.steps.length >= 2)
  for(const [type,value] of [['favorite',1],['rate',5],['cook',1]]) {
    const event = await request('/api/behaviors',{method:'POST',token,body:{recipeId:rid,type,value,eventId:type}})
    assert.equal(event.status,200)
  }
  const library = await request('/api/me/library',{token})
  assert.equal(library.data.favorites.length,1); assert.equal(library.data.history.length,1)
  assert.equal((await request('/api/recommendations',{method:'POST',token,body:{}})).data.items.some(r=>r.id===rid),false)
})
test('鉴权不能通过伪造 userId 越权；用户历史相互隔离', async t => {
  const { request, user } = await fixture(t)
  const a = await user(), b = await user()
  assert.equal((await request('/api/me')).status,401)
  assert.equal((await request('/api/me',{token:'0'.repeat(64)})).status,401)
  await request('/api/behaviors',{method:'POST',token:a.token,body:{userId:b.user.id,recipeId:29,type:'favorite',value:1,eventId:'abc'}})
  assert.equal((await request(`/api/me/library?userId=${b.user.id}`,{token:a.token})).data.favorites.length,1)
  assert.equal((await request(`/api/me/library?userId=${a.user.id}`,{token:b.token})).data.favorites.length,0)
})
test('设备凭据恢复原用户，服务器只保存哈希，旧会话失效', async t => {
  const { request, db } = await fixture(t)
  const credential = randomBytes(32).toString('hex')
  const a = (await request('/api/auth/guest',{method:'POST',body:{credential}})).data
  const b = (await request('/api/auth/guest',{method:'POST',body:{credential}})).data
  assert.equal(a.user.id,b.user.id); assert.notEqual(a.token,b.token)
  assert.notEqual(db.prepare('SELECT credential_hash FROM users').get().credential_hash,credential)
  assert.notEqual(db.prepare('SELECT token_hash FROM sessions').get().token_hash,b.token)
  assert.equal((await request('/api/me',{token:a.token})).status,401)
  assert.equal((await request('/api/me',{token:b.token})).status,200)
})
test('区分自然过期与撤销会话：已删除账号的旧请求不能触发自动重放', async t => {
  const { request, user, db } = await fixture(t)
  const expired = await user(), deleted = await user()
  db.prepare('UPDATE sessions SET expires_at=? WHERE user_id=?').run('2020-01-01T00:00:00.000Z', expired.user.id)
  const expiry = await request('/api/me', { token: expired.token })
  assert.equal(expiry.status, 401); assert.equal(expiry.data.code, 'SESSION_EXPIRED')
  assert.equal((await request('/api/me', { method: 'DELETE', token: deleted.token })).status, 200)
  const invalid = await request('/api/me', { token: deleted.token })
  assert.equal(invalid.status, 401); assert.equal(invalid.data.code, 'SESSION_INVALID')
  assert.deepEqual(Object.keys(invalid.data).sort(), ['code','message'])
})
test('行为重试幂等；取消收藏与低评分真实保存；伪造与无效值返回4xx', async t => {
  const { request, user } = await fixture(t)
  const {token} = await user()
  const body = {recipeId:1,type:'favorite',value:1,eventId:'same'}
  await request('/api/behaviors',{method:'POST',token,body}); await request('/api/behaviors',{method:'POST',token,body})
  assert.equal((await request('/api/me/library',{token})).data.behaviorCount,1)
  assert.equal((await request('/api/behaviors',{method:'POST',token,body:{...body,value:0}})).status,409)
  await request('/api/behaviors',{method:'POST',token,body:{...body,value:0,eventId:'cancel'}})
  assert.equal((await request('/api/me/library',{token})).data.favorites.length,0)
  for(const invalid of [{recipeId:9999},{type:'__proto__'},{type:'rate',value:0},{type:'favorite',value:9}]) assert.ok((await request('/api/behaviors',{method:'POST',token,body:{...body,...invalid,eventId:'invalid'}})).status >= 400)
  assert.equal((await request('/api/me/preferences',{method:'PUT',token,body:{maxSpicy:99}})).status,400)
  assert.equal((await request('/api/recommendations',{method:'POST',token,body:{filters:{maxTime:'oops'}}})).status,400)
})
test('管理员9字符口令可登录，错误口令仍被拒绝，登录页采用相同下限', async t => {
  const adminToken = randomBytes(5).toString('hex').slice(0, 9)
  const { request, base } = await fixture(t, { adminToken })
  assert.equal(adminToken.length, 9)
  assert.equal((await request('/api/admin/stats', { token: adminToken })).status, 200)
  assert.equal((await request('/api/admin/stats')).status, 401)
  assert.equal((await request('/api/admin/stats', { token: adminToken + 'wrong' })).status, 401)
  const page = await fetch(base + '/admin/')
  assert.equal(page.status, 200)
  const tokenInput = (await page.text()).match(/<input\b[^>]*\bid="token"[^>]*>/)?.[0]
  assert.ok(tokenInput)
  assert.match(tokenInput, /\bminlength="9"/)
})

test('管理员口令不足9字符时入口保持禁用', async t => {
  const adminToken = randomBytes(4).toString('hex')
  const { request } = await fixture(t, { adminToken })
  const result = await request('/api/admin/stats', { token: adminToken })
  assert.equal(result.status, 503)
  assert.match(result.data.message, /至少9个字符/)
})

test('管理员鉴权、导入事务、编辑下架和前台可见性', async t => {
  const adminToken = 'admin-test-'.repeat(4)
  const {request,user,db} = await fixture(t,{adminToken})
  const token = (await user()).token
  assert.equal((await request('/api/admin/stats',{token})).status,401)
  assert.equal((await request('/api/admin/stats',{token:adminToken})).status,200)
  const original = allRecipes(db)[0]
  const fresh = {...original,name:'导入测试菜谱'}
  const dup = await request('/api/admin/import',{method:'POST',token:adminToken,body:{items:[fresh,original]}})
  assert.equal(dup.status,409)
  assert.equal(allRecipes(db).length,32)
  const imported = await request('/api/admin/import',{method:'POST',token:adminToken,body:{items:[fresh]}})
  assert.equal(imported.status,201)
  const id = imported.data.ids[0]
  assert.equal((await request(`/api/admin/recipes/${id}`,{method:'PUT',token:adminToken,body:{...fresh,description:'更新的说明'}})).status,200)
  assert.equal((await request(`/api/recipes/${id}`,{token})).data.recipe.description,'更新的说明')
  assert.equal((await request(`/api/admin/recipes/${id}/status`,{method:'PUT',token:adminToken,body:{enabled:false}})).status,200)
  assert.equal((await request(`/api/recipes/${id}`,{token})).status,404)
})
test('管理员默认禁用；非法JSON错误可读且不暴露内部堆栈', async t => {
  const {request,base} = await fixture(t)
  assert.equal((await request('/api/admin/stats',{token:'a'.repeat(64)})).status,503)
  const bad = await fetch(base+'/api/auth/guest',{method:'POST',headers:{'Content-Type':'application/json'},body:'{ broken'})
  assert.equal(bad.status,400)
  assert.equal((await bad.json()).message,'JSON 格式不正确')
})
test('删除在线用户级联清理个人数据并使凭据会话失效', async t => {
  const {request,user,db} = await fixture(t)
  const {token} = await user()
  await request('/api/behaviors',{method:'POST',token,body:{recipeId:1,type:'favorite',value:1,eventId:'fav'}})
  await request('/api/ai/recommend',{method:'POST',token,body:{message:'不辣'}})
  assert.equal((await request('/api/me',{method:'DELETE',token})).status,200)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions').get().n,0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ai_messages').get().n,0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recommendation_logs').get().n,0)
  assert.equal((await request('/api/me',{token})).status,401)
})
test('服务重启后数据库内容仍然保留', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(),'recipe-db-test-'))
  const filename = path.join(folder,'test.db')
  let db
  try {
    db = openDatabase(filename)
    db.prepare('UPDATE recipes SET enabled=0 WHERE id=1').run()
    db.close(); db = openDatabase(filename)
    assert.equal(allRecipes(db).length,31)
    assert.equal(allRecipes(db,true).length,32)
  } finally {
    db?.close()
    if (path.dirname(path.resolve(folder)) === path.resolve(os.tmpdir()) && path.basename(folder).startsWith('recipe-db-test-')) await rm(folder,{recursive:true,force:true})
  }
})

for (const trusted of [false, true]) {
  test(`代理限流：${trusted ? '可信代理区分客户端且同客户端仍受限' : '不可信连接不能伪造IP绕过限制'}`, async t => {
    const { base } = await fixture(t, { trustedProxies: trusted ? ['127.0.0.1'] : [] })
    for (let i = 0; i < 301; i++) {
      const response = await fetch(base + '/api/health', { headers: { 'X-Real-IP': i === 300 ? '10.0.0.2' : '10.0.0.1' } })
      assert.equal(response.status, i === 300 && !trusted ? 429 : 200)
      await response.arrayBuffer()
    }
    if (trusted) {
      const response = await fetch(base + '/api/health', { headers: { 'X-Real-IP': '10.0.0.1' } })
      assert.equal(response.status, 429); await response.arrayBuffer()
    }
  })
}
