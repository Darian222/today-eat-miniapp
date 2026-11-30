import { randomBytes } from 'node:crypto'
import { issueSession, hash } from './auth.js'
import { defaultPreference, now, transaction } from './database.js'
import { HttpError } from './validation.js'

export function wechatConfigured(config) {
  return /^wx[0-9a-f]{16}$/i.test(config.wechatAppId || '') && Boolean(config.wechatAppSecret?.trim())
}

export async function wechatLogin(db, config, code, fetcher = fetch) {
  if (!wechatConfigured(config)) throw new HttpError(503, '微信登录未配置，请在服务端设置 AppID 和 AppSecret')
  if (typeof code !== 'string' || !code.trim() || code.length > 256 || /\s/.test(code)) throw new HttpError(400, '微信登录凭证格式不正确')
  const url = new URL('https://api.weixin.qq.com/sns/jscode2session')
  url.search = new URLSearchParams({ appid: config.wechatAppId, secret: config.wechatAppSecret, js_code: code, grant_type: 'authorization_code' }).toString()
  let data
  try {
    const response = await fetcher(url, { signal: AbortSignal.timeout(8000), redirect: 'error' })
    if (!response.ok) throw new Error('upstream')
    data = await response.json()
  } catch {
    // Never expose upstream URLs, secrets, codes or session keys in logs/errors.
    throw new HttpError(502, '微信登录服务暂不可用，请稍后重试')
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(502, '微信登录响应异常')
  if (data.errcode !== undefined) {
    const value = data.errcode
    const errcode = typeof value === 'number' || (typeof value === 'string' && /^-?\d{1,9}$/.test(value)) ? Number(value) : NaN
    if (!Number.isSafeInteger(errcode) || Math.abs(errcode) > 999999999) throw new HttpError(502, '微信登录响应异常')
    // Only expose a bounded numeric code and fixed messages. Upstream errmsg can
    // contain credential URLs, login codes or other secrets and must stay private.
    if (errcode !== 0) {
      const suffix = `（微信错误码：${errcode}）`
      if ([40029, 40163].includes(errcode)) throw new HttpError(401, `微信登录凭证已失效，请重新登录${suffix}`)
      if (errcode === 45011) throw new HttpError(429, `微信登录过于频繁，请稍后重试${suffix}`)
      if (errcode === -1) throw new HttpError(503, `微信登录服务繁忙，请稍后重试${suffix}`)
      const hints = {
        40013: '微信登录的 AppID 无效，请管理员核对小程序配置',
        40125: '微信登录的 AppSecret 校验失败，请管理员核对它与 AppID 是否对应',
        40164: '微信未允许当前服务器 IP 调用，请管理员核对微信 IP 白名单',
        40226: '微信登录被安全策略拦截，请稍后重试或联系管理员'
      }
      throw new HttpError(502, `${hints[errcode] || '微信登录校验失败，请联系管理员核对错误码'}${suffix}`)
    }
  }
  if (typeof data.openid !== 'string' || !/^[\w-]{1,128}$/.test(data.openid) || typeof data.session_key !== 'string' || !data.session_key) throw new HttpError(502, '微信登录响应异常')
  return transaction(db, () => {
    let identity = db.prepare('SELECT user_id FROM wechat_identities WHERE app_id=? AND open_id=?').get(config.wechatAppId, data.openid)
    if (!identity) {
      const id = Number(db.prepare('INSERT INTO users(credential_hash,preference,created_at) VALUES(?,?,?)')
        .run(hash(randomBytes(32)), JSON.stringify(defaultPreference()), now()).lastInsertRowid)
      db.prepare('INSERT INTO wechat_identities VALUES(?,?,?)').run(config.wechatAppId, data.openid, id)
      identity = { user_id: id }
    }
    const user = db.prepare('SELECT id,nickname FROM users WHERE id=?').get(identity.user_id)
    return issueSession(db, user, 'wechat')
  })
}
