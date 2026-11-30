import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { defaultPreference, now, transaction } from './database.js'
import { HttpError } from './validation.js'

export const hash = value => createHash('sha256').update(value).digest('hex')
export function issueSession(db, user, authMode, revoke = false) {
  const token = randomBytes(32).toString('hex')
  const expiresAt = new Date(Date.now() + 30 * 86400000).toISOString()
  db.prepare('DELETE FROM sessions WHERE expires_at<?').run(now())
  if (revoke) db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id)
  // Keep independent devices signed in, with a bounded number of sessions.
  db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE user_id=? ORDER BY expires_at DESC LIMIT 9)').run(user.id, user.id)
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash(token), user.id, expiresAt)
  db.prepare('UPDATE users SET last_login_at=? WHERE id=?').run(now(), user.id)
  // A mini-program login never grants administrative rights.
  return { user, token, expiresAt, authMode, role: 'user' }
}
export function login(db, credential) {
  if (typeof credential !== 'string' || !/^[a-f0-9]{64}$/.test(credential)) throw new HttpError(400, '设备凭据格式不正确')
  return transaction(db, () => {
    const digest = hash(credential)
    db.prepare('INSERT INTO users(credential_hash,preference,created_at) VALUES(?,?,?) ON CONFLICT(credential_hash) DO NOTHING')
      .run(digest, JSON.stringify(defaultPreference()), now())
    const user = db.prepare('SELECT id,nickname FROM users WHERE credential_hash=?').get(digest)
    return issueSession(db, user, 'guest', true)
  })
}
export function authenticate(db, header = '') {
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (!/^[a-f0-9]{64}$/.test(token)) throw sessionError('SESSION_INVALID', '请重新连接智能服务')
  const session = db.prepare('SELECT user_id,expires_at FROM sessions WHERE token_hash=?').get(hash(token))
  // Missing/revoked sessions must not silently register a replacement account
  // and replay an old write, especially after another device deleted the user.
  if (!session) throw sessionError('SESSION_INVALID', '会话已失效，请主动重新连接')
  if (session.expires_at <= now()) throw sessionError('SESSION_EXPIRED', '会话已过期，请重新连接')
  return session.user_id
}
function sessionError(code, message) {
  const error = new HttpError(401, message)
  error.publicCode = code
  return error
}
export function adminAuth(header, configuredToken) {
  if (!configuredToken || configuredToken.length < 9) throw new HttpError(503, '管理员入口未启用，请配置至少9个字符的 ADMIN_TOKEN')
  const supplied = String(header || '').replace(/^Bearer /, '')
  if (!timingSafeEqual(Buffer.from(hash(supplied)), Buffer.from(hash(configuredToken)))) throw new HttpError(401, '管理员口令不正确')
}
