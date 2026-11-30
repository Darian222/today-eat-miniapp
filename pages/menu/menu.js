const api = require('../../utils/api.js')
const { KEYS, readArray, readObject } = require('../../utils/storage.js')
const { getRecipeCatalog, canRefreshAutomatically, syncRecipeCatalog } = require('../../utils/recipe-catalog.js')

const PAGE_SIZE = 16
const MENU_TABS = ['全部', '主食', '菜肴', '汤品', '甜品', '饮品', '辅助配方']
const CUISINE_GROUPS = ['全部', '中华菜谱', '其他菜谱']
const SEARCH_REQUEST_KEY = 'today-eat-what-menu-search-request-v1'

function compact(value, max) {
  const text = typeof value === 'string' ? value : ''
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}

function card(food) {
  const flags = food.metadataFlags || {}
  return {
    recipeId: food.recipeId,
    name: compact(food.name, 60),
    emoji: compact(food.emoji || '🍲', 8),
    cuisine: compact(food.cuisine || '家常菜', 20),
    cuisineGroup: food.cuisineGroup === '其他菜谱' ? '其他菜谱' : '中华菜谱',
    browseOnly: food.metadataFlags?.browseOnly === true,
    mealRole: food.metadataFlags?.browseOnly ? '辅助配方' : MENU_TABS.includes(food.mealRole) ? food.mealRole : '菜肴',
    description: compact(food.desc || food.description || '查看食材用量与完整做法', 100),
    ingredientSummary: compact((food.ingredientNames || food.ingredients || []).slice(0, 4).join(' · '), 90),
    timeLabel: !flags.cookingTimeUnknown && Number.isFinite(food.cookingTime) && food.cookingTime > 0 ? `${flags.cookingTimeEstimated ? '约 ' : ''}${food.cookingTime} 分钟` : '用时待核对',
    nutritionLabel: food.nutrition ? '有营养资料' : '营养待补充'
  }
}

function contextMatches(context) {
  if (!context) return false
  try { api.assertContext(context); return true } catch (_) { return false }
}

Page({
  data: {
    menuTabs: MENU_TABS,
    cuisineGroups: CUISINE_GROUPS,
    activeCuisineGroup: '全部',
    activeTab: '全部',
    searchText: '',
    items: [],
    totalCount: 0,
    matchedCount: 0,
    page: 1,
    pageCount: 0,
    hasPrevious: false,
    hasNext: false,
    loading: false,
    loggedIn: false,
    connected: false,
    sourceLabel: '统一菜谱库 · 待同步',
    notice: '登录后可同步已上架菜谱，首页三个推荐模式也从这里选择。',
    error: '',
    customCount: 0,
    overrideCount: 0,
    excludedCount: 0,
    hasLegacyData: false
  },

  onShow() {
    this._visible = true
    this._requestId = (this._requestId || 0) + 1
    try {
      this.consumeSearchRequest()
      this.loadCatalog()
      this.loadLegacyCounts()
      if (canRefreshAutomatically(this._catalogContext)) return this.refreshCatalog(false)
    } catch (error) { this.setData({ error: compact(error.message || '暂时无法读取菜谱，请稍后重试', 180) }) }
    return Promise.resolve()
  },

  onHide() { this._visible = false; this._requestId = (this._requestId || 0) + 1 },
  onUnload() { this.onHide() },

  consumeSearchRequest() {
    const request = wx.getStorageSync(SEARCH_REQUEST_KEY)
    // An object distinguishes an explicit empty search from wx's empty value
    // for a missing key. Normal tab visits keep the user's search unchanged.
    if (!request || typeof request.keyword !== 'string') return
    wx.removeStorageSync(SEARCH_REQUEST_KEY)
    this.setData({ searchText: request.keyword.slice(0, 100), activeTab: '全部', activeCuisineGroup: '全部', page: 1 })
  },

  loadLegacyCounts() {
    const customCount = readArray(KEYS.customFoods).length
    const overrideCount = Object.keys(readObject(KEYS.builtInOverrides)).length
    const excludedCount = readArray(KEYS.excludedFoods).length
    this.setData({ customCount, overrideCount, excludedCount, hasLegacyData: customCount + overrideCount + excludedCount > 0 })
  },

  loadCatalog(options = {}) {
    this._catalogContext = api.captureContext()
    const state = getRecipeCatalog(options)
    // Only one page of compact cards crosses the WeChat setData bridge.
    // Full recipes stay in the private snapshot for detail-page navigation.
    this._foods = (state.foods || []).filter(food => Number.isInteger(food.recipeId) && food.recipeId > 0 && food.enabled !== false)
    this._searchIndex = this._foods.map(food => [food.name, food.cuisine, food.cuisineGroup || '中华菜谱', food.sourceCategory, food.metadataFlags?.browseOnly ? '辅助配方' : '', ...(food.ingredients || []), ...(food.ingredientNames || [])].join(' ').toLowerCase())
    this.setData({ connected: Boolean(state.connected), loggedIn: Boolean(api.getSession()), sourceLabel: state.sourceLabel || (state.connected ? '统一菜谱库 · 已同步' : '统一菜谱库 · 待同步'), notice: state.notice || '', loading: false, totalCount: this._foods.length })
    this.filterFoods()
  },

  filterFoods(page = 1) {
    if (!contextMatches(this._catalogContext)) {
      this._requestId = (this._requestId || 0) + 1
      this.setData({ activeTab: '全部', activeCuisineGroup: '全部', searchText: '', error: '' })
      this.loadCatalog()
      return
    }
    const keyword = this.data.searchText.trim().toLowerCase()
    this._filteredFoods = (this._foods || []).filter((food, index) => {
      if (this.data.activeCuisineGroup !== '全部' && (food.cuisineGroup === '其他菜谱' ? '其他菜谱' : '中华菜谱') !== this.data.activeCuisineGroup) return false
      if (this.data.activeTab === '辅助配方') { if (!food.metadataFlags?.browseOnly) return false }
      else if (this.data.activeTab !== '全部' && (food.metadataFlags?.browseOnly || food.mealRole !== this.data.activeTab)) return false
      return !keyword || this._searchIndex[index].includes(keyword)
    })
    const matchedCount = this._filteredFoods.length
    const pageCount = Math.ceil(matchedCount / PAGE_SIZE)
    const selectedPage = Math.max(1, Math.min(page, pageCount || 1))
    const start = (selectedPage - 1) * PAGE_SIZE
    this.setData({ items: this._filteredFoods.slice(start, start + PAGE_SIZE).map(card), matchedCount, page: selectedPage, pageCount, hasPrevious: selectedPage > 1, hasNext: selectedPage < pageCount })
  },

  onTabTap(event) {
    const value = event.currentTarget.dataset.value
    if (!MENU_TABS.includes(value)) return
    this.setData({ activeTab: value })
    this.filterFoods()
  },

  onCuisineGroupTap(event) {
    const value = event.currentTarget.dataset.value
    if (!CUISINE_GROUPS.includes(value)) return
    this.setData({ activeCuisineGroup: value })
    this.filterFoods()
  },

  onSearchInput(event) {
    this.setData({ searchText: String(event.detail.value || '').slice(0, 100) })
    this.filterFoods()
  },

  onClearSearch() { this.setData({ searchText: '', activeTab: '全部', activeCuisineGroup: '全部' }); this.filterFoods() },
  onPreviousPage() { if (this.data.hasPrevious) this.filterFoods(this.data.page - 1) },
  onNextPage() { if (this.data.hasNext) this.filterFoods(this.data.page + 1) },
  onConnect() { return this.refreshCatalog(true) },
  onRefresh() { return this.refreshCatalog(true) },

  onPullDownRefresh() {
    const requestId = this._requestId || 0
    const task = Promise.resolve().then(() => canRefreshAutomatically(api.captureContext()) ? this.refreshCatalog(false) : undefined)
      .catch(error => { if (this._visible !== false && requestId === (this._requestId || 0)) this.setData({ error: compact(error.message || '暂时无法读取菜谱，请稍后重试', 180) }) })
    return task.finally(() => { if (wx.stopPullDownRefresh) wx.stopPullDownRefresh() })
  },

  async refreshCatalog(explicit) {
    if (this.data.loading && contextMatches(this._catalogContext)) return
    let context
    const requestId = this._requestId = (this._requestId || 0) + 1
    this.setData({ loading: true, error: '' })
    const current = () => this._visible !== false && requestId === this._requestId
    try {
      if (!api.getSession()) { this.setData({ loggedIn: false }); if (explicit) this.onLogin(); return }
      context = api.captureContext()
      api.assertContext(context)
      // Manual refresh can use a still-active token in its last minute.
      // Authentication remains the login page's responsibility.
      const result = await syncRecipeCatalog({ automatic: !explicit })
      api.assertContext(context)
      if (!current()) return
      if (result) this.loadCatalog({ fresh: true })
    } catch (error) {
      if (!current()) return
      if (!context) { this.setData({ error: compact(error.message || '暂时无法读取登录状态，请稍后重试', 180) }); return }
      try {
        if (!contextMatches(context)) {
          this.setData({ activeTab: '全部', searchText: '', error: '' })
          this.loadCatalog()
          return
        }
        this.loadCatalog({ offline: true })
      } catch (_) { /* Preserve the original error if local state cannot be read. */ }
      this.setData({ error: compact(error.message || '暂时无法同步菜谱，请稍后重试', 180) })
    } finally {
      if (current()) this.setData({ loading: false })
    }
  },

  onDetail(event) {
    if (!contextMatches(this._catalogContext)) {
      this.loadCatalog()
      wx.showToast({ title: '连接已改变，请重新选择菜谱', icon: 'none' })
      return
    }
    const id = Number(event.currentTarget.dataset.id)
    if (!Number.isInteger(id) || !(this._foods || []).some(food => food.recipeId === id)) return
    wx.navigateTo({ url: `/pages/recipe-detail/recipe-detail?id=${id}` })
  },

  onLogin() { wx.navigateTo({ url: '/pages/login/login' }) },

  onExportLegacy() {
    // Serialization occurs only after the user clicks. No legacy records are
    // uploaded, merged into the catalog, edited, or removed.
    const saved = key => {
      const value = wx.getStorageSync(key)
      return value === undefined ? null : value
    }
    const backup = { version: 1, exportedAt: new Date().toISOString(), customFoods: saved(KEYS.customFoods), builtInOverrides: saved(KEYS.builtInOverrides), excludedFoods: saved(KEYS.excludedFoods) }
    wx.setClipboardData({
      data: JSON.stringify(backup, null, 2),
      success() { wx.showToast({ title: '旧版数据备份已复制', icon: 'none' }) },
      fail() { wx.showToast({ title: '备份复制失败，请重试', icon: 'none' }) }
    })
  }
})
