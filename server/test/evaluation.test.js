import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { openDatabase, defaultPreference } from '../src/database.js'
import { splitTemporal, evaluate } from '../scripts/evaluate.js'

const appId = 'wx1234567890abcdef'
const otherAppId = 'wxabcdef1234567890'
function addUser(db, label, { app, demo = false } = {}) {
  const uid = Number(db.prepare('INSERT INTO users(credential_hash,nickname,is_demo,preference,created_at) VALUES(?,?,?,?,?)')
    .run(`evaluation-test:${label}`, `测试${label}`, Number(demo), JSON.stringify(defaultPreference()), '2026-10-01T00:00:00Z').lastInsertRowid)
  if (app) db.prepare('INSERT INTO wechat_identities(app_id,open_id,user_id) VALUES(?,?,?)').run(app, `test-openid-${label}`, uid)
  return uid
}
function addFeedback(db, uid, recipes) {
  for (const [index, recipe] of recipes.entries()) db.prepare('INSERT INTO interactions(user_id,recipe_id,type,value,event_id,created_at) VALUES(?,?,?,?,?,?)')
    .run(uid, recipe, 'rate', 5, `test-rating-${index}`, `2026-10-0${index + 1}T00:00:00Z`)
}
function comparableReport(report) {
  return { ...report, results: report.results.map(({ meanLatencyMs, ...metrics }) => metrics) }
}
function runCli(args, extraEnv = {}) {
  return spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/evaluate.js', import.meta.url)), ...args],
    { encoding: 'utf8', env: { ...process.env, ...extraEnv }, timeout: 10000 })
}

test('评估剔除目标时刻之后所有用户的数据，并避免留出已见项目', () => {
  const rows = [1,2,3,4].map(i => ({ id:i,user_id:1,recipe_id:i,type:'rate',value:5,created_at:`2026-10-0${i}T00:00:00Z` }))
  rows.push({id:5,user_id:2,recipe_id:4,type:'rate',value:5,created_at:'2026-10-05T00:00:00Z'})
  const split = splitTemporal(rows,1)
  assert.equal(split.holdout.recipe_id,4)
  assert.equal(split.train.length,3)
  assert.ok(split.train.every(r => Date.parse(r.created_at) < split.cutoff))
})
test('模拟评估明确标记来源，不把合成数据当成真实实验结果', () => {
  const db = openDatabase(':memory:',true)
  const result = evaluate(db,{ demoData: true })
  assert.equal(result.dataSource,'SYNTHETIC_DEMO_NOT_RESEARCH_EVIDENCE')
  assert.equal(result.dataScope.identityType,'synthetic-demo')
  assert.equal(result.dataScope.appId,null)
  assert.equal(result.dataScope.includesDemoUsers,true)
  assert.ok(result.eligibleUsers > 0)
  assert.equal(result.results.length,4)
  assert.ok(result.results.every(r => r.recallAtK >= 0 && r.recallAtK <= 1))
  db.close()
})

test('真实离线评估仅纳入指定 AppID 微信账号：其他小程序、旧访客与模拟反馈不影响指标', () => {
  const db = openDatabase()
  try {
    addFeedback(db, addUser(db, '当前A', { app: appId }), [1,2,3,4])
    addFeedback(db, addUser(db, '当前B', { app: appId }), [1,2,3,5])
    const before = evaluate(db, { wechatAppId: appId })
    assert.equal(before.dataSource,'REAL_BEHAVIORS')
    assert.equal(before.eligibleUsers,2)
    const candidateRecipeCount = db.prepare('SELECT COUNT(*) n FROM recipes WHERE enabled=1 AND deleted_at IS NULL').get().n
    assert.deepEqual(before.dataScope, { identityType:'wechat', appId, includesDemoUsers:false, includesLegacyGuests:false,
      behaviorUserCount:2, behaviorCount:8, candidateRecipeCount })
    addFeedback(db, addUser(db, '其他小程序', { app: otherAppId }), [2,3,4,6])
    addFeedback(db, addUser(db, '旧访客'), [3,4,5,6])
    addFeedback(db, addUser(db, '模拟', { app: appId, demo: true }), [1,4,5,6])
    const countsBefore = db.prepare('SELECT COUNT(*) n FROM interactions').get().n
    assert.deepEqual(comparableReport(evaluate(db, { wechatAppId: appId })), comparableReport(before))
    assert.equal(evaluate(db, { wechatAppId: otherAppId }).eligibleUsers,1)
    assert.equal(evaluate(db, { wechatAppId:'wx0000000000000000' }).eligibleUsers,0)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions').get().n,countsBefore)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM recommendation_logs').get().n,0)
    const publicReport = JSON.stringify(before)
    assert.ok(!publicReport.includes('test-openid-'))
    assert.ok(!publicReport.includes('当前A'))
    assert.ok(!publicReport.includes('user_id'))
  } finally { db.close() }
})

test('显式模拟评估在混合数据库中也仅使用模拟账号，不混入真实微信或旧访客反馈', () => {
  const db = openDatabase()
  try {
    addFeedback(db, addUser(db, '模拟样本', { demo:true }), [1,2,3,4])
    const before = evaluate(db, { demoData:true })
    assert.equal(before.eligibleUsers,1)
    assert.equal(before.dataScope.behaviorCount,4)
    addFeedback(db, addUser(db, '真实样本', { app:appId }), [2,3,4,6])
    addFeedback(db, addUser(db, '访客样本'), [1,3,5,6])
    assert.deepEqual(comparableReport(evaluate(db, { demoData:true })), comparableReport(before))
  } finally { db.close() }
})

test('评估必须显式指定身份范围，拒绝缺失或无效 AppID、冲突来源与无效 k', () => {
  // Validation runs before any database access, and never falls back to a global pool.
  const db = { prepare() { assert.fail('无效评估参数不应读取数据库') } }
  for (const options of [undefined, {}, { wechatAppId:'' }, { wechatAppId:'wx-invalid' }, { wechatAppId:`${appId} ` },
    { wechatAppId:{ value:appId } }]) assert.throws(() => evaluate(db, options), /真实评估必须明确指定有效的小程序 AppID/)
  for (const options of [true, false, null, [], 'demo']) assert.throws(() => evaluate(db, options), /请显式选择/)
  assert.throws(() => evaluate(db, { demoData:true, wechatAppId:appId }), /模拟评估不能同时指定/)
  assert.throws(() => evaluate(db, { demoData:'false', wechatAppId:appId }), /必须为布尔值/)
  for (const k of [0, -1, 1.5, 101, NaN, '5']) assert.throws(() => evaluate(db, { wechatAppId:appId, k }), /k 必须/)
})

test('真实评估 CLI 缺少显式 AppID 时失败，不使用环境变量或先打开数据库', () => {
  const result = runCli(['--database=missing-evaluation-test-do-not-open.sqlite'], { WECHAT_APP_ID:appId })
  assert.equal(result.status,1)
  assert.equal(result.stdout,'')
  assert.match(result.stderr,/真实评估必须明确指定有效的小程序 AppID/)
  assert.ok(!result.stderr.includes('unable to open database'))
})

test('评估 CLI 拒绝冲突、空值、重复及未知参数；显式 demo 可以执行且标记模拟来源', () => {
  for (const args of [[], ['--app-id='+appId], ['--database='], ['--database=x', '--app-id='],
    ['--database=x', '--app-id=wrong'], ['--demo','--database=x'], ['--demo','--app-id='+appId],
    ['--demo','--demo'], ['--database=x','--database=y','--app-id='+appId],
    ['--database=x','--app-id='+appId,'--app-id='+appId], ['--demo','--unknown']]) {
    const result = runCli(args)
    assert.equal(result.status,1,JSON.stringify(args))
    assert.equal(result.stdout,'')
    assert.match(result.stderr,/评估失败：/)
  }
  const demo = runCli(['--demo'])
  assert.equal(demo.status,0,demo.stderr)
  const report = JSON.parse(demo.stdout)
  assert.equal(report.dataSource,'SYNTHETIC_DEMO_NOT_RESEARCH_EVIDENCE')
  assert.equal(report.dataScope.behaviorUserCount,24)
  assert.equal(report.dataScope.identityType,'synthetic-demo')
  assert.ok(report.eligibleUsers > 0)
})

test('零样本与不足反馈明确为不可评估，覆盖率也不能伪装成0分结果', () => {
  const db = openDatabase()
  try {
    const empty = evaluate(db,{wechatAppId:appId})
    assert.equal(empty.evaluationStatus,'NO_ELIGIBLE_USERS')
    assert.equal(empty.eligibleUsers,0)
    assert.equal(empty.sampleDiagnostics.behaviorUsers,0)
    assert.match(empty.notices.join(' '),/不可计算/)
    for (const result of empty.results) {
      for (const key of ['precisionAtK','recallAtK','ndcgAtK','coverage','cuisineDiversity','meanLatencyMs']) assert.equal(result[key],null,key)
      assert.equal(result.collaborativeUsers,0)
      assert.equal(result.fallbackUsers,0)
      assert.deepEqual(result.effectiveAlgorithms,{})
    }
    addFeedback(db,addUser(db,'仅三道',{app:appId}),[1,2,3])
    const insufficient=evaluate(db,{wechatAppId:appId})
    assert.equal(insufficient.evaluationStatus,'NO_ELIGIBLE_USERS')
    assert.deepEqual(insufficient.sampleDiagnostics,{behaviorUsers:1,excludedUsers:{insufficientDistinctPositives:1,holdoutAlreadySeen:0,holdoutUnavailable:0}})
  } finally { db.close() }
})

test('有留出样本但没有相似用户时记录实际热门/内容回退，不能冒称协同实测', () => {
  const db = openDatabase()
  try {
    addFeedback(db,addUser(db,'单人',{app:appId}),[1,2,3,4])
    const report=evaluate(db,{wechatAppId:appId})
    assert.equal(report.evaluationStatus,'SAMPLES_AVAILABLE')
    assert.equal(report.eligibleUsers,1)
    const cf=report.results.find(result=>result.algorithm==='usercf'), hybrid=report.results.find(result=>result.algorithm==='hybrid')
    assert.equal(cf.collaborativeUsers,0)
    assert.equal(cf.fallbackUsers,1)
    assert.deepEqual(cf.effectiveAlgorithms,{'Popularity-Fallback':1})
    assert.equal(hybrid.collaborativeUsers,0)
    assert.equal(hybrid.fallbackUsers,1)
    assert.deepEqual(hybrid.effectiveAlgorithms,{'Content-ColdStart':1})
    assert.match(report.notices.join(' '),/全部采用热门回退/)
    for (const result of report.results) assert.equal(Object.values(result.effectiveAlgorithms).reduce((a,b)=>a+b,0),report.eligibleUsers)
    addFeedback(db,addUser(db,'共同用户',{app:appId}),[1,2,3,5])
    const warm=evaluate(db,{wechatAppId:appId})
    for (const algorithm of ['usercf','hybrid']) {
      const result=warm.results.find(result=>result.algorithm===algorithm)
      assert.equal(result.collaborativeUsers,2)
      assert.equal(result.fallbackUsers,0)
    }
    assert.ok(!warm.notices.some(notice=>notice.includes('全部采用热门回退')))
  } finally { db.close() }
})

test('留出已经浏览、被下架或仅浏览展示时分别统计排除，不作为必然未命中的样本', () => {
  const cases=[
    ['seen',(db,uid)=>db.prepare('INSERT INTO interactions(user_id,recipe_id,type,value,event_id,created_at) VALUES(?,?,?,?,?,?)').run(uid,4,'view',1,'seen-earlier','2026-09-30T00:00:00Z'),'holdoutAlreadySeen'],
    ['disabled',db=>db.prepare('UPDATE recipes SET enabled=0 WHERE id=4').run(),'holdoutUnavailable'],
    ['browse-only',db=>{
      const value=JSON.parse(db.prepare('SELECT content FROM recipes WHERE id=4').get().content)
      value.metadataFlags={...value.metadataFlags,browseOnly:true}
      db.prepare('UPDATE recipes SET content=? WHERE id=4').run(JSON.stringify(value))
    },'holdoutUnavailable']
  ]
  for (const [name,modify,reason] of cases) {
    const db=openDatabase()
    try {
      const uid=addUser(db,name,{app:appId})
      addFeedback(db,uid,[1,2,3,4]);modify(db,uid)
      const report=evaluate(db,{wechatAppId:appId})
      assert.equal(report.eligibleUsers,0,name)
      assert.equal(report.sampleDiagnostics.excludedUsers[reason],1,name)
      assert.equal(Object.values(report.sampleDiagnostics.excludedUsers).reduce((a,b)=>a+b,0),1,name)
      assert.ok(report.results.every(result=>result.recallAtK===null))
    } finally {db.close()}
  }
})

test('无效行为时间拒绝计算，严格时间切分也排除留出同毫秒的邻居事件', () => {
  const rows=[1,2,3,4].map(i=>({id:i,user_id:1,recipe_id:i,type:'rate',value:5,created_at:`2026-10-0${i}T00:00:00Z`}))
  rows.push({id:5,user_id:2,recipe_id:4,type:'rate',value:5,created_at:'2026-10-04T00:00:00Z'})
  assert.equal(splitTemporal(rows,1).train.length,3)
  const db=openDatabase()
  try {
    const uid=addUser(db,'错误时间',{app:appId})
    addFeedback(db,uid,[1,2,3,4])
    db.prepare('UPDATE interactions SET created_at=? WHERE user_id=? AND recipe_id=4').run('invalid-timestamp',uid)
    assert.throws(()=>evaluate(db,{wechatAppId:appId}),/无效行为时间/)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM recommendation_logs').get().n,0)
    assert.equal(db.prepare('SELECT created_at FROM interactions WHERE user_id=? AND recipe_id=4').get(uid).created_at,'invalid-timestamp')
  } finally {db.close()}
})
