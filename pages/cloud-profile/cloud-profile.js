const api = require('../../utils/api.js')
const CONTEXT_CHANGED_MESSAGE = '登录状态已改变，请重新登录后查看个人资料'
function copyPreference(preference) {
  return { ...preference, cuisines: [...preference.cuisines], allergies: [...preference.allergies] }
}
function samePreference(left, right) {
  if (!right) return false
  return ['maxSpicy', 'dietType', 'people', 'avoidDays'].every(key => left[key] === right[key]) &&
    ['cuisines', 'allergies'].every(key => JSON.stringify([...left[key]].sort()) === JSON.stringify([...right[key]].sort()))
}
function emptyOnlineData() {
  return { connected: false, loggedIn: false, status: '', authMode: '', user: null, nickname: '', favorites: [], dislikes: [], history: [], behaviorCount: 0, editingNickname: false, libraryTab: 'favorites',
    nicknameDirty: false, preferenceDirty: false,
    preference: { cuisines: [], allergies: [], maxSpicy: 3, dietType: '不限', people: 1, avoidDays: 3 },
    cuisineChoices: [], allergyChoices: [], cuisinesExpanded: false, dietIndex: 0, avoidIndex: 1 }
}
Page({
  data: {
    connected: false, loggedIn: false, busy: false, saving: false, error: '', status: '', authMode: '',
    user: null, nickname: '', nicknameDirty: false, preferenceDirty: false, profileSaving: false, deleting: false,
    preference: { cuisines: [], allergies: [], maxSpicy: 3, dietType: '不限', people: 1, avoidDays: 3 },
    cuisineChoices: [], allergyChoices: [], cuisinesExpanded: false, spicyOptions: ['不辣','微辣','中辣','不限辣度'],
    dietOptions: ['不限','荤食','蛋奶素','纯素'], dietIndex: 0, avoidOptions: [0,3,7,14,30], avoidIndex: 1,
    favorites: [], dislikes: [], history: [], behaviorCount: 0, editingNickname: false, libraryTab: 'favorites'
  },
  onLoad() {},
  onShow() {
    if (this._disposed) return
    const context = this._profileContext || this._connectionContext
    if (context && !this.ensureContext(context)) return
    if (this.data.busy || this.data.saving || this.data.profileSaving || this.data.deleting) return
    try {
      if (api.getSession()) return this.onConnect()
      this._operationEpoch = (this._operationEpoch || 0) + 1
      this._profileContext = null
      this._connectionContext = null
      this._savedProfile = null
      this.setData({ ...emptyOnlineData(), error: '' })
    } catch (error) {
      this._operationEpoch = (this._operationEpoch || 0) + 1
      this._profileContext = null
      this._connectionContext = null
      this._savedProfile = null
      this.setData({ ...emptyOnlineData(), error: error.message || '暂时无法读取登录状态，请稍后重试' })
    }
  },
  onUnload() { this._disposed = true; this._savedProfile = null; this._operationEpoch = (this._operationEpoch || 0) + 1 },
  isCurrentOperation(operation) { return !this._disposed && operation === (this._operationEpoch || 0) },
  invalidateContext(context) {
    if (this._disposed || (context && context !== this._profileContext && context !== this._connectionContext)) return
    this._operationEpoch = (this._operationEpoch || 0) + 1
    this._profileContext = null
    this._connectionContext = null
    this._savedProfile = null
    this.setData({ ...emptyOnlineData(), busy: false, saving: false, profileSaving: false, deleting: false, error: CONTEXT_CHANGED_MESSAGE })
  },
  ensureContext(context = this._profileContext) {
    if (this._disposed || !context) return false
    try { api.assertContext(context); return true }
    catch (_) { this.invalidateContext(context); return false }
  },
  ensureProfile() { return this.data.connected && this.ensureContext() },
  canEditProfile() { return this.ensureProfile() && !this.data.busy && !this.data.saving && !this.data.profileSaving && !this.data.deleting },
  onToggleNickname() { if (this.canEditProfile()) this.setData({ editingNickname: !this.data.editingNickname }) },
  onLibraryTab(event) { if (this.ensureProfile() && !this.data.deleting && ['favorites','history','dislikes'].includes(event.currentTarget.dataset.tab)) this.setData({ libraryTab: event.currentTarget.dataset.tab }) },
  async onRefreshLibrary() {
    if (!this.canEditProfile()) return
    const context = this._profileContext, operation = this._operationEpoch || 0
    this.setData({ saving: true })
    try { await this.loadLibrary() } catch (error) { this.handleError(error, false, context, operation) }
    finally { if (this.isCurrentOperation(operation)) this.setData({ saving: false }) }
  },
  handleError(error, inline = false, context = this._profileContext, operation = this._operationEpoch || 0) {
    if (!this.isCurrentOperation(operation)) return
    if (context && !this.ensureContext(context)) return
    if (error.code === 'CLOUD_CONTEXT_CHANGED') { this.invalidateContext(context); return }
    if (error.status === 401 || error.code === 'SESSION_INVALID') { this._profileContext = null; this._connectionContext = null; this._savedProfile = null; this.setData(emptyOnlineData()) }
    if (inline) this.setData({ error: error.message })
    else api.showError(error)
  },
  onLogin() {
    if (this._disposed || this.data.busy || this.data.saving || this.data.profileSaving || this.data.deleting) return
    wx.navigateTo({ url: '/pages/login/login' })
  },
  async onConnect() {
    if (this._disposed) return
    if (this._profileContext && !this.ensureContext()) return
    if (this.data.busy || this.data.saving || this.data.profileSaving || this.data.deleting) return
    try {
      if (!api.getSession()) {
        this._profileContext = null
        this._connectionContext = null
        this._savedProfile = null
        this.setData({ ...emptyOnlineData(), error: '' })
        this.onLogin()
        return
      }
    } catch (error) { this.setData({ error: error.message || '暂时无法读取登录状态，请稍后重试' }); return }
    const refreshing = Boolean(this.data.connected && this._profileContext)
    const operation = this._operationEpoch = (this._operationEpoch || 0) + 1
    this._connectionContext = null
    let context
    this.setData({ ...(refreshing ? {} : emptyOnlineData()), loggedIn: true, busy: true, error: '' })
    try {
      context = this._connectionContext = api.captureContext()
      const me = await api.request('/api/me')
      api.assertContext(context)
      if (!this.isCurrentOperation(operation)) return
      const sameIdentity = refreshing && me.user.id === this.data.user.id && me.authMode === this.data.authMode
      if (refreshing && !sameIdentity) {
        this._profileContext = null
        this._savedProfile = null
        this.setData({ ...emptyOnlineData(), loggedIn: true, busy: true, error: '' })
      }
      const meta = await api.request('/api/meta')
      api.assertContext(context)
      if (!this.isCurrentOperation(operation)) return
      const preference = copyPreference(sameIdentity && this.data.preferenceDirty ? this.data.preference : me.preference)
      const nickname = sameIdentity && this.data.nicknameDirty ? this.data.nickname : me.user.nickname
      this._savedProfile = { nickname: me.user.nickname, preference: copyPreference(me.preference) }
      this._profileContext = context
      this._connectionContext = null
      this.setData({
        connected: true, authMode: me.authMode, user: me.user, nickname, preference,
        nicknameDirty: nickname !== me.user.nickname, preferenceDirty: !samePreference(preference, me.preference),
        editingNickname: sameIdentity && this.data.editingNickname,
        libraryTab: sameIdentity ? this.data.libraryTab : 'favorites',
        dietIndex: this.data.dietOptions.indexOf(preference.dietType),
        avoidIndex: Math.max(0, this.data.avoidOptions.indexOf(preference.avoidDays)),
        cuisineChoices: meta.cuisines.map(name => ({ name, checked: preference.cuisines.includes(name) })), cuisinesExpanded: sameIdentity && this.data.cuisinesExpanded,
        allergyChoices: meta.allergens.map(name => ({ name, checked: preference.allergies.includes(name) })),
        status: '已登录，正在读取收藏与记录'
      })
      const loaded = await this.loadLibrary()
      if (loaded && this.isCurrentOperation(operation) && this.ensureContext(context)) this.setData({ status: this.data.nicknameDirty || this.data.preferenceDirty ? '收藏已同步，未保存的修改已保留' : '个人资料、偏好与收藏已同步' })
    } catch (error) { this.handleError(error, true, context, operation) }
    finally { if (this.isCurrentOperation(operation)) this.setData({ busy: false }) }
  },
  async loadLibrary() {
    if (!this.ensureProfile()) return false
    const context = this._profileContext, operation = this._operationEpoch || 0
    const library = await api.request('/api/me/library')
    api.assertContext(context)
    if (!this.isCurrentOperation(operation) || this._profileContext !== context) return false
    this.setData({ ...library, history: library.history.map(item => ({ ...item, dateText: new Date(item.createdAt).toLocaleString() })) })
    return true
  },
  onNicknameInput(event) {
    if (!this.canEditProfile()) return
    const nickname = event.detail.value
    this.setData({ nickname, nicknameDirty: !this._savedProfile || nickname !== this._savedProfile.nickname })
  },
  onCancelNicknameEdit() {
    if (!this.canEditProfile() || !this._savedProfile) return
    this.setData({ nickname: this._savedProfile.nickname, nicknameDirty: false, editingNickname: false })
  },
  async onSaveNickname() {
    if (!this.canEditProfile()) return
    const context = this._profileContext, operation = this._operationEpoch || 0
    this.setData({ profileSaving: true })
    try {
      const result = await api.request('/api/me/profile', { method: 'PUT', data: { nickname: this.data.nickname } })
      api.assertContext(context)
      if (!this.isCurrentOperation(operation)) return
      if (this._savedProfile) this._savedProfile.nickname = result.user.nickname
      this.setData({ user: result.user, nickname: result.user.nickname, nicknameDirty: false })
      wx.showToast({ title: '昵称已保存' })
    } catch (error) { this.handleError(error, false, context, operation) }
    finally { if (this.isCurrentOperation(operation)) this.setData({ profileSaving: false }) }
  },
  onToggleCuisines() { if (this.canEditProfile()) this.setData({ cuisinesExpanded: !this.data.cuisinesExpanded }) },
  setPreference(preference) {
    this.setData({
      preference, preferenceDirty: !samePreference(preference, this._savedProfile && this._savedProfile.preference),
      dietIndex: this.data.dietOptions.indexOf(preference.dietType),
      avoidIndex: Math.max(0, this.data.avoidOptions.indexOf(preference.avoidDays)),
      cuisineChoices: this.data.cuisineChoices.map(item => ({ ...item, checked: preference.cuisines.includes(item.name) })),
      allergyChoices: this.data.allergyChoices.map(item => ({ ...item, checked: preference.allergies.includes(item.name) }))
    })
  },
  updatePreference(patch) { if (this.canEditProfile()) this.setPreference(copyPreference({ ...this.data.preference, ...patch })) },
  onCancelPreferenceEdit() {
    if (this.canEditProfile() && this._savedProfile) this.setPreference(copyPreference(this._savedProfile.preference))
  },
  onCuisines(event) { this.updatePreference({ cuisines: event.detail.value }) },
  onAllergies(event) { this.updatePreference({ allergies: event.detail.value }) },
  onSpicy(event) { this.updatePreference({ maxSpicy: Number(event.detail.value) }) },
  onDiet(event) { this.updatePreference({ dietType: this.data.dietOptions[Number(event.detail.value)] }) },
  onPeople(event) { this.updatePreference({ people: Number(event.detail.value) || 1 }) },
  onAvoid(event) { this.updatePreference({ avoidDays: this.data.avoidOptions[Number(event.detail.value)] }) },
  async onSave() {
    if (!this.canEditProfile()) return
    const context = this._profileContext, operation = this._operationEpoch || 0
    const submitted = copyPreference(this.data.preference)
    this.setData({ saving: true })
    try {
      const result = await api.request('/api/me/preferences', { method: 'PUT', data: submitted })
      api.assertContext(context)
      if (!this.isCurrentOperation(operation)) return
      const preference = copyPreference(result.preference || submitted)
      if (this._savedProfile) this._savedProfile.preference = copyPreference(preference)
      this.setPreference(preference)
      this.setData({ preferenceDirty: false })
      wx.showToast({ title: '偏好已保存' })
    } catch (error) { this.handleError(error, false, context, operation) }
    finally { if (this.isCurrentOperation(operation)) this.setData({ saving: false }) }
  },
  async onRestore(event) {
    if (!this.canEditProfile()) return
    const context = this._profileContext, operation = this._operationEpoch || 0
    this.setData({ saving: true })
    try { await api.behavior(Number(event.currentTarget.dataset.id), 'dislike', 0); api.assertContext(context); if (this.isCurrentOperation(operation)) await this.loadLibrary() }
    catch (error) { this.handleError(error, false, context, operation) }
    finally { if (this.isCurrentOperation(operation)) this.setData({ saving: false }) }
  },
  onDetail(event) { if (this.ensureProfile() && !this.data.deleting) wx.navigateTo({ url: `/pages/recipe-detail/recipe-detail?id=${event.currentTarget.dataset.id}` }) },
  async onDeleteAccount() {
    if (!this.canEditProfile()) return
    const context = this._profileContext, operation = this._operationEpoch || 0
    this.setData({ deleting: true })
    try {
      const result = await new Promise(resolve => wx.showModal({ title: '删除在线数据？', content: '此操作会删除当前账号的在线偏好、收藏、反馈和问答记录，并使该账号所有设备的会话失效，无法恢复。菜谱同步副本与本机手账仍保留。', confirmText: '删除', confirmColor: '#c44b30', success: resolve, fail: () => resolve({ confirm: false }) }))
      api.assertContext(context)
      if (!this.isCurrentOperation(operation)) return
      if (!result.confirm) return
      await api.request('/api/me', { method: 'DELETE' })
      api.assertContext(context)
      if (!this.isCurrentOperation(operation)) return
      api.forget()
      this._profileContext = null
      this._connectionContext = null
      this._savedProfile = null
      this._operationEpoch = (this._operationEpoch || 0) + 1
      this.setData({ ...emptyOnlineData(), busy: false, saving: false, profileSaving: false, deleting: false, error: '' })
      wx.showToast({ title: '在线数据已删除', icon: 'none' })
    } catch (error) { this.handleError(error, false, context, operation) }
    finally { if (this.isCurrentOperation(operation)) this.setData({ deleting: false }) }
  }
})
