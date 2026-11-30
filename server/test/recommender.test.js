import test from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase, allRecipes, behaviorRows, defaultPreference } from '../src/database.js'
import { buildRatings, cosine, rankRecipes, recommend } from '../src/recommender.js'
import { parseRequest, parseIntent, assistant } from '../src/ai.js'
import { login } from '../src/auth.js'
import { recipe as validateRecipe } from '../src/validation.js'

const at = Date.parse('2026-10-10T00:00:00.000Z')
const row = (user, recipe, type, value, offset = 0) => ({ user_id: user, recipe_id: recipe, type, value, created_at: new Date(at - offset).toISOString() })

test('所有初始菜谱具有完整字段，包含八大菜系且不含西餐', () => {
  const db = openDatabase()
  const recipes = allRecipes(db)
  assert.equal(recipes.length, 32)
  recipes.forEach(r => assert.doesNotThrow(() => validateRecipe(r)))
  for (const cuisine of ['川菜','鲁菜','粤菜','苏菜','闽菜','浙菜','湘菜','徽菜']) assert.ok(recipes.some(r => r.cuisine === cuisine))
  assert.equal(behaviorRows(db).length, 0)
  db.close()
})
test('收藏是可撤销的状态，重复收藏不叠加，浏览贡献有上限', () => {
  const base = [row(1,1,'favorite',1),row(1,1,'favorite',1)]
  assert.equal(buildRatings(base, at).get(1).get(1), 4)
  assert.equal(buildRatings([...base,row(1,1,'favorite',0)], at).get(1).get(1), 0)
  assert.equal(buildRatings(Array.from({length: 100}, () => row(1,1,'view',1)), at).get(1).get(1), 1)
})
test('评分具有负向含义，时间衰减降低较早行为权重', () => {
  assert.ok(buildRatings([row(1,1,'rate',1)], at).get(1).get(1) < 0)
  assert.ok(buildRatings([row(1,1,'rate',5,30*86400000)], at).get(1).get(1) < 4)
})
test('余弦使用完整向量并对单个重叠项降低置信度', () => {
  const a = new Map([[1,4],[2,4],[3,4]])
  const b = new Map([[1,4],[4,4],[5,4]])
  assert.ok(cosine(a,b) < 0.2)
  assert.ok(cosine(a,a) > cosine(a,b))
  assert.equal(cosine(new Map(), b), 0)
})
test('协同用户会改变排序，而非把加权随机标为协同过滤', () => {
  const db = openDatabase()
  const rows = [1,2,3].flatMap(id => [row(100,id,'favorite',1),row(200,id,'favorite',1)])
  rows.push(row(200,25,'cook',1),row(200,25,'favorite',1),row(200,25,'rate',5))
  const result = rankRecipes({ recipes: allRecipes(db), rows, userId: 100, preference: defaultPreference(), at })
  assert.equal(result.algorithm, 'Hybrid-UserCF')
  assert.equal(result.items[0].id, 25)
  assert.ok(result.neighborCount > 0)
  db.close()
})
test('忌口、已标注过敏原和制作时间是不可被即时请求放宽的约束', () => {
  const db = openDatabase()
  const p = { ...defaultPreference(), maxSpicy: 0, dietType: '蛋奶素', allergies: ['鸡蛋'] }
  const result = rankRecipes({ recipes: allRecipes(db), rows: [], userId: 1, preference: p, filters: { maxSpicy: 3, maxTime: 25 } })
  assert.ok(result.items.length)
  assert.ok(result.items.every(r => r.spicyLevel === 0 && r.dietType === '纯素' && !r.allergens.includes('鸡蛋') && r.cookingTime <= 25))
  db.close()
})
test('收藏菜系是软偏好；没有符合条件的菜时不擅自放宽忌口', () => {
  const db = openDatabase()
  const a = rankRecipes({ recipes: allRecipes(db), rows: [], userId: 1, preference: { ...defaultPreference(), cuisines: ['粤菜'] }, limit: 32 })
  assert.equal(a.items[0].cuisine, '粤菜')
  assert.ok(a.items.some(r => r.cuisine !== '粤菜'))
  const b = rankRecipes({ recipes: allRecipes(db), rows: [], userId: 1, preference: defaultPreference(), filters: { ingredients: ['不存在的食材'] } })
  assert.equal(b.items.length, 0)
  db.close()
})
test('负反馈可撤销，近期制作排除但不永久屏蔽', () => {
  const db = openDatabase()
  const recipes = allRecipes(db)
  const p = defaultPreference()
  const rows = [row(1,1,'dislike',1),row(1,2,'cook',1)]
  assert.ok(rankRecipes({recipes,rows,userId:1,preference:p,limit:32,at}).items.every(r => r.id !== 1 && r.id !== 2))
  rows.push(row(1,1,'dislike',0))
  const after = rankRecipes({recipes,rows,userId:1,preference:p,limit:32,at:at+4*86400000})
  assert.ok(after.items.some(r => r.id === 1) && after.items.some(r => r.id === 2))
  db.close()
})
test('模拟行为默认不参与算法，启用后明确标识', () => {
  const db = openDatabase(':memory:', true)
  const user = login(db, 'a'.repeat(64)).user
  assert.equal(behaviorRows(db).length, 0)
  assert.ok(behaviorRows(db,true).length > 0)
  const result = recommend(db, user.id, {}, { demoData: true })
  assert.equal(result.demoData, true)
  assert.equal(result.algorithm, 'Content-ColdStart')
  db.close()
})
test('基础解析支持中文人数、半小时和明确不吃的食材', () => {
  const parsed = parseRequest('两个人，半小时内，不辣，不吃花生，有番茄和鸡蛋')
  assert.equal(parsed.people, 2); assert.equal(parsed.maxTime, 30); assert.equal(parsed.maxSpicy, 0)
  assert.deepEqual(parsed.excludeIngredients, ['花生'])
  assert.ok(!parsed.ingredients.includes('花生'))
  assert.equal(parseRequest('三人，三十分钟').maxTime, 30)
})

test('连续否定覆盖整个食材列表，正向新句重置范围，别名与不吃辣可正确确认', () => {
  const parsed = parseRequest('２个人，不吃辣，不要牛肉和猪肉，要鸡胸和西红柿')
  assert.equal(parsed.people, 2)
  assert.equal(parsed.maxSpicy, 0)
  assert.deepEqual(parsed.excludeIngredients, ['牛肉', '猪肉'])
  assert.deepEqual(parsed.ingredients, ['鸡胸肉', '番茄'])
  assert.deepEqual(parseRequest('不能吃猪里脊、五花肉和排骨，还有牛肉').excludeIngredients, ['猪里脊肉', '五花肉', '猪排骨', '牛肉'])
  assert.deepEqual(parseRequest('牛奶和鸡蛋过敏，有豆腐').excludeIngredients, ['牛奶', '鸡蛋'])
  assert.deepEqual(parseRequest('牛肉也不吃，猪肉可以吃').excludeIngredients, ['牛肉'])
  assert.deepEqual(parseRequest('想吃鱼香茄子，不吃鲍鱼和鸡腿菇').excludeIngredients, ['鲍鱼', '鸡腿菇'])
})

test('点名辣度既是上限也是目标：没有够辣的菜时明确说明放宽，而不是静默降级', async () => {
  const parsed = parseRequest('推荐一道下饭的鲁菜，中辣')
  assert.equal(parsed.maxSpicy, 2); assert.equal(parsed.minSpicy, 2)
  assert.equal(parseRequest('来点微辣的').minSpicy, 1)
  assert.equal(parseRequest('不能吃辣').minSpicy, undefined)

  const db = openDatabase()
  const recipes = allRecipes(db)
  // 种子库鲁菜全为不辣，中辣目标不可能满足，必须放宽并写明。
  const loose = rankRecipes({ recipes, rows: [], userId: 1, preference: defaultPreference(), filters: { cuisine: '鲁菜', maxSpicy: 2, minSpicy: 2 }, limit: 3 })
  assert.equal(loose.spicyRelaxed, true)
  assert.ok(loose.items.length)
  assert.ok(loose.items.every(r => r.spicyLevel < 2))
  assert.match(loose.items[0].reason, /暂无中辣的鲁菜.*放宽/)
  assert.match(loose.notice, /放宽/)

  // 川菜有中辣及以上，目标被真正满足，不放宽也不改理由。
  const strict = rankRecipes({ recipes, rows: [], userId: 1, preference: defaultPreference(), filters: { cuisine: '川菜', maxSpicy: 2, minSpicy: 2 }, limit: 5 })
  assert.equal(strict.spicyRelaxed, false)
  assert.ok(strict.items.length && strict.items.every(r => r.spicyLevel >= 2 && r.spicyLevel <= 2))
  assert.ok(strict.items.every(r => !/放宽/.test(r.reason)))

  // 助手回复本身也要先说清缺口，用户不用点开理由才发现辣度不符。
  const uid = login(db, '8'.repeat(64)).user.id
  const help = await assistant(db, {}, uid, '推荐一道下饭的鲁菜，中辣', undefined,
    { confirmedFilters: { cuisine: '鲁菜', maxSpicy: 2, minSpicy: 2 } })
  assert.equal(help.recommendation.spicyRelaxed, true)
  assert.match(help.answer, /暂时没有中辣的鲁菜/)
  db.close()
})

test('模型正向食材不能通过部位别名抵消规则解析的肉类忌口', async () => {
  const config = { llmBaseUrl: 'https://example.invalid', llmApiKey: 'test', llmModel: 'test', fetcher: async () => ({
    ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ ingredients: ['鸡胸肉', '猪里脊', '豆腐'] }) } }] })
  }) }
  const result = await parseIntent(config, '不要鸡肉和猪肉，有豆腐')
  assert.equal(result.mode, 'model')
  assert.deepEqual(result.filters.excludeIngredients, ['鸡肉', '猪肉'])
  assert.deepEqual(result.filters.ingredients, ['豆腐'])
})

const fixtureRecipe = (id, ingredients, extra = {}) => ({ id, ingredients, name: `测试菜${id}`, enabled: true, spicyLevel: 0,
  dietType: '荤食', cuisine: '家常菜', tags: [], allergens: [], cookingTime: 20, ...extra })

test('服务端与本地共享食材规则，旧标准名不能掩盖原文忌口，具体部位不扩大', () => {
  const recipes = [fixtureRecipe(1, ['鸡胸肉２００克（去皮）'], { ingredientNames: ['豆腐'] }),
    fixtureRecipe(2, ['猪里脊（切丝）150克']), fixtureRecipe(3, ['茄子250克', '鱼香调味汁20克']), fixtureRecipe(4, ['鸡腿肉150克'])]
  const options = { recipes, rows: [], userId: 1, preference: defaultPreference(), at, limit: 10, random: () => 0 }
  const strict = rankRecipes({ ...options, filters: { excludeIngredients: ['鸡肉', '猪肉', '鱼'] } })
  assert.deepEqual(strict.items.map(item => item.id), [3])
  assert.equal(strict.diagnostics.exclusions.excludedIngredient, 3)
  assert.deepEqual(rankRecipes({ ...options, filters: { excludeIngredients: ['鸡胸'] } }).items.map(item => item.id), [2, 3, 4])
  const withChicken = rankRecipes({ ...options, filters: { ingredients: ['鸡肉'] } })
  assert.deepEqual(withChicken.items.map(item => item.id), [1, 4])
  assert.deepEqual(withChicken.items[0].evidence.matchedIngredients, ['鸡肉'])
})

test('无有效匹配信号的混合推荐随机探索，实际偏好、热度及负反馈维持原策略', () => {
  const recipes = [fixtureRecipe(1, ['豆腐200克']), fixtureRecipe(2, ['番茄200克'])]
  const options = { recipes, rows: [], userId: 1, preference: { ...defaultPreference(), cuisines: ['川菜'] }, at }
  const draws = [0.1, 0.9]
  const result = rankRecipes({ ...options, random: () => draws.shift() })
  assert.equal(result.items[0].id, 2)
  assert.equal(result.algorithm, 'Random-Exploration')
  assert.equal(result.weights.random, 1)
  assert.match(result.items[0].reason, /随机探索/)
  assert.equal(result.items[0].contributions.random, result.items[0].components.random)
  const preferred = rankRecipes({ ...options, preference: { ...defaultPreference(), cuisines: ['家常菜'] }, random: () => 0.99 })
  assert.equal(preferred.algorithm, 'Content-ColdStart')
  assert.equal(preferred.items[0].id, 1)
  const popular = rankRecipes({ ...options, rows: [row(2, 1, 'favorite', 1)] })
  assert.equal(popular.algorithm, 'Content-ColdStart')
  assert.equal(popular.items[0].id, 1)
  assert.ok(rankRecipes({ ...options, rows: [row(1, 1, 'dislike', 1)] }).items.every(item => item.id !== 1))
  assert.equal(rankRecipes({ ...options, rows: [row(1, 1, 'rate', 1)] }).algorithm, 'Content-ColdStart')
})
test('无模型密钥时不伪装成大模型服务', async () => {
  const db = openDatabase()
  const uid = login(db, 'b'.repeat(64)).user.id
  const result = await assistant(db, {}, uid, '有番茄和鸡蛋，半小时不辣')
  assert.equal(result.mode, 'rules')
  assert.ok(result.items.length)
  assert.ok(result.items.every(r => r.spicyLevel === 0 && r.cookingTime <= 30))
  db.close()
})
test('模型结构化解析被实际调用，模型不能添加不存在的菜谱编号', async () => {
  const db = openDatabase()
  const uid = login(db, 'c'.repeat(64)).user.id
  let calls = 0
  const config = { llmBaseUrl: 'https://example.invalid/v1', llmApiKey: 'test-only', llmModel: 'test-model', fetcher: async () => {
    calls++
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(calls === 1 ? { maxTime: 15 } : { reasons: [{ id: 999999, reason: '伪造菜谱' }] }) } }] }) }
  } }
  const result = await assistant(db, config, uid, '想要很快做好')
  assert.equal(calls, 2)
  assert.equal(result.mode, 'fallback')
  assert.ok(result.items.every(r => r.id !== 999999 && r.cookingTime <= 15))
  db.close()
})
test('模型故障与非法 JSON 回退仍保持本地解析限制', async () => {
  const db = openDatabase()
  const uid = login(db, 'd'.repeat(64)).user.id
  const config = { llmBaseUrl: 'https://example.invalid', llmApiKey: 'test', llmModel: 'test', fetcher: async () => { throw new Error('timeout') } }
  const result = await assistant(db, config, uid, '清淡一点，20分钟')
  assert.equal(result.mode, 'fallback')
  assert.ok(result.items.every(r => r.spicyLevel === 0 && r.cookingTime <= 20))
  db.close()
})

test('有效模型响应用于约束解析与解释，指定菜谱问答使用该菜谱上下文', async () => {
  const db = openDatabase()
  const uid = login(db, 'e'.repeat(64)).user.id
  const payloads = []
  const config = { llmBaseUrl: 'https://example.invalid', llmApiKey: 'test', llmModel: 'test', fetcher: async (url, options) => {
    const payload = JSON.parse(JSON.parse(options.body).messages[1].content)
    payloads.push(payload)
    const value = payload.recipe ? { answer: '先备好食材，再按菜谱步骤制作。' } : payload.recipes ? { reasons: payload.recipes.map(r => ({id:r.id,reason:'这道菜符合你要求的用时。'})) } : { maxTime:15 }
    return { ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(value)}}]}) }
  } }
  const result = await assistant(db, config, uid, '今天想快速做点菜')
  assert.equal(result.mode,'model')
  assert.ok(result.items.every(r=>r.cookingTime<=15 && r.aiReason))
  const answer = await assistant(db, config, uid, '应该先准备什么？',29)
  assert.equal(answer.mode,'model')
  assert.equal(payloads.at(-1).recipe.name,'番茄炒蛋')
  assert.equal(answer.items.length,0)
  db.close()
})

test('供应商返回非JSON或等待超时，都能结束请求并返回基础结果', async () => {
  const db = openDatabase()
  const uid = login(db, 'f'.repeat(64)).user.id
  const base = { llmBaseUrl:'https://example.invalid',llmApiKey:'test',llmModel:'test',llmTimeoutMs:20 }
  const invalid = await assistant(db, {...base,fetcher:async()=>({ok:true,json:async()=>({choices:[{message:{content:'这不是 JSON'}}]})})},uid,'不辣')
  assert.equal(invalid.mode,'fallback')
  // Keep the event loop alive; AbortSignal.timeout's timer is unref'd by Node.
  const keepAlive = setInterval(()=>{},1000)
  try {
    const timed = await assistant(db,{...base,fetcher:async(_url,{signal})=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('timeout')),{once:true}))},uid,'不辣')
    assert.equal(timed.mode,'fallback')
    assert.ok(timed.items.length)
  } finally { clearInterval(keepAlive); db.close() }
})


test('助手返回真实排序证据，冷启动不宣称已使用协同过滤', async () => {
  const db = openDatabase()
  try {
    const uid = login(db, '9'.repeat(64)).user.id
    const filters = { maxSpicy: 0, maxTime: 30 }
    const expected = recommend(db, uid, filters, { limit: 3, log: false })
    const result = await assistant(db, {}, uid, '清淡，半小时', undefined, { confirmedFilters: filters })
    assert.equal(result.recommendation.cfReady, false)
    assert.equal(result.recommendation.neighborCount, 0)
    assert.equal(result.recommendation.totalCandidates, expected.totalCandidates)
    assert.deepEqual(result.recommendation.diagnostics, expected.diagnostics)
    assert.equal(result.recommendation.weights.cf, 0)
    for (const item of result.items) {
      const score = Object.values(item.contributions).reduce((sum, value) => sum + value, 0)
      assert.ok(Math.abs(score - item.score) < 0.00001)
    }
    const detail = await assistant(db, {}, uid, '怎么做？', 29)
    assert.equal(detail.recommendation, null)
  } finally { db.close() }
})
