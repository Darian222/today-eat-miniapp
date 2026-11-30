import test from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase, userBehaviorState, userLibrary, behaviorRows } from '../src/database.js'
import { login } from '../src/auth.js'
import { stateFor } from '../src/recommender.js'

test('按用户索引查询保持同时间行为顺序、取消状态、历史上限和账号隔离', () => {
  const db = openDatabase()
  try {
    const a = login(db, 'a'.repeat(64)).user.id, b = login(db, 'b'.repeat(64)).user.id
    const insert = db.prepare('INSERT INTO interactions(user_id,recipe_id,type,value,event_id,created_at) VALUES(?,?,?,?,?,?)')
    let event = 0
    for (const [uid,rid,type,value] of [[a,1,'favorite',1],[a,1,'favorite',0],[a,1,'rate',2],[a,1,'rate',5],[a,2,'dislike',1],[b,1,'favorite',1]]) {
      insert.run(uid,rid,type,value,String(++event),'2026-10-26T00:00:00.000Z')
    }
    for (let i=0;i<105;i++) insert.run(a,1,'cook',1,String(++event),'2026-10-26T00:00:00.000Z')
    for (const uid of [a,b]) for (const rid of [1,2,3]) assert.deepEqual(userBehaviorState(db,uid,rid), stateFor(behaviorRows(db,true),uid,rid))
    const library = userLibrary(db,a)
    assert.equal(library.favorites.length,0)
    assert.equal(library.dislikes[0].id,2)
    assert.equal(library.history.length,100)
    assert.ok(library.history[0].id > library.history[99].id)
    assert.equal(library.behaviorCount,110)
    assert.equal(userLibrary(db,b).favorites[0].id,1)
    const plan = db.prepare("EXPLAIN QUERY PLAN SELECT value FROM interactions WHERE user_id=? AND recipe_id=? AND type=? ORDER BY created_at DESC,id DESC LIMIT 1").all(a,1,'favorite')
    assert.ok(plan.some(row => row.detail.includes('idx_interaction_state')))
  } finally { db.close() }
})
