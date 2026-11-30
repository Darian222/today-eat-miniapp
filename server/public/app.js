let token = ''
let recipes = []
let cuisineNames = []
let trashRecipes = []
let pendingRecipeNames = []
let editingCandidateId = null
let libraryView = 'active'
let recipePage = 1
let recipePageSize = 10
let recipePagingKey = ''
let recipeCategory = '全部'
let selectedRecipes = new Set()
let recipeBusy = false
let libraryLoading = false
let libraryRequest = 0
let workspaceEpoch = 0
let refreshRequest = 0
let editingId = null
let saving = false
let recipeReadiness = null
let recipeReadinessById = new Map()
let recipeReadinessLoading = false
let recipeReadinessError = ''
let nutritionDraftApplied = false
let nutritionReferences = []
let nutritionEstimatePreview = null
let nutritionEstimateRequest = 0
let nutritionEstimateBusy = false
let users = []
let usersPage = 1
let usersTotal = 0
let selectedUserId = null
let behaviorPage = 1
let usersRequest = 0
let detailRequest = 0
const userPageSize = 20
const $ = id => document.getElementById(id)
const form = $('recipe-form')
const nutritionKeys = ['energyKcal', 'proteinG', 'fatG', 'carbsG', 'fiberG', 'sodiumMg']
const { CATEGORIES, READINESS_FILTERS, matchesReadiness, classifyRecipe, filterRecipes: baseFilterRecipes, categoryCounts: baseCategoryCounts, cuisineCounts: baseCuisineCounts } = window.recipeLibraryTools
const adminPages = [...document.querySelectorAll('[data-admin-page]')]
const adminLinks = [...document.querySelectorAll('nav .nav')]
const defaultAdminPage = '#library-section'
function showAdminPage(hash, { focus = false } = {}) {
  const current = adminLinks.find(link => link.getAttribute('href') === hash) || adminLinks.find(link => link.getAttribute('href') === defaultAdminPage)
  const target = current.getAttribute('href')
  for (const page of adminPages) page.hidden = `#${page.dataset.adminPage}` !== target
  for (const link of adminLinks) {
    link.classList.toggle('active', link === current)
    if (link === current) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  $('page-title').textContent = current.textContent
  document.title = `${current.textContent} · 今天吃食后台`
  if (focus) {
    $('page-title').focus({ preventScroll: true })
    window.scrollTo({ top: 0, behavior: 'instant' })
  }
}
function navigateAdminPage(hash, { replace = false, focus = true } = {}) {
  const url = new URL(window.location.href)
  url.hash = hash
  if (window.location.hash !== hash) window.history[replace ? 'replaceState' : 'pushState'](null, '', url)
  showAdminPage(hash, { focus })
}
for (const link of adminLinks) link.addEventListener('click', event => {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  navigateAdminPage(link.getAttribute('href'))
})
document.querySelector('.skip-link').addEventListener('click', event => {
  event.preventDefault()
  showAdminPage(document.querySelector('nav .nav.active').getAttribute('href'), { focus: true })
})
window.addEventListener('popstate', () => showAdminPage(window.location.hash, { focus: true }))
window.addEventListener('hashchange', () => showAdminPage(window.location.hash, { focus: true }))
showAdminPage(window.location.hash)
function status(message, error = false) { $('status').textContent = message; $('status').setAttribute('role', error ? 'alert' : 'status') }
async function api(route, method = 'GET', data) {
  const requestToken = token
  const requestEpoch = workspaceEpoch
  if (!requestToken) throw new Error('请先使用管理员口令登录')
  const response = await fetch(`/api/admin/${route}`, { method, headers: { Authorization: `Bearer ${requestToken}`, 'Content-Type': 'application/json' }, ...(data ? { body: JSON.stringify(data) } : {}) })
  const result = await response.json()
  if (token !== requestToken || requestEpoch !== workspaceEpoch) throw new Error('管理会话已结束，请重新登录')
  if (response.status === 401) { clearWorkspace(); status(result.message || '管理员口令不正确', true) }
  if (!response.ok) throw new Error(result.message || '请求失败')
  return result
}
function element(tag, text, className) { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (className) el.className = className; return el }
const loginTypeLabel = type => ({ wechat: '微信用户', guest: '访客调试', demo: '模拟用户 · 非真实' })[type] || type
function dateText(value) { return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '尚未记录（更新后登录才记录）' }
function resetUserDetail() {
  selectedUserId = null; behaviorPage = 1; detailRequest++
  $('user-detail').removeAttribute('data-user-id')
  $('user-detail').replaceChildren(element('p', '选择一位用户查看资料。用户数据只读，不提供修改其他用户偏好或删除账号的入口。', 'muted'))
  $('behavior-pager').hidden = true
}
function clearWorkspace() {
  token = ''; recipes = []; cuisineNames = []; trashRecipes = []; pendingRecipeNames = []; users = []; editingId = null; editingCandidateId = null; usersRequest++; workspaceEpoch++; refreshRequest++; libraryRequest++
  libraryView = 'active'; recipeCategory = '全部'; selectedRecipes.clear(); recipeBusy = false; saving = false; libraryLoading = false
  recipePage = 1; recipePageSize = 10; recipePagingKey = ''
  recipeReadiness = null; recipeReadinessById = new Map(); recipeReadinessLoading = false; recipeReadinessError = ''
  $('recipe-readiness-scope').value = 'enabled'
  renderRecipeReadinessDetails(null)
  nutritionReferences = []
  resetUserDetail(); form.reset()
  for (const id of ['stats','recipes','users-list','mode-notice','count','users-count']) $(id).replaceChildren()
  $('token').value = ''; $('workspace').hidden = true; $('login').hidden = false; $('logout').hidden = true
  navigateAdminPage(defaultAdminPage, { replace: true, focus: false })
  $('trash-count').textContent = '0'
  $('pending-name-count').textContent = '0'; $('recipe-name-search').value = ''
  fillCuisineChoices(form.elements.namedItem('cuisine'), { selected: '' })
  fillCuisineChoices($('lab-cuisine'), { includeAll: true, selected: '' })
  renderCuisineEvidence(null)
  resetRecipeFilters(); renderRecipes()
  window.recipeLab?.clear()
}
function renderUsers() {
  $('users-list').replaceChildren()
  $('users-count').textContent = `· ${usersTotal}`
  $('users-empty').hidden = users.length > 0
  $('users-page').textContent = `第 ${usersPage} / ${Math.max(1, Math.ceil(usersTotal / userPageSize))} 页`
  $('users-prev').disabled = usersPage <= 1
  $('users-next').disabled = usersPage * userPageSize >= usersTotal
  for (const user of users) {
    const button = element('button', undefined, `user-item${user.id === selectedUserId ? ' selected' : ''}`)
    button.type = 'button'; button.dataset.userId = user.id
    button.setAttribute('aria-pressed', String(user.id === selectedUserId))
    button.append(element('strong', `${user.nickname} · #${user.id}`), element('span', `${loginTypeLabel(user.loginType)} · ${user.behaviorCount} 条反馈`), element('small', `最近登录：${dateText(user.lastLoginAt)}`))
    button.addEventListener('click', () => loadUserDetail(user.id).catch(error => status(error.message, true)))
    $('users-list').append(button)
  }
}
async function loadUsers(page = usersPage) {
  const requestId = ++usersRequest
  const params = new URLSearchParams({ keyword: $('user-search').value.trim(), type: $('user-type').value, page, pageSize: userPageSize })
  const data = await api(`users?${params}`)
  if (requestId !== usersRequest) return
  users = data.items; usersPage = data.page; usersTotal = data.total
  if (!users.length && usersPage > 1) return loadUsers(Math.max(1, Math.ceil(usersTotal / userPageSize)))
  renderUsers()
}
function behaviorText(item) {
  if (item.type === 'rate') return `评分 ${item.value} 星`
  if (item.type === 'favorite') return item.value ? '收藏' : '取消收藏'
  if (item.type === 'dislike') return item.value ? '不喜欢' : '恢复推荐'
  return { view: '浏览', cook: '制作' }[item.type] || item.type
}
async function loadUserDetail(id, page = 1) {
  const requestId = ++detailRequest
  const detail = await api(`users/${id}?page=${page}&pageSize=${userPageSize}`)
  if (requestId !== detailRequest) return
  selectedUserId = id; behaviorPage = detail.behaviors.page; renderUsers()
  const { user, preference, behaviors } = detail
  const profile = element('dl', undefined, 'user-profile')
  const spicy = ['不辣','微辣','中辣','不限辣度']
  const fields = [
    ['账号', `${user.nickname} · #${user.id}`], ['账号类型', loginTypeLabel(user.loginType)],
    ['注册时间', dateText(user.createdAt)], ['最近登录', dateText(user.lastLoginAt)],
    ['菜系偏好', preference.cuisines.join('、') || '不限'], ['辣度上限', spicy[preference.maxSpicy]],
    ['饮食类型', preference.dietType], ['用餐人数', `${preference.people} 人`],
    ['主动填写的忌口', preference.allergies.join('、') || '未填写'], ['制作去重', `${preference.avoidDays} 天`],
    ['累计反馈', `${user.behaviorCount} 条（含撤销操作）`], ['推荐曝光', `${detail.recommendationCount} 条`]
  ]
  for (const [label, value] of fields) { const row = element('div'); row.append(element('dt', label), element('dd', value)); profile.append(row) }
  const events = element('div', undefined, 'user-events')
  for (const item of behaviors.items) {
    const event = element('article', undefined, 'user-event')
    event.append(element('strong', item.recipeName), element('span', `${behaviorText(item)}${item.recipeDeleted ? ' · 菜谱已删除' : item.recipeEnabled ? '' : ' · 菜谱已下架'}`), element('small', dateText(item.createdAt)))
    events.append(event)
  }
  if (!behaviors.items.length) events.append(element('p', '这位用户还没有菜谱使用记录。', 'muted'))
  $('user-detail').dataset.userId = user.id
  $('user-detail').replaceChildren(profile, element('h4', '菜谱反馈明细'), events)
  $('behavior-pager').hidden = false
  $('behavior-page').textContent = `第 ${behaviorPage} / ${Math.max(1, Math.ceil(behaviors.total / userPageSize))} 页`
  $('behavior-prev').disabled = behaviorPage <= 1
  $('behavior-next').disabled = behaviorPage * userPageSize >= behaviors.total
}
function recipeItems() { return libraryView === 'trash' ? trashRecipes : recipes }
function recipeFilters() {
  return { keyword: $('search').value, category: recipeCategory, cuisineGroup: $('recipe-cuisine-group').value, cuisine: $('recipe-cuisine').value, diet: $('recipe-diet').value, completeness: $('recipe-completeness').value, availability: libraryView === 'trash' ? 'all' : $('availability').value }
}
function completeNutrition(recipe) {
  const { portion, nutrition } = recipe
  return Boolean(portion && typeof portion.label === 'string' && portion.label.trim() &&
    typeof portion.grams === 'number' && Number.isFinite(portion.grams) && portion.grams > 0 &&
    typeof portion.servings === 'number' && Number.isFinite(portion.servings) && portion.servings > 0 &&
    nutrition && typeof nutrition.source === 'string' && nutrition.source.trim() &&
    nutritionKeys.every(key => typeof nutrition[key] === 'number' && Number.isFinite(nutrition[key]) && nutrition[key] >= 0))
}
function pendingNutrition(recipe) {
  const flags = recipe.metadataFlags || {}
  return ['pending', 'stale'].includes(flags.nutritionEstimateDraft?.status) || ['pending', 'needs-recalculation'].includes(flags.nutritionReviewStatus)
}
function completenessItems(items, filters = {}) {
  return items.filter(recipe => {
    if (libraryView === 'active' && READINESS_FILTERS.includes(filters.completeness)) return matchesReadiness(recipeReadinessById.get(recipe.id), filters.completeness)
    switch (filters.completeness) {
      case 'missing-tastes': return !Array.isArray(recipe.tastes) || !recipe.tastes.some(taste => typeof taste === 'string' && taste.trim())
      case 'missing-nutrition': return !completeNutrition(recipe) || recipe.metadataFlags?.nutritionEstimateDraft?.status === 'stale' || recipe.metadataFlags?.nutritionReviewStatus === 'needs-recalculation'
      case 'pending-nutrition': return pendingNutrition(recipe)
      case 'complete-nutrition': return completeNutrition(recipe) && !pendingNutrition(recipe)
      case 'missing-ingredients': case 'pending-allergens': case 'pending-source': case 'pending-classification': case 'fat-loss-ready': return false
      default: return true
    }
  })
}
function filterRecipes(items, filters = {}) { return baseFilterRecipes(completenessItems(items, filters), filters) }
function categoryCounts(items, filters = {}) { return baseCategoryCounts(completenessItems(items, filters), filters) }
function cuisineCounts(items, filters = {}, cuisines = []) { return baseCuisineCounts(completenessItems(items, filters), filters, cuisines) }
function setRecipeReadiness(report, revision) {
  recipeReadiness = null; recipeReadinessById = new Map()
  if (!report || !Array.isArray(report.items) || !report.summary || !report.enabledSummary || !revision || report.catalogRevision !== revision) {
    recipeReadinessError = report ? '菜谱在检查期间发生变化，请点击“刷新数据”重新检查。' : '资料检查暂不可用，请点击“刷新数据”重试。'
    return false
  }
  recipeReadiness = report
  recipeReadinessById = new Map(report.items.map(item => [item.id, item]))
  recipeReadinessError = ''
  return true
}
function renderRecipeReadiness() {
  $('recipe-readiness-panel').hidden = libraryView !== 'active'
  const busy = recipeBusy || saving || libraryLoading || recipeReadinessLoading
  $('recipe-readiness-scope').disabled = busy || !recipeReadiness
  $('recipe-readiness-actions').replaceChildren()
  if (!recipeReadiness) {
    $('recipe-readiness-summary').textContent = recipeReadinessLoading ? '正在检查已保存的菜谱资料…' : recipeReadinessError || '登录后检查当前菜谱资料。'
    return
  }
  const enabledOnly = $('recipe-readiness-scope').value !== 'all'
  const summary = enabledOnly ? recipeReadiness.enabledSummary : recipeReadiness.summary
  $('recipe-readiness-summary').textContent = `${enabledOnly ? '上架' : '全部活动'} ${summary.total} 道 · 营养可计算 ${summary.nutritionUsable} 道 · 有减脂筛选资料 ${summary.fatLossDataReady} 道`
  const cards = [
    ['missing-nutrition', '营养待补', summary.missingNutrition],
    ['pending-nutrition', '营养待复核', summary.nutritionReviewNeeded],
    ['pending-allergens', '过敏原待核对', summary.allergenReviewNeeded],
    ['missing-ingredients', '缺食材', summary.missingIngredients],
    ['pending-source', '来源待核对', summary.sourceReviewNeeded],
    ['pending-classification', '分类待确认', summary.classificationReviewNeeded]
  ]
  for (const [filter, label, count] of cards) {
    const active = $('recipe-completeness').value === filter && $('availability').value === (enabledOnly ? 'enabled' : 'all')
    const button = element('button', undefined, `recipe-readiness-action${active ? ' active' : ''}`)
    button.type = 'button'; button.disabled = busy || !count; button.dataset.readinessFilter = filter
    button.setAttribute('aria-pressed', String(active))
    button.setAttribute('aria-label', `${label} ${count} 道，筛选对应菜谱`)
    button.append(element('span', label), element('strong', String(count)))
    button.addEventListener('click', () => applyRecipeReadinessFilter(filter))
    $('recipe-readiness-actions').append(button)
  }
}
function applyRecipeReadinessFilter(filter) {
  if (recipeBusy || saving || libraryLoading || recipeReadinessLoading || libraryView !== 'active' || !recipeReadiness || !READINESS_FILTERS.includes(filter)) return
  resetRecipeFilters()
  $('availability').value = $('recipe-readiness-scope').value === 'all' ? 'all' : 'enabled'
  $('recipe-completeness').value = filter
  renderRecipes()
  $('recipes').focus({ preventScroll: true })
  $('library-list-caption').scrollIntoView({ block: 'start', behavior: 'instant' })
}
function onRecipeReadinessScopeChange() {
  if (recipeBusy || saving || libraryLoading || recipeReadinessLoading || !recipeReadiness) return
  resetRecipeFilters()
  $('availability').value = $('recipe-readiness-scope').value === 'all' ? 'all' : 'enabled'
  renderRecipes()
}
function renderRecipeReadinessDetails(recipe) {
  const audit = recipe && libraryView === 'active' ? recipeReadinessById.get(recipe.id) : null
  $('recipe-readiness-details').hidden = !audit
  $('recipe-readiness-details').open = false
  $('recipe-readiness-issues').replaceChildren()
  if (!audit) return
  const issues = audit.issues || []
  $('recipe-readiness-details-title').textContent = audit.needsHumanReview ? `查看这道菜的资料缺口（${issues.length} 项说明）` : '查看这道菜的资料检查'
  for (const issue of issues) $('recipe-readiness-issues').append(element('li', issue.message))
  if (!issues.length) $('recipe-readiness-issues').append(element('li', '本次检查未发现资料缺口；仍须按实际配方、个人忌口及本餐目标选餐。'))
}
function clearNutritionDraft() {
  nutritionDraftApplied = false
  $('nutrition-draft').hidden = true
  $('nutrition-draft-heading').textContent = ''
  $('nutrition-draft-summary').textContent = ''
  $('nutrition-draft-source').textContent = ''
  $('nutrition-draft-evidence').replaceChildren()
  $('nutrition-draft-notice').textContent = ''
  $('nutrition-draft-apply').hidden = true
}
function nutritionDraft(recipe) {
  if (recipe && nutritionEstimatePreview?.recipeId === recipe.id) return nutritionEstimatePreview.draft
  const draft = recipe?.metadataFlags?.nutritionEstimateDraft
  return draft && typeof draft === 'object' && !Array.isArray(draft) ? draft : null
}
function renderNutritionDraft(recipe) {
  clearNutritionDraft()
  const draft = nutritionDraft(recipe)
  if (!draft) return
  const knownNumber = (value, unit) => typeof value === 'number' && Number.isFinite(value) ? `${value}${unit}` : '未明确'
  $('nutrition-draft').hidden = false
  $('nutrition-draft-heading').textContent = draft.status === 'applied' ? '已采用的估算草稿 · 保留来源' : draft.status === 'stale' ? '营养估算草稿 · 配方已变更，需重新估算' : '营养估算草稿 · 待人工复核'
  const portion = draft.portion || {}, nutrition = draft.nutrition || {}
  $('nutrition-draft-summary').textContent = `${portion.label || '份量说明未明确'} · 可食重量 ${knownNumber(portion.grams, '克')} · ${knownNumber(portion.servings, '人份')}。热量 ${knownNumber(nutrition.energyKcal, '千卡')}，蛋白质 ${knownNumber(nutrition.proteinG, '克')}，脂肪 ${knownNumber(nutrition.fatG, '克')}，碳水 ${knownNumber(nutrition.carbsG, '克')}，膳食纤维 ${knownNumber(nutrition.fiberG, '克')}，钠 ${knownNumber(nutrition.sodiumMg, '毫克')}。`
  $('nutrition-draft-source').textContent = `营养来源：${nutrition.source || '未提供'}${draft.computedAt ? `；估算时间：${dateText(draft.computedAt)}` : ''}`
  const evidence = $('nutrition-draft-evidence')
  evidence.append(element('h4', '食材对应与来源'))
  const ingredients = element('ul')
  for (const item of Array.isArray(draft.ingredients) ? draft.ingredients : []) {
    if (!item || typeof item !== 'object') continue
    const entry = element('li', `${item.original || '原食材未明确'} → ${item.name || '标准食材未匹配'}，${knownNumber(item.grams, '克')}；参考编号：${item.referenceId ?? '未提供'}`)
    if (typeof item.sourceUrl === 'string' && item.sourceUrl) {
      try {
        const url = new URL(item.sourceUrl)
        if (url.protocol === 'https:') {
          const link = element('a', '查看来源 ↗'); link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; entry.append(' · ', link)
        } else entry.append(`；来源：${item.sourceUrl}`)
      } catch { entry.append(`；来源：${item.sourceUrl}`) }
    }
    ingredients.append(entry)
  }
  if (!ingredients.children.length) ingredients.append(element('li', '尚无可核对的食材对应来源，请补齐后再确认。'))
  evidence.append(ingredients, element('h4', '估算假设与待核对项'))
  const assumptions = element('ul')
  for (const assumption of Array.isArray(draft.assumptions) ? draft.assumptions : []) assumptions.append(element('li', String(assumption)))
  if (!assumptions.children.length) assumptions.append(element('li', '未提供假设，请人工核对食材用量、熟重损耗、用油用盐和人数。'))
  evidence.append(assumptions)
  $('nutrition-draft-apply').hidden = draft.status !== 'pending'
  $('nutrition-draft-notice').textContent = draft.status === 'stale' ? '食材、做法或人数已经变更，本草稿不能继续采用。请按当前配方重新估算；缺失资料可继续留空。' : draft.status === 'applied' ? '此估算已由管理员采用，来源和假设保留供核对。修改配方后需重新估算。' : '先核对可食熟重、用油用盐和对应人数。填入草稿只会修改下方表单，点击“保存菜谱”后才生效；未明确的项目会保留为空。'
}
function applyNutritionDraft() {
  if (saving || recipeBusy || libraryView !== 'active' || editingId === null) return
  const recipe = recipes.find(item => item.id === editingId), draft = nutritionDraft(recipe)
  if (!draft || draft.status !== 'pending') return
  const portion = draft.portion || {}, nutrition = draft.nutrition || {}
  const fields = { portionLabel: portion.label, portionGrams: portion.grams, portionServings: portion.servings, nutritionSource: nutrition.source, ...Object.fromEntries(nutritionKeys.map(key => [key, nutrition[key]])) }
  for (const [key, value] of Object.entries(fields)) form.elements.namedItem(key).value = value ?? ''
  nutritionDraftApplied = true
  $('nutrition-draft-notice').textContent = '已填入表单，尚未保存。请核对并修正可食熟重、用油用盐、对应人数及六项营养后，再点击“保存菜谱”；缺失项请先补齐。'
  status('估算草稿已填入表单，核对后保存才生效')
}
function resetNutritionEstimate() {
  nutritionEstimateRequest++
  nutritionEstimateBusy = false
  nutritionEstimatePreview = null
  $('nutrition-estimate-panel').hidden = true
  $('nutrition-estimate-rows').replaceChildren()
  for (const id of ['nutrition-estimate-cooked-grams', 'nutrition-estimate-servings', 'nutrition-estimate-assumptions']) $(id).value = ''
  $('nutrition-estimate-status').textContent = '先保存菜谱，再逐项核对食材、克数和熟成品份量。'
  clearNutritionDraft()
}
function updateNutritionEstimateControls(busy = recipeBusy || saving, available = libraryView === 'active') {
  const disabled = busy || nutritionEstimateBusy || !available
  $('nutrition-estimate-open').disabled = disabled
  $('nutrition-estimate-run').disabled = disabled
  $('nutrition-draft-apply').disabled = disabled
  $('save').disabled = busy || nutritionEstimateBusy || !(libraryView === 'active' || (libraryView === 'names' && editingCandidateId !== null))
  for (const control of $('nutrition-estimate-panel').querySelectorAll('input, select, textarea')) control.disabled = disabled
  for (const row of $('nutrition-estimate-rows').children) {
    const excluded = row.querySelector('select').value === '__exclude__'
    row.querySelector('.nutrition-estimate-grams').disabled = disabled || excluded
    row.querySelector('.nutrition-estimate-reason').disabled = disabled || !excluded
  }
}
function savedNutritionRecipe() {
  const recipe = editingId === null ? null : recipes.find(item => item.id === editingId)
  if (!recipe || libraryView !== 'active') throw new Error('请先保存完整菜谱，再按配方估算营养')
  const normalized = value => String(value || '').replace(/\r\n/g, '\n')
  if (form.elements.namedItem('name').value !== recipe.name || Number(form.elements.namedItem('servings').value) !== recipe.servings ||
      ['ingredients', 'steps', 'preparations'].some(key => normalized(form.elements.namedItem(key).value) !== normalized((recipe[key] || []).join('\n')))) {
    throw new Error('配方、做法或人数尚有未保存修改，请先保存，再按新配方估算')
  }
  return recipe
}
async function openNutritionEstimate() {
  if (recipeBusy || saving || nutritionEstimateBusy) return
  let recipe
  try { recipe = savedNutritionRecipe() } catch (error) { $('nutrition-estimate-status').textContent = error.message; return }
  const requestId = ++nutritionEstimateRequest, epoch = workspaceEpoch
  nutritionEstimateBusy = true; updateNutritionEstimateControls()
  $('nutrition-estimate-status').textContent = '正在加载食材营养参考资料…'
  try {
    if (!nutritionReferences.length) {
      const result = await api('nutrition-references')
      if (requestId !== nutritionEstimateRequest || epoch !== workspaceEpoch || recipe.id !== editingId) return
      if (!Array.isArray(result.items) || !result.items.length) throw new Error('暂无可用食材营养参考资料，请稍后再试')
      nutritionReferences = result.items
    }
    if (requestId !== nutritionEstimateRequest || epoch !== workspaceEpoch || recipe.id !== editingId) return
    const rows = $('nutrition-estimate-rows')
    rows.replaceChildren()
    for (const original of recipe.ingredients) {
      const row = element('div', undefined, 'nutrition-estimate-row'); row.dataset.original = original
      row.append(element('p', original, 'nutrition-estimate-original'))
      const referenceLabel = element('label', '对应参考食材'), select = element('select')
      const blank = element('option', '请选择对应食材与规格'); blank.value = ''; select.append(blank)
      for (const reference of nutritionReferences) {
        const option = element('option', `${reference.name}${reference.description ? ` · ${reference.description}` : ''}`)
        option.value = String(reference.id); select.append(option)
      }
      const exclude = element('option', '器具，排除（须说明理由）'); exclude.value = '__exclude__'; select.append(exclude)
      referenceLabel.append(select)
      const gramsLabel = element('label', '实际可食克数'), grams = element('input', undefined, 'nutrition-estimate-grams')
      grams.type = 'text'; grams.inputMode = 'decimal'; grams.maxLength = 20; grams.placeholder = '请称量或核实克数，不填默认值'; gramsLabel.append(grams)
      const reasonLabel = element('label', '排除理由'), reason = element('input', undefined, 'nutrition-estimate-reason')
      reason.type = 'text'; reason.maxLength = 300; reason.placeholder = '仅可排除器具，例如 炖锅为器具'; reasonLabel.append(reason); reasonLabel.hidden = true
      select.addEventListener('change', () => { reasonLabel.hidden = select.value !== '__exclude__'; updateNutritionEstimateControls() })
      row.append(referenceLabel, gramsLabel, reasonLabel); rows.append(row)
    }
    $('nutrition-estimate-panel').hidden = false
    $('nutrition-estimate-cooked-grams').value = ''
    $('nutrition-estimate-servings').value = ''
    $('nutrition-estimate-assumptions').value = ''
    $('nutrition-estimate-status').textContent = '请逐项选择食材并填写实际克数，再填写熟成品可食总重与对应人数。未填写的项目不会按零计算。'
  } catch (error) {
    if (requestId === nutritionEstimateRequest && epoch === workspaceEpoch) $('nutrition-estimate-status').textContent = error.message
  } finally {
    if (requestId === nutritionEstimateRequest && epoch === workspaceEpoch) { nutritionEstimateBusy = false; updateNutritionEstimateControls() }
  }
}
async function runNutritionEstimate() {
  if (recipeBusy || saving || nutritionEstimateBusy || $('nutrition-estimate-panel').hidden) return
  let recipe, payload
  try {
    recipe = savedNutritionRecipe()
    const measurements = [], excluded = []
    const positive = (raw, label) => {
      const value = Number(raw)
      if (!String(raw).trim() || !Number.isFinite(value) || value <= 0 || value > 1000000) throw new Error(`请填写${label}的有效正数，不将缺失用量按零计算`)
      return value
    }
    const rows = [...$('nutrition-estimate-rows').children]
    if (rows.length !== recipe.ingredients.length || rows.some((row, index) => row.dataset.original !== recipe.ingredients[index])) throw new Error('配方已更新，请重新打开“按配方估算”')
    for (const row of rows) {
      const original = row.dataset.original, selected = row.querySelector('select').value
      if (selected === '__exclude__') {
        const reason = row.querySelector('.nutrition-estimate-reason').value.trim()
        if (!reason) throw new Error(`请说明排除器具“${original}”的理由；水、食材和调味品须匹配参考食材，不能当作器具排除`)
        excluded.push({ original, reason, category: 'equipment' }); continue
      }
      const reference = nutritionReferences.find(item => String(item.id) === selected)
      if (!reference) throw new Error(`请为“${original}”选择对应食材；参考库没有匹配项时请保留缺口，勿选相近食材代替`)
      const grams = positive(row.querySelector('.nutrition-estimate-grams').value, `“${original}”实际可食克数`)
      measurements.push({ original, name: reference.name, grams, referenceId: reference.id })
    }
    if (!measurements.length) throw new Error('至少需要一项已匹配并有可食克数的食材')
    payload = { measurements, excluded, cookedGrams: positive($('nutrition-estimate-cooked-grams').value, '熟成品可食总重'), servings: positive($('nutrition-estimate-servings').value, '熟成品对应人数'), assumptions: $('nutrition-estimate-assumptions').value.split(/\r?\n/).map(value => value.trim()).filter(Boolean) }
  } catch (error) { $('nutrition-estimate-status').textContent = error.message; return }
  const requestId = ++nutritionEstimateRequest, epoch = workspaceEpoch
  nutritionEstimateBusy = true; updateNutritionEstimateControls()
  $('nutrition-estimate-status').textContent = '正在计算预览草稿，正式营养资料仍保留…'
  try {
    const result = await api(`recipes/${recipe.id}/nutrition-estimate`, 'POST', payload)
    if (requestId !== nutritionEstimateRequest || epoch !== workspaceEpoch || recipe.id !== editingId) return
    if (!result.draft || typeof result.draft !== 'object' || Array.isArray(result.draft)) throw new Error('未取得有效营养草稿，请检查食材匹配与克数')
    nutritionEstimatePreview = { recipeId: recipe.id, draft: result.draft }
    renderNutritionDraft(recipe)
    $('nutrition-estimate-status').textContent = '估算草稿已生成，仅保留在当前页面。请核对下方来源与假设，填入表单后再保存；切换菜谱会清除未保存草稿。'
  } catch (error) {
    if (requestId === nutritionEstimateRequest && epoch === workspaceEpoch) $('nutrition-estimate-status').textContent = error.message
  } finally {
    if (requestId === nutritionEstimateRequest && epoch === workspaceEpoch) { nutritionEstimateBusy = false; updateNutritionEstimateControls() }
  }
}
function fillCuisineChoices(select, { includeAll = false, allValue = '', allLabel = '全部菜系', selected = select.value, counts = null } = {}) {
  const names = [...cuisineNames]
  if (selected && selected !== allValue && !names.includes(selected)) names.push(selected)
  select.replaceChildren()
  if (includeAll) {
    const option = element('option', counts ? `${allLabel} · ${counts.all}道` : allLabel); option.value = allValue; select.append(option)
  }
  for (const name of names) {
    const option = element('option', counts ? `${name} · ${counts[name] || 0}道` : name)
    option.value = name; select.append(option)
  }
  if (!includeAll && !names.length) {
    const option = element('option', '连接后加载菜系'); option.value = ''; select.append(option)
  }
  select.value = selected || (includeAll ? allValue : cuisineNames.includes('待确认') ? '待确认' : cuisineNames[0] || '')
}
function applyCuisineMetadata(meta) {
  if (!meta || !Array.isArray(meta.cuisines) || !meta.cuisines.length || meta.cuisines.some(name => typeof name !== 'string' || !name.trim())) throw new Error('菜系分类资料不完整，请刷新服务后重试')
  cuisineNames = [...new Set(meta.cuisines.map(name => name.trim()))]
  fillCuisineChoices(form.elements.namedItem('cuisine'))
  fillCuisineChoices($('lab-cuisine'), { includeAll: true })
}
function cuisineReview(recipe) {
  const flags = recipe?.metadataFlags || {}
  if (!recipe || recipe.cuisine === '待确认' || flags.cuisineReviewStatus === 'pending') return { status: 'pending', label: '菜系待确认' }
  if (flags.cuisineReviewStatus === 'manual') return { status: 'manual', label: '人工确认' }
  if (flags.cuisineReviewStatus === 'source-explicit') return { status: 'source-explicit', label: '来源明确记载' }
  if (flags.cuisineReviewStatus === 'general-home-style') return { status: 'general-home-style', label: '家常做法标注' }
  if (recipe.cuisineInferred === true || flags.cuisineInferred === true) return { status: 'inferred', label: '来源推断 · 待核对' }
  return { status: 'unreviewed', label: '归属待核对' }
}
function renderCuisineEvidence(recipe = editingId === null ? null : recipes.find(item => item.id === editingId)) {
  const current = form.elements.namedItem('cuisine').value
  const review = cuisineReview(recipe)
  const evidence = typeof recipe?.cuisineEvidence === 'string' && recipe.cuisineEvidence.trim() ? recipe.cuisineEvidence.trim() : '暂无明确菜系依据，归属不明时可保留“待确认”。'
  $('recipe-cuisine-evidence').dataset.reviewStatus = review.status
  $('recipe-cuisine-evidence').textContent = recipe && current !== recipe.cuisine
    ? `已选择“${current}”，保存后将记录为管理员确认。原依据：${evidence}`
    : recipe ? `${review.label}。依据：${evidence}` : '新建菜谱请按可靠来源选择菜系；归属不明确时保留“待确认”。品类和菜系分别维护。'
}
function resetRecipeFilters() {
  recipePage = 1
  recipeCategory = '全部'; $('search').value = ''; $('availability').value = 'all'; $('recipe-cuisine-group').value = 'all'; $('recipe-cuisine').value = 'all'; $('recipe-diet').value = 'all'; $('recipe-completeness').value = 'all'; selectedRecipes.clear()
}
function updateRecipeControls(filtered = filterRecipes(recipeItems(), recipeFilters())) {
  const busy = recipeBusy || saving
  const showingNames = libraryView === 'names'
  const candidateEditor = showingNames && editingCandidateId !== null
  const editorAvailable = libraryView === 'active' || candidateEditor
  const ids = new Set(filtered.map(recipe => recipe.id))
  selectedRecipes = new Set([...selectedRecipes].filter(id => ids.has(id)))
  $('selected-count').textContent = `已选 ${selectedRecipes.size} 道${selectedRecipes.size > 500 ? ' · 每批最多500道，请减少选择' : ''}`
  $('select-filtered').textContent = filtered.length && filtered.every(recipe => selectedRecipes.has(recipe.id)) ? '取消全选（全部页）' : '全选筛选结果（全部页）'
  $('select-filtered').disabled = busy || libraryLoading || !filtered.length
  $('clear-selection').disabled = busy || !selectedRecipes.size
  $('bulk-trash').hidden = libraryView === 'trash'
  $('bulk-restore').hidden = libraryView !== 'trash'
  $('bulk-trash').disabled = busy || !selectedRecipes.size || selectedRecipes.size > 500
  $('bulk-restore').disabled = busy || !selectedRecipes.size || selectedRecipes.size > 500
  $('library-active').classList.toggle('active', libraryView === 'active')
  $('library-trash').classList.toggle('active', libraryView === 'trash')
  $('library-names').classList.toggle('active', showingNames)
  $('library-active').setAttribute('aria-pressed', String(libraryView === 'active'))
  $('library-trash').setAttribute('aria-pressed', String(libraryView === 'trash'))
  $('library-names').setAttribute('aria-pressed', String(showingNames))
  $('recipe-editor').hidden = !editorAvailable
  $('recipe-editor').closest('.columns').classList.toggle('showing-trash', libraryView === 'trash')
  $('recipe-editor').closest('.columns').classList.toggle('showing-names', showingNames && !candidateEditor)
  $('recipe-library-filters').hidden = showingNames
  $('recipe-name-tools').hidden = !showingNames
  $('candidate-editor-note').hidden = !candidateEditor
  $('candidate-editor-cancel').hidden = !candidateEditor
  $('candidate-editor-cancel').disabled = busy
  $('save').textContent = candidateEditor ? '补全并保存菜谱' : '保存菜谱'
  for (const key of ['name', 'source', 'sourceUrl', 'sourceLicense']) form.elements.namedItem(key).readOnly = candidateEditor
  for (const id of ['search', 'recipe-cuisine-group', 'recipe-cuisine', 'recipe-diet', 'recipe-completeness', 'recipe-filter-reset', 'library-active', 'library-trash', 'library-names', 'recipe-name-search', 'refresh', 'import-button', 'new-recipe']) $(id).disabled = busy
  $('availability').disabled = busy || libraryView === 'trash'
  for (const option of $('recipe-completeness').options) {
    if (['missing-ingredients', 'pending-allergens', 'pending-source', 'pending-classification', 'fat-loss-ready'].includes(option.value)) option.disabled = libraryView !== 'active'
  }
  $('import-button').hidden = libraryView !== 'active'
  $('new-recipe').hidden = libraryView !== 'active'
  for (const control of form.elements) control.disabled = busy || !editorAvailable
  updateNutritionEstimateControls(busy, editorAvailable && libraryView === 'active')
  renderRecipeReadiness()
  $('export').disabled = busy || !editorAvailable
  $('export').hidden = showingNames
  for (const button of $('recipe-categories').querySelectorAll('button')) button.disabled = busy
}
function changeRecipePage(page) {
  if (recipeBusy || saving || libraryLoading || page === recipePage) return
  recipePage = page
  renderRecipes()
  $('recipes').focus({ preventScroll: true })
  $('library-list-caption').scrollIntoView({ block: 'start', behavior: 'instant' })
}
function pageRecipeItems(items, key) {
  if (key !== recipePagingKey) { recipePage = 1; recipePagingKey = key }
  const totalPages = Math.max(1, Math.ceil(items.length / recipePageSize))
  recipePage = Math.max(1, Math.min(recipePage, totalPages))
  const busy = recipeBusy || saving || libraryLoading
  $('recipe-page-summary').textContent = `共 ${items.length} ${libraryView === 'names' ? '个菜名' : '道'} · 第 ${recipePage} / ${totalPages} 页`
  $('recipe-page-prev').disabled = busy || recipePage === 1
  $('recipe-page-next').disabled = busy || recipePage === totalPages
  $('recipe-page-size').value = String(recipePageSize)
  $('recipe-page-size').disabled = busy
  $('recipe-page-numbers').replaceChildren()
  const pages = new Set([1, totalPages, recipePage - 1, recipePage, recipePage + 1])
  if (recipePage <= 3) for (let page = 1; page <= 4; page++) pages.add(page)
  if (recipePage >= totalPages - 2) for (let page = totalPages - 3; page <= totalPages; page++) pages.add(page)
  let previous = 0
  for (const page of [...pages].filter(page => page >= 1 && page <= totalPages).sort((a, b) => a - b)) {
    if (previous && page > previous + 1) {
      const gap = element('span', '…', 'page-gap'); gap.setAttribute('aria-hidden', 'true'); $('recipe-page-numbers').append(gap)
    }
    const button = element('button', String(page), `quiet small${page === recipePage ? ' current-page' : ''}`)
    button.type = 'button'; button.disabled = busy; button.setAttribute('aria-label', `第 ${page} 页`)
    if (page === recipePage) button.setAttribute('aria-current', 'page')
    button.addEventListener('click', () => changeRecipePage(page))
    $('recipe-page-numbers').append(button)
    previous = page
  }
  const start = (recipePage - 1) * recipePageSize
  return items.slice(start, start + recipePageSize)
}
function renderRecipes() {
  if (libraryView === 'names') return renderRecipeNames()
  const items = recipeItems(), filters = recipeFilters()
  $('library-list-caption').textContent = '菜谱 / 分组 / 品类 / 制作时间'
  fillCuisineChoices($('recipe-cuisine'), { includeAll: true, allValue: 'all', allLabel: '全部菜系', counts: cuisineCounts(items, filters, cuisineNames) })
  const filtered = filterRecipes(items, filters), counts = categoryCounts(items, filters)
  const pageItems = pageRecipeItems(filtered, JSON.stringify([libraryView, filters]))
  $('recipes').replaceChildren(); $('recipe-categories').replaceChildren()
  for (const category of CATEGORIES) {
    const chip = element('button', undefined, `recipe-category${category === recipeCategory ? ' active' : ''}`)
    chip.type = 'button'; chip.dataset.category = category; chip.setAttribute('aria-pressed', String(category === recipeCategory))
    chip.append(element('span', category), element('span', String(counts[category]), 'category-count'))
    chip.addEventListener('click', () => { if (recipeBusy || saving) return; recipeCategory = category; recipePage = 1; selectedRecipes.clear(); renderRecipes() })
    $('recipe-categories').append(chip)
  }
  $('library-view-note').textContent = libraryView === 'trash' ? '菜谱可恢复，历史保留；恢复后为下架状态。' : '按中华或其他菜谱、品类和菜系筛选；辅助配方仅供浏览，不参与选餐推荐。'
  $('result-count').textContent = libraryLoading ? '正在读取回收站…' : `${libraryView === 'trash' ? '回收站' : '活动库'} · 筛选 ${filtered.length} / ${items.length} 道`
  $('count').textContent = libraryView === 'trash' ? `· 回收站 ${items.length}` : `· 活动 ${recipes.length}`
  $('empty').hidden = libraryLoading || filtered.length > 0
  $('empty').textContent = items.length ? '没有找到匹配菜谱。试试重置筛选，或更换搜索词。' : libraryView === 'trash' ? '回收站为空。移入回收站的菜谱会在这里保留，供你恢复。' : '暂无活动菜谱，可新建或导入菜谱。'
  updateRecipeControls(filtered)
  for (const recipe of pageItems) {
    const row = element('article', undefined, `recipe-item${editingId === recipe.id && libraryView === 'active' ? ' selected' : ''}${selectedRecipes.has(recipe.id) ? ' bulk-selected' : ''}`)
    row.dataset.recipeId = recipe.id; row.dataset.category = classifyRecipe(recipe); row.dataset.cuisineGroup = recipe.cuisineGroup === '其他菜谱' ? '其他菜谱' : '中华菜谱'
    const checkboxLabel = element('label', undefined, 'recipe-checkbox')
    const checkbox = element('input', undefined, 'recipe-select'); checkbox.type = 'checkbox'; checkbox.checked = selectedRecipes.has(recipe.id); checkbox.disabled = recipeBusy || saving || libraryLoading
    checkbox.setAttribute('aria-label', `选择${recipe.name}`)
    checkbox.addEventListener('change', () => {
      if (recipeBusy || saving) return
      if (checkbox.checked) selectedRecipes.add(recipe.id); else selectedRecipes.delete(recipe.id)
      row.classList.toggle('bulk-selected', checkbox.checked); updateRecipeControls(filtered)
    })
    checkboxLabel.append(checkbox)
    const main = element('div', undefined, 'recipe-main')
    const review = cuisineReview(recipe)
    const reviewBadge = element('span', review.label, 'cuisine-review'); reviewBadge.dataset.reviewStatus = review.status
    main.append(element('strong', recipe.name), element('p', `${row.dataset.cuisineGroup} · ${classifyRecipe(recipe)} · ${review.status === 'pending' ? '菜系待确认' : recipe.cuisine} · ${recipe.dietType} · ${recipe.metadataFlags?.cookingTimeUnknown ? "用时待核对" : recipe.cookingTime + "分钟"} · ${libraryView === 'trash' ? '已移入回收站' : recipe.enabled ? '上架中' : '已下架'}${recipe.metadataFlags?.browseOnly ? ' · 不参与推荐' : ''}`), reviewBadge)
    const actions = element('div', undefined, 'item-actions')
    if (libraryView === 'trash') {
      const restore = element('button', '恢复', 'quiet recipe-restore'); restore.type = 'button'; restore.disabled = recipeBusy || saving || libraryLoading
      restore.setAttribute('aria-label', `恢复${recipe.name}`); restore.addEventListener('click', () => manageRecipes('restore', [recipe.id]))
      actions.append(restore)
    } else {
      const edit = element('button', '编辑', 'quiet'); edit.type = 'button'; edit.disabled = recipeBusy || saving; edit.addEventListener('click', () => editRecipe(recipe))
      edit.setAttribute('aria-label', `编辑${recipe.name}`)
      const toggle = element('button', recipe.enabled ? '下架' : '上架', 'quiet'); toggle.type = 'button'; toggle.disabled = recipeBusy || saving
      toggle.setAttribute('aria-label', `${recipe.enabled ? '下架' : '上架'}${recipe.name}`)
      toggle.addEventListener('click', () => toggleRecipe(recipe))
      const remove = element('button', '删除', 'quiet danger-action recipe-delete'); remove.type = 'button'; remove.disabled = recipeBusy || saving
      remove.setAttribute('aria-label', `将${recipe.name}移至回收站`); remove.addEventListener('click', () => manageRecipes('trash', [recipe.id]))
      actions.append(edit, toggle, remove)
    }
    row.append(checkboxLabel, element('div', recipe.emoji, 'recipe-icon'), main, actions); $('recipes').append(row)
  }
}
function renderRecipeNames() {
  const keyword = $('recipe-name-search').value.trim().toLocaleLowerCase('zh-CN')
  const filtered = pendingRecipeNames.filter(item => `${item.name} ${item.sourceName}`.toLocaleLowerCase('zh-CN').includes(keyword))
  const pageItems = pageRecipeItems(filtered, JSON.stringify(['names', keyword]))
  $('recipes').replaceChildren()
  $('library-list-caption').textContent = '菜名 / 授权范围 / 来源'
  $('library-view-note').textContent = '仅菜名授权，补全自己的食材与做法后才能参与推荐。待完善菜名独立保存，不计入活动菜谱。'
  $('result-count').textContent = `待完善 · 筛选 ${filtered.length} / ${pendingRecipeNames.length} 个`
  $('count').textContent = `· 待完善 ${pendingRecipeNames.length}`
  $('empty').hidden = filtered.length > 0
  $('empty').textContent = pendingRecipeNames.length ? '没有匹配的待完善菜名，试试其他搜索词。' : '暂无待完善菜名。已完善的条目可在活动菜谱中查找。'
  updateRecipeControls([])
  for (const candidate of pageItems) {
    const row = element('article', undefined, `recipe-name-item${editingCandidateId === candidate.id ? ' selected' : ''}`)
    row.dataset.recipeNameId = candidate.id
    const main = element('div', undefined, 'recipe-name-main')
    main.append(element('strong', candidate.name), element('p', `${candidate.sourceName || '来源菜名'} · 仅菜名文字展示授权`, 'recipe-name-scope'))
    try {
      const url = new URL(candidate.sourceUrl)
      if (url.protocol === 'https:') {
        const source = element('a', '查看菜名来源 ↗', 'recipe-name-source')
        source.href = url.href; source.target = '_blank'; source.rel = 'noopener noreferrer'; main.append(source)
      }
    } catch {}
    const actions = element('div', undefined, 'item-actions')
    const complete = element('button', '完善', 'quiet recipe-name-complete')
    complete.type = 'button'; complete.disabled = recipeBusy || saving; complete.setAttribute('aria-label', `完善${candidate.name}`)
    complete.addEventListener('click', () => completeRecipeName(candidate))
    const remove = element('button', '移除', 'quiet danger-action recipe-name-remove')
    remove.type = 'button'; remove.disabled = recipeBusy || saving; remove.setAttribute('aria-label', `移除待完善菜名${candidate.name}`)
    remove.addEventListener('click', () => removeRecipeName(candidate))
    actions.append(complete, remove)
    row.append(main, actions); $('recipes').append(row)
  }
}
function completeRecipeName(candidate) {
  if (recipeBusy || saving || libraryView !== 'names') return
  editingId = null; editingCandidateId = candidate.id; form.reset()
  fillCuisineChoices(form.elements.namedItem('cuisine'), { selected: '待确认' })
  form.elements.namedItem('name').value = candidate.name
  form.elements.namedItem('source').value = `${candidate.sourceName || '美食天下'}（仅菜名授权）；食材与做法由管理员自行录入`
  form.elements.namedItem('sourceUrl').value = candidate.sourceUrl
  form.elements.namedItem('sourceLicense').value = '仅菜名文字展示授权；食材与做法由管理员录入'
  $('editor-heading').textContent = `完善菜名 · ${candidate.name}`
  $('candidate-editor-note').textContent = `“${candidate.name}”仅获菜名文字展示授权。请填写自己的食材与做法，不复制来源页面的配方；保存完整菜谱后才会加入活动库并参与推荐。`
  renderCuisineEvidence(null); renderAllergenReview(null); renderRecipeReadinessDetails(null); renderRecipes()
  form.elements.namedItem('description').focus()
}
async function removeRecipeName(candidate) {
  if (recipeBusy || saving || libraryView !== 'names' || !token) return
  if (!window.confirm(`移除待完善菜名“${candidate.name}”？这只会忽略该菜名，不影响活动菜谱或用户历史。`)) return
  const epoch = workspaceEpoch
  recipeBusy = true; renderRecipes()
  try {
    await api(`recipe-names/${candidate.id}`, 'DELETE')
    if (editingCandidateId === candidate.id) editRecipe(null, true)
    await refresh(); status(`已移除待完善菜名“${candidate.name}”`)
  } catch (error) { if (epoch === workspaceEpoch) status(error.message, true) }
  finally { if (epoch === workspaceEpoch) { recipeBusy = false; renderRecipes() } }
}
async function loadTrash() {
  const requestId = ++libraryRequest
  libraryLoading = true; renderRecipes()
  try {
    const result = await api('recipes/trash')
    if (requestId !== libraryRequest || libraryView !== 'trash') return
    trashRecipes = result.items
    $('trash-count').textContent = String(trashRecipes.length)
  } finally { if (requestId === libraryRequest) { libraryLoading = false; renderRecipes() } }
}
async function switchRecipeView(view) {
  if (recipeBusy || saving || !['active', 'trash', 'names'].includes(view) || view === libraryView) return
  const leavingCandidate = editingCandidateId !== null
  libraryView = view; recipePage = 1; selectedRecipes.clear(); libraryRequest++; libraryLoading = false
  if (leavingCandidate) editRecipe(null, true)
  $('availability').value = 'all'
  if (view !== 'active' && ['missing-ingredients', 'pending-allergens', 'pending-source', 'pending-classification', 'fat-loss-ready'].includes($('recipe-completeness').value)) $('recipe-completeness').value = 'all'
  renderRecipeReadinessDetails(recipes.find(recipe => recipe.id === editingId))
  renderRecipes()
  if (view === 'trash') {
    try { await loadTrash() } catch (error) { status(error.message, true) }
  }
}
async function manageRecipes(operation, ids) {
  if (recipeBusy || saving || !token || libraryView === 'names' || (operation === 'trash') !== (libraryView === 'active')) return
  const allowed = new Set(filterRecipes(recipeItems(), recipeFilters()).map(recipe => recipe.id))
  const chosen = [...new Set(ids)].filter(id => allowed.has(id))
  if (!chosen.length) return
  if (chosen.length > 500) { status('每批最多处理500道菜谱，请减少选择后重试', true); return }
  if (operation === 'trash') {
    const names = chosen.slice(0, 3).map(id => `「${recipes.find(recipe => recipe.id === id).name}」`).join('、')
    if (!window.confirm(`将${names}${chosen.length > 3 ? '等' : ''} ${chosen.length} 道菜谱移至回收站？\n菜谱将不再出现在用户推荐中；可在回收站恢复，已有历史记录保留。`)) return
  }
  const epoch = workspaceEpoch
  recipeBusy = true; renderRecipes()
  try {
    const result = await api(`recipes/${operation}`, 'POST', { ids: chosen })
    if (operation === 'trash' && chosen.includes(editingId)) editRecipe(null, true)
    if (operation === 'trash') recipes = recipes.filter(recipe => !chosen.includes(recipe.id))
    else trashRecipes = trashRecipes.filter(recipe => !chosen.includes(recipe.id))
    selectedRecipes.clear()
    await refresh()
    status(operation === 'trash' ? `已将 ${result.affected} 道菜谱移至回收站，可恢复；历史记录保留` : `已恢复 ${result.affected} 道菜谱，当前保持下架，请核对后上架`)
  } catch (error) { if (epoch === workspaceEpoch) status(error.message, true) }
  finally { if (epoch === workspaceEpoch) { recipeBusy = false; renderRecipes() } }
}
async function toggleRecipe(recipe) {
  if (recipeBusy || saving || libraryView !== 'active') return
  const epoch = workspaceEpoch
  recipeBusy = true; renderRecipes()
  try { await api(`recipes/${recipe.id}/status`, 'PUT', { enabled: !recipe.enabled }); selectedRecipes.clear(); await refresh(); status('菜谱状态已更新') }
  catch (error) { if (epoch === workspaceEpoch) status(error.message, true) }
  finally { if (epoch === workspaceEpoch) { recipeBusy = false; renderRecipes() } }
}
function editRecipe(recipe, force = false, focusEditor = true) {
  if (!force && (recipeBusy || saving || libraryView !== 'active')) return
  editingCandidateId = null
  editingId = recipe ? recipe.id : null
  form.reset()
  if (!recipe && cuisineNames.includes('待确认')) form.elements.namedItem('cuisine').value = '待确认'
  fillCuisineChoices(form.elements.namedItem('cuisine'), { selected: recipe?.cuisine || '' })
  $('editor-heading').textContent = recipe ? `编辑 · ${recipe.name}` : '新建菜谱'
  if (recipe) for (const [key, value] of Object.entries(recipe)) {
    if (!form.elements.namedItem(key)) continue
    form.elements.namedItem(key).value = Array.isArray(value) ? value.join(['tags','allergens','tastes'].includes(key) ? ',' : '\n') : value
  }
  if (recipe) {
    for (const [name, value] of Object.entries({ portionLabel: recipe.portion?.label, portionGrams: recipe.portion?.grams, portionServings: recipe.portion?.servings, nutritionSource: recipe.nutrition?.source })) form.elements.namedItem(name).value = value ?? ''
    for (const key of nutritionKeys) form.elements.namedItem(key).value = recipe.nutrition?.[key] ?? ''
  }
  renderCuisineEvidence(recipe)
  renderAllergenReview(recipe)
  renderRecipeReadinessDetails(recipe)
  renderNutritionDraft(recipe)
  renderRecipes()
  if (focusEditor) form.elements.namedItem('name').focus()
}
function renderAllergenReview(recipe) {
  form.elements.namedItem('allergenReviewConfirmed').checked = false
  const flags = recipe?.metadataFlags
  $('allergen-review-status').textContent = flags?.allergensInferred === false && flags.allergenReviewStatus === 'manual' && /^[a-f0-9]{64}$/.test(flags.allergenRecipeFingerprint || '')
    ? '已记录当前配方的人工复核；修改食材或做法等内容后须重新核对。'
    : '待人工核对；空标签不代表不含过敏原。'
}
function formRecipe() {
  const value = Object.fromEntries(new FormData(form))
  value.nutritionReviewConfirmed = form.elements.namedItem('nutritionReviewConfirmed').checked
  value.allergenReviewConfirmed = form.elements.namedItem('allergenReviewConfirmed').checked
  const original = editingId ? recipes.find(recipe => recipe.id === editingId) : null
  for (const key of ['servings','cookingTime','spicyLevel']) value[key] = Number(value[key])
  for (const key of ['ingredients','steps','notes','preparations','ingredientNames']) {
    const raw = String(value[key] || '')
    // Preserve internal paragraph boundaries when this textarea was untouched.
    // Imported preparation notes and multi-line steps are not one array item
    // per visual line, even though new manual entries use that shorthand.
    value[key] = original && Array.isArray(original[key]) && raw.replace(/\r\n/g, '\n') === original[key].join('\n').replace(/\r\n/g, '\n')
      ? original[key] : raw.split(/\r?\n/).map(v => v.trim()).filter(Boolean)
  }
  for (const key of ['tags','allergens','tastes']) value[key] = value[key].split(/[,，]/).map(v => v.trim()).filter(Boolean)
  if (original) for (const key of ['sourceText', 'sourcePath', 'sourceIdentity', 'sourceRevision', 'sourceCategory', 'sourceLicenseUrl', 'sourceHistoryUrl', 'sourceChanges', 'cuisineEvidence', 'metadataFlags', 'mealRole', 'mealTimes', 'cookingMethod', 'portion', 'nutrition']) {
    if (Object.prototype.hasOwnProperty.call(original, key)) value[key] = original[key]
  }
  const hasPortion = ['portionLabel', 'portionGrams', 'portionServings'].some(key => String(value[key] || '').trim())
  const hasNutrition = nutritionKeys.some(key => String(value[key] || '').trim())
  value.portion = null
  value.nutrition = null
  if (hasPortion || hasNutrition) {
    if (!value.portionLabel.trim() || !value.portionGrams.trim() || !value.portionServings.trim() || Number(value.portionGrams) <= 0 || Number(value.portionServings) <= 0) throw new Error('请完整填写营养对应的份量说明、可食重量和人数')
    value.portion = { label: value.portionLabel.trim(), grams: Number(value.portionGrams), servings: Number(value.portionServings) }
  }
  if (hasNutrition) {
    if (nutritionKeys.some(key => !String(value[key]).trim() || !Number.isFinite(Number(value[key])) || Number(value[key]) < 0)) throw new Error('营养资料请填齐六项；缺少资料时请全部留空')
    if (!value.nutritionSource.trim()) throw new Error('请填写营养数据来源，便于核对')
    const unchanged = original?.nutrition && nutritionKeys.every(key => Number(value[key]) === original.nutrition[key]) && value.nutritionSource.trim() === original.nutrition.source && JSON.stringify(value.portion) === JSON.stringify(original.portion)
    value.nutrition = { ...Object.fromEntries(nutritionKeys.map(key => [key, Number(value[key])])), estimated: nutritionDraftApplied ? true : unchanged ? original.nutrition.estimated : true, source: value.nutritionSource.trim() }
    if ((nutritionDraftApplied || !unchanged) && !value.nutritionReviewConfirmed) throw new Error('请先勾选已复核当前配方、份量和营养数据来源')
    if (nutritionDraftApplied || !unchanged) {
      value.metadataFlags = { ...(value.metadataFlags || {}), nutritionReviewStatus: value.nutrition.estimated === false ? 'verified' : 'reviewed-estimate', nutritionUnavailable: false }
      if (nutritionDraftApplied && nutritionDraft(original)) value.metadataFlags.nutritionEstimateDraft = { ...nutritionDraft(original), status: 'applied' }
    }
  }
  for (const key of [...nutritionKeys, 'portionLabel', 'portionGrams', 'portionServings', 'nutritionSource']) delete value[key]
  return value
}
function clearImportedAllergenConfirmations(items) {
  if (!Array.isArray(items)) return items
  return items.map(item => {
    if (!item || typeof item !== 'object') return item
    const { allergenReviewConfirmed, ...recipe } = item
    return recipe
  })
}
async function refresh() {
  const requestId = ++refreshRequest
  recipeReadiness = null; recipeReadinessById = new Map(); recipeReadinessLoading = true; recipeReadinessError = ''
  renderRecipeReadiness()
  try {
  const [stats, library, meta, nameQueue, readiness] = await Promise.all([api('stats'), api('recipes'), api('meta'), api('recipe-names'), api('recipes/readiness').catch(() => null)])
  if (requestId !== refreshRequest) return
  applyCuisineMetadata(meta)
  recipes = library.items
  setRecipeReadiness(readiness, library.revision)
  renderRecipeReadinessDetails(recipes.find(recipe => recipe.id === editingId))
  pendingRecipeNames = nameQueue.items
  $('trash-count').textContent = String(stats.deletedRecipes || 0)
  $('pending-name-count').textContent = String(nameQueue.count ?? stats.pendingRecipeNames ?? pendingRecipeNames.length)
  if (editingId !== null && !recipes.some(recipe => recipe.id === editingId)) editRecipe(null, true)
  if (editingCandidateId !== null && !pendingRecipeNames.some(candidate => candidate.id === editingCandidateId)) editRecipe(null, true)
  $('stats').replaceChildren()
  for (const [label, count] of [['活动菜谱数', stats.recipes],['非模拟用户', stats.users],['非模拟反馈事件', stats.behaviors],['推荐曝光记录', stats.recommendations]]) {
    const card = element('div', undefined, 'stat'); card.append(element('span', label), element('strong', String(count))); $('stats').append(card)
  }
  $('mode-notice').textContent = `${stats.modelConfigured ? '大模型已配置（连通性以实际请求为准）' : '大模型未配置，使用基础推荐'} · ${stats.demoData ? `已启用模拟数据：${stats.demoUsers}位模拟用户，不计入实际访客` : '模拟用户行为不参与推荐'}`
  renderRecipes()
  if (libraryView === 'trash') await loadTrash()
  await loadUsers()
  if (selectedUserId !== null) {
    try { await loadUserDetail(selectedUserId, behaviorPage) }
    catch (error) { resetUserDetail(); renderUsers(); status(error.message, true) }
  }
  } finally {
    if (requestId === refreshRequest) { recipeReadinessLoading = false; renderRecipeReadiness() }
  }
}
$('login-form').addEventListener('submit', async event => {
  event.preventDefault(); const epoch = ++workspaceEpoch; token = $('token').value.trim()
  try { await refresh(); if (epoch !== workspaceEpoch) return; $('token').value = ''; $('login').hidden = true; $('workspace').hidden = false; $('logout').hidden = false; editRecipe(recipes[0], false, false); showAdminPage(window.location.hash); status('已连接管理服务'); window.recipeLab?.load() }
  catch (error) { if (epoch === workspaceEpoch) { token = ''; status(error.message, true) } }
})
form.addEventListener('submit', async event => {
  event.preventDefault(); if (saving || recipeBusy || nutritionEstimateBusy || (libraryView !== 'active' && !(libraryView === 'names' && editingCandidateId !== null))) return
  let value
  try { value = formRecipe() } catch (error) { status(error.message, true); return }
  const epoch = workspaceEpoch
  const candidateId = editingCandidateId
  saving = true; renderRecipes()
  try {
    const result = await api(candidateId !== null ? `recipe-names/${candidateId}/recipe` : editingId ? `recipes/${editingId}` : 'recipes', candidateId !== null ? 'POST' : editingId ? 'PUT' : 'POST', value)
    await refresh()
    if (candidateId !== null) { libraryView = 'active'; resetRecipeFilters() }
    editRecipe(recipes.find(recipe => recipe.id === result.id) || recipes.find(recipe => recipe.name === value.name), true)
    const savedMessage = result.nutritionInvalidated ? '菜谱已保存；配方或份量已改变，旧营养已失效，请重新核对后录入' : candidateId !== null ? '已补全并加入活动菜谱，可在这里继续编辑' : '菜谱已保存'
    status(savedMessage + (result.allergenReviewInvalidated ? '；过敏原复核已失效，请重新核对并确认' : ''))
  }
  catch (error) { if (epoch === workspaceEpoch) status(error.message, true) }
  finally { if (epoch === workspaceEpoch) { saving = false; renderRecipes() } }
})
$('new-recipe').addEventListener('click', () => editRecipe(null))
form.addEventListener('reset', resetNutritionEstimate)
form.addEventListener('input', event => {
  if (['name', 'ingredients', 'steps', 'preparations', 'servings', 'cookingMethod', 'portionLabel', 'portionGrams', 'portionServings', 'nutritionSource', ...nutritionKeys].includes(event.target.name)) {
    form.elements.namedItem('nutritionReviewConfirmed').checked = false
  }
  invalidateAllergenReviewConfirmation(event)
})
function invalidateAllergenReviewConfirmation(event) {
  if (['name', 'ingredients', 'ingredientNames', 'steps', 'preparations', 'notes', 'allergens', 'servings', 'cookingMethod', 'sourceText'].includes(event.target.name)) {
    form.elements.namedItem('allergenReviewConfirmed').checked = false
    $('allergen-review-status').textContent = '当前配方已修改；请重新核对全部食材、调味品配料及过敏原标签后确认。'
  }
}
form.addEventListener('change', invalidateAllergenReviewConfirmation)
$('nutrition-draft-apply').addEventListener('click', applyNutritionDraft)
$('nutrition-estimate-open').addEventListener('click', openNutritionEstimate)
$('nutrition-estimate-run').addEventListener('click', runNutritionEstimate)
$('nutrition-estimate-panel').addEventListener('keydown', event => { if (event.key === 'Enter' && event.target.tagName !== 'TEXTAREA') event.preventDefault() })
form.elements.namedItem('cuisine').addEventListener('change', () => renderCuisineEvidence())
function recipeFilterChanged() { if (recipeBusy || saving) return; recipePage = 1; selectedRecipes.clear(); renderRecipes() }
$('search').addEventListener('input', recipeFilterChanged)
$('recipe-readiness-scope').addEventListener('change', onRecipeReadinessScopeChange)
for (const id of ['availability', 'recipe-cuisine-group', 'recipe-cuisine', 'recipe-diet', 'recipe-completeness']) $(id).addEventListener('change', recipeFilterChanged)
$('recipe-filter-reset').addEventListener('click', () => { if (recipeBusy || saving) return; resetRecipeFilters(); renderRecipes() })
$('library-active').addEventListener('click', () => switchRecipeView('active'))
$('library-trash').addEventListener('click', () => switchRecipeView('trash'))
$('library-names').addEventListener('click', () => switchRecipeView('names'))
$('recipe-name-search').addEventListener('input', () => { if (!recipeBusy && !saving) { recipePage = 1; renderRecipes() } })
$('recipe-page-prev').addEventListener('click', () => changeRecipePage(recipePage - 1))
$('recipe-page-next').addEventListener('click', () => changeRecipePage(recipePage + 1))
$('recipe-page-size').addEventListener('change', () => {
  if (recipeBusy || saving || libraryLoading) return
  const size = Number($('recipe-page-size').value)
  if (![10, 20, 50].includes(size)) return
  recipePageSize = size; recipePage = 1; renderRecipes()
})
$('candidate-editor-cancel').addEventListener('click', () => { if (!recipeBusy && !saving) editRecipe(null, true) })
$('select-filtered').addEventListener('click', () => {
  if (recipeBusy || saving || libraryLoading) return
  const filtered = filterRecipes(recipeItems(), recipeFilters())
  const allSelected = filtered.every(recipe => selectedRecipes.has(recipe.id))
  selectedRecipes = allSelected ? new Set() : new Set(filtered.map(recipe => recipe.id))
  renderRecipes()
})
$('clear-selection').addEventListener('click', () => { if (recipeBusy || saving) return; selectedRecipes.clear(); renderRecipes() })
$('bulk-trash').addEventListener('click', () => manageRecipes('trash', [...selectedRecipes]))
$('bulk-restore').addEventListener('click', () => manageRecipes('restore', [...selectedRecipes]))
$('refresh').addEventListener('click', () => refresh().then(() => status('已刷新')).catch(error => status(error.message, true)))
$('logout').addEventListener('click', () => { clearWorkspace(); status('已退出') })
$('user-search-form').addEventListener('submit', event => { event.preventDefault(); resetUserDetail(); loadUsers(1).catch(error => status(error.message, true)) })
$('user-type').addEventListener('change', () => { resetUserDetail(); loadUsers(1).catch(error => status(error.message, true)) })
$('users-refresh').addEventListener('click', async () => {
  try { await loadUsers(); if (selectedUserId !== null) await loadUserDetail(selectedUserId, behaviorPage); status('已刷新用户数据') }
  catch (error) { resetUserDetail(); renderUsers(); status(error.message, true) }
})
$('users-prev').addEventListener('click', () => loadUsers(usersPage - 1).catch(error => status(error.message, true)))
$('users-next').addEventListener('click', () => loadUsers(usersPage + 1).catch(error => status(error.message, true)))
$('behavior-prev').addEventListener('click', () => { if (selectedUserId !== null) loadUserDetail(selectedUserId, behaviorPage - 1).catch(error => status(error.message, true)) })
$('behavior-next').addEventListener('click', () => { if (selectedUserId !== null) loadUserDetail(selectedUserId, behaviorPage + 1).catch(error => status(error.message, true)) })
$('import-button').addEventListener('click', () => $('import-file').click())
$('import-file').addEventListener('change', async event => {
  const file = event.target.files[0]
  if (!file || recipeBusy || saving || libraryView !== 'active') return
  const epoch = workspaceEpoch
  recipeBusy = true; renderRecipes()
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error('文件超过5MB，请分批导入')
    const parsed = JSON.parse(await file.text())
    if (epoch !== workspaceEpoch) return
    let items = Array.isArray(parsed) ? parsed : parsed.items
    // A JSON file cannot assert that the administrator just reviewed each
    // recipe in this session. Review imported allergens one dish at a time.
    items = clearImportedAllergenConfirmations(items)
    if (Array.isArray(items) && items.some(item => item && item.nutrition)) {
      if (!window.confirm('导入文件包含营养资料。请确认已逐项复核对应的配方、份量和数据来源；未复核请取消，去除营养字段后再导入。')) return
      items = items.map(item => item && item.nutrition ? { ...item, nutritionReviewConfirmed: true } : item)
    }
    const result = await api('import', 'POST', { items })
    await refresh(); status(`成功导入 ${result.imported} 道菜谱；过敏原请逐道核对并确认`)
  } catch (error) { if (epoch === workspaceEpoch) status(`导入失败：${error.message}`, true) }
  finally { event.target.value = ''; if (epoch === workspaceEpoch) { recipeBusy = false; renderRecipes() } }
})
$('export').addEventListener('click', () => {
  if (recipeBusy || saving || libraryView !== 'active') return
  try {
  const data = formRecipe()
  delete data.allergenReviewConfirmed
  const url = URL.createObjectURL(new Blob([JSON.stringify({ items: [data] }, null, 2)], { type: 'application/json' }))
  const link = element('a'); link.href = url; link.download = 'recipe-example.json'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (error) { status(error.message, true) }
})
renderRecipes()
