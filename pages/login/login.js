const api = require('../../utils/api.js')
const HOME = '/pages/family/family'
Page({
  data: { agreed: false, busy: false, checkingSession: true, error: '' },
  onShow() {
    this._visible = true
    if (this.data.busy) return
    try {
      const session = api.getSession()
      if (session && session.authMode === 'wechat') { this.finishLogin(); return }
      this.setData({ checkingSession: false })
    } catch (error) { this.setData({ checkingSession: false, error: error.message || '暂时无法读取登录状态，请稍后重试' }) }
  },
  onHide() { this._visible = false },
  onUnload() { this._disposed = true; this._visible = false },
  enterHome() {
    wx.switchTab({ url: HOME, fail: () => this.navigationFailed() })
  },
  navigationFailed() {
    this._navigating = false
    if (!this._disposed && this._visible !== false) this.setData({ checkingSession: false, error: '页面打开失败，请重试' })
  },
  finishLogin() {
    if (this._disposed || this._visible === false || this._navigating) return
    this._navigating = true
    const pages = getCurrentPages()
    if (pages.length > 1) wx.navigateBack({ delta: 1, fail: () => { if (!this._disposed && this._visible !== false) this.enterHome() } })
    else this.enterHome()
  },
  onBrowse() {
    if (this.data.busy || this._navigating || this._disposed || this._visible === false) return
    this._navigating = true
    wx.switchTab({ url: '/pages/index/index', fail: () => this.navigationFailed() })
  },
  onConsent(e) { if (!this.data.busy) this.setData({ agreed: e.detail.value.includes('agree') }) },
  onTerms() { wx.showModal({ title: '用户协议', content: '今天吃食提供中华菜谱查询、个性化推荐和饮食助手。请核对食材、做法与自身忌口；推荐仅供日常选餐参考。请勿提交违法内容或他人个人信息。你可在在线个人页管理资料及删除账号数据。', showCancel: false }) },
  onPrivacy() { wx.showModal({ title: '隐私政策', content: '微信身份用于建立账号，不获取手机号、微信头像或昵称。服务端保存主动填写的饮食偏好、菜谱反馈与问答，管理员可用于推荐和系统管理。配置大模型后，当次提问、条件与候选菜谱会发送给模型服务。本机身体资料与账目不随菜谱同步上传。你可在在线个人页删除在线数据。', showCancel: false }) },
  async onLogin() {
    if (this.data.busy || this._navigating || this._disposed || this._visible === false) return
    if (!this.data.agreed) { this.setData({ error: '请先阅读并同意用户协议和隐私政策' }); return }
    this.setData({ busy: true, error: '' })
    try {
      const context = api.captureContext()
      const health = await api.raw('/api/health', { context })
      api.assertContext(context)
      if (this._disposed || this._visible === false) return
      if (health.authMode !== 'wechat') throw new Error('微信登录暂不可用，请稍后重试')
      const saved = api.getSession()
      const session = await api.connect(Boolean(saved && saved.authMode !== 'wechat'))
      api.assertContext(context)
      if (this._disposed || this._visible === false) return
      if (!session || session.authMode !== 'wechat') throw new Error('微信登录未完成，请重新登录')
      this.finishLogin()
    } catch (error) { if (!this._disposed && this._visible !== false) this.setData({ error: error.message }) }
    finally { if (!this._disposed) this.setData({ busy: false }) }
  }
})
