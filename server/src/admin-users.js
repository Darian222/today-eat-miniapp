import { getPreference } from './database.js'
import { HttpError, integer, text } from './validation.js'

function pagination(params, defaultSize = 20) {
  return {
    page: integer(params.get('page') ?? undefined, '页码', 1, 10000, 1),
    pageSize: integer(params.get('pageSize') ?? undefined, '每页条数', 1, 100, defaultSize)
  }
}

// Explicit allowlist: never return identity secrets, session hashes or credentials.
function userInfo(row) {
  return {
    id: row.id, nickname: row.nickname, createdAt: row.created_at,
    lastLoginAt: row.last_login_at, isDemo: Boolean(row.is_demo),
    loginType: row.is_demo ? 'demo' : row.is_wechat ? 'wechat' : 'guest',
    behaviorCount: row.behavior_count
  }
}

const userColumns = `u.id,u.nickname,u.created_at,u.last_login_at,u.is_demo,
  EXISTS(SELECT 1 FROM wechat_identities w WHERE w.user_id=u.id) AS is_wechat,
  COALESCE(b.behavior_count,0) AS behavior_count`
const userJoin = `FROM users u LEFT JOIN
  (SELECT user_id,COUNT(*) AS behavior_count FROM interactions GROUP BY user_id) b ON b.user_id=u.id`

export function listAdminUsers(db, params) {
  const type = params.get('type') || 'real'
  if (!['real','wechat','guest','demo','all'].includes(type)) throw new HttpError(400, '用户类型不正确')
  const keyword = text(params.get('keyword') ?? '', '搜索关键词', 60, true)
  const { page, pageSize } = pagination(params)
  const filters = [], values = []
  if (type === 'real') filters.push('u.is_demo=0')
  if (type === 'demo') filters.push('u.is_demo=1')
  if (type === 'wechat') filters.push('u.is_demo=0 AND EXISTS(SELECT 1 FROM wechat_identities w WHERE w.user_id=u.id)')
  if (type === 'guest') filters.push('u.is_demo=0 AND NOT EXISTS(SELECT 1 FROM wechat_identities w WHERE w.user_id=u.id)')
  if (keyword) {
    filters.push('(instr(u.nickname,?)>0 OR instr(CAST(u.id AS TEXT),?)>0)')
    values.push(keyword, keyword)
  }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : ''
  const total = db.prepare(`SELECT COUNT(*) n FROM users u ${where}`).get(...values).n
  const items = db.prepare(`SELECT ${userColumns} ${userJoin} ${where} ORDER BY u.id DESC LIMIT ? OFFSET ?`)
    .all(...values, pageSize, (page - 1) * pageSize).map(userInfo)
  return { items, total, page, pageSize }
}

export function adminUserDetail(db, userId, params) {
  const row = db.prepare(`SELECT ${userColumns} ${userJoin} WHERE u.id=?`).get(userId)
  if (!row) throw new HttpError(404, '用户不存在或已删除在线数据')
  const { page, pageSize } = pagination(params, 20)
  const items = db.prepare(`SELECT i.id,i.type,i.value,i.created_at AS createdAt,
    r.id AS recipeId,r.name AS recipeName,r.enabled AS recipeEnabled,
    (r.deleted_at IS NOT NULL) AS recipeDeleted
    FROM interactions i JOIN recipes r ON r.id=i.recipe_id
    WHERE i.user_id=? ORDER BY i.id DESC LIMIT ? OFFSET ?`)
    .all(userId, pageSize, (page - 1) * pageSize).map(item => ({ ...item, recipeEnabled: Boolean(item.recipeEnabled), recipeDeleted: Boolean(item.recipeDeleted) }))
  const recommendations = db.prepare('SELECT COUNT(*) n FROM recommendation_logs WHERE user_id=?').get(userId).n
  return {
    user: userInfo(row), preference: getPreference(db, userId), recommendationCount: recommendations,
    behaviors: { items, total: row.behavior_count, page, pageSize }
  }
}
