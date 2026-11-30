const { MEAL_TIME_OPTIONS } = require('../../utils/recommendation.js')
const { getRecipeCatalog, clearAllRecipeCatalogCaches } = require('../../utils/recipe-catalog.js')
const api = require('../../utils/api.js')
const { parseBackup, importBackup } = require('../../utils/backup.js')
const { SYNC_KEY, resetFeedbackSync } = require('../../utils/recommendation-service.js')
const {
  KEYS,
  normalizeId,
  idKey,
  readArray,
  writeStorage,
  getSettings,
  saveSettings,
  getFavorites,
  toggleFavorite,
  getDislikeCounts,
  addDislike,
  clearDislike,
  migrateLegacyFeedback,
  quarantineLegacyRecipeFeedback,
  isRecipeFeedbackSnapshot,
  resetRecipeFeedback,
  createLocalId,
  toDateKey
} = require('../../utils/storage.js')
const { decorateHistory } = require('../../utils/statistics.js')

const avoidOptions = [
  { label: '关闭', value: 0 },
  { label: '3 天', value: 3 },
  { label: '7 天', value: 7 },
  { label: '14 天', value: 14 }
]
const BACKUP_APP_ID = 'today-eat-what'
const BACKUP_VERSION = 1
const MAX_PEOPLE = 99
const HISTORY_LIMIT = 500
const backupKeyNames = Object.keys(KEYS).filter(name => name !== 'recipeCatalogCache')

function formatPeopleLabel(food) {
  return food.minPeople === food.maxPeople ? `${food.minPeople}人` : `${food.minPeople}-${food.maxPeople}人`
}

function getAllFoods() {
  return getRecipeCatalog().foods
}

function createFoodDetailItem(food, extra = '') {
  const parts = [food.category, formatPeopleLabel(food)]
  if (extra) parts.push(extra)
  return {
    id: idKey(food.id),
    title: food.name,
    meta: parts.join(' · ')
  }
}

function findFoodByText(allFoods, value) {
  const keyword = String(value || '').trim().toLowerCase()
  if (!keyword) return null
  return allFoods.find(food => food.name.toLowerCase() === keyword) ||
    allFoods.find(food => `${food.name}${food.remark || ''}${food.desc || ''}`.toLowerCase().includes(keyword)) ||
    null
}

Page({
  data: {
    loginUser: null,
    loginMethod: '',
    loginStatus: '',
    avoidOptions,
    avoidIndex: 2,
    mealTimeOptions: MEAL_TIME_OPTIONS,
    mealTimeIndex: 0,
    settings: getSettings(),
    summary: {
      recipes: 0,
      favorites: 0,
      history: 0,
      feedback: 0
    },
    detailPanel: {
      visible: false,
      type: '',
      title: '',
      count: 0,
      items: [],
      visibleItems: [],
      emptyText: '',
      searchText: '',
      primaryActionText: ''
    }
  },

  onShow() {
    this.refreshLoginInfo()
    this.loadSettings()
    if (this.data.detailPanel.visible) this.refreshDetailPanel()
  },

  async refreshLoginInfo() {
    const sequence = this._loginInfoSequence = (this._loginInfoSequence || 0) + 1
    const session = api.getSession()
    this.setData({ loginUser: session ? session.user : null, loginMethod: session ? (session.authMode === 'wechat' ? '微信登录' : '访客调试') : '', loginStatus: session ? '正在验证登录状态' : '' })
    if (!session) return
    const context = api.captureContext()
    try {
      const result = await api.request('/api/me')
      api.assertContext(context)
      if (sequence !== this._loginInfoSequence) return
      this.setData({ loginUser: result.user, loginMethod: result.authMode === 'wechat' ? '微信登录' : '访客调试', loginStatus: '已登录' })
    } catch (error) {
      if (sequence !== this._loginInfoSequence) return
      let current = true
      try { api.assertContext(context) } catch (_) { current = false }
      if (!current || error.status === 401 || !api.getSession()) this.setData({ loginUser: null, loginMethod: '', loginStatus: '' })
      else this.setData({ loginStatus: '离线 · 上次登录信息' })
    }
  },
  onLoginEntry() { wx.navigateTo({ url: api.getSession() ? '/pages/cloud-profile/cloud-profile' : '/pages/login/login' }) },
  onCloudSettings() {
    wx.navigateTo({ url: '/pages/cloud-profile/cloud-profile' })
  },
  onRecipes() { wx.switchTab({ url: '/pages/menu/menu' }) },
  onLab() { wx.navigateTo({ url: '/pages/recommendation-lab/recommendation-lab' }) },
  onFamily() { wx.switchTab({ url: '/pages/family/family' }) },

  loadSettings() {
    const settings = getSettings()
    const avoidIndex = Math.max(0, avoidOptions.findIndex(item => item.value === Number(settings.avoidRecentDays)))
    const mealTimeIndex = Math.max(0, MEAL_TIME_OPTIONS.indexOf(settings.defaultMealTime))
    const allFoods = getAllFoods()
    const foodKeys = new Set(allFoods.map(food => idKey(food.id)))
    const dislikeCounts = getDislikeCounts()
    this.setData({
      settings,
      avoidIndex,
      mealTimeIndex,
      summary: {
        recipes: allFoods.length,
        favorites: getFavorites().filter(id => foodKeys.has(idKey(id))).length,
        history: readArray(KEYS.history).length,
        feedback: Object.keys(dislikeCounts).filter(key => foodKeys.has(idKey(key)) && Number(dislikeCounts[key] || 0) > 0).length
      }
    })
  },

  updateSettings(patch) {
    const settings = saveSettings(patch)
    this.setData({ settings })
  },

  onAvoidChange(e) {
    const avoidIndex = Number(e.detail.value)
    this.setData({ avoidIndex })
    this.updateSettings({ avoidRecentDays: avoidOptions[avoidIndex].value })
  },

  onMealTimeChange(e) {
    const mealTimeIndex = Number(e.detail.value)
    this.setData({ mealTimeIndex })
    this.updateSettings({ defaultMealTime: MEAL_TIME_OPTIONS[mealTimeIndex] })
  },

  onWeightedChange(e) {
    this.updateSettings({ weightedFeedback: e.detail.value })
  },

  onPeopleMinus() {
    if (this.data.settings.defaultPeople <= 1) return
    this.updateSettings({ defaultPeople: this.data.settings.defaultPeople - 1 })
  },

  onPeoplePlus() {
    if (this.data.settings.defaultPeople >= MAX_PEOPLE) return
    this.updateSettings({ defaultPeople: this.data.settings.defaultPeople + 1 })
  },

  onSummaryTap(e) {
    const type = e.currentTarget.dataset.type
    if (type === 'recipes') { this.onRecipes(); return }
    if (!['recipes', 'favorites', 'history', 'feedback'].includes(type)) return
    const panel = this.createDetailPanel(type)
    this.setData({ detailPanel: panel })
  },

  onCloseDetail() {
    this.setData({
      detailPanel: {
        ...this.data.detailPanel,
        visible: false
      }
    })
  },

  noop() {},

  refreshDetailPanel(type = this.data.detailPanel.type, searchText = this.data.detailPanel.searchText) {
    if (!type) {
      this.loadSettings()
      return
    }
    const panel = this.createDetailPanel(type, searchText)
    this.setData({ detailPanel: panel })
    this.loadSettings()
  },

  onDetailSearchInput(e) {
    this.refreshDetailPanel(this.data.detailPanel.type, e.detail.value)
  },

  filterDetailItems(items, searchText) {
    const keyword = String(searchText || '').trim().toLowerCase()
    if (!keyword) return items
    return items.filter(item => `${item.title}${item.meta || ''}`.toLowerCase().includes(keyword))
  },

  createDetailPanel(type, searchText = '') {
    this._detailContext = api.captureContext()
    const allFoods = getAllFoods()
    const foodMap = allFoods.reduce((map, food) => {
      map[idKey(food.id)] = food
      return map
    }, {})
    const createPanel = (panel) => {
      const items = panel.items || []
      return {
        visible: true,
        type,
        searchText,
        ...panel,
        count: items.length,
        visibleItems: this.filterDetailItems(items, searchText)
      }
    }

    if (type === 'recipes') {
      return createPanel({ title: '已同步菜谱', items: allFoods.map(food => createFoodDetailItem(food)), emptyText: '尚未同步菜谱，请打开菜单连接菜谱库', primaryActionText: '打开菜单' })
    }

    if (type === 'favorites') {
      const favoriteIds = getFavorites()
      const items = favoriteIds
        .map(id => foodMap[idKey(id)])
        .filter(Boolean)
        .map(food => createFoodDetailItem(food, '本机抽选收藏'))
      return createPanel({
        title: '收藏菜品',
        items,
        emptyText: '还没有收藏的菜品',
        primaryActionText: '添加收藏'
      })
    }

    if (type === 'history') {
      const items = decorateHistory(readArray(KEYS.history)).map(record => ({
        id: record.id,
        title: record.name,
        meta: `${record.dateLabel} ${record.timeLabel} · ${record.people}人 · ${record.hasAmount ? '¥' + record.amountText : '待补金额'}`
      }))
      return createPanel({
        title: '饮食记录',
        items,
        emptyText: '还没有饮食记录',
        primaryActionText: '新增记录'
      })
    }

    const dislikeCounts = getDislikeCounts()
    const items = Object.keys(dislikeCounts)
      .map(key => ({
        food: foodMap[idKey(key)],
        count: Number(dislikeCounts[key] || 0)
      }))
      .filter(item => item.food && item.count > 0)
      .sort((a, b) => b.count - a.count)
      .map(item => createFoodDetailItem(item.food, `已降权 ${item.count} 次`))
    return createPanel({
      title: '已降权菜品',
      items,
      emptyText: '还没有标记“不想吃”的菜品',
      primaryActionText: '添加降权'
    })
  },

  onDetailPrimaryAction() {
    const type = this.data.detailPanel.type
    if (type !== 'history' && !this.checkContext(this._detailContext)) return
    if (type === 'recipes') {
      wx.switchTab({ url: '/pages/menu/menu' })
      return
    }
    if (type === 'favorites') {
      this.promptAddFavorite()
      return
    }
    if (type === 'history') {
      this.promptAddHistory()
      return
    }
    if (type === 'feedback') {
      this.promptAddDislike()
    }
  },

  onDetailEdit(e) {
    const id = e.currentTarget.dataset.id
    const type = this.data.detailPanel.type
    if (type === 'history') {
      this.promptEditHistoryAmount(id)
      return
    }
    if (!this.checkContext(this._detailContext)) return
    const food = getAllFoods().find(item => idKey(item.id) === idKey(id))
    if (food && food.recipeId && food.catalogBase === api.getBaseUrl()) wx.navigateTo({ url: `/pages/recipe-detail/recipe-detail?id=${food.recipeId}` })
  },

  onDetailDelete(e) {
    const id = e.currentTarget.dataset.id
    const type = this.data.detailPanel.type
    if (type === 'recipes') return
    if (type !== 'history' && !this.checkContext(this._detailContext)) return
    if (type === 'favorites') {
      toggleFavorite(normalizeId(id))
      this.refreshDetailPanel()
      wx.showToast({ title: '已取消收藏', icon: 'success' })
      return
    }
    if (type === 'history') {
      this.deleteHistory(id)
      return
    }
    if (type === 'feedback') {
      this.clearDislike(id)
    }
  },

  promptAddFavorite() {
    const context = api.captureContext()
    wx.showModal({
      title: '添加收藏',
      content: '输入菜名，支持模糊匹配菜单中已有菜品。',
      editable: true,
      placeholderText: '例如：番茄炒蛋',
      success: ({ confirm, content }) => {
        if (!confirm) return
        if (!this.checkContext(context)) return
        const food = findFoodByText(getAllFoods(), content)
        if (!food) {
          wx.showToast({ title: '菜单中没有找到这个菜品', icon: 'none' })
          return
        }
        if (!getFavorites().some(item => idKey(item) === idKey(food.id))) toggleFavorite(food.id)
        this.refreshDetailPanel()
        wx.showToast({ title: '已收藏', icon: 'success' })
      }
    })
  },

  promptAddHistory() {
    const context = api.captureContext()
    wx.showModal({
      title: '新增饮食记录',
      content: '输入菜名，会记录为当前时间。',
      editable: true,
      placeholderText: '例如：番茄炒蛋',
      success: ({ confirm, content }) => {
        if (!confirm) return
        if (!this.checkContext(context)) return
        const name = String(content || '').trim()
        if (!name) {
          wx.showToast({ title: '请输入菜名', icon: 'none' })
          return
        }
        const food = findFoodByText(getAllFoods(), name)
        const now = new Date()
        const history = readArray(KEYS.history)
        const entry = {
          id: createLocalId('record'),
          foodId: food ? food.id : '',
          catalogBase: food ? food.catalogBase : '',
          name: food ? food.name : name,
          category: food ? food.category : '自定义',
          emoji: food ? food.emoji : '🍽️',
          people: Math.max(1, Math.min(MAX_PEOPLE, Number(this.data.settings.defaultPeople || 1))),
          amount: null,
          confirmedAt: now.toISOString(),
          dateKey: toDateKey(now)
        }
        writeStorage(KEYS.history, [entry, ...history].slice(0, HISTORY_LIMIT))
        this.refreshDetailPanel()
        wx.showToast({ title: '已新增记录', icon: 'success' })
      }
    })
  },

  promptEditHistoryAmount(id) {
    const record = decorateHistory(readArray(KEYS.history)).find(item => item.id === id)
    if (!record) return
    wx.showModal({
      title: `修改“${record.name}”金额`,
      content: '留空可清除金额。',
      editable: true,
      placeholderText: record.hasAmount ? String(record.amount) : '例如：28.5',
      success: ({ confirm, content }) => {
        if (!confirm) return
        const raw = String(content || '').trim()
        if (raw && !/^\d+(\.\d{1,2})?$/.test(raw)) {
          wx.showToast({ title: '请输入正确金额，最多两位小数', icon: 'none' })
          return
        }
        const amount = raw ? Math.round(Number(raw) * 100) / 100 : null
        if (amount > 999999) {
          wx.showToast({ title: '金额超出可记录范围', icon: 'none' })
          return
        }
        const history = readArray(KEYS.history).map(item => item.id === id
          ? { ...item, amount, amountUpdatedAt: new Date().toISOString() }
          : item)
        writeStorage(KEYS.history, history)
        this.refreshDetailPanel()
        wx.showToast({ title: '金额已保存', icon: 'success' })
      }
    })
  },

  deleteHistory(id) {
    wx.showModal({
      title: '删除这条记录？',
      content: '删除后，消费统计和连续打卡会同步更新。',
      confirmColor: '#D95738',
      success: ({ confirm }) => {
        if (!confirm) return
        writeStorage(KEYS.history, readArray(KEYS.history).filter(item => item.id !== id))
        this.refreshDetailPanel()
        wx.showToast({ title: '已删除', icon: 'success' })
      }
    })
  },

  promptAddDislike() {
    const context = api.captureContext()
    wx.showModal({
      title: '添加降权',
      content: '输入菜名，以后会减少推荐。',
      editable: true,
      placeholderText: '例如：番茄炒蛋',
      success: ({ confirm, content }) => {
        if (!confirm) return
        if (!this.checkContext(context)) return
        const food = findFoodByText(getAllFoods(), content)
        if (!food) {
          wx.showToast({ title: '菜单中没有找到这个菜品', icon: 'none' })
          return
        }
        addDislike(food.id)
        this.refreshDetailPanel()
        wx.showToast({ title: '已添加降权', icon: 'success' })
      }
    })
  },

  clearDislike(id) {
    clearDislike(id)
    this.refreshDetailPanel()
    wx.showToast({ title: '已清除降权', icon: 'success' })
  },

  onExportData() {
    migrateLegacyFeedback()
    const data = {}
    backupKeyNames.forEach(name => {
      const value = wx.getStorageSync(KEYS[name])
      if (value !== undefined && value !== null && value !== '') data[name] = value
    })
    const backup = JSON.stringify({
      appId: BACKUP_APP_ID,
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      data
    })
    wx.setClipboardData({
      data: backup,
      success: () => wx.showToast({ title: '备份数据已复制', icon: 'success' }),
      fail: () => wx.showToast({ title: '复制失败，请重试', icon: 'none' })
    })
  },

  onImportData() {
    const context = api.captureContext()
    wx.getClipboardData({
      success: ({ data }) => {
        try {
          const backupData = parseBackup(data)
          wx.showModal({
            title: '导入备份数据？',
            content: '将用剪贴板中的备份覆盖当前本地数据。',
            success: ({ confirm }) => {
              if (!confirm) return
              if (!this.checkContext(context)) return
              try {
                importBackup(backupData, () => {
                  // Migration is part of the same rollback boundary.
                  if (!isRecipeFeedbackSnapshot(backupData.recipeFeedback)) quarantineLegacyRecipeFeedback()
                  resetFeedbackSync(context)
                })
              } catch (error) {
                wx.showToast({ title: error.message, icon: 'none', duration: 3500 })
                return
              }
              this.loadSettings()
              if (this.data.detailPanel.visible) this.refreshDetailPanel()
              wx.showToast({ title: '备份已导入', icon: 'success' })
            }
          })
        } catch (error) {
          wx.showToast({ title: '剪贴板中没有有效备份', icon: 'none' })
        }
      },
      fail: () => wx.showToast({ title: '无法读取剪贴板', icon: 'none' })
    })
  },

  onResetPreferences() {
    const context = api.captureContext()
    wx.showModal({
      title: '重置推荐偏好？',
      content: '将清空当前菜谱服务的本机收藏与“不想吃”权重，以及本机口味、忌口、营养条件和筛选条件。其他服务的收藏与降权、菜谱缓存和历史记录会保留。',
      success: ({ confirm }) => {
        if (!confirm) return
        if (!this.checkContext(context)) return
        resetRecipeFeedback()
        resetFeedbackSync(context)
        wx.removeStorageSync(KEYS.favorites)
        wx.removeStorageSync(KEYS.dislikeCounts)
        wx.removeStorageSync(KEYS.filters)
        wx.removeStorageSync(KEYS.preferences)
        wx.removeStorageSync(KEYS.nutritionRules)
        this.loadSettings()
        if (this.data.detailPanel.visible) this.refreshDetailPanel()
        wx.showToast({ title: '偏好已重置', icon: 'success' })
      }
    })
  },

  onClearAllData() {
    wx.showModal({
      title: '清空全部本地数据？',
      content: '将删除本机菜谱缓存、收藏、饮食记录、旧版菜单备份和设置，并退出当前菜谱服务。后台菜谱不受影响。此操作不可撤销。',
      confirmColor: '#D95738',
      success: ({ confirm }) => {
        if (!confirm) return
        api.forget()
        clearAllRecipeCatalogCaches()
        wx.removeStorageSync(SYNC_KEY)
        backupKeyNames.forEach(name => wx.removeStorageSync(KEYS[name]))
        this.loadSettings()
        if (this.data.detailPanel.visible) this.refreshDetailPanel()
        wx.showToast({ title: '已恢复初始状态', icon: 'success' })
      }
    })
  },

  checkContext(context) {
    try {
      if (!context) throw new Error('菜谱来源已更新，请重新打开列表')
      api.assertContext(context)
      return true
    } catch (error) {
      this.loadSettings()
      if (this.data.detailPanel.visible) this.refreshDetailPanel()
      api.showError(error)
      return false
    }
  }
})
