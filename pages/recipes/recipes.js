const HOME_MODE_REQUEST_KEY = 'today-eat-what-home-mode-request-v1'
const MENU_SEARCH_REQUEST_KEY = 'today-eat-what-menu-search-request-v1'

// Keep old shared/development paths working without maintaining another
// recommendation list or requesting a second set of recommendations.
Page({
  data: { redirectError: false, destination: '首页推荐' },

  onLoad(query = {}) {
    this._query = query
    this.redirect()
  },

  redirect() {
    const query = this._query || {}
    const catalog = query.mode === 'catalog' || Object.prototype.hasOwnProperty.call(query, 'keyword')
    if (catalog) {
      wx.setStorageSync(MENU_SEARCH_REQUEST_KEY, { keyword: String(query.keyword || '').slice(0, 100) })
    } else {
      wx.setStorageSync(HOME_MODE_REQUEST_KEY, 'preference')
    }
    this.setData({ redirectError: false, destination: catalog ? '菜谱菜单' : '首页推荐' })
    wx.switchTab({
      url: catalog ? '/pages/menu/menu' : '/pages/index/index',
      fail: () => this.setData({ redirectError: true })
    })
  },

  onRetry() { this.redirect() }
})
