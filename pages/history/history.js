const { KEYS, readArray, writeStorage } = require('../../utils/storage.js')
const { calculateStats, calculatePeriodStats, decorateHistory, getRangeHistory } = require('../../utils/statistics.js')

function pad(value) {
  return String(value).padStart(2, '0')
}

function toDateValue(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function getMonthStartValue(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-01`
}

function createEmptyPeriodStats() {
  return {
    count: 0,
    spend: 0,
    spendText: '0.00',
    pendingAmountCount: 0,
    topCategory: '暂无'
  }
}

Page({
  data: {
    history: [],
    queryRecords: [],
    stats: {
      weekCount: 0,
      topCategory: '暂无',
      actualSpend: 0,
      actualSpendText: '0.00',
      pendingAmountCount: 0,
      monthCount: 0,
      monthSpend: 0,
      monthSpendText: '0.00',
      monthPendingAmountCount: 0,
      yearCount: 0,
      yearSpend: 0,
      yearSpendText: '0.00',
      yearPendingAmountCount: 0,
      streak: 0
    },
    queryStartDate: '',
    queryEndDate: '',
    queryStats: createEmptyPeriodStats(),
    querySummary: '',
    editingAmountId: '',
    amountInput: ''
  },

  onLoad() {
    this.resetQueryDates()
  },

  onShow() {
    this.loadHistory()
  },

  resetQueryDates() {
    const now = new Date()
    this.setData({
      queryStartDate: getMonthStartValue(now),
      queryEndDate: toDateValue(now)
    })
  },

  loadHistory() {
    const history = readArray(KEYS.history)
    const decorated = decorateHistory(history)
    this.setData({
      history: decorated,
      stats: calculateStats(history)
    })
    this.updateQuery(history)
  },

  updateQuery(history = readArray(KEYS.history)) {
    const { queryStartDate, queryEndDate } = this.data
    if (!queryStartDate || !queryEndDate) return
    if (new Date(`${queryStartDate}T00:00:00`) > new Date(`${queryEndDate}T00:00:00`)) {
      this.setData({
        queryRecords: [],
        queryStats: createEmptyPeriodStats(),
        querySummary: '开始日期不能晚于结束日期'
      })
      return
    }
    const records = getRangeHistory(history, queryStartDate, queryEndDate)
    this.setData({
      queryRecords: decorateHistory(records),
      queryStats: calculatePeriodStats(records),
      querySummary: `${queryStartDate} 至 ${queryEndDate}`
    })
  },

  onQueryStartChange(e) {
    this.setData({ queryStartDate: e.detail.value }, () => this.updateQuery())
  },

  onQueryEndChange(e) {
    this.setData({ queryEndDate: e.detail.value }, () => this.updateQuery())
  },

  onQueryThisMonth() {
    const now = new Date()
    this.setData({
      queryStartDate: getMonthStartValue(now),
      queryEndDate: toDateValue(now)
    }, () => this.updateQuery())
  },

  onQueryThisYear() {
    const now = new Date()
    this.setData({
      queryStartDate: `${now.getFullYear()}-01-01`,
      queryEndDate: toDateValue(now)
    }, () => this.updateQuery())
  },

  onDeleteRecord(e) {
    const id = e.currentTarget.dataset.id
    wx.showModal({
      title: '删除这条记录？',
      content: '删除后，消费统计和连续打卡会同步更新。',
      success: ({ confirm }) => {
        if (!confirm) return
        const history = readArray(KEYS.history).filter(item => item.id !== id)
        writeStorage(KEYS.history, history)
        if (this.data.editingAmountId === id) this.cancelAmountEdit()
        this.loadHistory()
      }
    })
  },

  onEditAmount(e) {
    const id = e.currentTarget.dataset.id
    const record = this.data.history.find(item => item.id === id)
    if (!record) return
    this.setData({
      editingAmountId: id,
      amountInput: record.hasAmount ? String(record.amount) : ''
    })
  },

  onAmountInput(e) {
    this.setData({ amountInput: e.detail.value })
  },

  onSaveAmount() {
    const raw = String(this.data.amountInput).trim()
    if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
      wx.showToast({ title: '请输入正确金额，最多两位小数', icon: 'none' })
      return
    }
    const amount = Math.round(Number(raw) * 100) / 100
    if (amount > 999999) {
      wx.showToast({ title: '金额超出可记录范围', icon: 'none' })
      return
    }
    const history = readArray(KEYS.history).map(item => item.id === this.data.editingAmountId
      ? { ...item, amount, amountUpdatedAt: new Date().toISOString() }
      : item)
    writeStorage(KEYS.history, history)
    this.cancelAmountEdit()
    this.loadHistory()
    wx.showToast({ title: '实际金额已保存', icon: 'success' })
  },

  onCancelAmount() {
    this.cancelAmountEdit()
  },

  cancelAmountEdit() {
    this.setData({ editingAmountId: '', amountInput: '' })
  },

  onClearHistory() {
    if (!this.data.history.length) return
    wx.showModal({
      title: '清空所有记录？',
      content: '饮食记录和统计数据将被清空，此操作不可撤销。',
      confirmColor: '#D95738',
      success: ({ confirm }) => {
        if (!confirm) return
        writeStorage(KEYS.history, [])
        this.cancelAmountEdit()
        this.loadHistory()
        wx.showToast({ title: '已清空', icon: 'success' })
      }
    })
  },

  onGoRecommend() {
    wx.switchTab({ url: '/pages/index/index' })
  }
})
