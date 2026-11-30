import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { allRecipes, getRecipe, now, transaction } from './database.js'
import { HttpError, integer, object, strings, text } from './validation.js'

const require = createRequire(import.meta.url)
const { ingredientNames, ingredientMatches } = require('../../utils/ingredient-matching.js')
const { accountAllowsRecipe } = require('../../utils/account-constraints.js')
const { getPerServingNutrition } = require('../../utils/recommendation.js')

const mealTypes = ['早餐', '午餐', '晚餐', '加餐']
const ageGroups = ['儿童', '青少年', '成年人', '老年人']
const pantryStatuses = ['consumed', 'wasted']
const nutrientFields = ['energyKcal', 'proteinG', 'fatG', 'carbsG', 'fiberG', 'sodiumMg']

const round = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100
const atomic = (db, action) => db.isTransaction ? action() : transaction(db, action)

function finite(value, name, { min = 0, max = 1000000, optional = false } = {}) {
  if (optional && (value === undefined || value === null || value === '')) return null
  if (value === '' || value === null || typeof value === 'boolean') throw new HttpError(400, `${name}格式不正确`)
  const number = Number(value)
  if (!Number.isFinite(number) || number < min || number > max) throw new HttpError(400, `${name}格式不正确`)
  return Math.round(number * 100) / 100
}

function date(value, name, optional = false) {
  if (optional && (value === undefined || value === null || value === '')) return null
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new HttpError(400, `${name}格式不正确`)
  const parsed = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new HttpError(400, `${name}格式不正确`)
  return value
}

function chinaDate() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

function parseArray(value) {
  try { return JSON.parse(value || '[]') } catch { return [] }
}

function parseObject(value) {
  try { const result = JSON.parse(value || 'null'); return result && typeof result === 'object' && !Array.isArray(result) ? result : null } catch { return null }
}

function householdForUser(db, userId, required = true) {
  const row = db.prepare(`SELECT h.id,h.name,h.invite_code,h.owner_user_id,h.created_at,hu.role
    FROM household_users hu JOIN households h ON h.id=hu.household_id WHERE hu.user_id=?`).get(userId)
  if (!row && required) throw new HttpError(409, '请先创建或加入家庭')
  return row || null
}

function requireOwner(household) {
  if (household.role !== 'owner') throw new HttpError(403, '仅家庭管理员可以执行此操作')
}

function createInviteCode(db) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = randomBytes(5).toString('base64url').toUpperCase().slice(0, 8)
    if (!db.prepare('SELECT 1 FROM households WHERE invite_code=?').get(code)) return code
  }
  throw new HttpError(503, '暂时无法生成家庭邀请码，请稍后重试')
}

function effectivePantry(row, today = chinaDate()) {
  const expired = row.status === 'active' && row.expires_on && row.expires_on < today
  const expiryDays = row.expires_on ? Math.ceil((new Date(`${row.expires_on}T00:00:00Z`) - new Date(`${today}T00:00:00Z`)) / 86400000) : null
  return {
    id: row.id, name: row.name, category: row.category, quantity: row.quantity, unit: row.unit,
    producedOn: row.produced_on, purchasedOn: row.purchased_on, expiresOn: row.expires_on, cost: row.cost,
    storageLocation: row.storage_location || '冰箱', minimumQuantity: row.minimum_quantity || 0,
    lowStock: !expired && row.status === 'active' && row.minimum_quantity > 0 && row.quantity <= row.minimum_quantity,
    sourceShoppingItemId: row.source_shopping_item_id || null,
    status: expired ? 'expired' : row.status, expiryDays,
    createdAt: row.created_at, updatedAt: row.updated_at
  }
}

function shoppingItem(row) {
  return {
    id: row.id, name: row.name, quantityText: row.quantity_text, category: row.category,
    estimatedCost: row.estimated_cost, purchased: Boolean(row.purchased), source: row.source,
    pantryItemId: row.pantry_item_id || null, stocked: Boolean(row.pantry_item_id),
    createdAt: row.created_at, updatedAt: row.updated_at
  }
}

function mealPlan(db, row) {
  const recipe = getRecipe(db, row.recipe_id, { includeDeleted: true })
  return {
    id: row.id, date: row.plan_date, mealType: row.meal_type, servings: row.servings,
    recipe: recipe ? { id: recipe.id, name: recipe.name, emoji: recipe.emoji || '🍲', enabled: recipe.enabled } : null,
    status: row.status || 'planned', actualServings: row.actual_servings || null,
    completedAt: row.completed_at || null, nutritionSnapshot: parseObject(row.nutrition_snapshot),
    createdAt: row.created_at
  }
}

function householdStats(db, householdId, pantry, mealPlans) {
  const events = db.prepare(`SELECT e.pantry_item_id,e.event_type,e.quantity,p.cost
    FROM pantry_events e LEFT JOIN pantry_items p ON p.id=e.pantry_item_id WHERE e.household_id=?`).all(householdId)
  const addedByItem = new Map()
  const wastedByItem = new Map()
  for (const event of events) {
    if (!event.pantry_item_id) continue
    if (event.event_type === 'added') addedByItem.set(event.pantry_item_id, (addedByItem.get(event.pantry_item_id) || 0) + event.quantity)
    if (event.event_type === 'wasted') wastedByItem.set(event.pantry_item_id, (wastedByItem.get(event.pantry_item_id) || 0) + event.quantity)
  }
  let totalSpend = 0, inventoryValue = 0, wasteCost = 0
  for (const item of pantry) {
    if (!Number.isFinite(item.cost)) continue
    totalSpend += item.cost
    const added = addedByItem.get(item.id) || item.quantity
    if (added > 0 && item.status === 'active') inventoryValue += item.cost * Math.min(1, item.quantity / added)
    if (added > 0) wasteCost += item.cost * Math.min(1, (wastedByItem.get(item.id) || 0) / added)
  }
  const nutritionTotals = Object.fromEntries(nutrientFields.map(key => [key, 0]))
  let nutritionRecordedMeals = 0
  for (const plan of mealPlans) {
    const totals = plan.nutritionSnapshot?.totals
    if (!totals || nutrientFields.some(key => !Number.isFinite(totals[key]))) continue
    nutritionRecordedMeals++
    for (const key of nutrientFields) nutritionTotals[key] += totals[key]
  }
  return {
    totalSpend: round(totalSpend), inventoryValue: round(inventoryValue), wasteCost: round(wasteCost),
    wasteRate: totalSpend > 0 ? round(wasteCost / totalSpend * 100) : 0,
    consumedEvents: events.filter(event => event.event_type === 'consumed').length,
    wasteEvents: events.filter(event => event.event_type === 'wasted').length,
    completedMeals: mealPlans.filter(plan => plan.status === 'completed').length,
    nutritionRecordedMeals,
    nutritionTotals: Object.fromEntries(nutrientFields.map(key => [key, round(nutritionTotals[key])]))
  }
}

function householdAlerts(pantry, mealPlans, shopping, today = chinaDate()) {
  const alerts = []
  for (const item of pantry) {
    if (item.status === 'expired') alerts.push({ id: `expired-${item.id}`, level: 'critical', type: 'expiry', title: `${item.name}已过期`, detail: `${item.storageLocation} · ${item.quantity}${item.unit}` })
    else if (item.status === 'active' && item.expiryDays !== null && item.expiryDays <= 3) alerts.push({ id: `expiry-${item.id}`, level: 'warning', type: 'expiry', title: `${item.name}${item.expiryDays < 0 ? '已过期' : item.expiryDays === 0 ? '今天到期' : `${item.expiryDays}天后到期`}`, detail: `请优先使用 · ${item.quantity}${item.unit}` })
    if (item.lowStock) alerts.push({ id: `low-${item.id}`, level: 'info', type: 'stock', title: `${item.name}库存不足`, detail: `剩余${item.quantity}${item.unit}，预警线${item.minimumQuantity}${item.unit}` })
  }
  for (const plan of mealPlans.filter(item => item.status === 'planned' && item.date === today)) {
    alerts.push({ id: `meal-${plan.id}`, level: 'info', type: 'meal', title: `今日${plan.mealType}待完成`, detail: `${plan.recipe?.name || '菜谱已失效'} · ${plan.servings}人` })
  }
  const pending = shopping.filter(item => !item.purchased).length
  if (pending) alerts.push({ id: 'shopping-pending', level: 'info', type: 'shopping', title: `还有${pending}项食材待采购`, detail: '采购后可直接转入家庭库存' })
  return alerts.slice(0, 30)
}

export function familyDashboard(db, userId) {
  const household = householdForUser(db, userId, false)
  if (!household) return { household: null, members: [], pantry: [], mealPlans: [], shopping: [], alerts: [], stats: {}, summary: {} }
  const members = db.prepare('SELECT * FROM family_members WHERE household_id=? ORDER BY id').all(household.id).map(row => ({
    id: row.id, name: row.name, relation: row.relation, ageGroup: row.age_group,
    healthTags: parseArray(row.health_tags), allergies: parseArray(row.allergies), createdAt: row.created_at
  }))
  const pantry = db.prepare('SELECT * FROM pantry_items WHERE household_id=? ORDER BY status,expires_on IS NULL,expires_on,id DESC').all(household.id).map(row => effectivePantry(row))
  const mealPlans = db.prepare('SELECT * FROM meal_plans WHERE household_id=? ORDER BY plan_date,CASE meal_type WHEN \'早餐\' THEN 1 WHEN \'午餐\' THEN 2 WHEN \'晚餐\' THEN 3 ELSE 4 END,id').all(household.id).map(row => mealPlan(db, row))
  const shopping = db.prepare('SELECT * FROM shopping_items WHERE household_id=? ORDER BY purchased,id DESC').all(household.id).map(shoppingItem)
  const today = chinaDate()
  const inSevenDays = new Date(`${today}T00:00:00Z`); inSevenDays.setUTCDate(inSevenDays.getUTCDate() + 7)
  const seven = inSevenDays.toISOString().slice(0, 10)
  const alerts = householdAlerts(pantry, mealPlans, shopping, today)
  const stats = householdStats(db, household.id, pantry, mealPlans)
  return {
    household: { id: household.id, name: household.name, inviteCode: household.invite_code, role: household.role, createdAt: household.created_at },
    members, pantry, mealPlans, shopping, alerts, stats,
    summary: {
      activePantry: pantry.filter(item => item.status === 'active').length,
      expiringSoon: pantry.filter(item => item.status === 'active' && item.expiresOn && item.expiresOn <= seven).length,
      expired: pantry.filter(item => item.status === 'expired').length,
      wasteEvents: stats.wasteEvents,
      lowStock: pantry.filter(item => item.lowStock).length,
      upcomingMeals: mealPlans.filter(item => item.status === 'planned' && item.date >= today).length,
      completedMeals: stats.completedMeals,
      collaboratorCount: db.prepare('SELECT COUNT(*) n FROM household_users WHERE household_id=?').get(household.id).n,
      pendingShopping: shopping.filter(item => !item.purchased).length,
      alertCount: alerts.length
    }
  }
}

export function createHousehold(db, userId, input) {
  object(input)
  if (householdForUser(db, userId, false)) throw new HttpError(409, '当前账号已经加入家庭')
  const name = text(input.name, '家庭名称', 30)
  const inviteCode = createInviteCode(db)
  const createdAt = now()
  const id = Number(db.prepare('INSERT INTO households(name,invite_code,owner_user_id,created_at) VALUES(?,?,?,?)').run(name, inviteCode, userId, createdAt).lastInsertRowid)
  db.prepare("INSERT INTO household_users(household_id,user_id,role,joined_at) VALUES(?,?,'owner',?)").run(id, userId, createdAt)
  return familyDashboard(db, userId)
}

export function joinHousehold(db, userId, input) {
  object(input)
  if (householdForUser(db, userId, false)) throw new HttpError(409, '当前账号已经加入家庭')
  const inviteCode = text(input.inviteCode, '家庭邀请码', 16).toUpperCase()
  const household = db.prepare('SELECT id FROM households WHERE invite_code=?').get(inviteCode)
  if (!household) throw new HttpError(404, '家庭邀请码不存在')
  db.prepare("INSERT INTO household_users(household_id,user_id,role,joined_at) VALUES(?,?,'member',?)").run(household.id, userId, now())
  return familyDashboard(db, userId)
}

function leaveHouseholdInternal(db, userId) {
  const household = householdForUser(db, userId, false)
  if (!household) throw new HttpError(409, '当前账号尚未加入家庭')
  if (household.role !== 'owner') {
    db.prepare('DELETE FROM household_users WHERE household_id=? AND user_id=?').run(household.id, userId)
    return { ok: true, disbanded: false, ownershipTransferred: false }
  }
  const successor = db.prepare(`SELECT hu.user_id,u.nickname FROM household_users hu JOIN users u ON u.id=hu.user_id
    WHERE hu.household_id=? AND hu.user_id<>? ORDER BY hu.joined_at,hu.user_id LIMIT 1`).get(household.id, userId)
  if (!successor) {
    db.prepare('DELETE FROM households WHERE id=?').run(household.id)
    return { ok: true, disbanded: true, ownershipTransferred: false }
  }
  db.prepare("UPDATE household_users SET role='owner' WHERE household_id=? AND user_id=?").run(household.id, successor.user_id)
  db.prepare('UPDATE households SET owner_user_id=? WHERE id=?').run(successor.user_id, household.id)
  db.prepare('DELETE FROM household_users WHERE household_id=? AND user_id=?').run(household.id, userId)
  return { ok: true, disbanded: false, ownershipTransferred: true, successor: { id: successor.user_id, nickname: successor.nickname } }
}

export function leaveHousehold(db, userId) {
  return atomic(db, () => leaveHouseholdInternal(db, userId))
}

export function prepareFamilyForUserDeletion(db, userId) {
  if (!householdForUser(db, userId, false)) return { ok: true, hadHousehold: false }
  return { ...leaveHouseholdInternal(db, userId), hadHousehold: true }
}

export function addFamilyMember(db, userId, input) {
  const household = householdForUser(db, userId); requireOwner(household); object(input)
  const name = text(input.name, '成员姓名', 24)
  const relation = text(input.relation || '家庭成员', '与家庭关系', 20)
  const ageGroup = text(input.ageGroup || '成年人', '年龄分组', 10)
  if (!ageGroups.includes(ageGroup)) throw new HttpError(400, '年龄分组不正确')
  const healthTags = strings(input.healthTags || [], '健康标签', 20, 30)
  const allergies = strings(input.allergies || [], '过敏原', 20, 30)
  const id = Number(db.prepare('INSERT INTO family_members(household_id,name,relation,age_group,health_tags,allergies,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(household.id, name, relation, ageGroup, JSON.stringify(healthTags), JSON.stringify(allergies), now()).lastInsertRowid)
  return { id }
}

export function updateFamilyMember(db, userId, memberId, input) {
  const household = householdForUser(db, userId); requireOwner(household); object(input)
  const existing = db.prepare('SELECT * FROM family_members WHERE id=? AND household_id=?').get(memberId, household.id)
  if (!existing) throw new HttpError(404, '家庭成员不存在')
  const name = text(input.name ?? existing.name, '成员姓名', 24)
  const relation = text(input.relation ?? existing.relation, '与家庭关系', 20)
  const ageGroup = text(input.ageGroup ?? existing.age_group, '年龄分组', 10)
  if (!ageGroups.includes(ageGroup)) throw new HttpError(400, '年龄分组不正确')
  const healthTags = strings(input.healthTags ?? parseArray(existing.health_tags), '健康标签', 20, 30)
  const allergies = strings(input.allergies ?? parseArray(existing.allergies), '过敏原', 20, 30)
  db.prepare('UPDATE family_members SET name=?,relation=?,age_group=?,health_tags=?,allergies=? WHERE id=? AND household_id=?')
    .run(name, relation, ageGroup, JSON.stringify(healthTags), JSON.stringify(allergies), memberId, household.id)
  return { id: memberId }
}

export function removeFamilyMember(db, userId, memberId) {
  const household = householdForUser(db, userId); requireOwner(household)
  const result = db.prepare('DELETE FROM family_members WHERE id=? AND household_id=?').run(memberId, household.id)
  if (!result.changes) throw new HttpError(404, '家庭成员不存在')
  return { ok: true }
}

export function addPantryItem(db, userId, input) {
  const household = householdForUser(db, userId); object(input)
  const name = text(input.name, '食材名称', 40)
  const category = text(input.category || '其他', '食材分类', 20)
  const quantity = finite(input.quantity, '数量', { min: 0.01, max: 100000 })
  const unit = text(input.unit || '份', '单位', 12)
  const producedOn = date(input.producedOn, '生产日期', true)
  const purchasedOn = date(input.purchasedOn, '采购日期', true)
  const expiresOn = date(input.expiresOn, '保质期', true)
  if (producedOn && purchasedOn && producedOn > purchasedOn) throw new HttpError(400, '生产日期不能晚于采购日期')
  if (producedOn && expiresOn && expiresOn < producedOn) throw new HttpError(400, '保质期不能早于生产日期')
  if (purchasedOn && expiresOn && expiresOn < purchasedOn) throw new HttpError(400, '保质期不能早于采购日期')
  const cost = finite(input.cost, '采购金额', { max: 1000000, optional: true })
  const storageLocation = text(input.storageLocation || '冰箱', '储存位置', 20)
  const minimumQuantity = finite(input.minimumQuantity ?? 0, '库存预警线', { max: 100000 })
  const timestamp = now()
  const id = Number(db.prepare(`INSERT INTO pantry_items(household_id,name,category,quantity,unit,produced_on,purchased_on,expires_on,cost,storage_location,minimum_quantity,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(household.id, name, category, quantity, unit, producedOn, purchasedOn, expiresOn, cost, storageLocation, minimumQuantity, userId, timestamp, timestamp).lastInsertRowid)
  db.prepare("INSERT INTO pantry_events(household_id,pantry_item_id,user_id,event_type,quantity,created_at) VALUES(?,?,?,'added',?,?)").run(household.id, id, userId, quantity, timestamp)
  return { item: effectivePantry(db.prepare('SELECT * FROM pantry_items WHERE id=?').get(id)) }
}

export function updatePantryItem(db, userId, itemId, input) {
  const household = householdForUser(db, userId); object(input)
  const item = db.prepare('SELECT * FROM pantry_items WHERE id=? AND household_id=?').get(itemId, household.id)
  if (!item) throw new HttpError(404, '食材库存不存在')
  if (item.status !== 'active') throw new HttpError(409, '已完成出库的批次不能再盘点')
  const name = input.name === undefined ? item.name : text(input.name, '食材名称', 40)
  const category = input.category === undefined ? item.category : text(input.category, '食材分类', 20)
  const quantity = input.quantity === undefined ? item.quantity : finite(input.quantity, '盘点数量', { max: 100000 })
  const unit = input.unit === undefined ? item.unit : text(input.unit, '单位', 12)
  const producedOn = input.producedOn === undefined ? item.produced_on : date(input.producedOn, '生产日期', true)
  const purchasedOn = input.purchasedOn === undefined ? item.purchased_on : date(input.purchasedOn, '采购日期', true)
  const expiresOn = input.expiresOn === undefined ? item.expires_on : date(input.expiresOn, '保质期', true)
  const cost = input.cost === undefined ? item.cost : finite(input.cost, '采购金额', { max: 1000000, optional: true })
  const storageLocation = input.storageLocation === undefined ? item.storage_location : text(input.storageLocation, '储存位置', 20)
  const minimumQuantity = input.minimumQuantity === undefined ? item.minimum_quantity : finite(input.minimumQuantity, '库存预警线', { max: 100000 })
  if (producedOn && purchasedOn && producedOn > purchasedOn) throw new HttpError(400, '生产日期不能晚于采购日期')
  if (producedOn && expiresOn && expiresOn < producedOn) throw new HttpError(400, '保质期不能早于生产日期')
  if (purchasedOn && expiresOn && expiresOn < purchasedOn) throw new HttpError(400, '保质期不能早于采购日期')
  const timestamp = now()
  return atomic(db, () => {
    db.prepare(`UPDATE pantry_items SET name=?,category=?,quantity=?,unit=?,produced_on=?,purchased_on=?,expires_on=?,cost=?,storage_location=?,minimum_quantity=?,status=?,updated_at=? WHERE id=? AND household_id=?`)
      .run(name, category, quantity, unit, producedOn, purchasedOn, expiresOn, cost, storageLocation, minimumQuantity, quantity === 0 ? 'consumed' : 'active', timestamp, itemId, household.id)
    const difference = round(quantity - item.quantity)
    if (difference !== 0) db.prepare("INSERT INTO pantry_events(household_id,pantry_item_id,user_id,event_type,quantity,note,created_at) VALUES(?,?,?,'adjusted',?,'库存盘点',?)")
      .run(household.id, itemId, userId, difference, timestamp)
    return { item: effectivePantry(db.prepare('SELECT * FROM pantry_items WHERE id=?').get(itemId)) }
  })
}

export function usePantryItem(db, userId, itemId, input) {
  const household = householdForUser(db, userId); object(input)
  const item = db.prepare('SELECT * FROM pantry_items WHERE id=? AND household_id=?').get(itemId, household.id)
  if (!item) throw new HttpError(404, '食材库存不存在')
  if (item.status !== 'active') throw new HttpError(409, '该食材已经完成出库')
  const eventType = text(input.eventType || 'consumed', '出库类型', 12)
  if (!pantryStatuses.includes(eventType)) throw new HttpError(400, '出库类型不正确')
  if (eventType === 'consumed' && item.expires_on && item.expires_on < chinaDate()) throw new HttpError(409, '已过期食材只能登记废弃，不能登记食用')
  const quantity = finite(input.quantity, '出库数量', { min: 0.01, max: item.quantity })
  const remaining = Math.round((item.quantity - quantity) * 100) / 100
  const timestamp = now()
  db.prepare('UPDATE pantry_items SET quantity=?,status=?,updated_at=? WHERE id=?').run(remaining, remaining === 0 ? eventType : 'active', timestamp, itemId)
  db.prepare('INSERT INTO pantry_events(household_id,pantry_item_id,user_id,event_type,quantity,created_at) VALUES(?,?,?,?,?,?)').run(household.id, itemId, userId, eventType, quantity, timestamp)
  return { item: effectivePantry(db.prepare('SELECT * FROM pantry_items WHERE id=?').get(itemId)) }
}

export function addMealPlan(db, userId, input) {
  const household = householdForUser(db, userId); object(input)
  const planDate = date(input.date, '用餐日期')
  const mealType = text(input.mealType, '用餐时段', 10)
  if (!mealTypes.includes(mealType)) throw new HttpError(400, '用餐时段不正确')
  const recipeId = integer(input.recipeId, '菜谱编号', 1, 2147483647)
  const recipe = getRecipe(db, recipeId)
  if (!recipe || !recipe.enabled) throw new HttpError(404, '菜谱不存在或已下架')
  const servings = integer(input.servings, '用餐人数', 1, 30, 1)
  const id = Number(db.prepare('INSERT INTO meal_plans(household_id,plan_date,meal_type,recipe_id,servings,created_by,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(household.id, planDate, mealType, recipeId, servings, userId, now()).lastInsertRowid)
  return { plan: mealPlan(db, db.prepare('SELECT * FROM meal_plans WHERE id=?').get(id)) }
}

export function removeMealPlan(db, userId, planId) {
  const household = householdForUser(db, userId)
  const current = db.prepare('SELECT status FROM meal_plans WHERE id=? AND household_id=?').get(planId, household.id)
  if (!current) throw new HttpError(404, '菜单计划不存在')
  if ((current.status || 'planned') !== 'planned') throw new HttpError(409, '已执行的菜单计划不能删除')
  db.prepare('DELETE FROM meal_plans WHERE id=? AND household_id=?').run(planId, household.id)
  return { ok: true }
}

function ingredientLabel(value) {
  return String(value || '')
    .replace(/[（(].*?[）)]/g, ' ')
    .replace(/\d+(?:\.\d+)?\s*(?:kg|g|ml|克|千克|公斤|斤|两|毫升|升|个|只|颗|片|勺|杯|把|根|块|瓣|适量|少许)?/gi, ' ')
    .split(/[，,、:：]/)[0].replace(/\s+/g, ' ').trim().slice(0, 40)
}

const quantityUnits = Object.freeze({
  g: { kind: 'mass', factor: 1 }, 克: { kind: 'mass', factor: 1 }, kg: { kind: 'mass', factor: 1000 }, 千克: { kind: 'mass', factor: 1000 }, 公斤: { kind: 'mass', factor: 1000 },
  ml: { kind: 'volume', factor: 1 }, 毫升: { kind: 'volume', factor: 1 }, l: { kind: 'volume', factor: 1000 }, L: { kind: 'volume', factor: 1000 }, 升: { kind: 'volume', factor: 1000 },
  个: { kind: 'count', factor: 1 }, 只: { kind: 'count', factor: 1 }, 颗: { kind: 'count', factor: 1 }, 枚: { kind: 'count', factor: 1 },
  片: { kind: 'slice', factor: 1 }, 块: { kind: 'piece', factor: 1 }, 根: { kind: 'stem', factor: 1 }, 把: { kind: 'bunch', factor: 1 },
  盒: { kind: 'box', factor: 1 }, 袋: { kind: 'bag', factor: 1 }, 份: { kind: 'serving', factor: 1 }
})

function normalizedUnit(value) {
  const raw = String(value || '').trim()
  const key = /^(?:kg|g|ml|l)$/i.test(raw) ? raw.toLowerCase() : raw
  return quantityUnits[key] || null
}

function parsedIngredient(value, scale = 1) {
  const source = String(value || '')
  const amount = source.match(/(\d+(?:\.\d+)?)\s*(千克|公斤|kg|克|g|毫升|ml|升|l|个|只|颗|枚|片|块|根|把|盒|袋|份)/iu)
  const name = ingredientLabel(source)
  if (!amount || !name) return { name, parsed: false }
  const unit = normalizedUnit(amount[2])
  if (!unit) return { name, parsed: false }
  return { name, parsed: true, kind: unit.kind, baseQuantity: round(Number(amount[1]) * unit.factor * scale), original: source.slice(0, 100) }
}

function ingredientMatchesPantry(ingredient, pantryName) {
  return ingredientMatches(ingredient, pantryName) || ingredientMatches(pantryName, ingredient)
}

export function previewMealDeductions(db, userId, planId) {
  const household = householdForUser(db, userId)
  const plan = db.prepare('SELECT * FROM meal_plans WHERE id=? AND household_id=?').get(planId, household.id)
  if (!plan) throw new HttpError(404, '菜单计划不存在')
  if ((plan.status || 'planned') !== 'planned') throw new HttpError(409, '菜单计划已经执行')
  const recipe = getRecipe(db, plan.recipe_id)
  if (!recipe || !recipe.enabled) throw new HttpError(409, '菜谱已下架，不能自动扣减库存')
  const pantry = db.prepare("SELECT * FROM pantry_items WHERE household_id=? AND status='active' AND quantity>0 AND (expires_on IS NULL OR expires_on>=?) ORDER BY expires_on IS NULL,expires_on,id").all(household.id, chinaDate())
  const available = new Map(pantry.map(item => {
    const unit = normalizedUnit(item.unit)
    return [item.id, unit ? item.quantity * unit.factor : 0]
  }))
  const deductions = new Map()
  const unmatched = []
  const scale = plan.servings / (Number.isFinite(recipe.servings) && recipe.servings > 0 ? recipe.servings : plan.servings)
  for (const raw of recipe.ingredients || []) {
    const parsed = parsedIngredient(raw, scale)
    if (!parsed.parsed) { if (parsed.name) unmatched.push({ name: parsed.name, reason: '配方用量或单位不明确' }); continue }
    let remaining = parsed.baseQuantity
    const matches = pantry.filter(item => {
      const unit = normalizedUnit(item.unit)
      return unit && unit.kind === parsed.kind && ingredientMatchesPantry(parsed.name, item.name) && (available.get(item.id) || 0) > 0
    })
    for (const item of matches) {
      if (remaining <= 0) break
      const unit = normalizedUnit(item.unit)
      const takeBase = Math.min(remaining, available.get(item.id))
      const take = round(takeBase / unit.factor)
      if (take <= 0) continue
      const previous = deductions.get(item.id)
      deductions.set(item.id, { itemId: item.id, name: item.name, quantity: round((previous?.quantity || 0) + take), unit: item.unit })
      available.set(item.id, round(available.get(item.id) - takeBase))
      remaining = round(remaining - takeBase)
    }
    if (remaining > 0) unmatched.push({ name: parsed.name, reason: matches.length ? '同单位库存不足' : '没有同单位库存批次' })
  }
  return {
    planId: plan.id, recipe: { id: recipe.id, name: recipe.name }, servings: plan.servings,
    deductions: [...deductions.values()], unmatched: unmatched.slice(0, 100),
    message: deductions.size ? '仅自动扣减名称和单位均能可靠匹配的库存；其余食材请按实际用量手工登记。' : '没有可可靠自动匹配的库存，完成后请按实际用量手工登记。'
  }
}

export function completeMealPlan(db, userId, planId, input) {
  const household = householdForUser(db, userId); object(input)
  const plan = db.prepare('SELECT * FROM meal_plans WHERE id=? AND household_id=?').get(planId, household.id)
  if (!plan) throw new HttpError(404, '菜单计划不存在')
  if ((plan.status || 'planned') !== 'planned') throw new HttpError(409, '菜单计划已经执行')
  const actualServings = integer(input.actualServings, '实际用餐人数', 1, 30, plan.servings)
  const source = input.deductions ?? []
  if (!Array.isArray(source) || source.length > 100) throw new HttpError(400, '库存扣减最多100项')
  const deductions = source.map(value => {
    object(value)
    return { itemId: integer(value.itemId, '库存编号', 1, 2147483647), quantity: finite(value.quantity, '扣减数量', { min: 0.01, max: 100000 }) }
  })
  if (new Set(deductions.map(item => item.itemId)).size !== deductions.length) throw new HttpError(400, '库存扣减项不能重复')
  const recipe = getRecipe(db, plan.recipe_id, { includeDeleted: true })
  if (!recipe || !recipe.enabled || recipe.deletedAt) throw new HttpError(409, '菜单对应菜谱已下架，请重新安排')
  const perServing = getPerServingNutrition(recipe)
  const nutritionSnapshot = perServing ? {
    perServing: Object.fromEntries(nutrientFields.map(key => [key, round(perServing[key])])),
    totals: Object.fromEntries(nutrientFields.map(key => [key, round(perServing[key] * actualServings)])),
    servings: actualServings, estimated: Boolean(perServing.estimated), source: perServing.source || ''
  } : null
  const timestamp = now()
  return atomic(db, () => {
    for (const deduction of deductions) {
      const item = db.prepare('SELECT * FROM pantry_items WHERE id=? AND household_id=?').get(deduction.itemId, household.id)
      if (!item) throw new HttpError(404, '部分库存批次不存在，请重新预览')
      if (item.status !== 'active' || item.quantity < deduction.quantity) throw new HttpError(409, `${item.name}库存已变化，请重新预览`)
      const remaining = round(item.quantity - deduction.quantity)
      db.prepare('UPDATE pantry_items SET quantity=?,status=?,updated_at=? WHERE id=?').run(remaining, remaining === 0 ? 'consumed' : 'active', timestamp, item.id)
      db.prepare("INSERT INTO pantry_events(household_id,pantry_item_id,user_id,event_type,quantity,meal_plan_id,note,created_at) VALUES(?,?,?,'consumed',?,?,?,?)")
        .run(household.id, item.id, userId, deduction.quantity, plan.id, `菜单完成：${recipe.name}`, timestamp)
    }
    const changed = db.prepare("UPDATE meal_plans SET status='completed',actual_servings=?,completed_at=?,nutrition_snapshot=? WHERE id=? AND household_id=? AND status='planned'")
      .run(actualServings, timestamp, nutritionSnapshot ? JSON.stringify(nutritionSnapshot) : null, plan.id, household.id)
    if (!changed.changes) throw new HttpError(409, '菜单计划已被其他家庭成员处理')
    db.prepare("INSERT INTO interactions(user_id,recipe_id,type,value,event_id,created_at) VALUES(?,?,'cook',1,?,?)")
      .run(userId, plan.recipe_id, `family-plan-${household.id}-${plan.id}`, timestamp)
    return { plan: mealPlan(db, db.prepare('SELECT * FROM meal_plans WHERE id=?').get(plan.id)), deducted: deductions.length }
  })
}

export function familyRecommendations(db, userId) {
  const household = householdForUser(db, userId)
  const members = db.prepare('SELECT health_tags,allergies FROM family_members WHERE household_id=?').all(household.id)
  const healthTags = [...new Set(members.flatMap(row => parseArray(row.health_tags)))]
  const allergies = [...new Set(members.flatMap(row => parseArray(row.allergies)))]
  const pantry = db.prepare("SELECT * FROM pantry_items WHERE household_id=? AND status='active' AND quantity>0").all(household.id).map(row => effectivePantry(row)).filter(item => item.status === 'active')
  const preference = { maxSpicy: 3, dietType: '不限', allergies }
  const saltSensitive = healthTags.some(value => /控盐|低钠|高血压/.test(value))
  const energySensitive = healthTags.some(value => /减脂|控重|控制体重|低脂/.test(value))
  const sugarSensitive = healthTags.some(value => /控糖|糖尿病/.test(value))
  const proteinTarget = healthTags.some(value => /高蛋白|增肌/.test(value))
  const items = allRecipes(db).filter(recipe => accountAllowsRecipe(recipe, preference) && !['饮品','甜品','辅助配方'].includes(recipe.mealRole)).map(recipe => {
    const names = ingredientNames(recipe)
    const matched = pantry.filter(item => names.some(name => ingredientMatchesPantry(name, item.name)))
    const expiring = matched.filter(item => item.status === 'active' && item.expiryDays !== null && item.expiryDays <= 7)
    const nutrition = getPerServingNutrition(recipe)
    let score = Math.min(30, matched.length * 7) + Math.min(35, expiring.length * 15)
    const reasons = []
    if (expiring.length) reasons.push(`优先使用临期${expiring.map(item => item.name).slice(0, 3).join('、')}`)
    else if (matched.length) reasons.push(`可使用库存${matched.map(item => item.name).slice(0, 3).join('、')}`)
    if (saltSensitive) { score += nutrition ? Math.max(0, 20 * (1 - nutrition.sodiumMg / 1200)) : -5; if (nutrition?.sodiumMg <= 600) reasons.push('每人份钠含量较低') }
    if (energySensitive) { score += nutrition ? Math.max(0, 18 * (1 - nutrition.energyKcal / 900)) : -5; if (nutrition?.energyKcal <= 500) reasons.push('每人份能量较适中') }
    if (sugarSensitive) { score += nutrition ? Math.max(0, 15 * (1 - nutrition.carbsG / 100)) : -5; if (nutrition?.carbsG <= 50) reasons.push('每人份碳水较低') }
    if (proteinTarget && nutrition) { score += Math.min(15, nutrition.proteinG / 2); if (nutrition.proteinG >= 20) reasons.push('每人份蛋白质较高') }
    if (!reasons.length) reasons.push('符合家庭过敏原硬约束')
    return {
      id: recipe.id, name: recipe.name, emoji: recipe.emoji || '🍲', mealRole: recipe.mealRole || '菜肴',
      score: round(score), reasons, matchedPantry: matched.map(item => item.name).slice(0, 5),
      perServingNutrition: nutrition ? Object.fromEntries(nutrientFields.map(key => [key, round(nutrition[key])])) : null
    }
  }).sort((a, b) => b.score - a.score || a.id - b.id).slice(0, 6)
  return {
    items, constraints: { allergies, healthTags },
    notice: '过敏原作为硬约束；健康标签仅用于已知营养数据的排序提示，不能替代医生或营养师建议。'
  }
}

const weeklyMealSlots = ['早餐', '午餐', '晚餐']
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function addDaysText(dateText, amount) {
  const date = new Date(`${dateText}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + amount)
  return date.toISOString().slice(0, 10)
}

function weeklyJitter(seed, dateText, mealType, recipeId) {
  const source = `${dateText}|${mealType}|${recipeId}`
  let hash = (seed >>> 0) ^ 0x811c9dc5
  for (let index = 0; index < source.length; index++) hash = Math.imul(hash ^ source.charCodeAt(index), 16777619)
  return (hash >>> 0) % 20
}

function weeklySlotCandidates(recipes, mealType) {
  const dessertName = /蛋糕|冰淇淋|布丁|奶茶|奶昔|果冻|双皮奶|糖水|甜汤|冰粉|曲奇|饼干|蛋挞|泡芙|马卡龙|慕斯|提拉米苏|甜甜圈|雪媚娘|铜锣烧|舒芙蕾|华夫饼|松饼|司康|可丽饼|雪糕|奶冻/
  const usable = recipes.filter(recipe => !['甜品', '饮品', '辅助配方'].includes(recipe.mealRole) && !dessertName.test(recipe.name))
  if (!usable.length) return []
  if (mealType === '早餐') {
    const preferred = usable.filter(recipe => ['主食', '汤品'].includes(recipe.mealRole) || (!recipe.mealRole && recipe.cookingTime <= 20) || (recipe.tags || []).includes('早餐'))
    return preferred.length >= 3 ? preferred : usable
  }
  const preferred = usable.filter(recipe => ['菜肴', '主食', '汤品'].includes(recipe.mealRole))
  return preferred.length >= 3 ? preferred : usable
}

const weeklySeasonings = new Set(['水', '盐', '糖', '油', '食用油', '生抽', '老抽', '酱油', '醋', '料酒', '蚝油', '淀粉', '面粉', '蒜', '姜', '葱', '香葱', '香菜', '辣椒', '花椒', '八角', '桂皮', '香油', '麻油', '味精', '鸡精', '白胡椒粉', '黑胡椒粉', '豆瓣酱', '黄豆酱'])

function mainIngredients(recipe) {
  return ingredientNames(recipe)
    .map(name => String(name || '').replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').trim())
    .filter(name => name && !weeklySeasonings.has(name)).slice(0, 3)
}

function sameWeeklyIngredient(left, right) {
  return ingredientMatchesPantry(left, right)
}

function weeklyRecipeView(recipe, pantry, context) {
  const names = ingredientNames(recipe)
  const matched = pantry.filter(item => names.some(name => ingredientMatchesPantry(name, item.name)))
  const expiring = matched.filter(item => item.status === 'active' && item.expiryDays !== null && item.expiryDays <= 7)
  let score = Math.min(12, matched.length * 4)
  const reasons = []
  if (expiring.length) {
    score += Math.min(12, expiring.length * 6)
    reasons.push(`优先使用临期${expiring.map(item => item.name).slice(0, 3).join('、')}`)
  } else if (matched.length) reasons.push(`可使用库存${matched.map(item => item.name).slice(0, 3).join('、')}`)
  for (const name of mainIngredients(recipe)) {
    let usedCount = 0
    for (const [key, count] of context.ingredientHistory) if (sameWeeklyIngredient(name, key)) usedCount += count
    if (usedCount) score -= Math.min(36, usedCount * 12)
    for (const dayName of context.dayIngredients) {
      if (sameWeeklyIngredient(name, dayName)) { score -= 18; break }
    }
  }
  if (context.dayRoles.has(recipe.mealRole || '菜肴')) score -= 6
  if (context.mealType === '早餐') {
    if (['主食', '汤品'].includes(recipe.mealRole)) score += 8
    if ((recipe.tags || []).includes('早餐')) score += 6
    if (recipe.cookingTime <= 20) { score += 6; reasons.push(`${recipe.cookingTime}分钟可完成`) }
    if (recipe.spicyLevel > 1) score -= 12
  } else {
    if (recipe.mealRole === '菜肴') score += 8
    if (recipe.mealRole === '主食') score -= 8
    if (recipe.mealRole === '汤品' && context.mealType === '晚餐') score += 4
    if (recipe.cookingTime <= 30) score += 4
    if (context.dayMeat > 0 && recipe.dietType !== '荤食') { score += 10; reasons.push('搭配素菜，平衡当天荤食') }
    if (context.dayMeat === 0 && recipe.dietType === '荤食') score += 6
  }
  if (context.recentCuisines.has(recipe.cuisine) && recipe.cuisine !== '待确认') score -= 12
  score += weeklyJitter(context.seed, context.date, context.mealType, recipe.id)
  return { recipe, score, reasons, matched, expiring }
}

function weeklyMealEntry(view, dateText, mealType, servings) {
  const { recipe, score, reasons, matched, expiring } = view
  return {
    date: dateText, mealType, servings, score: round(score),
    recipe: {
      id: recipe.id, name: recipe.name, emoji: recipe.emoji || '🍲', mealRole: recipe.mealRole || '菜肴',
      cuisine: recipe.cuisine || '待确认', dietType: recipe.dietType || '荤食', cookingTime: recipe.cookingTime
    },
    reasons: (reasons.length ? reasons : ['符合家庭忌口，周内尽量不重复']).slice(0, 3),
    matchedPantry: matched.map(item => item.name).slice(0, 5),
    expiringPantry: expiring.map(item => item.name).slice(0, 5)
  }
}

function familyHealthContext(db, householdId) {
  const members = db.prepare('SELECT health_tags,allergies FROM family_members WHERE household_id=?').all(householdId)
  return {
    healthTags: [...new Set(members.flatMap(row => parseArray(row.health_tags)))],
    allergies: [...new Set(members.flatMap(row => parseArray(row.allergies)))]
  }
}

export function previewFamilyWeekPlan(db, userId, input = {}) {
  const household = householdForUser(db, userId)
  object(input)
  const from = date(input.from || chinaDate(), '开始日期')
  const dayCount = integer(input.days, '计划天数', 1, 7, 7)
  const servings = integer(input.servings, '用餐人数', 1, 30, 2)
  const seed = integer(input.seed, '预览种子', 0, 2147483647, Math.floor(Math.random() * 1000000))
  const { healthTags, allergies } = familyHealthContext(db, household.id)
  const pantry = db.prepare("SELECT * FROM pantry_items WHERE household_id=? AND status='active' AND quantity>0").all(household.id).map(row => effectivePantry(row)).filter(item => item.status === 'active')
  const recipes = allRecipes(db).filter(recipe => accountAllowsRecipe(recipe, { maxSpicy: 3, dietType: '不限', allergies }))
  const used = new Set()
  const ingredientHistory = new Map()
  const cuisineHistory = []
  const days = []
  for (let offset = 0; offset < dayCount; offset++) {
    const currentDate = addDaysText(from, offset)
    const todayCuisines = new Set()
    const dayIngredients = new Set()
    const dayRoles = new Set()
    const recentCuisines = new Set(cuisineHistory.slice(-2).flatMap(item => [...item]))
    let dayMeat = 0
    const meals = []
    for (const mealType of weeklyMealSlots) {
      const candidates = weeklySlotCandidates(recipes, mealType)
      if (!candidates.length) throw new HttpError(409, '当前菜谱库没有足够的餐品可生成菜单')
      const pool = candidates.filter(recipe => !used.has(recipe.id))
      const available = pool.length ? pool : candidates
      const views = available.map(recipe => weeklyRecipeView(recipe, pantry, { seed, date: currentDate, mealType, dayMeat, dayIngredients, dayRoles, ingredientHistory, recentCuisines: new Set([...recentCuisines, ...todayCuisines]) }))
      views.sort((a, b) => b.score - a.score || a.recipe.id - b.recipe.id)
      const chosen = views[0]
      used.add(chosen.recipe.id)
      todayCuisines.add(chosen.recipe.cuisine)
      dayRoles.add(chosen.recipe.mealRole || '菜肴')
      for (const name of mainIngredients(chosen.recipe)) {
        dayIngredients.add(name)
        ingredientHistory.set(name, (ingredientHistory.get(name) || 0) + 1)
      }
      if (chosen.recipe.dietType === '荤食') dayMeat++
      meals.push(weeklyMealEntry(chosen, currentDate, mealType, servings))
    }
    cuisineHistory.push(todayCuisines)
    days.push({ date: currentDate, weekday: weekdays[new Date(`${currentDate}T00:00:00Z`).getUTCDay()], meals })
  }
  const meals = days.flatMap(day => day.meals)
  const recipeById = new Map(recipes.map(recipe => [recipe.id, recipe]))
  const pantryNames = pantry.map(item => item.name)
  const missingIngredients = new Set()
  for (const meal of meals) {
    for (const name of ingredientNames(recipeById.get(meal.recipe.id) || {})) {
      if (!pantryNames.some(pantryName => ingredientMatchesPantry(name, pantryName))) missingIngredients.add(name)
    }
  }
  return {
    from, to: addDaysText(from, dayCount - 1), dayCount, servings, seed,
    days,
    constraints: { allergies, healthTags },
    summary: {
      planCount: meals.length,
      uniqueRecipes: new Set(meals.map(meal => meal.recipe.id)).size,
      pantryMatchedMeals: meals.filter(meal => meal.matchedPantry.length).length,
      expiringMeals: meals.filter(meal => meal.expiringPantry.length).length,
      missingIngredients: missingIngredients.size
    },
    notice: '已按家庭过敏原做硬过滤，优先使用现有及临期食材；营养资料不完整的菜谱不会参与热量排序。'
  }
}

export function applyFamilyWeekPlan(db, userId, input = {}) {
  const household = householdForUser(db, userId)
  object(input)
  const from = date(input.from || chinaDate(), '开始日期')
  const dayCount = integer(input.days, '计划天数', 1, 7, 7)
  const defaultServings = integer(input.servings, '用餐人数', 1, 30, 2)
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > dayCount * weeklyMealSlots.length) throw new HttpError(400, '一周菜单内容不正确')
  const to = addDaysText(from, dayCount - 1)
  const { allergies } = familyHealthContext(db, household.id)
  const seen = new Set()
  return atomic(db, () => {
    let created = 0
    let skipped = 0
    for (const raw of input.items) {
      object(raw)
      const planDate = date(raw.date, '用餐日期')
      if (planDate < from || planDate > to) throw new HttpError(400, '菜单日期超出本周范围')
      const mealType = text(raw.mealType, '用餐时段', 10)
      if (!weeklyMealSlots.includes(mealType)) throw new HttpError(400, '一周菜单仅支持早餐、午餐和晚餐')
      const recipeId = integer(raw.recipeId, '菜谱编号', 1, 2147483647)
      const key = `${planDate}|${mealType}|${recipeId}`
      if (seen.has(key)) { skipped++; continue }
      seen.add(key)
      const recipe = getRecipe(db, recipeId)
      if (!recipe || !recipe.enabled) throw new HttpError(400, `菜谱已下架或不存在：${recipeId}`)
      if (!accountAllowsRecipe(recipe, { maxSpicy: 3, dietType: '不限', allergies })) throw new HttpError(400, `菜谱不符合家庭忌口：${recipe.name}`)
      const servings = integer(raw.servings, '用餐人数', 1, 30, defaultServings)
      const existing = db.prepare('SELECT id FROM meal_plans WHERE household_id=? AND plan_date=? AND meal_type=? LIMIT 1').get(household.id, planDate, mealType)
      if (existing) { skipped++; continue }
      db.prepare('INSERT INTO meal_plans(household_id,plan_date,meal_type,recipe_id,servings,created_by,created_at) VALUES(?,?,?,?,?,?,?)')
        .run(household.id, planDate, mealType, recipeId, servings, userId, now())
      created++
    }
    return { created, skipped, from, to }
  })
}

export function generateShoppingList(db, userId, input = {}) {
  const household = householdForUser(db, userId); object(input)
  const from = date(input.from || chinaDate(), '开始日期')
  const endDate = new Date(`${from}T00:00:00Z`); endDate.setUTCDate(endDate.getUTCDate() + 6)
  const to = date(input.to || endDate.toISOString().slice(0, 10), '结束日期')
  if (to < from) throw new HttpError(400, '结束日期不能早于开始日期')
  const pantryNames = db.prepare("SELECT name FROM pantry_items WHERE household_id=? AND status='active' AND quantity>0 AND (expires_on IS NULL OR expires_on>=?)").all(household.id, chinaDate()).map(row => row.name.toLowerCase())
  const existing = new Set(db.prepare("SELECT name FROM shopping_items WHERE household_id=? AND purchased=0").all(household.id).map(row => row.name.toLowerCase()))
  const plans = db.prepare('SELECT * FROM meal_plans WHERE household_id=? AND plan_date BETWEEN ? AND ? ORDER BY plan_date,id').all(household.id, from, to)
  const added = []
  for (const plan of plans) {
    const recipe = getRecipe(db, plan.recipe_id)
    if (!recipe) continue
    for (const raw of recipe.ingredients || []) {
      const name = ingredientLabel(raw)
      const key = name.toLowerCase()
      if (!name || existing.has(key) || pantryNames.some(value => value.includes(key) || key.includes(value))) continue
      const timestamp = now()
      const id = Number(db.prepare(`INSERT INTO shopping_items(household_id,name,quantity_text,category,source,created_by,created_at,updated_at)
        VALUES(?,?,?,'菜单食材','meal-plan',?,?,?)`).run(household.id, name, String(raw).slice(0, 80), userId, timestamp, timestamp).lastInsertRowid)
      existing.add(key); added.push(id)
    }
  }
  return { added: added.length, planCount: plans.length, from, to }
}

export function addShoppingItem(db, userId, input) {
  const household = householdForUser(db, userId); object(input)
  const name = text(input.name, '采购项名称', 40)
  const quantityText = input.quantityText ? text(input.quantityText, '采购数量', 80) : ''
  const category = text(input.category || '其他', '采购分类', 20)
  const estimatedCost = finite(input.estimatedCost, '预计金额', { optional: true })
  const timestamp = now()
  const id = Number(db.prepare(`INSERT INTO shopping_items(household_id,name,quantity_text,category,estimated_cost,source,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,'manual',?,?,?)`).run(household.id, name, quantityText, category, estimatedCost, userId, timestamp, timestamp).lastInsertRowid)
  return { item: shoppingItem(db.prepare('SELECT * FROM shopping_items WHERE id=?').get(id)) }
}

export function updateShoppingItem(db, userId, itemId, input) {
  const household = householdForUser(db, userId); object(input)
  const row = db.prepare('SELECT * FROM shopping_items WHERE id=? AND household_id=?').get(itemId, household.id)
  if (!row) throw new HttpError(404, '采购项不存在')
  const purchased = input.purchased === undefined ? Boolean(row.purchased) : input.purchased
  if (typeof purchased !== 'boolean') throw new HttpError(400, '采购状态格式不正确')
  if (row.pantry_item_id && !purchased) throw new HttpError(409, '已入库的采购项不能改回未采购')
  const estimatedCost = input.estimatedCost === undefined ? row.estimated_cost : finite(input.estimatedCost, '实际或预计金额', { optional: true })
  db.prepare('UPDATE shopping_items SET purchased=?,estimated_cost=?,updated_at=? WHERE id=?').run(Number(purchased), estimatedCost, now(), itemId)
  return { item: shoppingItem(db.prepare('SELECT * FROM shopping_items WHERE id=?').get(itemId)) }
}

export function purchaseShoppingItem(db, userId, itemId, input) {
  const household = householdForUser(db, userId); object(input)
  const row = db.prepare('SELECT * FROM shopping_items WHERE id=? AND household_id=?').get(itemId, household.id)
  if (!row) throw new HttpError(404, '采购项不存在')
  if (row.pantry_item_id) throw new HttpError(409, '该采购项已经转入库存')
  const quantity = finite(input.quantity, '入库数量', { min: 0.01, max: 100000 })
  const unit = text(input.unit || '份', '单位', 12)
  const producedOn = date(input.producedOn, '生产日期', true)
  const purchasedOn = date(input.purchasedOn || chinaDate(), '采购日期')
  const expiresOn = date(input.expiresOn, '保质期', true)
  if (producedOn && producedOn > purchasedOn) throw new HttpError(400, '生产日期不能晚于采购日期')
  if (producedOn && expiresOn && expiresOn < producedOn) throw new HttpError(400, '保质期不能早于生产日期')
  if (expiresOn && expiresOn < purchasedOn) throw new HttpError(400, '保质期不能早于采购日期')
  const cost = input.cost === undefined ? row.estimated_cost : finite(input.cost, '采购金额', { optional: true })
  const storageLocation = text(input.storageLocation || '冰箱', '储存位置', 20)
  const minimumQuantity = finite(input.minimumQuantity ?? 0, '库存预警线', { max: 100000 })
  const timestamp = now()
  return atomic(db, () => {
    const id = Number(db.prepare(`INSERT INTO pantry_items(household_id,name,category,quantity,unit,produced_on,purchased_on,expires_on,cost,storage_location,minimum_quantity,source_shopping_item_id,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(household.id, row.name, row.category, quantity, unit, producedOn, purchasedOn, expiresOn, cost, storageLocation, minimumQuantity, row.id, userId, timestamp, timestamp).lastInsertRowid)
    db.prepare("INSERT INTO pantry_events(household_id,pantry_item_id,user_id,event_type,quantity,note,created_at) VALUES(?,?,?,'added',?,'采购清单转入库',?)")
      .run(household.id, id, userId, quantity, timestamp)
    const changed = db.prepare('UPDATE shopping_items SET purchased=1,pantry_item_id=?,estimated_cost=?,updated_at=? WHERE id=? AND household_id=? AND pantry_item_id IS NULL')
      .run(id, cost, timestamp, row.id, household.id)
    if (!changed.changes) throw new HttpError(409, '该采购项已经被其他家庭成员入库')
    return {
      item: effectivePantry(db.prepare('SELECT * FROM pantry_items WHERE id=?').get(id)),
      shopping: shoppingItem(db.prepare('SELECT * FROM shopping_items WHERE id=?').get(row.id))
    }
  })
}

export function removeShoppingItem(db, userId, itemId) {
  const household = householdForUser(db, userId)
  const row = db.prepare('SELECT pantry_item_id FROM shopping_items WHERE id=? AND household_id=?').get(itemId, household.id)
  if (row?.pantry_item_id) throw new HttpError(409, '已入库的采购记录不能删除')
  const result = db.prepare('DELETE FROM shopping_items WHERE id=? AND household_id=?').run(itemId, household.id)
  if (!result.changes) throw new HttpError(404, '采购项不存在')
  return { ok: true }
}
