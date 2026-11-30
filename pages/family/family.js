const api = require('../../utils/api.js')

const tabs = [
  { key: 'overview', label: '家庭' },
  { key: 'pantry', label: '食材' },
  { key: 'plans', label: '菜单' },
  { key: 'shopping', label: '采购' },
  { key: 'stats', label: '统计' }
]
const ageGroups = ['儿童', '青少年', '成年人', '老年人']
const mealTypes = ['早餐', '午餐', '晚餐', '加餐']

function today() {
  const date = new Date(Date.now() + 8 * 60 * 60 * 1000)
  return date.toISOString().slice(0, 10)
}

function dateLabel() {
  const date = new Date(Date.now() + 8 * 60 * 60 * 1000)
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
  return `${date.toISOString().slice(0, 10)}，${weekdays[date.getUTCDay()]}`
}

function emptyDashboard() {
  return { household: null, members: [], pantry: [], mealPlans: [], shopping: [], alerts: [], stats: {}, summary: {} }
}

function emptyDashboardView() {
  return {
    dateLabel: dateLabel(),
    memberCount: 0,
    todayPlan: null,
    topAlert: null,
    actions: [],
    week: { completed: 0, total: 0, days: [] }
  }
}

function addDays(dateText, amount) {
  const date = new Date(`${dateText}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + amount)
  return date.toISOString().slice(0, 10)
}

function dashboardView(dashboard) {
  if (!dashboard || !dashboard.household) return emptyDashboardView()
  const currentDate = today()
  const plans = dashboard.mealPlans || []
  const alerts = dashboard.alerts || []
  const todayPlans = plans.filter(item => item.date === currentDate)
  const todayPlan = todayPlans.find(item => item.status === 'planned') || todayPlans[0] || null
  const alertLabels = { expiry: '到期', stock: '补货', shopping: '采购', meal: '用餐' }
  const alertTabs = { expiry: 'pantry', stock: 'pantry', shopping: 'shopping', meal: 'plans' }
  const actions = alerts.slice(0, 3).map(item => ({
    ...item,
    label: item.level === 'critical' && item.type === 'expiry' ? '过期' : (alertLabels[item.type] || '提醒'),
    tab: alertTabs[item.type] || 'stats'
  }))
  const day = new Date(`${currentDate}T00:00:00Z`).getUTCDay()
  const monday = addDays(currentDate, -(day === 0 ? 6 : day - 1))
  const weekDays = Array.from({ length: 7 }, (_, index) => addDays(monday, index))
  const weekPlans = plans.filter(item => weekDays.includes(item.date))
  const completed = weekPlans.filter(item => item.status === 'completed').length

  return {
    dateLabel: dateLabel(),
    memberCount: (dashboard.members || []).length || Number((dashboard.summary && dashboard.summary.collaboratorCount) || 1),
    todayPlan,
    topAlert: alerts[0] ? { ...alerts[0], tab: alertTabs[alerts[0].type] || 'stats' } : null,
    actions,
    week: {
      completed,
      total: weekPlans.length,
      days: weekDays.map(date => {
        const dayPlans = weekPlans.filter(item => item.date === date)
        return {
          date,
          state: dayPlans.some(item => item.status === 'completed') ? 'completed' : dayPlans.length ? 'planned' : 'empty'
        }
      })
    }
  }
}

function splitTags(value) {
  return [...new Set(String(value || '').split(/[，,、]/).map(item => item.trim()).filter(Boolean))].slice(0, 20)
}

Page({
  data: {
    loading: true,
    loginRequired: false,
    saving: false,
    error: '',
    tabs,
    activeTab: 'overview',
    dashboard: emptyDashboard(),
    dashboardView: emptyDashboardView(),
    memberPanelOpen: false,
    pantryFormOpen: false,
    planFormOpen: false,
    shoppingFormOpen: false,
    createName: '',
    inviteCode: '',
    ageGroups,
    ageIndex: 2,
    mealTypes,
    mealTypeIndex: 2,
    recipes: [],
    recipeNames: [],
    recipeIndex: 0,
    editingMemberId: null,
    recommendations: null,
    recommendationLoading: false,
    memberForm: { name: '', relation: '', healthTags: '', allergies: '' },
    pantryForm: { name: '', category: '其他', quantity: '1', unit: '份', producedOn: '', purchasedOn: today(), expiresOn: '', cost: '', storageLocation: '冰箱', minimumQuantity: '0' },
    planForm: { date: today(), servings: '2' },
    weekPlan: null,
    weekPlanLoading: false,
    weekPlanForm: { from: today(), servings: '2' },
    shoppingForm: { name: '', quantityText: '', category: '其他', estimatedCost: '' }
  },

  onShow() { this.load() },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()) },

  async load() {
    const context = api.captureContext()
    this.setData({ loading: true, error: '' })
    try {
      if (!api.getSession()) {
        this.setData({ loading: false, loginRequired: true, dashboard: emptyDashboard(), dashboardView: emptyDashboardView(), recommendations: null })
        return
      }
      this.setData({ loginRequired: false })
      const [dashboard, recipes] = await Promise.all([
        api.request('/api/family/dashboard'),
        api.request('/api/recipes?page=1&pageSize=100')
      ])
      api.assertContext(context)
      const displayDashboard = {
        ...dashboard,
        members: (dashboard.members || []).map(item => ({ ...item, initial: String(item.name || '家').slice(0, 1) }))
      }
      this.setData({
        dashboard: displayDashboard,
        dashboardView: dashboardView(displayDashboard),
        recipes: recipes.items || [],
        recipeNames: (recipes.items || []).map(item => item.name),
        recipeIndex: Math.min(this.data.recipeIndex, Math.max(0, (recipes.items || []).length - 1)),
        loading: false
      })
    } catch (error) {
      this.setData({ loading: false, error: error.message || '家庭数据加载失败' })
    }
  },

  onLoginEntry() { wx.navigateTo({ url: '/pages/login/login' }) },
  onBrowseRecipes() { wx.switchTab({ url: '/pages/index/index' }) },
  onTab(e) { this.setData({ activeTab: e.currentTarget.dataset.key }) },
  onTogglePanel(e) {
    const panel = e.currentTarget.dataset.panel
    if (panel && Object.prototype.hasOwnProperty.call(this.data, panel)) this.setData({ [panel]: !this.data[panel] })
  },
  onAlertAction(e) { this.setData({ activeTab: e.currentTarget.dataset.tab || 'stats' }) },
  onHeroAction(e) {
    const plan = this.data.dashboardView.todayPlan
    if (plan && plan.status === 'planned') return this.onCompletePlan(e)
    if (plan) return this.setData({ activeTab: 'plans' })
    this.setData({ activeTab: 'plans', planFormOpen: true, 'planForm.date': today() })
  },
  onCreateName(e) { this.setData({ createName: e.detail.value }) },
  onInviteCode(e) { this.setData({ inviteCode: e.detail.value }) },
  onFormInput(e) {
    const { group, field } = e.currentTarget.dataset
    this.setData({ [`${group}.${field}`]: e.detail.value })
  },
  onAgeChange(e) { this.setData({ ageIndex: Number(e.detail.value) }) },
  onMealTypeChange(e) { this.setData({ mealTypeIndex: Number(e.detail.value) }) },
  onRecipeChange(e) { this.setData({ recipeIndex: Number(e.detail.value) }) },

  async action(work, successText) {
    if (this.data.saving) return
    this.setData({ saving: true })
    try {
      await work()
      await this.load()
      if (successText) wx.showToast({ title: successText, icon: 'success' })
    } catch (error) {
      api.showError(error)
    } finally {
      this.setData({ saving: false })
    }
  },

  onCreateFamily() {
    return this.action(() => api.request('/api/family', {
      method: 'POST', data: { name: this.data.createName }
    }), '家庭已创建')
  },
  onJoinFamily() {
    return this.action(() => api.request('/api/family/join', {
      method: 'POST', data: { inviteCode: this.data.inviteCode }
    }), '已加入家庭')
  },
  onCopyInvite() {
    const code = this.data.dashboard.household && this.data.dashboard.household.inviteCode
    if (code) wx.setClipboardData({ data: code, success: () => wx.showToast({ title: '邀请码已复制', icon: 'success' }) })
  },
  onLeaveFamily() {
    const household = this.data.dashboard.household
    if (!household) return
    const collaborators = Number(this.data.dashboard.summary.collaboratorCount || 1)
    const content = household.role === 'owner'
      ? collaborators > 1 ? '退出后，家庭管理员将自动移交给最早加入的家人，家庭数据会继续保留。' : '当前只有你一个账号，退出将解散家庭并删除家庭库存、菜单和采购数据。'
      : '退出后你将无法继续查看这个家庭的库存、菜单和采购数据。'
    wx.showModal({ title: '确认退出家庭？', content, success: ({ confirm }) => {
      if (confirm) this.action(() => api.request('/api/family/membership', { method: 'DELETE' }), '已退出家庭')
    } })
  },
  onAddMember() {
    const form = this.data.memberForm
    return this.action(async () => {
      const editingId = this.data.editingMemberId
      await api.request(editingId ? `/api/family/members/${editingId}` : '/api/family/members', {
        method: editingId ? 'PUT' : 'POST', data: {
          name: form.name, relation: form.relation || '家庭成员', ageGroup: ageGroups[this.data.ageIndex],
          healthTags: splitTags(form.healthTags), allergies: splitTags(form.allergies)
        }
      })
      this.setData({ editingMemberId: null, memberForm: { name: '', relation: '', healthTags: '', allergies: '' } })
    }, this.data.editingMemberId ? '成员档案已更新' : '成员已添加')
  },
  onEditMember(e) {
    const member = this.data.dashboard.members.find(item => Number(item.id) === Number(e.currentTarget.dataset.id))
    if (!member) return
    this.setData({
      editingMemberId: member.id,
      memberPanelOpen: true,
      ageIndex: Math.max(0, ageGroups.indexOf(member.ageGroup)),
      memberForm: { name: member.name, relation: member.relation, healthTags: member.healthTags.join('、'), allergies: member.allergies.join('、') }
    })
  },
  onCancelMemberEdit() {
    this.setData({ editingMemberId: null, memberForm: { name: '', relation: '', healthTags: '', allergies: '' }, ageIndex: 2 })
  },
  onDeleteMember(e) {
    const id = e.currentTarget.dataset.id
    wx.showModal({ title: '移除该成员档案？', content: '不会删除任何微信账号。', success: ({ confirm }) => {
      if (confirm) this.action(() => api.request(`/api/family/members/${id}`, { method: 'DELETE' }), '成员已移除')
    } })
  },

  onAddPantry() {
    const form = this.data.pantryForm
    return this.action(async () => {
      await api.request('/api/pantry/items', {
        method: 'POST', data: {
          ...form, quantity: Number(form.quantity), cost: form.cost === '' ? null : Number(form.cost),
          minimumQuantity: Number(form.minimumQuantity || 0), producedOn: form.producedOn || null,
          purchasedOn: form.purchasedOn || null, expiresOn: form.expiresOn || null
        }
      })
      this.setData({ 'pantryForm.name': '', 'pantryForm.quantity': '1', 'pantryForm.cost': '', 'pantryForm.producedOn': '', 'pantryForm.expiresOn': '', 'pantryForm.minimumQuantity': '0' })
    }, '食材已入库')
  },
  onPantryUse(e) {
    const { id, type, quantity, unit } = e.currentTarget.dataset
    wx.showModal({
      title: type === 'wasted' ? '记录食材浪费' : '记录食材使用',
      content: `当前库存 ${quantity}${unit}，请输入本次出库数量。`, editable: true, placeholderText: '例如：1',
      success: ({ confirm, content }) => {
        if (!confirm) return
        this.action(() => api.request(`/api/pantry/items/${id}/use`, {
          method: 'POST', data: { eventType: type, quantity: Number(content) }
        }), type === 'wasted' ? '浪费记录已保存' : '库存已扣减')
      }
    })
  },
  onPantryAdjust(e) {
    const { id, quantity, unit } = e.currentTarget.dataset
    wx.showModal({
      title: '盘点实际库存', content: `当前 ${quantity}${unit}，请输入盘点后的总数量。`, editable: true, placeholderText: String(quantity),
      success: ({ confirm, content }) => {
        if (!confirm) return
        const value = Number(content)
        if (!Number.isFinite(value) || value < 0) return api.showError(new Error('请输入不小于0的有效数量'))
        this.action(() => api.request(`/api/pantry/items/${id}`, { method: 'PUT', data: { quantity: value } }), '库存盘点已保存')
      }
    })
  },

  onAddPlan() {
    const recipe = this.data.recipes[this.data.recipeIndex]
    if (!recipe) return api.showError(new Error('暂无可用菜谱'))
    return this.action(() => api.request('/api/meal-plans', {
      method: 'POST', data: {
        date: this.data.planForm.date,
        mealType: mealTypes[this.data.mealTypeIndex],
        recipeId: recipe.id,
        servings: Number(this.data.planForm.servings)
      }
    }), '菜单已安排')
  },
  onDeletePlan(e) {
    return this.action(() => api.request(`/api/meal-plans/${e.currentTarget.dataset.id}`, { method: 'DELETE' }), '菜单已移除')
  },
  async onCompletePlan(e) {
    if (this.data.saving) return
    const id = e.currentTarget.dataset.id
    try {
      const preview = await api.request(`/api/meal-plans/${id}/deductions`)
      const matched = preview.deductions.length
      const unmatched = preview.unmatched.length
      wx.showModal({
        title: '确认完成本餐',
        content: `可可靠匹配并自动扣减 ${matched} 个库存批次，${unmatched} 项需按实际用量手工登记。是否完成？`,
        success: ({ confirm }) => {
          if (!confirm) return
          this.action(() => api.request(`/api/meal-plans/${id}/complete`, {
            method: 'POST', data: { actualServings: preview.servings, deductions: preview.deductions.map(item => ({ itemId: item.itemId, quantity: item.quantity })) }
          }), '用餐与库存记录已完成')
        }
      })
    } catch (error) { api.showError(error) }
  },
  async onFamilyRecommend() {
    if (this.data.recommendationLoading) return
    const context = api.captureContext()
    this.setData({ recommendationLoading: true })
    try {
      const recommendations = await api.request('/api/family/recommendations')
      api.assertContext(context)
      this.setData({ recommendations })
    } catch (error) { api.showError(error) }
    finally { this.setData({ recommendationLoading: false }) }
  },
  onOpenRecipe(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (id > 0) wx.navigateTo({ url: `/pages/recipe-detail/recipe-detail?id=${id}` })
  },

  onClearWeekPlan() { this.setData({ weekPlan: null }) },
  onPreviewWeekPlan() {
    if (this.data.weekPlanLoading) return
    const context = api.captureContext()
    const form = this.data.weekPlanForm
    this.setData({ weekPlanLoading: true })
    api.request('/api/family/weekly-plan/preview', {
      method: 'POST',
      data: { from: form.from, days: 7, servings: Number(form.servings) || 2 }
    }).then(plan => {
      api.assertContext(context)
      this.setData({ weekPlan: plan })
    }).catch(error => api.showError(error)).finally(() => this.setData({ weekPlanLoading: false }))
  },
  onApplyWeekPlan() {
    const plan = this.data.weekPlan
    if (!plan || this.data.saving) return
    const items = plan.days.flatMap(day => day.meals.map(meal => ({ date: day.date, mealType: meal.mealType, recipeId: meal.recipe.id, servings: meal.servings })))
    wx.showModal({
      title: '采用这份菜单？',
      content: `将安排${items.length}餐；已有餐次会跳过。采用后按菜单补齐采购清单。`,
      success: async ({ confirm }) => {
        if (!confirm) return
        this.setData({ saving: true })
        try {
          const applied = await api.request('/api/family/weekly-plan/apply', {
            method: 'POST',
            data: { from: plan.from, days: plan.dayCount, servings: plan.servings, items }
          })
          let shoppingAdded = 0
          if (applied.created) {
            const shopping = await api.request('/api/shopping-list/generate', { method: 'POST', data: { from: plan.from, to: plan.to } })
            shoppingAdded = shopping.added || 0
          }
          this.setData({ weekPlan: null })
          await this.load()
          const skippedText = applied.skipped ? `，${applied.skipped}餐已存在` : ''
          wx.showToast({ title: `已安排${applied.created}餐${skippedText}，清单+${shoppingAdded}项`, icon: 'none' })
        } catch (error) {
          api.showError(error)
        } finally {
          this.setData({ saving: false })
        }
      }
    })
  },

  onGenerateShopping() {
    return this.action(() => api.request('/api/shopping-list/generate', {
      method: 'POST', data: { from: today() }
    }), '采购清单已更新')
  },
  onAddShopping() {
    const form = this.data.shoppingForm
    return this.action(async () => {
      await api.request('/api/shopping-list/items', {
        method: 'POST', data: { ...form, estimatedCost: form.estimatedCost === '' ? null : Number(form.estimatedCost) }
      })
      this.setData({ shoppingForm: { name: '', quantityText: '', category: '其他', estimatedCost: '' } })
    }, '采购项已添加')
  },
  onShoppingToggle(e) {
    return this.action(() => api.request(`/api/shopping-list/items/${e.currentTarget.dataset.id}`, {
      method: 'PUT', data: { purchased: e.detail.value }
    }))
  },
  onShoppingStock(e) {
    const item = this.data.dashboard.shopping.find(value => Number(value.id) === Number(e.currentTarget.dataset.id))
    if (!item || item.stocked) return
    wx.showModal({
      title: '采购完成并入库', content: '请输入“数量 单位”，例如：2 盒。入库后可继续在食材页补充保质期。', editable: true, placeholderText: '例如：2 盒',
      success: ({ confirm, content }) => {
        if (!confirm) return
        const matched = String(content || '').trim().match(/^(\d+(?:\.\d+)?)\s*([^\s]{1,12})$/)
        if (!matched) return api.showError(new Error('请按“数量 单位”填写，例如：2 盒'))
        this.action(() => api.request(`/api/shopping-list/items/${item.id}/purchase`, {
          method: 'POST', data: { quantity: Number(matched[1]), unit: matched[2], purchasedOn: today(), cost: item.estimatedCost, storageLocation: '冰箱' }
        }), '采购项已转入库存')
      }
    })
  },
  onDeleteShopping(e) {
    return this.action(() => api.request(`/api/shopping-list/items/${e.currentTarget.dataset.id}`, { method: 'DELETE' }), '采购项已删除')
  }
})
