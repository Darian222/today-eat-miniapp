(() => {
  const get = id => document.getElementById(id)
  const make = (tag,text,className) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node }
  const names = { 'Hybrid-UserCF': '混合推荐 · 协同已启用', 'Content-ColdStart': '内容冷启动', 'Random-Exploration': '随机探索 · 暂无匹配信号', UserCF: '协同过滤', 'Popularity-Fallback': '热门回退 · 协同条件不足', popularity: '热门推荐', random: '随机基线' }
  const parts = { cf: '协同偏好', content: '内容匹配', ingredientFit: '食材匹配', popularity: '群体热门', random: '随机值' }
  let report = null, previous = null, feedback = [], busy = false, sequence = 0
  function sourceFields() { const sandbox = get('lab-source').value === 'sandbox'; get('lab-scenario-field').hidden = !sandbox; get('lab-user-field').hidden = sandbox }
  function waiting(value) { busy = value; for (const node of get('lab-section').querySelectorAll('button,input,select')) node.disabled = value; get('lab-run').textContent = value ? '正在核对同一份候选…' : '同条件比较四种算法' }
  function clear() {
    sequence++; report = null; previous = null; feedback = []; waiting(false)
    for (const id of ['lab-columns','lab-metrics','lab-changes']) get(id).replaceChildren()
    get('lab-changes').hidden = true; get('lab-user-id').value = ''
    get('lab-form').reset(); sourceFields()
    get('lab-notice').textContent = '登录管理员后可进行只读比较。沙盒合成数据不作为论文真实效果证据。'
  }
  function renderChanges() {
    const container = get('lab-changes'); container.replaceChildren(); container.hidden = !previous
    if (!previous) return
    container.append(make('h3','一次模拟反馈，改变了哪些排名？'),make('p','只比较前5名的变化，不代表算法效果提升。','muted'))
    for (const column of report.columns) {
      const old = previous.columns.find(value => value.key === column.key), older = new Map(old.items.map(item => [item.id,item])), current = new Map(column.items.map(item => [item.id,item]))
      const group = make('div',undefined,'lab-change-group'); group.append(make('h4',column.label))
      for (const id of new Set([...current.keys(),...older.keys()])) {
        const a = older.get(id), b = current.get(id), row = make('div',undefined,'lab-change-row')
        row.append(make('span',(b || a).name),make('span',`${a ? '第'+a.rank+'名' : '未进前5'} → ${b ? '第'+b.rank+'名' : '离开前5'}`),make('span',!a ? '新进入' : !b ? '移出' : a.rank > b.rank ? '↑ '+(a.rank-b.rank) : a.rank < b.rank ? '↓ '+(b.rank-a.rank) : '未变'))
        group.append(row)
      }
      container.append(group)
    }
  }
  function render() {
    const sample = report.columns[3]
    get('lab-notice').textContent = `${report.dataLabel}。${report.warning} 固定随机种子：${report.seed}；本轮模拟操作 ${report.source === 'sandbox' ? feedback.length : 0} 次。`
    get('lab-metrics').replaceChildren()
    for (const [label,value] of [['库内菜谱',sample.diagnostics.catalogCount],['合格候选',sample.totalCandidates],['正相似用户',sample.neighborCount],['已反馈菜谱',sample.behaviorRecipeCount]]) { const metric = make('div'); metric.append(make('strong',String(value)),make('span',label)); get('lab-metrics').append(metric) }
    get('lab-columns').replaceChildren()
    for (const column of report.columns) {
      const panel = make('article',undefined,'card lab-column'); panel.dataset.algorithm = column.key
      panel.append(make('h3',column.label),make('p',names[column.algorithm] || column.algorithm,'lab-algorithm'),make('p',column.notice,'muted'))
      if (!column.items.length) panel.append(make('p','没有满足全部条件的菜谱。','muted'))
      for (const item of column.items) {
        const card = make('section',undefined,'lab-item'); card.dataset.recipeId = item.id
        card.append(make('strong',`${item.rank}. ${item.emoji} ${item.name}`),make('p',`${item.cuisine} · ${item.cookingTime}分钟`,'muted'),make('p',item.reason,'lab-reason'),make('div',`排序分数 ${item.score.toFixed(4)}`,'lab-item-score'))
        const details = make('details',undefined,'lab-calculation'); details.append(make('summary','核对分数组成（不是喜欢概率）'))
        const total = Object.values(item.contributions).reduce((sum,value) => sum+value,0)
        for (const [key,label] of Object.entries(parts)) if (column.weights[key]) {
          const part = make('div',undefined,'lab-score-part'), track = make('div',undefined,'lab-score-track'), bar = make('div')
          bar.style.width = `${total > 0 ? Math.min(100,item.contributions[key]/total*100) : 0}%`
          track.append(bar); part.append(make('span',`${label} ${item.components[key].toFixed(3)} × ${column.weights[key]} = ${item.contributions[key].toFixed(4)}`),track); details.append(part)
        }
        card.append(details)
        if (report.source === 'sandbox') {
          const actions = make('div',undefined,'lab-feedback-actions')
          for (const [type,label,value] of [['favorite','模拟收藏',1],['rate','模拟5星',5],['dislike','模拟不喜欢',1]]) {
            const button = make('button',label,'quiet small'); button.type = 'button'; button.dataset.feedbackType = type
            button.addEventListener('click',() => { if (busy) return; if (feedback.length >= 50) { get('lab-notice').textContent = '请重置沙盒后继续，最多模拟50次反馈。'; return } feedback.push({ recipeId:item.id,type,value }); run(true) })
            actions.append(button)
          }
          card.append(actions)
        }
        panel.append(card)
      }
      get('lab-columns').append(panel)
    }
    renderChanges()
  }
  async function run(compareBefore = false) {
    if (busy) return
    const requestId = ++sequence, snapshot = report
    waiting(true)
    try {
      const source = get('lab-source').value, filters = {}
      if (get('lab-cuisine').value) filters.cuisine = get('lab-cuisine').value
      if (get('lab-time').value) filters.maxTime = Number(get('lab-time').value)
      const result = await api('experiments/compare','POST',{source,filters,seed:2026,limit:5,
        ...(source === 'sandbox' ? {scenario:get('lab-scenario').value,feedback} : {userId:Number(get('lab-user-id').value)})})
      if (requestId !== sequence) return
      report = result; previous = compareBefore ? snapshot : null; render()
    } catch (error) { if (requestId === sequence) { get('lab-notice').textContent = error.message; get('lab-columns').replaceChildren(); get('lab-metrics').replaceChildren(); get('lab-changes').hidden = true; report = null; previous = null } }
    finally { if (requestId === sequence) waiting(false) }
  }
  get('lab-form').addEventListener('submit',event => { event.preventDefault(); run() })
  get('lab-source').addEventListener('change',() => { feedback = []; sourceFields(); if (get('lab-source').value === 'sandbox' || get('lab-user-id').value) run(); else { report = null; previous = null; get('lab-columns').replaceChildren(); get('lab-metrics').replaceChildren(); get('lab-changes').hidden = true; get('lab-notice').textContent = '填写当前小程序的非模拟账号编号，再点击比较。真实对比只读，管理员不能替该用户提交反馈。' } })
  for (const id of ['lab-scenario','lab-cuisine','lab-time']) get(id).addEventListener('change',() => { feedback = []; run() })
  get('lab-reset').addEventListener('click',() => { if (busy) return; feedback = []; run() })
  window.recipeLab = { load: () => run(), clear }
  sourceFields()
})()
