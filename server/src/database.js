import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { seedRecipes } from './seed-recipes.js'
import { reconcileAllergenReview } from './allergen-review.js'

export const now = () => new Date().toISOString()
export const defaultPreference = () => ({ cuisines: [], maxSpicy: 3, dietType: '不限', allergies: [], people: 1, avoidDays: 3 })
export function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE')
  try { const result = action(); db.exec('COMMIT'); return result } catch (e) { db.exec('ROLLBACK'); throw e }
}
export function openDatabase(filename = ':memory:', demo = false) {
  if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true })
  const db = new DatabaseSync(filename)
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, credential_hash TEXT UNIQUE NOT NULL,
      nickname TEXT NOT NULL DEFAULT '美食探索者', is_demo INTEGER NOT NULL DEFAULT 0,
      preference TEXT NOT NULL, created_at TEXT NOT NULL, last_login_at TEXT
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS recipes (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
      content TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE TABLE IF NOT EXISTS interactions (
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipe_id INTEGER NOT NULL REFERENCES recipes(id), type TEXT NOT NULL,
      value REAL NOT NULL, event_id TEXT NOT NULL, created_at TEXT NOT NULL,
      UNIQUE(user_id,event_id)
    );
    CREATE INDEX IF NOT EXISTS idx_interaction_user ON interactions(user_id,created_at);
    CREATE INDEX IF NOT EXISTS idx_interaction_state ON interactions(user_id,recipe_id,type,created_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS idx_interaction_recipe ON interactions(recipe_id);
    CREATE TABLE IF NOT EXISTS recommendation_logs (
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipe_id INTEGER NOT NULL REFERENCES recipes(id), algorithm TEXT NOT NULL,
      score REAL NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_messages (
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL, content TEXT NOT NULL, mode TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS wechat_identities (
      app_id TEXT NOT NULL, open_id TEXT NOT NULL,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY(app_id,open_id)
    );
    CREATE TABLE IF NOT EXISTS households (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, invite_code TEXT NOT NULL UNIQUE,
      owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS household_users (
      household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('owner','member')), joined_at TEXT NOT NULL,
      PRIMARY KEY(household_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS family_members (
      id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      name TEXT NOT NULL, relation TEXT NOT NULL, age_group TEXT NOT NULL,
      health_tags TEXT NOT NULL DEFAULT '[]', allergies TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pantry_items (
      id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      name TEXT NOT NULL, category TEXT NOT NULL, quantity REAL NOT NULL,
      unit TEXT NOT NULL, produced_on TEXT, purchased_on TEXT, expires_on TEXT, cost REAL,
      storage_location TEXT NOT NULL DEFAULT '冰箱', minimum_quantity REAL NOT NULL DEFAULT 0,
      source_shopping_item_id INTEGER REFERENCES shopping_items(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','consumed','wasted')),
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pantry_events (
      id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      pantry_item_id INTEGER REFERENCES pantry_items(id) ON DELETE SET NULL,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      event_type TEXT NOT NULL CHECK(event_type IN ('added','consumed','wasted','adjusted')),
      quantity REAL NOT NULL, meal_plan_id INTEGER REFERENCES meal_plans(id) ON DELETE SET NULL,
      note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meal_plans (
      id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      plan_date TEXT NOT NULL, meal_type TEXT NOT NULL,
      recipe_id INTEGER NOT NULL REFERENCES recipes(id), servings INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','completed','skipped')),
      actual_servings INTEGER, completed_at TEXT, nutrition_snapshot TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL,
      UNIQUE(household_id,plan_date,meal_type,recipe_id)
    );
    CREATE TABLE IF NOT EXISTS shopping_items (
      id INTEGER PRIMARY KEY, household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      name TEXT NOT NULL, quantity_text TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '其他',
      estimated_cost REAL, purchased INTEGER NOT NULL DEFAULT 0,
      pantry_item_id INTEGER REFERENCES pantry_items(id) ON DELETE SET NULL,
      source TEXT NOT NULL DEFAULT 'manual', created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );`)
  transaction(db, () => {
    // Upgrade existing databases in place; do not invent login times for old accounts.
    if (!db.prepare('PRAGMA table_info(users)').all().some(column => column.name === 'last_login_at')) {
      db.exec('ALTER TABLE users ADD COLUMN last_login_at TEXT')
    }
    if (!db.prepare('PRAGMA table_info(recipes)').all().some(column => column.name === 'deleted_at')) {
      db.exec('ALTER TABLE recipes ADD COLUMN deleted_at TEXT')
    }
    const addColumn = (table, name, definition) => {
      if (!db.prepare(`PRAGMA table_info(${table})`).all().some(column => column.name === name)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`)
      }
    }
    addColumn('pantry_items', 'produced_on', 'TEXT')
    addColumn('pantry_items', 'storage_location', "TEXT NOT NULL DEFAULT '冰箱'")
    addColumn('pantry_items', 'minimum_quantity', 'REAL NOT NULL DEFAULT 0')
    addColumn('pantry_items', 'source_shopping_item_id', 'INTEGER REFERENCES shopping_items(id) ON DELETE SET NULL')
    addColumn('pantry_events', 'meal_plan_id', 'INTEGER REFERENCES meal_plans(id) ON DELETE SET NULL')
    addColumn('pantry_events', 'note', "TEXT NOT NULL DEFAULT ''")
    addColumn('meal_plans', 'status', "TEXT NOT NULL DEFAULT 'planned'")
    addColumn('meal_plans', 'actual_servings', 'INTEGER')
    addColumn('meal_plans', 'completed_at', 'TEXT')
    addColumn('meal_plans', 'nutrition_snapshot', 'TEXT')
    addColumn('shopping_items', 'pantry_item_id', 'INTEGER REFERENCES pantry_items(id) ON DELETE SET NULL')
    db.exec('CREATE INDEX IF NOT EXISTS idx_recipes_deleted ON recipes(deleted_at)')
    // Authorized dish names remain drafts until an administrator supplies a
    // complete independent recipe. They never enter the recipes table here.
    db.exec(`CREATE TABLE IF NOT EXISTS recipe_name_candidates (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
      source_url TEXT NOT NULL UNIQUE, source_identity TEXT NOT NULL UNIQUE,
      source_name TEXT NOT NULL CHECK(source_name='美食天下'),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','ignored','completed')),
      recipe_id INTEGER REFERENCES recipes(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_recipe_name_status ON recipe_name_candidates(status,id);
    CREATE INDEX IF NOT EXISTS idx_household_user ON household_users(user_id);
    CREATE INDEX IF NOT EXISTS idx_family_member_household ON family_members(household_id,id);
    CREATE INDEX IF NOT EXISTS idx_pantry_household ON pantry_items(household_id,status,expires_on,id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pantry_shopping_source ON pantry_items(source_shopping_item_id) WHERE source_shopping_item_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_pantry_event_household ON pantry_events(household_id,event_type,created_at);
    CREATE INDEX IF NOT EXISTS idx_meal_plan_household ON meal_plans(household_id,plan_date,meal_type);
    CREATE INDEX IF NOT EXISTS idx_shopping_household ON shopping_items(household_id,purchased,id);
    PRAGMA user_version=7;`)
  })
  if (!db.prepare('SELECT COUNT(*) n FROM recipes').get().n) transaction(db, () => {
    for (const r of seedRecipes) saveRecipe(db, r, r.id)
  })
  if (demo) seedDemo(db)
  return db
}
export function saveRecipe(db, recipe, id, reviewInput = {}) {
  const value = { ...recipe, ...(recipe.metadataFlags ? { metadataFlags: { ...recipe.metadataFlags } } : {}) }
  const existing = id ? getRecipe(db, id, { includeDeleted: true }) || {} : {}
  reconcileAllergenReview(existing, reviewInput, value)
  if (id) {
    db.prepare(`INSERT INTO recipes(id,name,content,enabled,updated_at) VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,content=excluded.content,updated_at=excluded.updated_at`)
      .run(id, value.name, JSON.stringify(value), 1, now())
    return Number(id)
  }
  return Number(db.prepare('INSERT INTO recipes(name,content,updated_at) VALUES(?,?,?)').run(value.name, JSON.stringify(value), now()).lastInsertRowid)
}
export function fromRow(row, { includeDeletedAt = false } = {}) {
  if (!row) return null
  const result = { ...JSON.parse(row.content), id: row.id, enabled: Boolean(row.enabled) }
  if (includeDeletedAt && row.deleted_at) result.deletedAt = row.deleted_at
  return result
}
export function allRecipes(db, includeDisabled = false, { onlyDeleted = false } = {}) {
  const where = [onlyDeleted ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL']
  if (!includeDisabled) where.push('enabled=1')
  return db.prepare(`SELECT * FROM recipes WHERE ${where.join(' AND ')} ORDER BY id`).all().map(row => fromRow(row, { includeDeletedAt: onlyDeleted }))
}
export function getRecipe(db, id, { includeDeleted = false } = {}) {
  return fromRow(db.prepare(`SELECT * FROM recipes WHERE id=?${includeDeleted ? '' : ' AND deleted_at IS NULL'}`).get(id), { includeDeletedAt: includeDeleted })
}
export function getPreference(db, userId) {
  const row = db.prepare('SELECT preference FROM users WHERE id=?').get(userId)
  return row ? JSON.parse(row.preference) : defaultPreference()
}
export function behaviorRows(db, includeDemo = false, wechatAppId) {
  if (wechatAppId) return db.prepare(`SELECT i.* FROM interactions i JOIN users u ON u.id=i.user_id
    WHERE (u.is_demo=0 AND EXISTS (SELECT 1 FROM wechat_identities w WHERE w.user_id=u.id AND w.app_id=?))
    OR (?=1 AND u.is_demo=1) ORDER BY i.created_at,i.id`).all(wechatAppId, Number(includeDemo))
  return db.prepare(`SELECT i.* FROM interactions i JOIN users u ON u.id=i.user_id ${includeDemo ? '' : 'WHERE u.is_demo=0'} ORDER BY i.created_at,i.id`).all()
}
export function seedDemo(db) {
  if (db.prepare('SELECT id FROM users WHERE is_demo=1 LIMIT 1').get()) return
  const groups = [[1,2,3,4,5,22,23,24],[9,10,11,12,29,31,32,20],[7,11,15,17,21,27,28,30],[6,8,13,14,18,19,25,26]]
  const activeRecipeIds = new Set(db.prepare('SELECT id FROM recipes WHERE deleted_at IS NULL').all().map(row => row.id))
  transaction(db, () => {
    groups.forEach((ids, g) => {
      for (let n = 0; n < 6; n++) {
        const uid = Number(db.prepare('INSERT INTO users(credential_hash,nickname,is_demo,preference,created_at) VALUES(?,?,1,?,?)')
          .run(`synthetic:${g}:${n}`, `模拟用户${g * 6 + n + 1}`, JSON.stringify(defaultPreference()), now()).lastInsertRowid)
        ids.filter((rid, i) => activeRecipeIds.has(rid) && (i + n) % 5 !== 0).forEach((rid, i) => {
          const date = new Date(Date.now() - (ids.length - i) * 86400000).toISOString()
          db.prepare('INSERT INTO interactions(user_id,recipe_id,type,value,event_id,created_at) VALUES(?,?,?,?,?,?)')
            .run(uid, rid, 'rate', 5, `demo-${rid}`, date)
        })
      }
    })
  })
}

// Read only the latest state events with the same timestamp/id order as stateFor.
export function userBehaviorState(db, uid, rid) {
  const latest = type => db.prepare('SELECT value FROM interactions WHERE user_id=? AND recipe_id=? AND type=? ORDER BY created_at DESC,id DESC LIMIT 1').get(uid, rid, type)?.value
  return { favorite: Boolean(latest('favorite')), dislike: Boolean(latest('dislike')), rating: latest('rate') || 0,
    cooked: Boolean(db.prepare("SELECT 1 FROM interactions WHERE user_id=? AND recipe_id=? AND type='cook' LIMIT 1").get(uid, rid)) }
}
export function userLibrary(db, uid) {
  const ids = db.prepare("SELECT DISTINCT recipe_id FROM interactions WHERE user_id=? AND type IN ('favorite','dislike')").all(uid)
  const favorites = [], dislikes = []
  for (const { recipe_id: rid } of ids) {
    const state = userBehaviorState(db, uid, rid)
    if (!state.favorite && !state.dislike) continue
    const recipe = getRecipe(db, rid)
    if (!recipe) continue
    const item = { ...recipe, state }
    if (state.favorite) favorites.push(item)
    if (state.dislike) dislikes.push(item)
  }
  favorites.sort((a,b) => a.id - b.id); dislikes.sort((a,b) => a.id - b.id)
  const history = db.prepare("SELECT id,recipe_id,created_at FROM interactions WHERE user_id=? AND type='cook' ORDER BY created_at DESC,id DESC LIMIT 100").all(uid)
    .map(row => ({ id: row.id, createdAt: row.created_at, recipe: getRecipe(db, row.recipe_id, { includeDeleted: true }) }))
  return { favorites, dislikes, history, behaviorCount: db.prepare('SELECT COUNT(*) n FROM interactions WHERE user_id=?').get(uid).n }
}
