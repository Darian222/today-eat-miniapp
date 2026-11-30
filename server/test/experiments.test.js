import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { openDatabase, seedDemo } from '../src/database.js'
import { login } from '../src/auth.js'
import { compareAlgorithms } from '../src/experiments.js'
import { createApp } from '../src/app.js'
import { assistant } from '../src/ai.js'

function counts(db) { return Object.fromEntries(['users','recipes','interactions','recommendation_logs','ai_messages'].map(table => [table,db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n])) }

test('教学对比同候选、固定随机种子、有效权重准确且完全不写数据库', () => {
  const db = openDatabase()
  try {
    const before = counts(db), a = compareAlgorithms(db,{},undefined,{source:'sandbox'}), b = compareAlgorithms(db,{},undefined,{source:'sandbox'})
    assert.equal(a.synthetic,true); assert.equal(a.columns.length,4)
    assert.equal(new Set(a.columns.map(column => column.totalCandidates)).size,1)
    assert.deepEqual(a.columns[0].items.map(item => item.id),b.columns[0].items.map(item => item.id))
    assert.equal(a.columns[3].algorithm,'Hybrid-UserCF'); assert.ok(a.columns[3].neighborCount > 0)
    for (const column of a.columns) for (const item of column.items) {
      const sum = Object.entries(column.weights).reduce((value,[key,weight]) => value+item.components[key]*weight,0)
      assert.ok(Math.abs(item.score-sum) < 0.00001)
      assert.equal(Object.values(item.contributions).reduce((x,y)=>x+y,0),sum)
    }
    assert.match(a.columns[0].items[0].reason,/随机基线/)
    assert.match(a.columns[1].items[0].reason,/热门/)
    assert.deepEqual(counts(db),before)
    assert.ok(!JSON.stringify(a).includes('user_id'))
  } finally { db.close() }
})

test('冷启动不冒充协同过滤；逐步反馈可启用协同；模拟负反馈改变前5名', () => {
  const db = openDatabase()
  try {
    const cold = compareAlgorithms(db,{},undefined,{source:'sandbox',scenario:'cold'})
    assert.equal(cold.columns[2].algorithm,'Popularity-Fallback'); assert.equal(cold.columns[3].algorithm,'Content-ColdStart')
    const warmed = compareAlgorithms(db,{},undefined,{source:'sandbox',scenario:'cold',feedback:[1,2,3].map(recipeId => ({recipeId,type:'rate',value:5}))})
    assert.equal(warmed.columns[3].algorithm,'Hybrid-UserCF')
    const baseline = compareAlgorithms(db,{},undefined,{source:'sandbox'})
    const id = baseline.columns[3].items[0].id
    const after = compareAlgorithms(db,{},undefined,{source:'sandbox',feedback:[{recipeId:id,type:'dislike',value:1}]})
    assert.ok(after.columns.every(column => !column.items.some(item => item.id===id)))
    assert.notDeepEqual(after.columns[3].items.map(item=>item.id),baseline.columns[3].items.map(item=>item.id))
    assert.equal(after.columns[3].diagnostics.exclusions.disliked,1)
    const reset = compareAlgorithms(db,{},undefined,{source:'sandbox'})
    assert.deepEqual(reset.columns[3].items.map(item=>item.id),baseline.columns[3].items.map(item=>item.id))
  } finally { db.close() }
})

test('正反馈改变相似邻居与协同排名，不是通过减少候选制造变化', () => {
  const db = openDatabase()
  try {
    const before = counts(db), baseline = compareAlgorithms(db,{},undefined,{source:'sandbox'})
    const after = compareAlgorithms(db,{},undefined,{source:'sandbox',feedback:[{recipeId:29,type:'favorite',value:1}]})
    assert.equal(after.columns[2].totalCandidates,baseline.columns[2].totalCandidates)
    assert.ok(after.columns[2].neighborCount > baseline.columns[2].neighborCount)
    assert.notDeepEqual(after.columns[2].items.map(item=>item.id),baseline.columns[2].items.map(item=>item.id))
    assert.deepEqual(after.columns[0].items.map(item=>item.id),baseline.columns[0].items.map(item=>item.id))
    assert.deepEqual(counts(db),before)
  } finally { db.close() }
})

test('确认条件后无候选不调用模型，也不把已配置模型显示成未配置', async () => {
  const db = openDatabase()
  try {
    const uid = login(db,'c'.repeat(64)).user.id
    let calls = 0
    const result = await assistant(db,{authMode:'guest',llmBaseUrl:'https://model.test',llmApiKey:'test-only',llmModel:'test-model',fetcher:async()=>{calls++;throw new Error('Must not call')}},uid,'半小时做饭',undefined,{confirmedFilters:{maxTime:1}})
    assert.equal(calls,0); assert.equal(result.items.length,0)
    assert.equal(result.mode,'rules'); assert.equal(result.parsingSource,'user-confirmed')
    assert.match(result.modeLabel,/已确认/); assert.ok(!result.modeLabel.includes('未配置'))
  } finally { db.close() }
})

test('真实对比只使用当前账号，排除模拟反馈和伪造userId，所有算法执行相同硬约束', () => {
  const db = openDatabase()
  try {
    const target = login(db,'a'.repeat(64)).user.id
    db.prepare('UPDATE users SET preference=? WHERE id=?').run(JSON.stringify({cuisines:[],maxSpicy:0,dietType:'不限',allergies:['鸡蛋'],people:2,avoidDays:3}),target)
    seedDemo(db)
    const before = counts(db), report = compareAlgorithms(db,{authMode:'guest',demoData:true},target,{source:'real',userId:99999,filters:{maxTime:20}})
    assert.equal(report.synthetic,false); assert.equal(report.feedbackCount,0); assert.equal(report.poolUserCount,0)
    for (const column of report.columns) {
      assert.ok(column.items.every(item=>item.spicyLevel===0 && !item.allergens.includes('鸡蛋') && item.cookingTime<=20))
      assert.equal(Object.values(column.diagnostics.exclusions).reduce((x,y)=>x+y,0),column.diagnostics.excludedCount)
    }
    assert.deepEqual(counts(db),before)
    for (const bad of [{source:'wrong'},{source:'sandbox',seed:-1},{source:'sandbox',scenario:'fake'},{source:'sandbox',feedback:[{recipeId:999,type:'rate',value:5}]},{source:'sandbox',feedback:Array(51).fill({})},{source:'real',feedback:[]}]) assert.throws(()=>compareAlgorithms(db,{authMode:'guest'},target,bad),e=>e.status===400)
  } finally { db.close() }
})

test('实验接口权限分离、用户只读比较与需求预解析不产生日志', async t => {
  const db = openDatabase(), adminToken = 'experiment-admin-'.repeat(3)
  const server = createApp(db,{authMode:'guest',adminToken})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));db.close()})
  const base = `http://127.0.0.1:${server.address().port}`
  const request = async(route,body,token) => { const response=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)});return {status:response.status,data:await response.json()} }
  const session = (await request('/api/auth/guest',{credential:'b'.repeat(64)})).data
  const before = counts(db)
  assert.equal((await request('/api/recommendations/compare',{source:'sandbox'})).status,401)
  assert.equal((await request('/api/admin/experiments/compare',{source:'sandbox'},session.token)).status,401)
  assert.equal((await request('/api/admin/experiments/compare',{source:'sandbox'},adminToken)).status,200)
  assert.equal((await request('/api/recommendations/compare',{source:'real',userId:99999},session.token)).status,200)
  const parsed = await request('/api/ai/parse',{message:'两个人，半小时，不辣，有番茄和鸡蛋'},session.token)
  assert.equal(parsed.status,200); assert.equal(parsed.data.mode,'rules'); assert.equal(parsed.data.filters.people,2); assert.equal(parsed.data.filters.maxTime,30)
  assert.deepEqual(counts(db),before)
  const confirmed = await request('/api/ai/recommend',{message:'原文字两个人半小时',confirmedFilters:{people:4,maxTime:20,maxSpicy:0}},session.token)
  assert.equal(confirmed.status,200); assert.equal(confirmed.data.parsingSource,'user-confirmed'); assert.equal(confirmed.data.constraints.people,4)
  assert.ok(confirmed.data.items.every(item=>item.cookingTime<=20 && item.spicyLevel===0))
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ai_messages').get().n,2)
  assert.equal((await request('/api/ai/recommend',{message:'测试',confirmedFilters:{maxSpicy:99}},session.token)).status,400)
})
