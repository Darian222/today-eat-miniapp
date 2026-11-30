const api = require('../../utils/api.js')
const view = require('../../utils/recommendation-view.js')
Page({
  data: { source: 'sandbox', scenario: 'warm', busy: false, error: '', report: null, columns: [], selected: 3, current: null,
    previous: null, differences: [], feedback: [], cuisineIndex: 0, cuisines: ['全部菜系'], timeIndex: 0, times: ['不限用时','20分钟内','30分钟内','60分钟内'], feedbackNote: '', showFilters: false },
  onLoad() { this.load() },
  onShow() { if (this.clearStaleReport()) this.load() },
  clearStaleReport() {
    if (!this._reportContext) return false
    try { api.assertContext(this._reportContext); return false }
    catch (error) {
      this.setData({ report: null, columns: [], current: null, previous: null, differences: [], feedback: [], feedbackNote: '', cuisines: ['全部菜系'], cuisineIndex: 0 })
      return true
    }
  },
  async load(previous = null) {
    if (this.data.busy) return
    const context = api.captureContext()
    if (this.clearStaleReport()) previous = null
    this.setData({ busy: true, error: '' })
    try {
      const selectedCuisine = this.data.cuisineIndex ? this.data.cuisines[this.data.cuisineIndex] : ''
      const meta = await api.request('/api/meta')
      api.assertContext(context)
      const cuisines = ['全部菜系', ...meta.cuisines]
      if (selectedCuisine && !meta.cuisines.includes(selectedCuisine)) throw new Error('菜系选项已更新，请重新选择')
      this.setData({ cuisines, cuisineIndex: selectedCuisine ? cuisines.indexOf(selectedCuisine) : 0 })
      const filters = {}
      if (this.data.cuisineIndex) filters.cuisine = this.data.cuisines[this.data.cuisineIndex]
      if (this.data.timeIndex) filters.maxTime = [0,20,30,60][this.data.timeIndex]
      const report = await api.request('/api/recommendations/compare', { method: 'POST', data: {
        source: this.data.source, filters, limit: 5, seed: 2026,
        ...(this.data.source === 'sandbox' ? { scenario: this.data.scenario, feedback: this.data.feedback } : {})
      } })
      api.assertContext(context)
      const columns = report.columns.map(view.columnView), current = columns[this.data.selected]
      this._reportContext = context
      this.setData({ report, columns, current, previous, differences: view.changes(previous && previous[this.data.selected],current,report.limit) })
    } catch (error) { this.setData({ error: error.message, report: null, current: null, columns: [] }) }
    finally { this.setData({ busy: false }) }
  },
  onAlgorithm(event) {
    const selected = Number(event.currentTarget.dataset.index), current = this.data.columns[selected]
    if (!current || this.data.busy) return
    this.setData({ selected, current, differences: view.changes(this.data.previous && this.data.previous[selected],current,this.data.report.limit) })
  },
  onSource(event) { if (this.data.busy) return; this.setData({ source: event.currentTarget.dataset.source, feedback: [], feedbackNote: '', previous: null }); this.load() },
  onScenario(event) { if (this.data.busy) return; this.setData({ scenario: event.currentTarget.dataset.scenario, feedback: [], feedbackNote: '' }); this.load() },
  onCuisine(event) { if (this.data.busy) return; this.setData({ cuisineIndex: Number(event.detail.value) }); this.load() },
  onTime(event) { if (this.data.busy) return; this.setData({ timeIndex: Number(event.detail.value) }); this.load() },
  onRefresh() { this.load() },
  onToggleFilters() { if (!this.data.busy) this.setData({ showFilters: !this.data.showFilters }) },
  onReset() { if (this.data.busy) return; this.setData({ feedback: [], feedbackNote: '' }); this.load() },
  onExplain(event) { if (this.data.busy || !this.data.current) return; const id = Number(event.currentTarget.dataset.id); this.setData({ current: { ...this.data.current, items: this.data.current.items.map(item => item.id === id ? { ...item, expanded: !item.expanded } : item) } }) },
  async onFeedback(event) {
    if (this.data.busy || !this.data.current) return
    if (this.clearStaleReport()) { wx.showToast({ title: '服务地址已改变，请刷新推荐', icon: 'none' }); return }
    if (!this._reportContext) return
    const recipeId = Number(event.currentTarget.dataset.id), type = event.currentTarget.dataset.type, value = type === 'rate' ? 5 : 1
    if (!this.data.current.items.some(item => Number(item.id) === recipeId)) return
    const before = this.data.columns
    const context = this._reportContext
    if (this.data.source === 'sandbox') {
      if (this.data.feedback.length >= 50) { wx.showToast({ title: '请重置沙盒后继续', icon: 'none' }); return }
      this.setData({ feedback: [...this.data.feedback,{ recipeId,type,value }], feedbackNote: '本次反馈仅在教学沙盒中生效，没有写入你的账号。' })
      await this.load(before)
    } else {
      this.setData({ busy: true })
      try {
        const result = await new Promise(resolve => wx.showModal({ title: '保存真实反馈？', content: '这会保存到你当前登录的账号，并参与后续真实推荐。算法对比本身不会写入数据。', success: resolve, fail: () => resolve({ confirm: false }) }))
        api.assertContext(context)
        if (!result.confirm) return
        await api.behavior(recipeId,type,value)
        api.assertContext(context)
        this.setData({ busy: false, feedbackNote: '已保存你主动提交的真实反馈，下面比较本次操作前后的前5名。' })
        await this.load(before)
      } catch (error) { api.showError(error) }
      finally { this.setData({ busy: false }) }
    }
  },
  onProfile() { wx.navigateTo({ url: '/pages/cloud-profile/cloud-profile' }) }
})
