import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../server/src/database.js'
import { createCatalogSnapshot } from './build-admin-release.mjs'

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'today-eat-release-test-'))
  t.after(() => {
    const resolved = fs.realpathSync(directory)
    assert.equal(path.dirname(resolved).toLowerCase(), fs.realpathSync(os.tmpdir()).toLowerCase())
    assert.ok(path.basename(resolved).startsWith('today-eat-release-test-'))
    fs.rmSync(resolved, { recursive: true })
  })
  return directory
}
const digest = filename => createHash('sha256').update(fs.readFileSync(filename)).digest('hex')

test('release snapshot preserves catalog rows and statuses while never copying personal tables', t => {
  const directory = temporaryDirectory(t)
  const original = path.join(directory, 'source.db')
  const snapshot = path.join(directory, 'destination.db')
  const db = openDatabase(original, false)
  db.prepare("UPDATE recipes SET content=?,enabled=0,deleted_at=? WHERE id=1").run('{"name":"原始资料","portion":null}', '2026-10-20T00:00:00.000Z')
  const now = '2026-10-22T00:00:00.000Z'
  db.prepare("INSERT INTO recipe_name_candidates(id,name,source_url,source_identity,source_name,status,recipe_id,created_at,updated_at) VALUES(9,'目录菜名','https://example.test/recipe','id:9','美食天下','completed',1,?,?)").run(now, now)
  db.prepare("INSERT INTO users(id,credential_hash,nickname,preference,created_at) VALUES(1,'private-credential','private-nickname','{}',?)").run(now)
  db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES('private-session',1,?)").run(now)
  db.prepare("INSERT INTO interactions(user_id,recipe_id,type,value,event_id,created_at) VALUES(1,1,'favorite',1,'private-event',?)").run(now)
  db.prepare("INSERT INTO recommendation_logs(user_id,recipe_id,algorithm,score,reason,created_at) VALUES(1,1,'private-algorithm',1,'private-reason',?)").run(now)
  db.prepare("INSERT INTO ai_messages(user_id,role,content,mode,created_at) VALUES(1,'user','private-body-description','private-mode',?)").run(now)
  db.exec("INSERT INTO wechat_identities(app_id,open_id,user_id) VALUES('private-app','private-openid',1)")
  db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE')
  db.close()
  const originalHash = digest(original)
  const result = createCatalogSnapshot(original, snapshot)
  assert.equal(digest(original), originalHash)
  assert.equal(result.recipeCounts.trashed, 1)
  assert.equal(result.tableCounts.recipe_name_candidates, 1)
  for (const [table, count] of Object.entries(result.tableCounts)) {
    if (!['recipes', 'recipe_name_candidates'].includes(table)) assert.equal(count, 0, `${table} must remain empty`)
  }
  const source = new DatabaseSync(original, { readOnly: true })
  const target = new DatabaseSync(snapshot, { readOnly: true })
  try {
    for (const table of ['recipes', 'recipe_name_candidates']) assert.deepEqual(target.prepare(`SELECT * FROM ${table} ORDER BY id`).all(), source.prepare(`SELECT * FROM ${table} ORDER BY id`).all())
    assert.equal(source.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1)
    assert.equal(target.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  } finally { source.close(); target.close() }
  assert.equal(fs.readFileSync(snapshot).includes(Buffer.from('private-')), false)
})

test('snapshot refuses replacing its source or any existing destination', t => {
  const directory = temporaryDirectory(t)
  const original = path.join(directory, 'source.db')
  openDatabase(original, false).close()
  const hash = digest(original)
  assert.throws(() => createCatalogSnapshot(original, original), /new database/)
  const target = path.join(directory, 'keep.db')
  fs.writeFileSync(target, 'keep this file')
  assert.throws(() => createCatalogSnapshot(original, target), /new database/)
  assert.equal(fs.readFileSync(target, 'utf8'), 'keep this file')
  assert.equal(digest(original), hash)
})
