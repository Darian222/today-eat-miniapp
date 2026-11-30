import { createServer } from 'node:http'
import fs from 'node:fs/promises'
import { isIP } from 'node:net'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { login, authenticate, adminAuth } from './auth.js'
import { listAdminUsers, adminUserDetail } from './admin-users.js'
import { listRecipeNames, importRecipeNames, ignoreRecipeName, completeRecipeName } from './recipe-name-candidates.js'
import { wechatLogin, wechatConfigured } from './wechat.js'
import { allRecipes, userBehaviorState, userLibrary, getRecipe, getPreference, now, saveRecipe, transaction } from './database.js'
import { recommend } from './recommender.js'
import { recommendUnified } from './unified-recommendation.js'
import { assistant, parseIntent, isModelConfigured } from './ai.js'
import { nutritionAI } from './nutrition-ai.js'
import { compareAlgorithms } from './experiments.js'
import { reconcileNutritionDraft } from './nutrition-drafts.js'
import { estimateRecipeNutrition } from './nutrition-estimation.js'
import { auditRecipeReadiness } from './recipe-readiness.js'
import {
  familyDashboard, createHousehold, joinHousehold, leaveHousehold, prepareFamilyForUserDeletion, addFamilyMember, removeFamilyMember,
  updateFamilyMember, addPantryItem, updatePantryItem, usePantryItem, addMealPlan, removeMealPlan,
  previewMealDeductions, completeMealPlan, familyRecommendations, previewFamilyWeekPlan, applyFamilyWeekPlan,
  generateShoppingList, addShoppingItem, updateShoppingItem, purchaseShoppingItem, removeShoppingItem
} from './family-lifecycle.js'
import { HttpError, object, text, integer, constraints, preference, recipe, cuisines, cuisineGroups, allergens } from './validation.js'

async function readBody(req, maxBytes = 512000) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, '请使用 application/json')
  let bytes = 0
  const chunks = []
  for await (const chunk of req) { bytes += chunk.length; if (bytes > maxBytes) throw new HttpError(413, '请求内容过大'); chunks.push(chunk) }
  try { return object(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch (e) { throw new HttpError(400, 'JSON 格式不正确') }
}
function recipeBatchIds(input) {
  const ids = input.ids
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 500 || ids.some(id => !Number.isSafeInteger(id) || id < 1 || id > 2147483647)) throw new HttpError(400, '请选择1～500个有效菜谱编号')
  if (new Set(ids).size !== ids.length) throw new HttpError(400, '菜谱编号不能重复')
  return ids
}
export function createApp(db, config, dependencies = {}) {
  const authMode = config.authMode || 'wechat'
  if (!['wechat', 'guest'].includes(authMode)) throw new Error('AUTH_MODE must be wechat or guest')
  const rates = new Map()
  const nutritionReferences = async () => dependencies.nutritionReferences ||
    JSON.parse(await fs.readFile(fileURLToPath(new URL('../catalog/nutrition-reference/references.json', import.meta.url)), 'utf8')).items
  const changeRecipeTrash = (ids, restore = false) => transaction(db, () => {
    const placeholders = ids.map(() => '?').join(',')
    const rows = db.prepare(`SELECT id,deleted_at FROM recipes WHERE id IN (${placeholders})`).all(...ids)
    if (rows.length !== ids.length) throw new HttpError(404, '部分菜谱不存在，请刷新列表后重试')
    if (rows.some(row => restore ? !row.deleted_at : row.deleted_at)) throw new HttpError(409, restore ? '部分菜谱不在回收站，请刷新列表后重试' : '部分菜谱已在回收站，请刷新列表后重试')
    const timestamp = now()
    db.prepare(`UPDATE recipes SET deleted_at=?,enabled=0,updated_at=? WHERE id IN (${placeholders})`).run(restore ? null : timestamp, timestamp, ...ids)
    return { ok: true, affected: ids.length, ids, ...(restore ? { restored: ids.length } : { deleted: ids.length, deletedAt: timestamp }) }
  })
  function throttle(key, limit) {
    const time = Date.now()
    if (rates.size > 1000) for (const [id,v] of rates) if (v.until <= time) rates.delete(id)
    const row = rates.get(key) || { count: 0, until: time + 60000 }
    if (row.until <= time) { row.count = 0; row.until = time + 60000 }
    row.count++; rates.set(key, row)
    if (row.count > limit) throw new HttpError(429, '操作频繁，请稍后重试')
  }
  return createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    if (config.corsOrigin && req.headers.origin === config.corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', config.corsOrigin)
      res.setHeader('Vary', 'Origin')
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
    }
    const send = (data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)) }
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end() }
      const url = new URL(req.url, 'http://localhost')
      const route = url.pathname
      if (req.method === 'GET' && ['/admin','/admin/','/admin/app.js','/admin/lab.js','/admin/recipe-filters.js','/admin/style.css','/admin/theme.css'].includes(route)) {
        const name = route.endsWith('/recipe-filters.js') ? 'recipe-filters.js' : route.endsWith('/lab.js') ? 'lab.js' : route.endsWith('/theme.css') ? 'theme.css' : route.endsWith('.js') ? 'app.js' : route.endsWith('.css') ? 'style.css' : 'index.html'
        res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'")
        res.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript; charset=utf-8' : name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8')
        return res.end(await fs.readFile(fileURLToPath(new URL(`../public/${name}`, import.meta.url))))
      }
      if (!route.startsWith('/api/')) throw new HttpError(404, '页面不存在')
      // Only trust the header overwritten by our explicitly configured proxy.
      const peer = req.socket.remoteAddress || 'local'
      const trusted = (config.trustedProxies || []).includes(peer)
      const forwarded = req.headers['x-real-ip']
      const client = trusted && typeof forwarded === 'string' && isIP(forwarded) ? forwarded : peer
      throttle(`ip:${client}`, 300)
      if (route === '/api/health' && req.method === 'GET') return send({ ok: true, recipeCount: allRecipes(db).length, modelConfigured: isModelConfigured(config), demoData: Boolean(config.demoData), authMode, loginReady: authMode === 'guest' || wechatConfigured(config) })
      if (route === '/api/auth/wechat' && req.method === 'POST') {
        if (authMode !== 'wechat') throw new HttpError(403, '当前服务仅用于访客调试')
        throttle(`login:${client}`, 30)
        return send(await wechatLogin(db, config, (await readBody(req)).code, dependencies.wechatFetch))
      }
      if (route === '/api/auth/guest' && req.method === 'POST') {
        if (authMode !== 'guest') throw new HttpError(403, '访客登录已关闭，请使用微信登录')
        throttle(`login:${client}`, 30)
        return send(login(db, (await readBody(req)).credential))
      }
      if (route.startsWith('/api/admin/')) {
        adminAuth(req.headers.authorization, config.adminToken)
        if (route === '/api/admin/meta' && req.method === 'GET') return send({ cuisines, cuisineGroups })
        if (route === '/api/admin/nutrition-references' && req.method === 'GET') {
          const references = await nutritionReferences()
          return send({ items: references.map(item => ({ ...item, nutritionPer100g: item.nutrientsPer100g })) })
        }
        const nutritionEstimate = route.match(/^\/api\/admin\/recipes\/(\d+)\/nutrition-estimate$/)
        if (nutritionEstimate && req.method === 'POST') {
          const input = await readBody(req)
          const current = getRecipe(db, integer(nutritionEstimate[1], '菜谱编号', 1, 2147483647))
          if (!current) throw new HttpError(404, '菜谱不存在或已移入回收站')
          const result = estimateRecipeNutrition({ ...input, recipe: current, references: await nutritionReferences() })
          if (!result.draft) return send({ message: result.issues.map(issue => issue.message).slice(0, 4).join('；'), issues: result.issues }, 400)
          return send({ draft: result.draft })
        }
        if (route === '/api/admin/experiments/compare' && req.method === 'POST') {
          const input = await readBody(req)
          const target = input.source === 'real' ? integer(input.userId, '对比用户编号', 1, 2147483647) : undefined
          return send(transaction(db, () => compareAlgorithms(db,config,target,input)))
        }
        if (route === '/api/admin/users' && req.method === 'GET') return send(listAdminUsers(db, url.searchParams))
        const userDetail = route.match(/^\/api\/admin\/users\/(\d+)$/)
        if (userDetail && req.method === 'GET') return send(adminUserDetail(db, integer(userDetail[1], '用户编号', 1, 2147483647), url.searchParams))
        if (route === '/api/admin/stats' && req.method === 'GET') return send({
          users: db.prepare('SELECT COUNT(*) n FROM users WHERE is_demo=0').get().n,
          demoUsers: db.prepare('SELECT COUNT(*) n FROM users WHERE is_demo=1').get().n,
          recipes: allRecipes(db, true).length,
          deletedRecipes: db.prepare('SELECT COUNT(*) n FROM recipes WHERE deleted_at IS NOT NULL').get().n,
          pendingRecipeNames: listRecipeNames(db).count,
          behaviors: db.prepare('SELECT COUNT(*) n FROM interactions i JOIN users u ON u.id=i.user_id WHERE u.is_demo=0').get().n,
          recommendations: db.prepare('SELECT COUNT(*) n FROM recommendation_logs').get().n,
          households: db.prepare('SELECT COUNT(*) n FROM households').get().n,
          pantryItems: db.prepare('SELECT COUNT(*) n FROM pantry_items').get().n,
          mealPlans: db.prepare('SELECT COUNT(*) n FROM meal_plans').get().n,
          wasteEvents: db.prepare("SELECT COUNT(*) n FROM pantry_events WHERE event_type='wasted'").get().n,
          modelConfigured: isModelConfigured(config), demoData: Boolean(config.demoData)
        })
        if (route === '/api/admin/recipe-names' && req.method === 'GET') return send(listRecipeNames(db))
        if (route === '/api/admin/recipe-names/import' && req.method === 'POST') return send(importRecipeNames(db, (await readBody(req)).items), 201)
        const candidate = route.match(/^\/api\/admin\/recipe-names\/(\d+)(\/recipe)?$/)
        if (candidate && !candidate[2] && req.method === 'DELETE') return send(ignoreRecipeName(db, integer(candidate[1], '待完善菜名编号', 1, 2147483647)))
        if (candidate && candidate[2] && req.method === 'POST') return send(completeRecipeName(db, integer(candidate[1], '待完善菜名编号', 1, 2147483647), await readBody(req)), 201)
        if (route === '/api/admin/recipes' && req.method === 'GET') {
          const items = allRecipes(db, true)
          return send({ items, revision: createHash('sha256').update(JSON.stringify(items)).digest('hex') })
        }
        if (route === '/api/admin/recipes/readiness' && req.method === 'GET') {
          const items = allRecipes(db, true)
          return send({ ...auditRecipeReadiness(items), scope: 'current-active-recipes', generatedAt: now(),
            catalogRevision: createHash('sha256').update(JSON.stringify(items)).digest('hex'),
            scopeNotice: '当前数据库中未删除的菜谱；全部口径包含上架和下架，不含回收站或待完善菜名。',
            limitations: [
              '检查只读取当前已保存的菜谱，不修改营养、份量、过敏原及人工复核状态。',
              '营养可计算不代表人工复核已完成；配方估算保留估算标记。',
              '减脂资料可用只表示满足现行筛选所需资料；还须按用户本餐预算和忌口筛选。',
              '未提供营养保持未知，规则识别的过敏原仍须人工核对。'
            ] })
        }
        if (route === '/api/admin/recipes/trash' && req.method === 'GET') return send({ items: allRecipes(db, true, { onlyDeleted: true }) })
        if (['/api/admin/recipes/trash', '/api/admin/recipes/restore'].includes(route) && req.method === 'POST') {
          const ids = recipeBatchIds(await readBody(req))
          return send(changeRecipeTrash(ids, route.endsWith('/restore')))
        }
        if (route === '/api/admin/recipes' && req.method === 'POST') {
          const input = await readBody(req), value = recipe(input)
          try { reconcileNutritionDraft({}, input, value) } catch (error) { throw new HttpError(400, error.message) }
          return send({ id: saveRecipe(db, value, undefined, input) }, 201)
        }
        if (route === '/api/admin/import' && req.method === 'POST') {
          const input = await readBody(req, 5 * 1024 * 1024)
          if (!Array.isArray(input.items) || !input.items.length || input.items.length > 500) throw new HttpError(400, '每次导入1～500道菜谱')
          const items = input.items.map(source => {
            const value = recipe(source)
            try { reconcileNutritionDraft({}, source, value) } catch (error) { throw new HttpError(400, error.message) }
            return { value, source }
          })
          const ids = transaction(db, () => items.map(({ value, source }) => saveRecipe(db, value, undefined, source)))
          return send({ imported: ids.length, ids }, 201)
        }
        const match = route.match(/^\/api\/admin\/recipes\/(\d+)(\/status)?$/)
        if (match && !match[2] && req.method === 'DELETE') return send(changeRecipeTrash([integer(match[1], '菜谱编号', 1, 2147483647)]))
        if (match && req.method === 'PUT') {
          const id = integer(match[1], '菜谱编号', 1, 2147483647)
          const input = await readBody(req)
          return send(transaction(db, () => {
            // A different request may move this recipe to trash while its body
            // is still arriving. Bind the current row under the write lock.
            const existing = getRecipe(db, id)
            if (!existing) throw new HttpError(404, '菜谱不存在或已移入回收站')
            if (match[2]) {
              if (typeof input.enabled !== 'boolean') throw new HttpError(400, 'enabled 必须为布尔值')
              db.prepare('UPDATE recipes SET enabled=?,updated_at=? WHERE id=?').run(Number(input.enabled), now(), id)
            } else {
              const merged = { ...existing, ...input }
              if (existing.metadataFlags) {
                merged.metadataFlags = { ...existing.metadataFlags, ...(input.metadataFlags || {}) }
                if (input.cookingTime !== undefined && Number(input.cookingTime) !== existing.cookingTime) {
                  merged.metadataFlags.cookingTimeEstimated = false
                  merged.metadataFlags.cookingTimeUnknown = false
                }
                if (input.servings !== undefined && Number(input.servings) !== existing.servings) {
                  merged.metadataFlags.servingsEstimated = false
                  merged.metadataFlags.servingsUnknown = false
                }
                if (['ingredients', 'steps', 'notes', 'preparations'].some(key => input[key] !== undefined && JSON.stringify(input[key]) !== JSON.stringify(existing[key]))) merged.metadataFlags.contentModified = true
              }
              if (input.cuisine !== undefined && input.cuisine !== existing.cuisine) {
                merged.metadataFlags = { ...(merged.metadataFlags || {}), cuisineInferred: false, cuisineReviewStatus: 'manual' }
                merged.cuisineEvidence = '管理员手动指定菜系'
              }
              const value = recipe(merged)
              try { reconcileNutritionDraft(existing, input, value) } catch (error) { throw new HttpError(400, error.message) }
              saveRecipe(db, value, id, input)
              const saved = getRecipe(db, id)
              return { ok: true, nutritionInvalidated: Boolean(existing.nutrition && !value.nutrition && value.metadataFlags?.nutritionReviewStatus === 'needs-recalculation'),
                allergenReviewInvalidated: existing.metadataFlags?.allergenReviewStatus === 'manual' && saved.metadataFlags?.allergenReviewStatus !== 'manual' }
            }
            return { ok: true }
          }))
        }
        throw new HttpError(404, '管理接口不存在')
      }
      // Read asynchronous request bodies before binding a user identity. An account
      // may be deleted (and its numeric ID reused) while a slow body is arriving.
      const userBody = ['POST','PUT'].includes(req.method) ? await readBody(req) : undefined
      const authenticateUser = () => {
        const userId = authenticate(db, req.headers.authorization)
        const identity = db.prepare('SELECT app_id FROM wechat_identities WHERE user_id=?').get(userId)
        if (authMode === 'wechat' && identity?.app_id !== config.wechatAppId) throw new HttpError(401, '请使用当前小程序的微信账号重新登录')
        if (authMode === 'guest' && identity) throw new HttpError(401, '请使用访客调试账号')
        return userId
      }
      const uid = authenticateUser()
      const assertActive = () => {
        if (authenticateUser() !== uid) throw new HttpError(401, '会话已失效，请重新登录')
      }
      // Recheck the original session inside a transaction so another server
      // sharing this SQLite file cannot replace the account during a data phase.
      const withUser = action => transaction(db, () => { assertActive(); return action() })
      if (route === '/api/meta' && req.method === 'GET') return send({ cuisines, cuisineGroups, allergens })
      if (route === '/api/me' && req.method === 'GET') return send(withUser(() => ({ user: db.prepare('SELECT id,nickname FROM users WHERE id=?').get(uid), preference: getPreference(db, uid), authMode, role: 'user' })))
      if (route === '/api/me/profile' && req.method === 'PUT') {
        const input = userBody
        const nickname = text(input.nickname, '展示昵称', 24)
        if (/[\u0000-\u001f\u007f]/.test(nickname)) throw new HttpError(400, '展示昵称不能包含控制字符')
        return send(withUser(() => {
          db.prepare('UPDATE users SET nickname=? WHERE id=?').run(nickname, uid)
          return { user: db.prepare('SELECT id,nickname FROM users WHERE id=?').get(uid), role: 'user' }
        }))
      }
      if (route === '/api/me/preferences' && req.method === 'PUT') {
        const value = preference(userBody)
        return send(withUser(() => {
          db.prepare('UPDATE users SET preference=? WHERE id=?').run(JSON.stringify(value), uid)
          return { preference: value }
        }))
      }
      if (route === '/api/family/dashboard' && req.method === 'GET') return send(withUser(() => familyDashboard(db, uid)))
      if (route === '/api/family' && req.method === 'POST') return send(withUser(() => createHousehold(db, uid, userBody)), 201)
      if (route === '/api/family/join' && req.method === 'POST') return send(withUser(() => joinHousehold(db, uid, userBody)), 201)
      if (route === '/api/family/membership' && req.method === 'DELETE') return send(withUser(() => leaveHousehold(db, uid)))
      if (route === '/api/family/recommendations' && req.method === 'GET') return send(withUser(() => familyRecommendations(db, uid)))
      if (route === '/api/family/weekly-plan/preview' && req.method === 'POST') return send(withUser(() => previewFamilyWeekPlan(db, uid, userBody)))
      if (route === '/api/family/weekly-plan/apply' && req.method === 'POST') return send(withUser(() => applyFamilyWeekPlan(db, uid, userBody)))
      if (route === '/api/family/members' && req.method === 'POST') return send(withUser(() => addFamilyMember(db, uid, userBody)), 201)
      const familyMember = route.match(/^\/api\/family\/members\/(\d+)$/)
      if (familyMember && req.method === 'PUT') return send(withUser(() => updateFamilyMember(db, uid, integer(familyMember[1], '成员编号', 1, 2147483647), userBody)))
      if (familyMember && req.method === 'DELETE') return send(withUser(() => removeFamilyMember(db, uid, integer(familyMember[1], '成员编号', 1, 2147483647))))
      if (route === '/api/pantry/items' && req.method === 'POST') return send(withUser(() => addPantryItem(db, uid, userBody)), 201)
      const pantryItem = route.match(/^\/api\/pantry\/items\/(\d+)$/)
      if (pantryItem && req.method === 'PUT') return send(withUser(() => updatePantryItem(db, uid, integer(pantryItem[1], '库存编号', 1, 2147483647), userBody)))
      const pantryUse = route.match(/^\/api\/pantry\/items\/(\d+)\/use$/)
      if (pantryUse && req.method === 'POST') return send(withUser(() => usePantryItem(db, uid, integer(pantryUse[1], '库存编号', 1, 2147483647), userBody)))
      if (route === '/api/meal-plans' && req.method === 'POST') return send(withUser(() => addMealPlan(db, uid, userBody)), 201)
      const mealPreview = route.match(/^\/api\/meal-plans\/(\d+)\/deductions$/)
      if (mealPreview && req.method === 'GET') return send(withUser(() => previewMealDeductions(db, uid, integer(mealPreview[1], '菜单计划编号', 1, 2147483647))))
      const mealComplete = route.match(/^\/api\/meal-plans\/(\d+)\/complete$/)
      if (mealComplete && req.method === 'POST') return send(withUser(() => completeMealPlan(db, uid, integer(mealComplete[1], '菜单计划编号', 1, 2147483647), userBody)))
      const mealPlan = route.match(/^\/api\/meal-plans\/(\d+)$/)
      if (mealPlan && req.method === 'DELETE') return send(withUser(() => removeMealPlan(db, uid, integer(mealPlan[1], '菜单计划编号', 1, 2147483647))))
      if (route === '/api/shopping-list/generate' && req.method === 'POST') return send(withUser(() => generateShoppingList(db, uid, userBody)))
      if (route === '/api/shopping-list/items' && req.method === 'POST') return send(withUser(() => addShoppingItem(db, uid, userBody)), 201)
      const shoppingItem = route.match(/^\/api\/shopping-list\/items\/(\d+)$/)
      const shoppingPurchase = route.match(/^\/api\/shopping-list\/items\/(\d+)\/purchase$/)
      if (shoppingPurchase && req.method === 'POST') return send(withUser(() => purchaseShoppingItem(db, uid, integer(shoppingPurchase[1], '采购项编号', 1, 2147483647), userBody)), 201)
      if (shoppingItem && req.method === 'PUT') return send(withUser(() => updateShoppingItem(db, uid, integer(shoppingItem[1], '采购项编号', 1, 2147483647), userBody)))
      if (shoppingItem && req.method === 'DELETE') return send(withUser(() => removeShoppingItem(db, uid, integer(shoppingItem[1], '采购项编号', 1, 2147483647))))
      if (route === '/api/me' && req.method === 'DELETE') {
        withUser(() => {
          prepareFamilyForUserDeletion(db, uid)
          db.prepare('DELETE FROM users WHERE id=?').run(uid)
        })
        return send({ ok: true })
      }
      if (route === '/api/recipe-catalog' && req.method === 'GET') {
        return send(withUser(() => {
          // Complete cooking fields are cached; the duplicate Markdown original stays on the detail endpoint.
          const items = allRecipes(db).map(({ sourceText, ...item }) => {
            if (item.metadataFlags?.nutritionEstimateDraft) {
              const { nutritionEstimateDraft, ...flags } = item.metadataFlags
              return { ...item, metadataFlags: flags }
            }
            return item
          })
          const revision = createHash('sha256').update(JSON.stringify(items)).digest('hex')
          return { items, count: items.length, revision, source: 'backend', fetchedAt: now() }
        }))
      }
      if (route === '/api/recipes' && req.method === 'GET') {
        let items = allRecipes(db)
        const keyword = (url.searchParams.get('keyword') || '').slice(0, 60)
        const cuisine = url.searchParams.get('cuisine')
        const cuisineGroup = url.searchParams.get('cuisineGroup')
        if (cuisineGroup && !cuisineGroups.includes(cuisineGroup)) throw new HttpError(400, '菜谱范围不正确')
        if (keyword) items = items.filter(r => [r.name, ...r.ingredients, ...r.tags].some(v => v.includes(keyword)))
        if (cuisine) items = items.filter(r => r.cuisine === cuisine)
        if (cuisineGroup) items = items.filter(r => (r.cuisineGroup || '中华菜谱') === cuisineGroup)
        const page = integer(url.searchParams.get('page') ?? undefined, '页码', 1, 10000, 1)
        const pageSize = integer(url.searchParams.get('pageSize') ?? undefined, '每页条数', 1, 100, 20)
        return send({ items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize })
      }
      const detail = route.match(/^\/api\/recipes\/(\d+)$/)
      if (detail && req.method === 'GET') {
        return send(withUser(() => {
          const r = getRecipe(db, Number(detail[1]))
          if (!r || !r.enabled) throw new HttpError(404, '菜谱不存在或已下架')
          const people = integer(url.searchParams.get('people') ?? undefined, '人数', 1, 20, getPreference(db, uid).people)
          return { recipe: r, people, portionScale: (r.metadataFlags?.servingsUnknown || r.metadataFlags?.servingsEstimated) ? null : Number((people / r.servings).toFixed(2)), state: userBehaviorState(db, uid, r.id) }
        }))
      }
      if (route === '/api/recommendations' && req.method === 'POST') {
        const input = userBody
        const filters = constraints(input.filters || {})
        if (input.algorithm && !['hybrid','usercf','popularity','random'].includes(input.algorithm)) throw new HttpError(400, '推荐算法不正确')
        return send(withUser(() => recommend(db, uid, filters, { demoData: config.demoData, wechatAppId: authMode === 'wechat' ? config.wechatAppId : undefined, algorithm: input.algorithm, limit: integer(input.limit, '推荐条数', 1, 20, 8) })))
      }
      if (route === '/api/recommendations/unified' && req.method === 'POST') return send(withUser(() => recommendUnified(db, uid, userBody,
        { demoData: config.demoData, wechatAppId: authMode === 'wechat' ? config.wechatAppId : undefined })))
      if (route === '/api/recommendations/compare' && req.method === 'POST') return send(withUser(() => compareAlgorithms(db,{...config,authMode},uid,userBody)))
      if (route === '/api/behaviors' && req.method === 'POST') {
        const input = userBody
        const rid = integer(input.recipeId, '菜谱编号', 1, 2147483647)
        if (!['view','favorite','cook','rate','dislike'].includes(input.type)) throw new HttpError(400, '行为类型不正确')
        const value = input.type === 'rate' ? integer(input.value, '评分', 1, 5) : ['favorite','dislike'].includes(input.type) ? integer(input.value, '状态', 0, 1) : 1
        const eventId = text(input.eventId, '请求编号', 80)
        return send(withUser(() => {
          const r = getRecipe(db, rid)
          if (!r || !r.enabled) throw new HttpError(404, '菜谱不存在或已下架')
          const previous = db.prepare('SELECT * FROM interactions WHERE user_id=? AND event_id=?').get(uid, eventId)
          if (previous && (previous.recipe_id !== rid || previous.type !== input.type || previous.value !== value)) throw new HttpError(409, '请求编号已用于其他行为')
          if (!previous) db.prepare('INSERT INTO interactions(user_id,recipe_id,type,value,event_id,created_at) VALUES(?,?,?,?,?,?)').run(uid, rid, input.type, value, eventId, now())
          return { ok: true, state: userBehaviorState(db, uid, rid) }
        }))
      }
      if (route === '/api/me/library' && req.method === 'GET') {
        return send(withUser(() => {
          return userLibrary(db, uid)
        }))
      }
      if (route === '/api/ai/messages' && req.method === 'GET') return send(withUser(() => ({ items: db.prepare('SELECT id,role,content,mode,created_at FROM (SELECT * FROM ai_messages WHERE user_id=? ORDER BY id DESC LIMIT 20) ORDER BY id').all(uid) })))
      if (route === '/api/ai/nutrition' && req.method === 'POST') {
        throttle(`ai:${uid}`, 8)
        return send(await nutritionAI(db, config, uid, userBody, { assertActive }))
      }
      if (route === '/api/ai/parse' && req.method === 'POST') {
        throttle(`ai:${uid}`, 8)
        const parsed = await parseIntent(config,text(userBody.message, '需求描述', 500))
        return send(withUser(() => ({ ...parsed, preference: getPreference(db,uid) })))
      }
      if (route === '/api/ai/recommend' && req.method === 'POST') {
        throttle(`ai:${uid}`, 8)
        const input = userBody
        const message = text(input.message, '需求描述', 500)
        const rid = input.recipeId === undefined ? undefined : integer(input.recipeId, '菜谱编号', 1, 2147483647)
        const confirmedFilters = input.confirmedFilters === undefined ? undefined : constraints(input.confirmedFilters)
        return send(await assistant(db, config, uid, message, rid, { assertActive, confirmedFilters }))
      }
      throw new HttpError(404, '接口不存在')
    } catch (err) {
      let status = err.status || 500
      const uniqueConflict = err.code?.startsWith('ERR_SQLITE') && /UNIQUE constraint failed/.test(err.message)
      if (uniqueConflict) status = 409
      if (status === 500) console.error('[request failed]', err.name, err.code || '')
      if (!res.headersSent) send({
        message: status === 500 ? '服务处理失败，请稍后重试' : uniqueConflict ? '记录冲突，请检查重复名称或请求编号' : err.message,
        ...(status === 401 && ['SESSION_INVALID','SESSION_EXPIRED'].includes(err.publicCode) ? { code: err.publicCode } : {})
      }, status)
    }
  })
}
