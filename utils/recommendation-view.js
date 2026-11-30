const labels = { cf: '协同偏好', content: '内容匹配', ingredientFit: '食材匹配', popularity: '群体热门', random: '随机值' }
const algorithmNames = { 'Hybrid-UserCF': '混合推荐 · 协同过滤已启用', 'Content-ColdStart': '内容冷启动', 'Random-Exploration': '随机探索 · 暂无匹配信号', UserCF: '协同过滤', 'Popularity-Fallback': '热门回退 · 暂无协同条件', popularity: '热门推荐', random: '随机基线' }
function explainItem(item, weights = {}) {
  const total = Object.values(item.contributions || {}).reduce((sum, n) => sum + n, 0)
  return { ...item, scoreText: Number(item.score || 0).toFixed(4), expanded: false,
    scoreRows: Object.keys(labels).filter(key => weights[key] > 0).map(key => {
      const contribution = Number((item.contributions || {})[key] || 0)
      return { key, label: labels[key], raw: Number((item.components || {})[key] || 0).toFixed(3), weight: weights[key], contribution: contribution.toFixed(4), width: total > 0 ? Math.min(100, contribution / total * 100) : 0 }
    }) }
}
function columnView(column) { return { ...column, algorithmText: algorithmNames[column.algorithm] || column.algorithm, items: column.items.map(item => explainItem(item,column.weights)) } }
function changes(before, after, limit) {
  if (!before) return []
  const old = new Map(before.items.map(item => [item.id,item])), current = new Map(after.items.map(item => [item.id,item]))
  return [...new Set([...current.keys(), ...old.keys()])].map(id => {
    const a = old.get(id), b = current.get(id)
    return { id, name: (b || a).name, before: a ? `第${a.rank}名` : `未进前${limit}`, after: b ? `第${b.rank}名` : `离开前${limit}`,
      change: !a ? '新进入' : !b ? '移出' : a.rank > b.rank ? `↑ ${a.rank - b.rank}` : a.rank < b.rank ? `↓ ${b.rank - a.rank}` : '未变' }
  })
}
module.exports = { explainItem, columnView, changes, algorithmNames }
