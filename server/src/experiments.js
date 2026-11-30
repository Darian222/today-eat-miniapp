import { allRecipes, behaviorRows, defaultPreference, getPreference } from './database.js'
import { seedRecipes } from './seed-recipes.js'
import { rankRecipes } from './recommender.js'
import { constraints, HttpError, integer, object } from './validation.js'

export const algorithmLabels = { random: '随机基线', popularity: '热门推荐', usercf: '协同过滤', hybrid: '混合推荐' }
export function seededRandom(seed) {
  let state = seed >>> 0
  return () => {
    state += 0x6D2B79F5
    let n = state
    n = Math.imul(n ^ (n >>> 15), n | 1)
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61)
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296
  }
}

export function compareAlgorithms(db, config, userId, input) {
  object(input)
  const source = input.source || 'real'
  if (!['real','sandbox'].includes(source)) throw new HttpError(400, '实验数据来源不正确')
  const filters = constraints(input.filters || {})
  const limit = integer(input.limit, '对比条数', 1, 10, 5)
  const seed = integer(input.seed, '随机种子', 0, 2147483647, 2026)
  const at = Date.now()
  let recipes, rows, preference, target, scenario = '', feedback = []
  if (source === 'sandbox') {
    scenario = input.scenario || 'warm'
    if (!['cold','warm'].includes(scenario)) throw new HttpError(400, '教学场景不正确')
    if (input.feedback !== undefined && (!Array.isArray(input.feedback) || input.feedback.length > 50)) throw new HttpError(400, '沙盒最多模拟50次反馈')
    recipes = seedRecipes.map(r => ({ ...r, enabled: true }))
    rows = []; target = 0; preference = { ...defaultPreference(), cuisines: ['粤菜'] }
    const add = (uid, rid, type, value, days = 0) => rows.push({ user_id: uid, recipe_id: rid, type, value, created_at: new Date(at - days * 86400000).toISOString() })
    for (const rid of [1,2,3]) { if (scenario === 'warm') add(0,rid,'rate',5,2); add(1,rid,'rate',5,2) }
    for (const rid of [25,29,31]) add(1,rid,'favorite',1,1)
    for (const rid of [9,10,11,12,29,31]) add(2,rid,'rate',5,1)
    for (const rid of [7,11,15,17,21,27,28,30]) add(3,rid,'rate',5,1)
    feedback = (input.feedback || []).map(value => {
      object(value)
      const recipeId = integer(value.recipeId, '教学菜谱编号', 1, 2147483647)
      if (!recipes.some(r => r.id === recipeId)) throw new HttpError(400, '教学菜谱不存在')
      if (!['favorite','rate','dislike'].includes(value.type)) throw new HttpError(400, '沙盒只支持收藏、评分和不喜欢')
      const rating = value.type === 'rate' ? integer(value.value, '评分', 1, 5) : integer(value.value, '状态', 0, 1)
      add(0,recipeId,value.type,rating)
      return { recipeId, type: value.type, value: rating }
    })
  } else {
    userId = integer(userId, '对比用户编号', 1, 2147483647)
    if (input.feedback !== undefined || input.scenario !== undefined) throw new HttpError(400, '真实对比不接受模拟反馈或教学场景')
    const user = db.prepare('SELECT id,is_demo FROM users WHERE id=?').get(userId)
    if (!user || user.is_demo) throw new HttpError(404, '请选择非模拟用户')
    if ((config.authMode || 'wechat') === 'wechat' && !db.prepare('SELECT 1 FROM wechat_identities WHERE user_id=? AND app_id=?').get(userId,config.wechatAppId)) throw new HttpError(400, '请选择当前小程序的真实微信账号')
    target = userId; recipes = allRecipes(db,true); preference = getPreference(db,target)
    rows = behaviorRows(db,false,(config.authMode || 'wechat') === 'wechat' ? config.wechatAppId : undefined)
  }
  const columns = Object.entries(algorithmLabels).map(([key,label]) => {
    const result = rankRecipes({ recipes, rows, userId: target, preference, filters, algorithm: key, limit, at, random: seededRandom(seed) })
    return { key, label, ...result, items: result.items.map((item,index) => ({ ...item, rank: index + 1 })) }
  })
  return {
    source, scenario, seed, limit, snapshotAt: new Date(at).toISOString(), filters, columns,
    dataLabel: source === 'sandbox' ? '教学沙盒 · 32道自编教学菜谱 · 3位模拟邻居 + 虚拟体验者' : '当前账号的真实反馈 · 默认排除模拟用户',
    warning: source === 'sandbox' ? '合成数据只演示计算机制，不写入数据库，不用于证明真实推荐效果。' : '对比只读、不记录推荐曝光；排序差异不等于推荐效果提升。',
    feedbackCount: source === 'sandbox' ? feedback.length : rows.filter(r => r.user_id === target).length,
    poolUserCount: new Set(rows.map(r => r.user_id)).size,
    preference, synthetic: source === 'sandbox'
  }
}
