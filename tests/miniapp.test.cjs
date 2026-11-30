const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const { pathToFileURL } = require('node:url')
const root = path.resolve(__dirname,'..')

function client(base, loginCode = 'test-code') {
  const storage = new Map([['recipe-api-base-v1',base]])
  const tasks = new Set(), cache = new Map(), notices = [], navigations = [], clipboards = []
  const wx = {
    login: options => options.success({code:loginCode}),
    getStorageSync: key => storage.get(key) || '', setStorageSync: (key,value) => storage.set(key,value), removeStorageSync: key => storage.delete(key),
    getRandomValues: ({length,success}) => { const b = randomBytes(length); success({randomValues:b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)}) },
    showModal: options => options.success({confirm:true}), showToast: options => notices.push(options.title),
    setClipboardData: options => clipboards.push(options.data),
    showShareMenu() {}, stopPullDownRefresh() {}, navigateTo: options => navigations.push(options.url), switchTab: options => navigations.push(options.url),
    request(options) {
      const task = (async () => {
        try { const response = await fetch(options.url,{method:options.method,headers:options.header,...(options.data ? {body:JSON.stringify(options.data)}:{})}); options.success({statusCode:response.status,data:await response.json()}) }
        catch(error) { options.fail(error) }
      })()
      tasks.add(task); task.finally(() => tasks.delete(task))
    }
  }
  function load(filename) {
    const full = path.resolve(root,filename)
    if (full === path.join(root, 'utils/service-config.js')) return { baseUrl: 'http://127.0.0.1:3000', allowDevelopmentOverride: true }
    if(cache.has(full)) return cache.get(full)
    const module = {exports:{}}
    let captured
    const sandbox = {module,exports:module.exports,wx,console,Page: definition => {captured=definition},getApp:()=>({globalData:{}}),setTimeout,clearTimeout,setInterval,clearInterval,
      require: name => load(path.resolve(path.dirname(full), name))}
    vm.runInNewContext(fs.readFileSync(full,'utf8'),sandbox,{filename:full})
    if(captured) {
      captured.data = JSON.parse(JSON.stringify(captured.data))
      captured.setData = function(patch,callback) {
        for(const [key,value] of Object.entries(patch)) {
          const keys=key.split('.');let object=this.data
          for(const k of keys.slice(0,-1)) object=object[k]
          object[keys.at(-1)]=value
        }
        if(callback)callback()
      }
    }
    cache.set(full,captured||module.exports);return captured||module.exports
  }
  async function idle(){for(let i=0;i<10;i++){await Promise.all([...tasks]);await new Promise(r=>setTimeout(r,2));if(!tasks.size)return}}
  return {load,wx,storage,notices,navigations,clipboards,idle}
}

test('开放菜谱导入后，来源许可通过API、离线同步与详情复制完整保留', async t => {
  const { openDatabase } = await import(pathToFileURL(path.join(root, 'server/src/database.js')))
  const { createApp } = await import(pathToFileURL(path.join(root, 'server/src/app.js')))
  const db = openDatabase(), adminToken = 'wiki-import-integration-'.repeat(3)
  const server = createApp(db, { authMode: 'guest', adminToken })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const base = `http://127.0.0.1:${server.address().port}`, c = client(base)
  const existing = new Set(db.prepare('SELECT name FROM recipes').all().map(row => row.name))
  const item = JSON.parse(fs.readFileSync(path.join(root, 'server/catalog/wikibooks/recipes.json'), 'utf8')).items.find(value => !existing.has(value.name))
  assert.ok(item)
  const response = await fetch(base + '/api/admin/import', { method: 'POST', headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ items: [item] }) })
  assert.equal(response.status, 201)
  const id = (await response.json()).ids[0]
  const api = c.load('utils/api.js'); await api.connect()
  const catalog = c.load('utils/recipe-catalog.js'); await catalog.syncRecipeCatalog()
  const offline = catalog.readSnapshot().items.find(value => value.id === id)
  assert.equal(offline.sourceLicenseUrl, item.sourceLicenseUrl)
  assert.equal(offline.sourceHistoryUrl, item.sourceHistoryUrl)
  assert.equal(offline.sourceChanges, item.sourceChanges)
  assert.equal(offline.nutrition, null)
  const detail = c.load('pages/recipe-detail/recipe-detail.js'); detail._id = id; await detail.load(); await c.idle()
  assert.equal(detail.data.recipe.sourceText, item.sourceText)
  detail.onCopySource(); detail.onCopySourceLicense(); detail.onCopySourceHistory()
  assert.deepEqual(c.clipboards, [item.sourceUrl, item.sourceLicenseUrl, item.sourceHistoryUrl])
  const updated = await fetch(base + `/api/admin/recipes/${id}`, { method: 'PUT', headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ description: '管理员编辑仍保留原文许可' }) })
  assert.equal(updated.status, 200)
  const saved = JSON.parse(db.prepare('SELECT content FROM recipes WHERE id=?').get(id).content)
  assert.equal(saved.sourceLicenseUrl, item.sourceLicenseUrl)
  assert.equal(saved.sourceHistoryUrl, item.sourceHistoryUrl)
  assert.equal(saved.sourceChanges, item.sourceChanges)
  assert.equal(saved.sourceText, item.sourceText)
})
test('小程序页面脚本与真实后端联调：设置→推荐→详情→收藏/评分/记录→AI', async t => {
  const {openDatabase}=await import(pathToFileURL(path.join(root,'server/src/database.js')))
  const {createApp}=await import(pathToFileURL(path.join(root,'server/src/app.js')))
  const db=openDatabase(), server=createApp(db,{authMode:'guest'})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));db.close()})
  const c=client(`http://127.0.0.1:${server.address().port}`)
  const profile=c.load('pages/cloud-profile/cloud-profile.js')
  await c.load('utils/api.js').connect()
  profile.onLoad();await profile.onConnect()
  assert.equal(profile.data.connected,true)
  assert.ok(profile.data.user.id)
  profile.onNicknameInput({detail:{value:'爱吃家常菜'}});await profile.onSaveNickname()
  assert.equal(profile.data.user.nickname,'爱吃家常菜')
  profile.onSpicy({detail:{value:'0'}});profile.onPeople({detail:{value:'4'}});await profile.onSave()
  const home=c.load('pages/index/index.js')
  await c.load('utils/recipe-catalog.js').syncRecipeCatalog()
  home.loadLocalState();home.applyFilters({mode:'preference'});await home.onStartDecision()
  assert.ok(home.data.currentFood);assert.equal(home._selectedFood.spicyLevel,0)
  assert.equal(home.data.currentFood.recommendation.source,'在线账号推荐')
  const id=home.data.currentFood.recipeId
  await home.onFavoriteTap();await c.idle()
  assert.equal(home.data.isFavorite,true)
  const detail=c.load('pages/recipe-detail/recipe-detail.js');detail._id=id;await detail.load();await c.idle()
  assert.ok(detail.data.recipe.steps.length)
  assert.equal(detail.data.state.favorite,true)
  assert.equal(detail.data.people,4);assert.equal(detail.data.portionScale,2)
  await detail.feedback('favorite',1);await detail.feedback('rate',5);await detail.onCook();await detail.onCook()
  assert.equal(detail.data.state.favorite,true)
  assert.equal(detail.data.justCooked,true)
  assert.equal(c.storage.get('today-eat-what-history').length,1)
  assert.equal(c.storage.get('today-eat-what-history')[0].foodId,`recipe:${id}`)
  assert.equal(c.storage.get('today-eat-what-history')[0].people,4)
  await profile.loadLibrary();assert.equal(profile.data.favorites.length,1);assert.equal(profile.data.history.length,1)
  const assistant=c.load('pages/assistant/assistant.js');assistant.onLoad({});assistant.setData({message:'不辣，半小时内'});await assistant.onAnalyze();assert.equal(assistant.data.analysis.mode,'rules');assert.equal(assistant.data.draft.maxTime,30);await assistant.onSubmit()
  assert.ok(assistant.data.answer.length);assert.match(assistant.data.modeLabel,/未配置大模型/)
  assert.ok(assistant.data.items.every(r=>r.spicyLevel===0 && r.cookingTime<=30))
  await assistant.onHistory();assert.equal(assistant.data.messages.length,2)
})

test('家庭膳食页面联调：创建家庭→成员→食材→菜单→采购清单', async t => {
  const {openDatabase}=await import(pathToFileURL(path.join(root,'server/src/database.js')))
  const {createApp}=await import(pathToFileURL(path.join(root,'server/src/app.js')))
  const db=openDatabase(),server=createApp(db,{authMode:'guest'})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));db.close()})
  const c=client(`http://127.0.0.1:${server.address().port}`)
  await c.load('utils/api.js').connect()
  const page=c.load('pages/family/family.js')
  await page.load()
  assert.equal(page.data.dashboard.household,null)
  page.setData({createName:'测试家庭'})
  await page.onCreateFamily()
  assert.equal(page.data.dashboard.household.name,'测试家庭')
  page.setData({memberForm:{name:'爸爸',relation:'父亲',healthTags:'控盐',allergies:''},ageIndex:2})
  await page.onAddMember()
  assert.equal(page.data.dashboard.members.length,1)
  page.setData({pantryForm:{name:'鸡蛋',category:'蛋奶',quantity:'10',unit:'个',purchasedOn:'2026-11-03',expiresOn:'2099-11-20',cost:'12.8'}})
  await page.onAddPantry()
  assert.equal(page.data.dashboard.pantry[0].quantity,10)
  page.setData({'planForm.date':'2099-11-05','planForm.servings':'3',mealTypeIndex:2,recipeIndex:0})
  await page.onAddPlan()
  assert.equal(page.data.dashboard.mealPlans.length,1)
  await page.action(() => c.load('utils/api.js').request('/api/shopping-list/generate',{method:'POST',data:{from:'2099-11-05',to:'2099-11-05'}}))
  assert.ok(page.data.dashboard.shopping.length>=1)
})

test('推荐实验室页面：隔离沙盒、四算法、分数展开、模拟反馈前后变化与真实只读', async t => {
  const {openDatabase}=await import(pathToFileURL(path.join(root,'server/src/database.js')))
  const {createApp}=await import(pathToFileURL(path.join(root,'server/src/app.js')))
  const db=openDatabase(),server=createApp(db,{authMode:'guest'})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));db.close()})
  const c=client(`http://127.0.0.1:${server.address().port}`),lab=c.load('pages/recommendation-lab/recommendation-lab.js')
  await lab.load();assert.equal(lab.data.columns.length,4);assert.equal(lab.data.current.algorithm,'Hybrid-UserCF')
  const id=lab.data.current.items[0].id
  lab.onExplain({currentTarget:{dataset:{id}}});assert.equal(lab.data.current.items[0].expanded,true)
  assert.ok(lab.data.current.items[0].scoreRows.length>0)
  await lab.onFeedback({currentTarget:{dataset:{id,type:'dislike'}}})
  assert.ok(lab.data.current.items.every(item=>item.id!==id));assert.ok(lab.data.differences.some(item=>item.id===id && item.change==='移出'))
  assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions').get().n,0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recommendation_logs').get().n,0)
  lab.setData({source:'real',feedback:[]});await lab.load()
  assert.equal(lab.data.report.synthetic,false);assert.equal(lab.data.current.algorithm,'Random-Exploration')
  assert.match(lab.data.current.algorithmText,/随机探索/)
  const assistant=c.load('pages/assistant/assistant.js');assistant.onLoad({});assistant.setData({message:'两个人，半小时，不辣'})
  await assistant.onAnalyze();assistant.onDraftInput({currentTarget:{dataset:{field:'people'}},detail:{value:'4'}});assistant.onDraftInput({currentTarget:{dataset:{field:'maxTime'}},detail:{value:'20'}})
  await assistant.onSubmit();assert.ok(assistant.data.items.every(item=>item.suggestedPeople===4 && item.cookingTime<=20))
  assistant.onInput({detail:{value:'有土豆'}});assert.equal(assistant.data.analysis,null)
})
test('新页面已注册，事件处理函数存在，后端不会打进小程序包', () => {
  const config=JSON.parse(fs.readFileSync(path.join(root,'app.json'),'utf8'))
  const project=JSON.parse(fs.readFileSync(path.join(root,'project.config.json'),'utf8'))
  assert.ok(project.packOptions.ignore.some(r=>r.value==='server'))
  const c=client('http://127.0.0.1:1')
  for(const page of config.pages) {
    for(const ext of ['js','json','wxml','wxss']) assert.ok(fs.existsSync(path.join(root,page+'.'+ext)),`${page}.${ext}`)
    const definition=c.load(page+'.js')
    const markup=fs.readFileSync(path.join(root,page+'.wxml'),'utf8')
    for(const match of markup.matchAll(/(?:bind|catch)\w+="([\w]+)"/g)) assert.equal(typeof definition[match[1]],'function',`${page}: ${match[1]}`)
    assert.ok(!markup.includes('<br'),`${page}: unsupported br tag`)
  }
})

test('首页三模式保持同页推荐，菜单和饮食助手为辅助入口', () => {
  const c=client('http://127.0.0.1:1'), page=c.load('pages/index/index.js')
  assert.equal(page.data.filtersExpanded,false)
  page.onToggleFilters();assert.equal(page.data.filtersExpanded,true)
  page.onToggleFilters();assert.equal(page.data.filtersExpanded,false)
  page.onGoRecipes();assert.equal(page.data.filters.mode,'preference')
  page.onGoMenu();page.onGoAssistant();page.onViewHistory()
  assert.deepEqual(c.navigations,['/pages/menu/menu','/pages/assistant/assistant','/pages/history/history'])
})

test('地方菜系从统一API加载，助手、实验室和浏览筛选保留菜系名称而非旧下标', async t => {
  const { openDatabase, saveRecipe } = await import(pathToFileURL(path.join(root, 'server/src/database.js')))
  const { createApp } = await import(pathToFileURL(path.join(root, 'server/src/app.js')))
  const { seedRecipes } = await import(pathToFileURL(path.join(root, 'server/src/seed-recipes.js')))
  const db = openDatabase(), id = saveRecipe(db, { ...seedRecipes[0], name: '地方菜系测试配方', cuisine: '桂菜' })
  const server = createApp(db, { authMode: 'guest' })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const c = client(`http://127.0.0.1:${server.address().port}`)
  await c.load('utils/api.js').connect()
  const assistant = c.load('pages/assistant/assistant.js')
  assistant.onLoad({}); assistant.setData({ message: '推荐桂菜' }); await assistant.onAnalyze()
  assert.ok(assistant.data.cuisines.includes('桂菜'))
  assert.equal(assistant.confirmedFilters().cuisine, '桂菜')
  await assistant.onSubmit()
  assert.equal(assistant.data.items[0].id, id)
  const lab = c.load('pages/recommendation-lab/recommendation-lab.js')
  await lab.load()
  assert.ok(lab.data.cuisines.includes('新疆菜'))
  lab.setData({ source: 'real', cuisineIndex: lab.data.cuisines.indexOf('桂菜') }); await lab.load()
  assert.equal(lab.data.current.items[0].id, id)
  const menu = c.load('pages/menu/menu.js')
  await menu.onShow()
  menu.onSearchInput({detail:{value:'桂菜'}})
  assert.ok(menu.data.items.some(item=>item.recipeId===id))
  await c.idle()
})

test('首页、菜单与设置共用真实后台菜谱；下架和空库同步一致，旧本机菜单不会复活', async t => {
  const { openDatabase } = await import(pathToFileURL(path.join(root, 'server/src/database.js')))
  const { createApp } = await import(pathToFileURL(path.join(root, 'server/src/app.js')))
  const db = openDatabase(), server = createApp(db, { authMode: 'guest' })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const c = client(`http://127.0.0.1:${server.address().port}`), keys = c.load('utils/storage.js').KEYS
  c.storage.set(keys.customFoods, [{ id: 'private-old', name: '不应出现在统一菜单的旧版菜' }])
  c.storage.set(keys.favorites, [1])
  const home = c.load('pages/index/index.js'), menu = c.load('pages/menu/menu.js'), settings = c.load('pages/settings/settings.js')
  home.onLoad(); await home.refreshRecipeCatalog(); await menu.onShow()
  assert.equal(home._allFoods.length, 0)
  assert.equal(menu.data.totalCount, 0)
  await menu.onConnect()
  assert.equal(c.load('utils/api.js').getSession(), null)
  assert.equal(menu.data.totalCount, 0)
  assert.equal(c.navigations.at(-1), '/pages/login/login')
  await c.load('utils/api.js').connect()
  await menu.onShow()
  home.onShow(); await home.refreshRecipeCatalog()
  settings.loadSettings()
  assert.equal(home._allFoods.length, 32)
  assert.equal(menu.data.totalCount, 32)
  assert.equal(settings.data.summary.recipes, 32)
  assert.deepEqual(Array.from(home._allFoods, item => item.recipeId), Array.from(menu._foods, item => item.recipeId))
  assert.ok(menu.data.items.length <= 16)
  menu.onDetail({ currentTarget: { dataset: { id: menu.data.items[0].recipeId } } })
  assert.match(c.navigations.at(-1), /recipe-detail\?id=\d+$/)
  db.prepare('UPDATE recipes SET enabled=0 WHERE id=1').run()
  await menu.onRefresh()
  home.onShow(); await home.refreshRecipeCatalog(); settings.loadSettings()
  assert.equal(menu.data.totalCount, 31)
  assert.equal(home._allFoods.length, 31)
  assert.equal(settings.data.summary.recipes, 31)
  assert.ok(!home._allFoods.some(item => item.recipeId === 1))
  db.prepare('UPDATE recipes SET enabled=0').run()
  await menu.onRefresh(); home.onShow(); await home.refreshRecipeCatalog(); settings.loadSettings()
  assert.equal(menu.data.totalCount, 0)
  assert.equal(menu.data.connected, true)
  assert.equal(home._allFoods.length, 0)
  assert.equal(home.data.catalogConnected, true)
  assert.equal(settings.data.summary.recipes, 0)
  assert.equal(c.storage.get(keys.customFoods)[0].id, 'private-old')
  assert.deepEqual(c.storage.get(keys.favorites), [1])
  home.onUnload(); menu.onUnload(); await c.idle()
})

test('用户UI入口、筛选展开与收藏夹切换仅改变展示，不发送数据', () => {
  const c=client('http://127.0.0.1:1')
  c.wx.request=()=>assert.fail('Presentation controls must not send requests')
  const home=c.load('pages/index/index.js'),settings=c.load('pages/settings/settings.js'),profile=c.load('pages/cloud-profile/cloud-profile.js'),lab=c.load('pages/recommendation-lab/recommendation-lab.js')
  profile.setData({connected:true});profile._profileContext=c.load('utils/api.js').captureContext()
  home.onGoMenu();home.onGoAssistant();settings.onRecipes();settings.onLab()
  assert.deepEqual(c.navigations,['/pages/menu/menu','/pages/assistant/assistant','/pages/menu/menu','/pages/recommendation-lab/recommendation-lab'])
  assert.equal(typeof profile.onToggleService,'undefined')
  assert.equal(Object.hasOwn(profile.data,'baseUrl'),false)
  profile.onToggleNickname();assert.equal(profile.data.editingNickname,true)
  profile.onLibraryTab({currentTarget:{dataset:{tab:'history'}}});assert.equal(profile.data.libraryTab,'history')
  profile.onLibraryTab({currentTarget:{dataset:{tab:'other'}}});assert.equal(profile.data.libraryTab,'history')
  profile.setData({deleting:true});profile.onToggleNickname();profile.onLibraryTab({currentTarget:{dataset:{tab:'favorites'}}})
  assert.equal(profile.data.editingNickname,true);assert.equal(profile.data.libraryTab,'history')
  lab.onToggleFilters();assert.equal(lab.data.showFilters,true)
  lab.setData({busy:true});lab.onToggleFilters();assert.equal(lab.data.showFilters,true)
})

test('备菜勾选只在本页，偏好选中态与在线收藏刷新保持原接口语义', async t => {
  const {openDatabase}=await import(pathToFileURL(path.join(root,'server/src/database.js')))
  const {createApp}=await import(pathToFileURL(path.join(root,'server/src/app.js')))
  const db=openDatabase(),server=createApp(db,{authMode:'guest'})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));db.close()})
  const c=client(`http://127.0.0.1:${server.address().port}`),profile=c.load('pages/cloud-profile/cloud-profile.js'),api=c.load('utils/api.js')
  await api.connect()
  profile.onLoad();await profile.onConnect()
  profile.onCuisines({detail:{value:['粤菜','川菜']}});profile.onAllergies({detail:{value:['花生']}})
  assert.equal(profile.data.cuisineChoices.filter(item=>item.checked).length,2)
  assert.equal(profile.data.allergyChoices.filter(item=>item.checked).length,1)
  assert.equal((await api.request('/api/me')).preference.cuisines.length,0)
  await profile.onSave();assert.equal((await api.request('/api/me')).preference.cuisines.length,2)
  const detail=c.load('pages/recipe-detail/recipe-detail.js');detail._id=29;await detail.load();await c.idle()
  const before=db.prepare('SELECT COUNT(*) n FROM interactions').get().n
  detail.onIngredientTap({currentTarget:{dataset:{index:0}}});assert.equal(detail.data.checkedIngredients[0],true)
  detail.onIngredientTap({currentTarget:{dataset:{index:0}}});assert.equal(detail.data.checkedIngredients[0],false)
  detail.onIngredientTap({currentTarget:{dataset:{index:999}}})
  assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions').get().n,before)
  await detail.feedback('favorite',1);await profile.onRefreshLibrary();assert.equal(profile.data.favorites.length,1)
  assert.equal(profile.data.saving,false)
})

test('微信客户端链路（微信响应模拟）：跨设备偏好恢复、反馈驱动 UserCF、无演示用户', async t => {
  const {openDatabase}=await import(pathToFileURL(path.join(root,'server/src/database.js')))
  const {createApp}=await import(pathToFileURL(path.join(root,'server/src/app.js')))
  const db=openDatabase(), server=createApp(db,{authMode:'wechat',wechatAppId:'wx1234567890abcdef',wechatAppSecret:'test-only'}, {
    wechatFetch:async url=>({ok:true,json:async()=>({openid:url.searchParams.get('js_code'),session_key:'not-returned'})})
  })
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));db.close()})
  const base=`http://127.0.0.1:${server.address().port}`
  const a=client(base,'alice'), b=client(base,'bob'), second=client(base,'alice')
  const api=a.load('utils/api.js'), apiB=b.load('utils/api.js'), api2=second.load('utils/api.js')
  const first=await api.connect()
  assert.equal(first.authMode,'wechat')
  const cold=await api.request('/api/recommendations',{method:'POST',data:{}})
  assert.equal(cold.algorithm,'Random-Exploration')
  assert.equal(cold.weights.random,1)
  for(const id of [1,2,3]) {await api.behavior(id,'rate',5);await apiB.behavior(id,'rate',5)}
  await apiB.behavior(4,'favorite',1)
  const warm=await api.request('/api/recommendations',{method:'POST',data:{}})
  assert.equal(warm.algorithm,'Hybrid-UserCF');assert.equal(warm.neighborCount,1)
  assert.equal(warm.demoData,false)
  assert.ok(warm.items.find(r=>r.id===4).components.cf>0)
  await api.behavior(4,'dislike',1)
  assert.ok(!(await api.request('/api/recommendations',{method:'POST',data:{}})).items.some(r=>r.id===4))
  await api.behavior(1,'favorite',1)
  assert.equal((await api2.connect()).user.id,first.user.id)
  assert.equal((await api2.request('/api/me/library')).favorites.length,1)
  db.prepare('UPDATE sessions SET expires_at=? WHERE user_id=?').run('2000-01-01T00:00:00.000Z', first.user.id)
  await assert.rejects(api.request('/api/me'), error => error.code === 'SESSION_EXPIRED')
  await api.connect()
  assert.equal((await api.request('/api/me')).user.id,first.user.id)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users WHERE is_demo=1').get().n,0)
  assert.ok(!a.storage.has(`recipe-cloud:${base}:credential`))
})

test('微信登录失败不会降级为访客；未配置时不调用 wx.login', async t => {
  const {openDatabase}=await import(pathToFileURL(path.join(root,'server/src/database.js')))
  const {createApp}=await import(pathToFileURL(path.join(root,'server/src/app.js')))
  const settings={authMode:'wechat'}
  const db=openDatabase(), server=createApp(db,settings)
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));db.close()})
  const c=client(`http://127.0.0.1:${server.address().port}`)
  c.wx.login=()=>assert.fail('must not invoke login without server configuration')
  await assert.rejects(c.load('utils/api.js').connect(),/尚未配置/)
  Object.assign(settings,{wechatAppId:'wx1234567890abcdef',wechatAppSecret:'test-only'})
  c.wx.login=options=>options.fail({errMsg:'mock failure'})
  await assert.rejects(c.load('utils/api.js').connect(),/微信登录失败/)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n,0)
})

test('已有登录也需重新确认管理员数据说明；拒绝时不上传，新说明同意后复用原会话', async t => {
  const {openDatabase}=await import(pathToFileURL(path.join(root,'server/src/database.js')))
  const {createApp}=await import(pathToFileURL(path.join(root,'server/src/app.js')))
  const db=openDatabase(), server=createApp(db,{authMode:'guest'})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));db.close()})
  const base=`http://127.0.0.1:${server.address().port}`, c=client(base), api=c.load('utils/api.js')
  const original=await api.connect()
  c.storage.delete(`recipe-cloud:${base}:consent-guest-v3`)
  c.storage.set(`recipe-cloud:${base}:consent-guest-v2`,true)
  let modalCount=0
  c.wx.showModal=options=>{modalCount++;assert.match(options.content,/管理员可查看/);options.success({confirm:false})}
  await assert.rejects(api.behavior(1,'favorite',1),/尚未同意登录/)
  assert.equal(modalCount,1)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions').get().n,0)
  assert.equal(c.storage.has(`recipe-cloud:${base}:consent-guest-v3`),false)
  c.wx.showModal=options=>{modalCount++;options.success({confirm:true})}
  const resumed=await api.connect()
  assert.equal(resumed.token,original.token)
  await api.behavior(1,'favorite',1)
  assert.equal(modalCount,2)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions').get().n,1)
  api.forget();assert.equal(c.storage.has(`recipe-cloud:${base}:consent-guest-v3`),false)
})

test('小程序不包含管理页面、管理凭据或后台导航入口', () => {
  const config=JSON.parse(fs.readFileSync(path.join(root,'app.json'),'utf8'))
  assert.ok(config.pages.every(page=>!page.includes('admin')))
  for(const page of config.pages) {
    const source=fs.readFileSync(path.join(root,page+'.js'),'utf8')+fs.readFileSync(path.join(root,page+'.wxml'),'utf8')
    assert.ok(!source.includes('/api/admin/') && !source.includes('ADMIN_TOKEN') && !source.includes('url: \'/admin'),page)
  }
})

function savedSession(c, base, token = 'a'.repeat(64)) {
  const session = { user: { id: 1, nickname: '原昵称' }, token, role: 'user', authMode: 'wechat', expiresAt: new Date(Date.now() + 86400000).toISOString() }
  c.storage.set(`recipe-cloud:${base}:session`, session)
  c.storage.set(`recipe-cloud:${base}:consent-wechat-v3`, true)
  return session
}

async function microtasks() { for (let i = 0; i < 12; i++) await Promise.resolve() }

test('忘记会话后旧请求的401不能自动重登或重放操作', async () => {
  const base = 'http://127.0.0.1:1', c = client(base), api = c.load('utils/api.js')
  savedSession(c, base)
  const requests = []
  let logins = 0
  c.wx.request = options => requests.push(options)
  c.wx.login = () => { logins++; assert.fail('cancelled request must not login again') }
  const pending = api.request('/api/ai/recommend', { method: 'POST', data: { message: '旧账号私人提问' } })
  const rejected = assert.rejects(pending, error => error.code === 'CLOUD_CONTEXT_CHANGED')
  await microtasks()
  assert.equal(requests.length, 1)
  api.forget()
  requests[0].success({ statusCode: 401, data: { message: '会话已过期' } })
  await rejected
  assert.equal(logins, 0); assert.equal(requests.length, 1)
  assert.equal(c.storage.has(`recipe-cloud:${base}:session`), false)
  assert.equal(c.storage.has(`recipe-cloud:${base}:consent-wechat-v3`), false)
})

test('忘记会话后正在等待的微信凭证不能交换或写回会话', async () => {
  const base = 'http://127.0.0.1:1', c = client(base), api = c.load('utils/api.js')
  let waitingLogin, exchanges = 0
  c.wx.login = options => { waitingLogin = options }
  c.wx.request = options => {
    if (options.url.endsWith('/api/health')) options.success({ statusCode: 200, data: { authMode: 'wechat', loginReady: true } })
    else { exchanges++; assert.fail('stale login must not exchange the code') }
  }
  const pending = api.connect()
  const rejected = assert.rejects(pending, error => error.code === 'CLOUD_CONTEXT_CHANGED')
  await microtasks()
  assert.ok(waitingLogin)
  api.forget()
  waitingLogin.success({ code: 'stale-code' })
  await rejected
  assert.equal(exchanges, 0)
  assert.equal(c.storage.has(`recipe-cloud:${base}:session`), false)
})

test('旧登录响应不覆盖新会话，旧finally不能清掉新连接任务', async () => {
  const base = 'http://127.0.0.1:1', c = client(base), api = c.load('utils/api.js')
  const exchanges = []
  let logins = 0
  c.wx.login = options => { logins++; options.success({ code: `code-${logins}` }) }
  c.wx.request = options => {
    if (options.url.endsWith('/api/health')) options.success({ statusCode: 200, data: { authMode: 'wechat', loginReady: true } })
    else exchanges.push(options)
  }
  const old = api.connect()
  const oldRejected = assert.rejects(old, error => error.code === 'CLOUD_CONTEXT_CHANGED')
  await microtasks()
  assert.equal(exchanges.length, 1)
  api.forget()
  const fresh = api.connect()
  await microtasks()
  assert.equal(exchanges.length, 2)
  exchanges[0].success({ statusCode: 200, data: { token: 'old-token', authMode: 'wechat' } })
  await oldRejected
  const joined = api.connect()
  await microtasks()
  assert.equal(exchanges.length, 2)
  exchanges[1].success({ statusCode: 200, data: { user: { id: 2, nickname: '新账号' }, token: 'new-token', authMode: 'wechat', expiresAt: new Date(Date.now() + 86400000).toISOString() } })
  assert.equal((await fresh).token, 'new-token')
  assert.equal((await joined).token, 'new-token')
  assert.equal(c.storage.get(`recipe-cloud:${base}:session`).token, 'new-token')
  assert.equal(logins, 2)
})

test('忘记会话后旧授权弹窗不能恢复同意标记或登录', async () => {
  const base = 'http://127.0.0.1:1', c = client(base), api = c.load('utils/api.js')
  let modal
  c.wx.showModal = options => { modal = options }
  c.wx.login = () => assert.fail('cancelled consent must not login')
  c.wx.request = options => options.success({ statusCode: 200, data: { authMode: 'wechat', loginReady: true } })
  const pending = api.connect()
  const rejected = assert.rejects(pending, error => error.code === 'CLOUD_CONTEXT_CHANGED')
  await microtasks()
  assert.ok(modal)
  api.forget()
  modal.success({ confirm: true })
  await rejected
  assert.equal(c.storage.has(`recipe-cloud:${base}:consent-wechat-v3`), false)
  assert.equal(c.storage.has(`recipe-cloud:${base}:session`), false)
})

test('服务地址切换后又切回原地址，旧响应也必须作废', async () => {
  const base = 'http://127.0.0.1:1', c = client(base), api = c.load('utils/api.js')
  savedSession(c, base)
  let pendingRequest
  c.wx.request = options => { pendingRequest = options }
  const pending = api.request('/api/me')
  const rejected = assert.rejects(pending, error => error.code === 'CLOUD_CONTEXT_CHANGED')
  await microtasks()
  api.setBaseUrl('http://127.0.0.1:2'); api.setBaseUrl(base)
  pendingRequest.success({ statusCode: 200, data: { user: { id: 1, nickname: '过时响应' } } })
  await rejected
})

test('服务端返回过期码后不重登重放，主动登录后只能发送新操作', async () => {
  for (const method of ['GET', 'POST']) {
    const base = 'http://127.0.0.1:1', c = client(base), api = c.load('utils/api.js')
    const original = savedSession(c, base)
    let logins = 0, actions = 0
    c.wx.login = options => { logins++; options.success({ code: 'new-code' }) }
    c.wx.request = options => {
      if (options.url.endsWith('/api/health')) options.success({ statusCode: 200, data: { authMode: 'wechat', loginReady: true } })
      else if (options.url.endsWith('/api/auth/wechat')) options.success({ statusCode: 200, data: { ...original, token: 'b'.repeat(64) } })
      else {
        actions++
        options.success(actions === 1 ? { statusCode: 401, data: { message: '会话已过期', code: 'SESSION_EXPIRED' } } : { statusCode: 200, data: { ok: true } })
      }
    }
    await assert.rejects(api.request('/api/me', { method }), error => error.status === 401 && error.code === 'SESSION_EXPIRED')
    assert.equal(logins,0); assert.equal(actions,1)
    await assert.rejects(api.request('/api/me'), /重新使用微信登录/)
    assert.equal(actions,1)
    await api.connect()
    assert.equal(logins,1)
    assert.equal(actions,1, 'Explicit login must not replay the old operation')
    assert.equal((await api.request('/api/me')).ok,true)
    assert.equal(actions,2)
  }
})

test('没有明确过期码的401不能自动登录，后续隐式请求要求主动连接', async () => {
  for (const code of [undefined, 'SESSION_INVALID']) {
    const base = 'http://127.0.0.1:1', c = client(base), api = c.load('utils/api.js')
    savedSession(c, base)
    let requests = 0
    c.wx.login = () => assert.fail('revoked or generic 401 must not login again')
    c.wx.request = options => { requests++; options.success({ statusCode: 401, data: { message: '会话失效', ...(code ? { code } : {}) } }) }
    await assert.rejects(api.request('/api/behaviors', { method: 'POST', data: { recipeId: 1, type: 'favorite', value: 1 } }), /重新使用微信登录/)
    assert.equal(c.storage.has(`recipe-cloud:${base}:session`), false)
    assert.equal(c.storage.get(`recipe-cloud:${base}:reconnect-required`), true)
    await assert.rejects(api.request('/api/me'), /重新使用微信登录/)
    assert.equal(requests, 1)
  }
})

for (const expiry of ['active','expired','near-expiry']) {
test(`另一设备删除账号后，本机${expiry}会话旧反馈不会重登重放，主动连接才可创建新账号`, async t => {
  const { openDatabase } = await import(pathToFileURL(path.join(root, 'server/src/database.js')))
  const { createApp } = await import(pathToFileURL(path.join(root, 'server/src/app.js')))
  let exchanges = 0
  const db = openDatabase(), server = createApp(db, { authMode: 'wechat', wechatAppId: 'wx1234567890abcdef', wechatAppSecret: 'test-only' }, {
    wechatFetch: async () => { exchanges++; return { ok: true, json: async () => ({ openid: 'same-alice', session_key: 'test-only-key' }) } }
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const base = `http://127.0.0.1:${server.address().port}`, a = client(base, 'alice-device-a'), b = client(base, 'alice-device-b')
  const api = a.load('utils/api.js'), apiB = b.load('utils/api.js')
  const sessionA = await api.connect(), sessionB = await apiB.connect()
  assert.equal(sessionA.user.id, sessionB.user.id); assert.equal(exchanges, 2)
  await apiB.request('/api/me', { method: 'DELETE' }); apiB.forget()
  if (expiry !== 'active') a.storage.set(`recipe-cloud:${base}:session`, { ...sessionA, expiresAt: new Date(Date.now() + (expiry === 'expired' ? -1000 : 30000)).toISOString() })
  await assert.rejects(api.behavior(1, 'favorite', 1), error => ['SESSION_INVALID','SESSION_EXPIRED'].includes(error.code) && error.message.includes('重新使用微信登录'))
  await assert.rejects(api.request('/api/me'), /重新使用微信登录/)
  assert.equal(exchanges, 2)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions').get().n, 0)
  assert.equal(a.storage.has(`recipe-cloud:${base}:session`), false)
  const fresh = await api.connect()
  assert.equal(exchanges, 3)
  assert.equal(a.storage.has(`recipe-cloud:${base}:reconnect-required`), false)
  assert.equal((await api.request('/api/me')).user.id, fresh.user.id)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions').get().n, 0)
})

}

test('旧资料保存响应不能在注销后写回个人页', async () => {
  const base = 'http://127.0.0.1:1', c = client(base), api = c.load('utils/api.js')
  savedSession(c, base)
  const profile = c.load('pages/cloud-profile/cloud-profile.js')
  profile.setData({ connected: true, user: { id: 1, nickname: '原昵称' }, nickname: '保存中的新昵称' })
  profile._profileContext = api.captureContext()
  let pendingRequest
  c.wx.request = options => { pendingRequest = options }
  const pending = profile.onSaveNickname()
  await microtasks()
  api.forget()
  pendingRequest.success({ statusCode: 200, data: { user: { id: 1, nickname: '过时响应' } } })
  await pending
  assert.equal(profile.data.user, null)
  assert.equal(profile.data.profileSaving, false)
  assert.equal(c.notices.length, 0)
})

test('删除确认期间拒绝并发操作；取消恢复功能，确认删除清空个人页与会话', async t => {
  const { openDatabase } = await import(pathToFileURL(path.join(root, 'server/src/database.js')))
  const { createApp } = await import(pathToFileURL(path.join(root, 'server/src/app.js')))
  const db = openDatabase(), server = createApp(db, { authMode: 'guest' })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); db.close() })
  const base = `http://127.0.0.1:${server.address().port}`, c = client(base)
  const profile = c.load('pages/cloud-profile/cloud-profile.js')
  await c.load('utils/api.js').connect()
  profile.onLoad(); await profile.onConnect()
  let modal, requests = 0
  const actualRequest = c.wx.request
  c.wx.request = options => { requests++; actualRequest(options) }
  c.wx.showModal = options => { modal = options }
  const deleting = profile.onDeleteAccount()
  assert.equal(profile.data.deleting, true)
  await profile.onConnect(); await profile.onSave(); await profile.onSaveNickname(); await profile.onRestore({ currentTarget: { dataset: { id: 1 } } }); await profile.onDeleteAccount()
  assert.equal(requests, 0)
  modal.success({ confirm: false }); await deleting
  assert.equal(profile.data.deleting, false); assert.equal(profile.data.connected, true)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 1)
  profile.onNicknameInput({ detail: { value: '取消后可保存' } }); await profile.onSaveNickname()
  assert.equal(profile.data.user.nickname, '取消后可保存')
  c.wx.showModal = options => options.fail({ errMsg: 'mock modal failure' })
  await profile.onDeleteAccount()
  assert.equal(profile.data.deleting, false); assert.equal(profile.data.connected, true)
  c.wx.showModal = options => options.success({ confirm: true })
  await profile.onDeleteAccount()
  assert.equal(profile.data.deleting, false); assert.equal(profile.data.connected, false)
  assert.equal(profile.data.user, null); assert.equal(profile.data.nickname, '')
  assert.equal(profile.data.preference.allergies.length, 0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 0)
  assert.equal(c.storage.has(`recipe-cloud:${base}:session`), false)
  assert.equal(c.storage.has(`recipe-cloud:${base}:consent-guest-v3`), false)
})

test('双后台同号菜谱联调：本机反馈分别保存，旧详情与问答不向新服务写入', async t => {
  const { openDatabase } = await import(pathToFileURL(path.join(root, 'server/src/database.js')))
  const { createApp } = await import(pathToFileURL(path.join(root, 'server/src/app.js')))
  const databases = [openDatabase(), openDatabase()]
  const servers = databases.map((db, index) => {
    const recipe = JSON.parse(db.prepare('SELECT content FROM recipes WHERE id=1').get().content)
    recipe.name = index ? '乙后台同号测试菜' : '甲后台同号测试菜'
    db.prepare('UPDATE recipes SET name=?,content=? WHERE id=1').run(recipe.name, JSON.stringify(recipe))
    return createApp(db, { authMode: 'guest' })
  })
  t.after(async () => {
    await Promise.all(servers.map(async server => {
      server.closeAllConnections()
      if (server.listening) await new Promise(resolve => server.close(resolve))
    }))
    databases.forEach(db => db.close())
  })
  await Promise.all(servers.map(server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve))))
  const bases = servers.map(server => `http://127.0.0.1:${server.address().port}`)
  const c = client(bases[0]), api = c.load('utils/api.js'), feedback = c.load('utils/storage.js')
  const catalog = c.load('utils/recipe-catalog.js')
  await api.connect(); await catalog.syncRecipeCatalog()
  feedback.toggleFavorite('recipe:1'); feedback.addDislike('recipe:1'); feedback.addDislike('recipe:1')
  await api.behavior(1,'favorite',1);await api.behavior(1,'dislike',1)
  const detail = c.load('pages/recipe-detail/recipe-detail.js')
  detail._id = 1; await detail.load(); await c.idle()
  assert.equal(detail.data.recipe.name, '甲后台同号测试菜')
  const assistant = c.load('pages/assistant/assistant.js')
  assistant.onLoad({ recipeId: '1', name: encodeURIComponent('甲后台同号测试菜') })
  assistant.setData({ message: '这道菜怎么做？' })
  const originalInteractions = databases[0].prepare('SELECT COUNT(*) n FROM interactions').get().n
  api.setBaseUrl(bases[1]); await api.connect(); await catalog.syncRecipeCatalog()
  assert.equal(catalog.readSnapshot().items.find(item => item.id === 1).name, '乙后台同号测试菜')
  assert.equal(feedback.isFavorite('recipe:1'), false)
  assert.equal(feedback.getDislikeCounts()['recipe:1'], undefined)
  assert.equal(await detail.feedback('favorite', 1), false)
  await detail.onCook(); detail.onAsk(); await assistant.onSubmit(); await c.idle()
  assert.equal(detail.data.recipe, null)
  assert.equal(assistant.data.recipeName, '')
  assert.equal(databases[1].prepare('SELECT COUNT(*) n FROM interactions').get().n, 0)
  assert.equal(databases[1].prepare('SELECT COUNT(*) n FROM ai_messages').get().n, 0)
  assert.equal(databases[0].prepare('SELECT COUNT(*) n FROM interactions').get().n, originalInteractions)
  assert.equal(feedback.readArray(feedback.KEYS.history).length, 0)
  feedback.toggleFavorite('recipe:1'); feedback.addDislike('recipe:1')
  await api.behavior(1, 'favorite', 1)
  assert.equal(databases[1].prepare("SELECT COUNT(*) n FROM interactions WHERE type='favorite'").get().n, 1)
  api.setBaseUrl(bases[0])
  assert.equal(feedback.isFavorite('recipe:1'), true)
  assert.equal(feedback.getDislikeCounts()['recipe:1'], 2)
  api.setBaseUrl(bases[1])
  assert.equal(feedback.isFavorite('recipe:1'), true)
  assert.equal(feedback.getDislikeCounts()['recipe:1'], 1)
})

test('菜单手动刷新使用最后一分钟的有效会话，不自动续登；过期后进入登录页', async t => {
  const { openDatabase } = await import(pathToFileURL(path.join(root,'server/src/database.js')))
  const { createApp } = await import(pathToFileURL(path.join(root,'server/src/app.js')))
  let exchanges = 0
  const db = openDatabase(), server = createApp(db,{authMode:'wechat',wechatAppId:'wx1234567890abcdef',wechatAppSecret:'test-only'}, {
    wechatFetch:async()=>{ exchanges++; return {ok:true,json:async()=>({openid:'menu-person',session_key:'test-only'})} }
  })
  server.listen(0,'127.0.0.1'); await once(server,'listening')
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));db.close()})
  const base = `http://127.0.0.1:${server.address().port}`, c = client(base), api = c.load('utils/api.js')
  const original = await api.connect(), sessionKey = `recipe-cloud:${base}:session`
  c.storage.set(sessionKey,{...original,expiresAt:new Date(Date.now()+30000).toISOString()})
  const menu = c.load('pages/menu/menu.js'), calls = [], request = c.wx.request
  c.wx.request = options => { calls.push(options.url); request(options) }
  await menu.onShow()
  assert.equal(calls.length,0)
  await menu.onRefresh()
  assert.equal(menu.data.connected,true)
  assert.ok(menu.data.totalCount>0)
  assert.equal(calls.length,1)
  assert.ok(calls[0].endsWith('/api/recipe-catalog'))
  assert.equal(exchanges,1)
  c.storage.set(sessionKey,{...original,expiresAt:new Date(Date.now()-1).toISOString()})
  await menu.onRefresh()
  assert.equal(calls.length,1)
  assert.equal(c.navigations.at(-1),'/pages/login/login')
  assert.equal(exchanges,1)
})

test('服务端已保存制作但响应丢失时，用户重试复用eventId且只记录一次', async t => {
  const {openDatabase}=await import(pathToFileURL(path.join(root,'server/src/database.js')))
  const {createApp}=await import(pathToFileURL(path.join(root,'server/src/app.js')))
  const db=openDatabase(),server=createApp(db,{authMode:'guest'})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));db.close()})
  const base=`http://127.0.0.1:${server.address().port}`,c=client(base),api=c.load('utils/api.js')
  await api.connect()
  const ids=[],request=c.wx.request
  c.wx.request=options=>{
    if(options.data?.type==='cook') {
      ids.push(options.data.eventId)
      if(ids.length===1){request({...options,success:()=>options.fail()});return}
    }
    request(options)
  }
  const page=c.load('pages/recipe-detail/recipe-detail.js');page._id=1
  await page.load();await c.idle()
  await page.onCook()
  assert.equal(page.data.justCooked,false)
  assert.equal(c.storage.has('today-eat-what-history'),false)
  assert.equal(db.prepare("SELECT COUNT(*) n FROM interactions WHERE type='cook'").get().n,1)
  await page.onCook();await page.onCook()
  assert.equal(ids.length,2)
  assert.equal(ids[0],ids[1])
  assert.equal(db.prepare("SELECT COUNT(*) n FROM interactions WHERE type='cook'").get().n,1)
  assert.equal(c.storage.get('today-eat-what-history').length,1)
  assert.equal(page.data.justCooked,true)
})
