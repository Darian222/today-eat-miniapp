const { getServiceBase, setDevelopmentServiceBase } = require('./storage.js')
const serviceConfig = require('./service-config.js')
let connecting = null
let sessionEpoch = 0

function getBaseUrl() { return getServiceBase() }
function key(name, base = getBaseUrl()) { return `recipe-cloud:${base}:${name}` }
function captureContext() { return { base: getBaseUrl(), epoch: sessionEpoch } }
function assertContext(context) {
  if (context.base === getBaseUrl() && context.epoch === sessionEpoch) return
  const error = new Error('登录状态或服务地址已改变，请重新操作')
  error.code = 'CLOUD_CONTEXT_CHANGED'
  throw error
}
function setBaseUrl(value) {
  const previous = getBaseUrl()
  const base = setDevelopmentServiceBase(value)
  if (base !== previous) { sessionEpoch++; connecting = null }
}
function raw(path, options = {}) {
  const context = options.context || captureContext()
  return new Promise((resolve, reject) => {
    try { assertContext(context) } catch (error) { reject(error); return }
    wx.request({
      url: `${context.base}${path}`, method: options.method || 'GET', data: options.data,
      timeout: options.timeout || 10000,
      header: { 'Content-Type': 'application/json', ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}) },
      success(res) {
        try { assertContext(context) } catch (error) { reject(error); return }
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(res.data)
        const error = new Error((res.data && res.data.message) || '服务请求失败')
        if (res.data && ['SESSION_EXPIRED', 'SESSION_INVALID'].includes(res.data.code)) error.code = res.data.code
        error.status = res.statusCode; reject(error)
      },
      fail() {
        try { assertContext(context) } catch (error) { reject(error); return }
        reject(new Error('无法连接菜谱服务，请检查网络后重试'))
      }
    })
  })
}
function credential(context) {
  const saved = wx.getStorageSync(key('credential', context.base))
  if (saved) return Promise.resolve(saved)
  return new Promise((resolve, reject) => {
    if (!wx.getRandomValues) return reject(new Error('请升级微信后使用智能服务'))
    wx.getRandomValues({ length: 32,
      success(result) {
        try { assertContext(context) } catch (error) { reject(error); return }
        const value = Array.from(new Uint8Array(result.randomValues)).map(b => b.toString(16).padStart(2, '0')).join('')
        if (value.length !== 64) return reject(new Error('设备凭据生成失败'))
        wx.setStorageSync(key('credential', context.base), value); resolve(value)
      }, fail: () => reject(new Error('设备凭据生成失败'))
    })
  })
}
function requireConnection() {
  sessionEpoch++; connecting = null
  wx.removeStorageSync(key('session'))
  wx.setStorageSync(key('reconnect-required'), true)
}
function invalidSession(error) {
  requireConnection()
  error.message = '登录已失效，请重新使用微信登录'
  return error
}
// Direct connect() is a user-initiated action. Background/feature requests use
// explicit=false and cannot silently recreate an account after revocation.
async function connect(force = false, explicit = true) {
  const context = captureContext()
  const saved = wx.getStorageSync(key('session', context.base))
  if (!explicit) {
    const blocked = wx.getStorageSync(key('reconnect-required', context.base))
    if (blocked || saved && !usableSession(saved, context.base, false)) {
      const error = new Error('登录已失效，请重新使用微信登录')
      error.status = 401
      error.code = saved && Date.parse(saved.expiresAt) <= Date.now() ? 'SESSION_EXPIRED' : 'SESSION_INVALID'
      throw blocked || connecting ? error : invalidSession(error)
    }
    // Feature requests may use an active token right up to expiry, but cannot
    // refresh it and replay old operations under a potentially recreated user.
    if (saved && wx.getStorageSync(key(`consent-${saved.authMode}-v3`, context.base))) return saved
  }
  if (connecting) {
    const task = connecting
    const session = await task.promise
    assertContext(task.context)
    return session
  }
  const reusable = !force && usableSession(saved, context.base, false) && (!explicit || Date.parse(saved.expiresAt) > Date.now() + 60000)
  if (reusable && wx.getStorageSync(key(`consent-${saved.authMode}-v3`, context.base))) return saved
  const task = { context }
  task.promise = (async () => {
    const health = await raw('/api/health', { context })
    assertContext(context)
    if (serviceConfig.allowDevelopmentOverride !== true && health.authMode !== 'wechat') throw new Error('微信登录暂不可用，请稍后重试')
    const consentKey = key(`consent-${health.authMode}-v3`, context.base)
    if (!wx.getStorageSync(consentKey)) {
      const result = await new Promise(resolve => wx.showModal({ title: '登录与数据使用说明', content: `${health.authMode === 'wechat' ? '使用微信身份标识建立普通用户账号，不授予后台权限。不获取微信昵称、头像或手机号；展示昵称可自行填写。' : '当前以设备访客身份使用服务，不授予后台权限。'}管理员可查看账号编号、展示昵称、登录时间、主动填写的饮食偏好（含忌口）及菜谱反馈，用于推荐与系统管理。偏好、反馈和提问保存到服务端，身体资料、首页抽选偏好、旧版菜单备份和账目不随菜谱同步上传。配置大模型后，提问和候选菜谱会发送给模型服务。你可在个人页删除在线数据。是否同意并登录？`, confirmText: '同意登录', success: resolve, fail: () => resolve({ confirm: false }) }))
      assertContext(context)
      if (!result.confirm) throw new Error('尚未同意登录；已同步的菜谱仍可离线查看')
      wx.setStorageSync(consentKey, true)
    }
    if (reusable && saved.authMode === health.authMode) return saved
    let session
    if (health.authMode === 'wechat') {
      if (!health.loginReady) throw new Error('微信登录尚未配置，请联系服务管理员')
      const code = await new Promise((resolve, reject) => wx.login({
        timeout: 10000,
        success(result) { result.code ? resolve(result.code) : reject(new Error('未取得微信登录凭证，请重试')) },
        fail() { reject(new Error('微信登录失败，请在微信或微信开发者工具中重试')) }
      }))
      assertContext(context)
      session = await raw('/api/auth/wechat', { method: 'POST', data: { code }, context })
    } else if (health.authMode === 'guest') {
      session = await raw('/api/auth/guest', { method: 'POST', data: { credential: await credential(context) }, context })
    } else throw new Error('服务端登录配置不兼容，请更新后端')
    assertContext(context)
    wx.setStorageSync(key('session', context.base), session)
    wx.removeStorageSync(key('reconnect-required', context.base))
    return session
  })()
  connecting = task
  try {
    const session = await task.promise
    assertContext(context)
    return session
  } finally { if (connecting === task) connecting = null }
}
async function request(path, options = {}) {
  const context = captureContext()
  const session = await connect(false, false)
  assertContext(context)
  try {
    const result = await raw(path, { ...options, token: session.token, context })
    assertContext(context)
    return result
  }
  catch (error) {
    assertContext(context)
    if (error.status !== 401) throw error
    // Both revoked and naturally expired identities require a new explicit
    // login. An old read or write must never be replayed after reauthentication.
    throw invalidSession(error)
  }
}
let sequence = 0
function eventId() { sequence++; return `${Date.now()}-${sequence}-${Math.random().toString(36).slice(2, 10)}` }
function behavior(recipeId, type, value = 1, id = eventId()) {
  return request('/api/behaviors', { method: 'POST', data: { recipeId, type, value, eventId: id } })
}
function forget() {
  requireConnection()
  for (const name of ['session','credential','consent','consent-wechat-v2','consent-guest-v2','consent-wechat-v3','consent-guest-v3']) wx.removeStorageSync(key(name))
}
function showError(error) { wx.showToast({ title: error.message || '操作失败，请重试', icon: 'none', duration: 3000 }) }
function usableSession(session, base = getBaseUrl(), requireConsent = true) {
  return session && (session.authMode === 'wechat' || (serviceConfig.allowDevelopmentOverride === true && session.authMode === 'guest')) &&
    typeof session.token === 'string' && session.token.trim().length > 0 &&
    session.user && Number.isInteger(session.user.id) && session.user.id > 0 &&
    Date.parse(session.expiresAt) > Date.now() &&
    (!requireConsent || wx.getStorageSync(key(`consent-${session.authMode}-v3`, base))) &&
    !wx.getStorageSync(key('reconnect-required', base))
}
function getSession() { const session = wx.getStorageSync(key('session')); return usableSession(session) ? session : null }
module.exports = { getSession, getBaseUrl, setBaseUrl, connect, request, raw, behavior, eventId, forget, captureContext, assertContext, showError }
