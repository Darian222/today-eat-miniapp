// Render real WXML/WXSS with synthetic test state. This is not a WeChat runtime.
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { pagePreview } from '../server/scripts/miniapp-preview.js'
const require = createRequire(import.meta.url)
const { foods } = require('../data/foods.js')
const { enrichFoods } = require('../utils/food-profile.js')
const { RECOMMENDATION_MODES, getDefaultFilters, getRecommendationCandidates, selectRecommendation, getPerServingNutrition, DEFAULT_PREFERENCES, DEFAULT_NUTRITION_RULES } = require('../utils/recommendation.js')
const { normalizeBodyProfile, estimateNutritionPlan, nutritionRulesForMeal } = require('../utils/nutrition-profile.js')
const { buildMealSuggestion, buildDayPlan, parseBodyProfileMessage } = require('../utils/nutrition-workflow.js')
const executable = process.argv[2]
if (!executable) throw new Error('Pass the path to an Edge or Chrome executable.')
const reportDir = fileURLToPath(new URL('../server/reports/local-recommendations/', import.meta.url))
await fs.mkdir(reportDir, { recursive: true })
const browserProfile = await fs.mkdtemp(path.join(reportDir, 'browser-'))
const browser = spawn(executable, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', `--user-data-dir=${browserProfile}`, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', 'about:blank'], { stdio: 'ignore', windowsHide: true, cwd: browserProfile })
let socket
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
try {
  let port
  for (let i = 0; i < 60; i++) {
    try { port = (await fs.readFile(path.join(browserProfile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; break } catch {}
    if (browser.exitCode !== null) throw new Error('Browser exited before opening its inspection endpoint.')
    await pause(150)
  }
  assert.ok(port)
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }) })
  let sequence = 0
  const pending = new Map()
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (!message.id || !pending.has(message.id)) return
    const { resolve, reject, timer } = pending.get(message.id)
    clearTimeout(timer); pending.delete(message.id)
    message.error ? reject(new Error(message.error.message)) : resolve(message.result)
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Browser inspection timed out: ${method}`)) }, 10000)
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }))
  })
  await send('Page.enable'); await send('Runtime.enable')
  const evaluate = async expression => {
    const value = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (value.exceptionDetails) throw new Error(value.exceptionDetails.text)
    return value.result.value
  }
  const allFoods = enrichFoods(foods).map(food => {
    const n = getPerServingNutrition(food)
    return { ...food, mealTimeLabel: food.mealTimes.join(' · '), perServingNutritionLabel: n ? `每人份约 ${Math.round(n.energyKcal)} 千卡 · 蛋白质 ${n.proteinG.toFixed(1)}g · 膳食纤维 ${n.fiberG.toFixed(1)}g · 钠 ${Math.round(n.sodiumMg)}mg` : '营养信息待补充' }
  })
  const bodyProfile = normalizeBodyProfile({ heightCm: '170', weightKg: '70', age: '25', sex: 'male', activityLevel: 'light', goal: 'gentle-loss', targetWeightKg: '65', specialStatus: 'none' })
  const bodyPlan = estimateNutritionPlan(bodyProfile)
  const personalizedMeal = nutritionRulesForMeal(bodyPlan, '午餐')
  const scenes = RECOMMENDATION_MODES.flatMap(mode => {
    const filters = { ...getDefaultFilters(), mode: mode.key, mealTime: mode.key === 'fat-loss' ? '午餐' : '不限' }
    const preferences = { ...DEFAULT_PREFERENCES, tastes: ['清淡'], ingredients: ['鸡肉'], cuisines: ['粤菜'] }
    const nutritionRules = mode.key === 'fat-loss' ? personalizedMeal : DEFAULT_NUTRITION_RULES
    const { candidates } = getRecommendationCandidates(allFoods, filters, [], 0, null, preferences, nutritionRules)
    const currentFood = selectRecommendation({ foods: allFoods, candidates, mode: mode.key, preferences, nutritionRules, random: () => 0.2 })
    assert.ok(currentFood, mode.key)
    const shared = { catalogConnected: true, catalogSourceLabel: '统一菜谱库 · 已同步', catalogNotice: '静态测试配方状态', filters, selectedMode: mode, candidateCount: candidates.length, preferences, preferenceInputs: { tastes: '清淡', ingredients: '鸡肉', cuisines: '粤菜', excludeIngredients: '' }, preferenceSummary: '清淡 · 鸡肉 · 粤菜', favoritesCount: 3,
      bodyProfile, bodyInputs: { ...bodyProfile }, bodyPlan, personalizedMeal, nutritionRules, bodyProfileEditing: false, isPersonalNutritionReady: true }
    return [
      { name: `${mode.key}-settings`, route: 'pages/index/index', data: { ...shared, filtersExpanded: true, bodyProfileEditing: mode.key === 'fat-loss', isPersonalNutritionReady: mode.key !== 'fat-loss', candidateCount: mode.key === 'fat-loss' ? 0 : candidates.length } },
      { name: `${mode.key}-result`, route: 'pages/index/index', data: { ...shared, currentFood, decisionStage: 'result', showRecommendationDetails: true } }
    ]
  })
  const fatMode = RECOMMENDATION_MODES.find(mode => mode.key === 'fat-loss')
  scenes.push({ name: 'fat-loss-empty', route: 'pages/index/index', data: { filters: { ...getDefaultFilters(), mode: 'fat-loss' }, selectedMode: fatMode, candidateCount: 0 } })
  const blockedProfile = normalizeBodyProfile({ ...bodyProfile, age: '17' })
  scenes.push({ name: 'fat-loss-unsupported', route: 'pages/index/index', data: { filters: { ...getDefaultFilters(), mode: 'fat-loss' }, selectedMode: fatMode, candidateCount: 0, bodyInputs: blockedProfile, bodyPlan: estimateNutritionPlan(blockedProfile) } })
  const context = { foods: allFoods, bodyProfile, plan: bodyPlan, mealTime: '午餐', preferences: DEFAULT_PREFERENCES, filters: { ...getDefaultFilters(), mode: 'fat-loss', mealTime: '午餐' }, history: [], avoidRecentDays: 7 }
  scenes.push({ name: 'fat-loss-planning', route: 'pages/index/index', data: {
    filters: context.filters, selectedMode: fatMode, candidateCount: getRecommendationCandidates(allFoods, context.filters, [], 0, null, DEFAULT_PREFERENCES, personalizedMeal).candidates.length, bodyProfile, bodyInputs: { ...bodyProfile }, bodyPlan, personalizedMeal, nutritionRules: personalizedMeal, bodyProfileEditing: false, isPersonalNutritionReady: true,
    nutritionMealSuggestion: buildMealSuggestion(context), nutritionDayPlan: buildDayPlan(context), goalChatVisible: true, goalChatMessage: '体重现在75公斤，想维持体重', goalChatPreview: parseBodyProfileMessage('体重现在75公斤，想维持体重', bodyProfile)
  } })
  const catalog = JSON.parse(await fs.readFile(new URL('../server/catalog/howtocook/recipes.json', import.meta.url), 'utf8'))
  const menuRows = catalog.items.slice(0, 3).map((recipe, index) => ({ recipeId: index + 1, name: recipe.name, emoji: recipe.emoji, cuisine: recipe.cuisine, mealRole: recipe.mealRole,
    description: recipe.description.slice(0, 100), ingredientSummary: recipe.ingredients.slice(0, 3).join(' · ').slice(0, 90), timeLabel: `约 ${recipe.cookingTime} 分钟`, nutritionLabel: '营养待补充' }))
  const menuData = { connected: true, totalCount: catalog.items.length, matchedCount: catalog.items.length, pageCount: Math.ceil(catalog.items.length / 16), page: 1, hasNext: true, items: menuRows, sourceLabel: '统一菜谱库 · 已同步', notice: '首页与菜单共用已上架菜谱，三个推荐模式已同步。' }
  scenes.push({ name: 'menu-connect', route: 'pages/menu/menu', data: {} })
  scenes.push({ name: 'menu-data', route: 'pages/menu/menu', data: menuData })
  scenes.push({ name: 'menu-empty', route: 'pages/menu/menu', data: { connected: true, sourceLabel: '统一菜谱库 · 已同步', notice: '统一菜谱库暂无已上架菜谱，请先在后台上架，再同步。' } })
  scenes.push({ name: 'menu-offline', route: 'pages/menu/menu', data: { ...menuData, sourceLabel: '统一菜谱库 · 离线可用', notice: '使用上次同步的菜谱副本，离线期间无法获知后台下架变更。', error: '无法连接菜谱服务，请检查服务地址与网络' } })
  scenes.push({ name: 'menu-legacy-backup', route: 'pages/menu/menu', data: { ...menuData, hasLegacyData: true, customCount: 3, overrideCount: 2, excludedCount: 5 } })
  const fullRecipe = catalog.items.find(item => item.name.includes('宫保鸡丁') && item.name.includes('进阶')) || catalog.items[0]
  scenes.push({ name: 'backend-catalog', route: 'pages/index/index', data: { catalogConnected: true, catalogSourceLabel: '后台已上架菜谱', catalogNotice: '三个推荐模式已同步后台已上架菜谱。', candidateCount: catalog.items.length } })
  scenes.push({ name: 'backend-nutrition-empty', route: 'pages/index/index', data: { filters: { ...getDefaultFilters(), mode: 'fat-loss' }, selectedMode: fatMode, catalogConnected: true, nutritionMissingCount: catalog.items.length, candidateCount: 0, bodyPlan, personalizedMeal, isPersonalNutritionReady: true } })
  scenes.push({ name: 'full-source-recipe', route: 'pages/recipe-detail/recipe-detail', data: { recipe: fullRecipe, people: fullRecipe.servings, portionScale: 1, loading: false, showOriginal: true } })
  scenes.push({ name: 'offline-source-recipe', route: 'pages/recipe-detail/recipe-detail', data: { recipe: fullRecipe, people: fullRecipe.servings, portionScale: 1, loading: false, offlineCopy: true } })
  const results = []
  for (const width of [320, 390, 430]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 1050, deviceScaleFactor: 1, mobile: false })
    for (const scene of scenes) {
      const html = await pagePreview(scene.route, scene.data, { width })
      await fs.writeFile(path.join(reportDir, `${scene.name}-${width}.html`), html)
      const { frameTree } = await send('Page.getFrameTree')
      await send('Page.setDocumentContent', { frameId: frameTree.frame.id, html })
      await evaluate('document.fonts.ready.then(() => true)')
      await evaluate('document.getAnimations().forEach(animation => { if (animation.effect.getComputedTiming().iterations !== Infinity) animation.finish() }); true')
      const layout = await evaluate('({width: innerWidth, scrollWidth: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight})')
      if (layout.scrollWidth > width + 1) {
        const overflowing = await evaluate('Array.from(document.querySelectorAll("*")).filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 2).map(el => ({class:el.className,tag:el.tagName,width:el.clientWidth,scroll:el.scrollWidth})).slice(-15)')
        console.error(JSON.stringify(overflowing))
        const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
        await fs.writeFile(path.join(reportDir, 'overflow.png'), Buffer.from(data, 'base64'))
      }
      assert.ok(layout.scrollWidth <= width + 1, `${scene.name} at ${width}: page overflows ${layout.scrollWidth}`)
      if (width === 390) {
        const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: layout.height, scale: 1 } })
        await fs.writeFile(path.join(reportDir, `${scene.name}.png`), Buffer.from(data, 'base64'))
      }
      results.push({ scene: scene.name, width, scrollWidth: layout.scrollWidth })
    }
  }
  await fs.writeFile(path.join(reportDir, 'checks.json'), JSON.stringify({ boundary: 'Static WXML/WXSS approximation; not a WeChat runtime.', results }, null, 2))
  console.log(`Checked ${results.length} static page states at 320/390/430 px; screenshots: ${reportDir}`)
} finally {
  if (socket) socket.close()
  browser.kill()
  // Keep the isolated browser profile with the ignored QA artifacts; never delete outside the workspace.
}
