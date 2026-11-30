const { startOfDay, startOfWeek, dayDifference, formatDateLabel } = require('./storage.js')

function getRecordDate(item) {
  return startOfDay(item.confirmedAt || `${item.dateKey}T00:00:00`)
}

function getStartOfMonth(now = new Date()) {
  const date = startOfDay(now)
  date.setDate(1)
  return date
}

function getStartOfYear(now = new Date()) {
  const date = startOfDay(now)
  date.setMonth(0, 1)
  return date
}

function isCompletedAmount(item) {
  return item.amount !== null && item.amount !== undefined && item.amount !== '' && Number.isFinite(Number(item.amount))
}

function formatMoney(value) {
  return (Math.round(Number(value || 0) * 100) / 100).toFixed(2)
}

function getWeekHistory(history, now = new Date()) {
  const start = startOfWeek(now)
  return history.filter(item => getRecordDate(item) >= start)
}

function getMonthHistory(history, now = new Date()) {
  const start = getStartOfMonth(now)
  return history.filter(item => getRecordDate(item) >= start)
}

function getYearHistory(history, now = new Date()) {
  const start = getStartOfYear(now)
  return history.filter(item => getRecordDate(item) >= start)
}

function getRangeHistory(history, startDate, endDate) {
  const start = startOfDay(`${startDate}T00:00:00`)
  const end = startOfDay(`${endDate}T00:00:00`)
  return history.filter(item => {
    const date = getRecordDate(item)
    return date >= start && date <= end
  })
}

function getTopCategory(history) {
  if (!history.length) return '暂无'
  const counts = history.reduce((map, item) => {
    map[item.category] = (map[item.category] || 0) + 1
    return map
  }, {})
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0]
}

function getStreak(history, now = new Date()) {
  if (!history.length) return 0
  const days = new Set(history.map(item => item.dateKey))
  let cursor = startOfDay(now)
  const todayKey = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`
  if (!days.has(todayKey)) cursor.setDate(cursor.getDate() - 1)
  let streak = 0
  while (true) {
    const key = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`
    if (!days.has(key)) break
    streak += 1
    cursor.setDate(cursor.getDate() - 1)
  }
  return streak
}

function calculateStats(history, now = new Date()) {
  const week = getWeekHistory(history, now)
  const month = getMonthHistory(history, now)
  const year = getYearHistory(history, now)
  const weekStats = calculatePeriodStats(week)
  const monthStats = calculatePeriodStats(month)
  const yearStats = calculatePeriodStats(year)
  return {
    weekCount: week.length,
    topCategory: getTopCategory(week),
    actualSpend: weekStats.spend,
    actualSpendText: weekStats.spendText,
    pendingAmountCount: weekStats.pendingAmountCount,
    monthCount: month.length,
    monthSpend: monthStats.spend,
    monthSpendText: monthStats.spendText,
    monthPendingAmountCount: monthStats.pendingAmountCount,
    yearCount: year.length,
    yearSpend: yearStats.spend,
    yearSpendText: yearStats.spendText,
    yearPendingAmountCount: yearStats.pendingAmountCount,
    streak: getStreak(history, now)
  }
}

function calculatePeriodStats(history) {
  const completed = history.filter(isCompletedAmount)
  const spend = completed.reduce((sum, item) => sum + Number(item.amount), 0)
  return {
    count: history.length,
    spend: Math.round(spend * 100) / 100,
    spendText: formatMoney(spend),
    pendingAmountCount: history.length - completed.length,
    topCategory: getTopCategory(history)
  }
}

function decorateHistory(history, now = new Date()) {
  return history
    .slice()
    .sort((a, b) => new Date(b.confirmedAt) - new Date(a.confirmedAt))
    .map(item => {
      const confirmedAt = new Date(item.confirmedAt)
      return {
        ...item,
        hasAmount: item.amount !== null && item.amount !== undefined && item.amount !== '' && Number.isFinite(Number(item.amount)),
        amountText: isCompletedAmount(item) ? formatMoney(item.amount) : '',
        dateLabel: formatDateLabel(item.dateKey, now),
        timeLabel: `${String(confirmedAt.getHours()).padStart(2, '0')}:${String(confirmedAt.getMinutes()).padStart(2, '0')}`
      }
    })
}

module.exports = {
  getWeekHistory,
  getMonthHistory,
  getYearHistory,
  getRangeHistory,
  getTopCategory,
  getStreak,
  calculateStats,
  calculatePeriodStats,
  decorateHistory,
  dayDifference
}
