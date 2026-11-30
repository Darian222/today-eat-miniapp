// End-to-end browser check with a separate in-memory database; no real user data is changed.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { openDatabase } from '../src/database.js'
import { createApp } from '../src/app.js'
import { login } from '../src/auth.js'
import { homePreview, pagePreview } from './miniapp-preview.js'
import { compareAlgorithms } from '../src/experiments.js'
import { cuisines } from '../src/cuisines.js'
import { createRequire } from 'node:module'
const recommendationView = createRequire(import.meta.url)('../../utils/recommendation-view.js')
const { recipeToFood } = createRequire(import.meta.url)('../../utils/recipe-catalog.js')

const executable = process.argv[2]
if (!executable) throw new Error('Pass a Chrome or Edge executable path.')
const tempRoot = path.resolve(os.tmpdir())
const profile = await fs.mkdtemp(path.join(tempRoot,'recipe-browser-'))
const reportDir = fileURLToPath(new URL('../reports/',import.meta.url))
const db = openDatabase(':memory:',true)
const adminToken = randomBytes(32).toString('hex')
const server = createApp(db,{adminToken,demoData:true,authMode:'wechat',wechatAppId:'wx1234567890abcdef',wechatAppSecret:'browser-test-only'}, {
  wechatFetch:async()=>({ok:true,json:async()=>({openid:'browser-test-only-identity',session_key:'browser-test-only-key'})}),
  nutritionReferences:[{id:'browser-only-tomato',name:'测试番茄',description:'仅自动化测试参考，非真实营养',state:'生',sourceId:'browser-test',sourceVersion:'1',sourceUrl:'https://fdc.nal.usda.gov/',nutrientsPer100g:{energyKcal:20,proteinG:1,fatG:0.2,carbsG:4,fiberG:1,sodiumMg:5}}]
})
server.listen(0,'127.0.0.1'); await once(server,'listening')
const base = `http://127.0.0.1:${server.address().port}`
async function userRequest(route,method='GET',body,token) {
  const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(body?{body:JSON.stringify(body)}:{})})
  assert.equal(response.ok,true)
  return response.json()
}
const testUser=await userRequest('/api/auth/wechat','POST',{code:'browser-test-code'})
await userRequest('/api/me/profile','PUT',{nickname:'饭友 <img src=x>'},testUser.token)
await userRequest('/api/me/preferences','PUT',{cuisines:['粤菜'],maxSpicy:0,allergies:['花生'],people:2},testUser.token)
for(let i=0;i<23;i++)await userRequest('/api/behaviors','POST',{recipeId:29,type:'view',value:1,eventId:`browser-${i}`},testUser.token)
await userRequest('/api/behaviors','POST',{recipeId:29,type:'favorite',value:1,eventId:'browser-favorite'},testUser.token)
await userRequest('/api/behaviors','POST',{recipeId:29,type:'favorite',value:0,eventId:'browser-unfavorite'},testUser.token)
login(db,randomBytes(32).toString('hex')) // A clearly labelled legacy guest in this isolated test database.
const browser = spawn(executable,['--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking',`--user-data-dir=${profile}`,'--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','about:blank'],{stdio:'ignore',windowsHide:true,cwd:profile})
let socket
const errors = []
const dialogDecisions = []
const dialogs = []
const pause = ms => new Promise(r=>setTimeout(r,ms))
try {
  let port
  for (let i=0;i<70;i++) {
    try { port=(await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];break } catch {}
    if(browser.exitCode !== null) throw new Error(`Browser exited ${browser.exitCode}`)
    await pause(150)
  }
  if(!port)throw new Error('Browser debugging endpoint did not start')
  const page=await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(base+'/admin')}`,{method:'PUT'})).json()
  socket=new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true})})
  let sequence=0
  const pending=new Map()
  socket.addEventListener('message',event=>{
    const message=JSON.parse(event.data)
    if(message.method==='Page.javascriptDialogOpening') {
      dialogs.push(message.params.message)
      send('Page.handleJavaScriptDialog',{accept:dialogDecisions.shift() ?? false}).catch(error=>errors.push(error.message))
    }
    if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.text)
    if(message.id && pending.has(message.id)){const p=pending.get(message.id);clearTimeout(p.timer);pending.delete(message.id);message.error?p.reject(new Error(message.error.message)):p.resolve(message.result)}
  })
  function send(method,params={}) {
    return new Promise((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);reject(new Error(`CDP timeout: ${method}`))},10000);pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}))})
  }
  const evaluate=async expression=>{const value=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(value.exceptionDetails)throw new Error(value.exceptionDetails.exception?.description || value.exceptionDetails.text);return value.result.value}
  async function waitFor(expression) {for(let i=0;i<80;i++){if(await evaluate(expression))return;await pause(100)}throw new Error(`Timed out: ${expression}`)}
  await send('Runtime.enable');await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false})
  await waitFor("document.querySelector('#token') !== null && document.readyState === 'complete'")
  assert.equal(await evaluate("document.querySelector('#workspace').hidden"),true)
  await evaluate(`document.querySelector('#token').value=${JSON.stringify(testUser.token)};document.querySelector('#login-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true`)
  await waitFor("document.querySelector('#status').textContent === '管理员口令不正确'")
  assert.equal(await evaluate("document.querySelector('#workspace').hidden"),true)
  assert.equal(await evaluate("document.querySelector('#users-list').children.length"),0)
  await evaluate(`document.querySelector('#token').value=${JSON.stringify(adminToken)};document.querySelector('#login-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true`)
  await waitFor("!document.querySelector('#workspace').hidden && document.querySelectorAll('.recipe-item').length === 10")
  assert.equal(await evaluate("document.querySelector('#recipe-page-summary').textContent"), '共 32 道 · 第 1 / 4 页')
  await evaluate("document.querySelector('#recipe-page-next').click();true")
  assert.equal(await evaluate("document.querySelector('#recipe-page-summary').textContent"), '共 32 道 · 第 2 / 4 页')
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"), 10)
  await evaluate("document.querySelector('#recipe-page-prev').click();true")
  assert.equal(await evaluate("document.querySelectorAll('.stat').length"),4)
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.workspace-header')).backgroundColor"),'rgb(37, 59, 46)')
  assert.ok(await evaluate("document.querySelector('.workspace-header').getBoundingClientRect().right <= document.querySelector('main').getBoundingClientRect().left + 1"))
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.workspace-header')).position"),'fixed')
  assert.ok(await evaluate("(()=>{const link=document.querySelector('.skip-link');link.focus();const rect=link.getBoundingClientRect();const visible=rect.top>=0&&document.elementFromPoint(rect.left+2,rect.top+2)===link;link.blur();return visible})()"), 'keyboard skip link stays above the sidebar')
  assert.ok(await evaluate("document.querySelector('nav a').getBoundingClientRect().bottom <= document.querySelectorAll('nav a')[1].getBoundingClientRect().top"))
  assert.ok(await evaluate("['.user-columns','.lab-columns','.lab-metrics','.stats'].every(selector => getComputedStyle(document.querySelector(selector)).gridTemplateColumns.split(' ').length === 1)"))
  assert.ok(await evaluate("document.querySelector('.library').getBoundingClientRect().right <= document.querySelector('#recipe-editor').getBoundingClientRect().left"))
  assert.ok(await evaluate("[...document.querySelectorAll('.field-row')].every(row => { const fields=[...row.children]; return fields.length < 2 || fields[0].getBoundingClientRect().bottom <= fields[1].getBoundingClientRect().top })"))
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'))
  for (const width of [1600,1200,1100,1099,1024,901,900,768,390,320]) {
    await send('Emulation.setDeviceMetricsOverride',{width,height:1050,deviceScaleFactor:1,mobile:width<=900})
    assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'), `admin overflow at ${width}px`)
    const recipeOrder = width >= 1100
      ? "document.querySelector('.library').getBoundingClientRect().right <= document.querySelector('#recipe-editor').getBoundingClientRect().left"
      : "document.querySelector('.library').getBoundingClientRect().bottom <= document.querySelector('#recipe-editor').getBoundingClientRect().top"
    assert.ok(await evaluate(recipeOrder), `recipe library/editor layout at ${width}px`)
    if (width>900) {
      assert.ok(await evaluate("document.querySelector('.workspace-header').getBoundingClientRect().right <= document.querySelector('main').getBoundingClientRect().left + 1"), `left navigation at ${width}px`)
    } else {
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.workspace-header')).position"),'static', `top navigation at ${width}px`)
      assert.ok(await evaluate("document.querySelector('.workspace-header').getBoundingClientRect().bottom <= document.querySelector('main').getBoundingClientRect().top + 1"), `stacked navigation at ${width}px`)
    }
  }
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false})
  assert.equal(await evaluate("document.querySelectorAll('.user-item').length"),2)
  assert.equal(await evaluate("document.querySelector('#users-list img') === null"),true)
  await evaluate("document.querySelector('#search').value='番茄炒蛋';document.querySelector('#search').dispatchEvent(new Event('input',{bubbles:true}));true")
  await waitFor("document.querySelectorAll('.recipe-item').length === 1")
  await evaluate("document.querySelector('.item-actions button').click();document.querySelector('[name=description]').value='浏览器联调验证：番茄炒蛋';document.querySelector('#recipe-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true")
  await waitFor("document.querySelector('#status').textContent === '菜谱已保存'")
  assert.match(db.prepare('SELECT content FROM recipes WHERE name=?').get('番茄炒蛋').content,/浏览器联调验证/)
  // Optional nutrition remains unknown until all six values and their actual
  // edible portion are supplied. A real zero must survive form serialization.
  await evaluate("document.querySelector('[name=energyKcal]').value='300';document.querySelector('#recipe-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true")
  await waitFor("document.querySelector('#status').textContent.includes('请完整填写营养对应')")
  assert.equal(JSON.parse(db.prepare('SELECT content FROM recipes WHERE name=?').get('番茄炒蛋').content).nutrition, null)
  const nutritionForm = { portionLabel: '一盘，分为2人份', portionGrams: '400', portionServings: '2', energyKcal: '300', proteinG: '20', fatG: '15', carbsG: '18', fiberG: '0', sodiumMg: '500', nutritionSource: '浏览器自动化测试数据，非实际测定' }
  await evaluate(`for(const [key,value] of Object.entries(${JSON.stringify(nutritionForm)}))document.querySelector('[name='+key+']').value=value;document.querySelector('#recipe-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true`)
  await waitFor("document.querySelector('#status').textContent.includes('请先勾选已复核')")
  assert.equal(JSON.parse(db.prepare('SELECT content FROM recipes WHERE name=?').get('番茄炒蛋').content).nutrition, null)
  await evaluate("document.querySelector('[name=nutritionReviewConfirmed]').checked=true;document.querySelector('#recipe-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true")
  await waitFor("document.querySelector('#status').textContent === '菜谱已保存'")
  const withNutrition = JSON.parse(db.prepare('SELECT content FROM recipes WHERE name=?').get('番茄炒蛋').content)
  assert.equal(withNutrition.nutrition.fiberG, 0)
  assert.equal(withNutrition.nutrition.energyKcal, 300)
  assert.equal(withNutrition.portion.servings, 2)
  assert.equal(await evaluate("document.querySelector('[name=fiberG]').value"), '0')
  await evaluate("document.querySelectorAll('.item-actions button')[1].click();true")
  await waitFor("document.querySelector('.recipe-main p').textContent.includes('已下架')")
  await evaluate("document.querySelector('#availability').value='enabled';document.querySelector('#availability').dispatchEvent(new Event('change'));true")
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"),0)
  assert.equal(await evaluate("document.querySelector('#empty').hidden"),false)
  await evaluate("document.querySelector('#availability').value='disabled';document.querySelector('#availability').dispatchEvent(new Event('change'));true")
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"),1)
  await evaluate("document.querySelector('#availability').value='all';document.querySelector('#availability').dispatchEvent(new Event('change'));true")
  await evaluate("document.querySelectorAll('.item-actions button')[1].click();true")
  await waitFor("document.querySelector('.recipe-main p').textContent.includes('上架中')")
  await evaluate("document.querySelector('#search').value='';document.querySelector('#search').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.item-actions button').click();true")
  await fs.mkdir(reportDir,{recursive:true})
  await evaluate("window.scrollTo({top:0,behavior:'instant'});true")
  await pause(200)
  const desktop=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await fs.writeFile(path.join(reportDir,'admin-desktop.png'),Buffer.from(desktop.data,'base64'))
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true})
  await pause(200)
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'))
  const mobile=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await fs.writeFile(path.join(reportDir,'admin-mobile.png'),Buffer.from(mobile.data,'base64'))
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false})
  await evaluate(`document.querySelector('.user-item[data-user-id="${testUser.user.id}"]').click();true`)
  await waitFor(`document.querySelector('#user-detail').dataset.userId === '${testUser.user.id}'`)
  assert.ok(await evaluate("document.querySelector('#user-detail').textContent.includes('粤菜') && document.querySelector('#user-detail').textContent.includes('花生')"))
  assert.equal(await evaluate("document.querySelector('#user-detail img') === null"),true)
  assert.equal(await evaluate("document.querySelectorAll('.user-event').length"),20)
  assert.ok(await evaluate("document.querySelector('.user-event').textContent.includes('取消收藏')"))
  await evaluate("document.querySelector('#behavior-next').click();true")
  await waitFor("document.querySelectorAll('.user-event').length === 5")
  await evaluate("document.querySelector('#behavior-prev').click();true")
  await waitFor("document.querySelectorAll('.user-event').length === 20")
  await evaluate("document.querySelector('#user-type').value='demo';document.querySelector('#user-type').dispatchEvent(new Event('change'));true")
  await waitFor("document.querySelectorAll('.user-item').length === 20 && document.querySelector('#users-count').textContent.includes('24')")
  assert.ok(await evaluate("document.querySelector('.user-item').textContent.includes('非真实')"))
  await evaluate("document.querySelector('#users-next').click();true")
  await waitFor("document.querySelectorAll('.user-item').length === 4")
  await evaluate("document.querySelector('#user-type').value='wechat';document.querySelector('#user-type').dispatchEvent(new Event('change'));true")
  await waitFor("document.querySelectorAll('.user-item').length === 1")
  await evaluate("document.querySelector('#user-search').value='饭友';document.querySelector('#user-search-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true")
  await waitFor("document.querySelector('#users-count').textContent.includes('1')")
  await userRequest('/api/me/profile','PUT',{nickname:'饭友甲（已更新）'},testUser.token)
  await evaluate("document.querySelector('nav a[href=\"#users-section\"]').click();document.querySelector('#users-refresh').click();true")
  await waitFor("document.querySelector('.user-item').textContent.includes('已更新')")
  await evaluate("document.querySelector('.user-item').click();true")
  await waitFor("document.querySelector('#user-detail').textContent.includes('已更新')")
  await evaluate("document.querySelector('nav a[href=\"#users-section\"]').click();true")
  await evaluate("document.documentElement.style.scrollBehavior='auto';document.querySelector('#users-section').scrollIntoView({behavior:'instant',block:'start'});true")
  assert.equal(await evaluate("document.querySelector('nav a[href=\"#users-section\"]').classList.contains('active')"),true)
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'))
  await pause(150)
  const usersDesktop=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await fs.writeFile(path.join(reportDir,'admin-users-desktop.png'),Buffer.from(usersDesktop.data,'base64'))
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true})
  await evaluate("document.querySelector('#users-section').scrollIntoView({behavior:'instant',block:'start'});true")
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'))
  const usersMobile=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await fs.writeFile(path.join(reportDir,'admin-users-mobile.png'),Buffer.from(usersMobile.data,'base64'))
  // Actual browser → authenticated comparison API → engine, using an isolated database.
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false})
  await waitFor("document.querySelectorAll('.lab-column').length === 4")
  const rowsBeforeLab = db.prepare('SELECT COUNT(*) n FROM interactions').get().n
  const exposuresBeforeLab = db.prepare('SELECT COUNT(*) n FROM recommendation_logs').get().n
  const top = await evaluate("Number(document.querySelector('.lab-column[data-algorithm=hybrid] .lab-item').dataset.recipeId)")
  await evaluate("document.querySelector('.lab-column[data-algorithm=hybrid] button[data-feedback-type=dislike]').click();true")
  await waitFor("!document.querySelector('#lab-changes').hidden && !document.querySelector('#lab-run').disabled")
  assert.ok(await evaluate(`!document.querySelector('.lab-column[data-algorithm=hybrid] .lab-item[data-recipe-id="${top}"]')`))
  assert.ok(await evaluate("document.querySelector('#lab-changes').textContent.includes('离开前5')"))
  assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions').get().n,rowsBeforeLab)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recommendation_logs').get().n,exposuresBeforeLab)
  await evaluate("document.querySelector('#lab-reset').click();true")
  await waitFor("document.querySelector('#lab-changes').hidden && !document.querySelector('#lab-run').disabled")
  assert.equal(await evaluate("Number(document.querySelector('.lab-column[data-algorithm=hybrid] .lab-item').dataset.recipeId)"),top)
  await evaluate("document.querySelector('#lab-scenario').value='cold';document.querySelector('#lab-scenario').dispatchEvent(new Event('change'));true")
  await waitFor("document.querySelector('.lab-column[data-algorithm=hybrid] .lab-algorithm').textContent === '内容冷启动'")
  await evaluate("document.querySelector('#lab-scenario').value='warm';document.querySelector('#lab-scenario').dispatchEvent(new Event('change'));true")
  await waitFor("document.querySelector('.lab-column[data-algorithm=hybrid] .lab-algorithm').textContent.includes('协同已启用')")
  await evaluate("document.querySelector('nav a[href=\"#lab-section\"]').click();document.querySelector('#lab-section').scrollIntoView({behavior:'instant',block:'start'});document.querySelector('.lab-column[data-algorithm=hybrid] details').open=true;true")
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'))
  const labDesktop=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await fs.writeFile(path.join(reportDir,'admin-lab-desktop.png'),Buffer.from(labDesktop.data,'base64'))
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true})
  await evaluate("document.querySelector('#lab-section').scrollIntoView({behavior:'instant',block:'start'});true")
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'))
  const labMobile=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await fs.writeFile(path.join(reportDir,'admin-lab-mobile.png'),Buffer.from(labMobile.data,'base64'))
  await evaluate(`document.querySelector('#lab-source').value='real';document.querySelector('#lab-source').dispatchEvent(new Event('change'));document.querySelector('#lab-user-id').value='${testUser.user.id}';document.querySelector('#lab-form').dispatchEvent(new Event('submit',{cancelable:true}));true`)
  await waitFor("document.querySelector('#lab-notice').textContent.includes('真实反馈') && document.querySelectorAll('.lab-column').length === 4")
  assert.equal(await evaluate("document.querySelectorAll('.lab-feedback-actions').length"),0)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recommendation_logs').get().n,exposuresBeforeLab)
  const intent = await userRequest('/api/ai/parse','POST',{message:'两个人，半小时，不辣'},testUser.token)
  assert.equal(intent.filters.people,2);assert.equal(intent.filters.maxTime,30)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recommendation_logs').get().n,exposuresBeforeLab)
  const assistantResult = await userRequest('/api/ai/recommend','POST',{message:'两个人，半小时，不辣',confirmedFilters:{people:4,maxTime:20,maxSpicy:0}},testUser.token)
  assert.equal(assistantResult.parsingSource,'user-confirmed')
  assert.ok(assistantResult.items.length && assistantResult.items.every(item=>item.suggestedPeople===4 && item.cookingTime<=20 && item.spicyLevel===0))
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ai_messages').get().n,2)
  // Collect UI fixtures from the real isolated APIs, not invented counts.
  const catalogPreviewResult = await userRequest('/api/recipe-catalog','GET',undefined,testUser.token)
  const homePreviewResult = await userRequest('/api/recommendations/unified','POST',{
    mode:'preference',candidateIds:catalogPreviewResult.items.map(item=>item.id),localPreferences:{}
  },testUser.token)
  assert.ok(homePreviewResult.item)
  await userRequest('/api/behaviors','POST',{recipeId:29,type:'favorite',value:1,eventId:'ui-preview-favorite'},testUser.token)
  await userRequest('/api/behaviors','POST',{recipeId:29,type:'rate',value:5,eventId:'ui-preview-rating'},testUser.token)
  await userRequest('/api/behaviors','POST',{recipeId:29,type:'cook',value:1,eventId:'ui-preview-cook'},testUser.token)
  const detailPreviewResult = await userRequest('/api/recipes/29?people=4','GET',undefined,testUser.token)
  const profilePreviewResult = await userRequest('/api/me','GET',undefined,testUser.token)
  const libraryPreviewResult = await userRequest('/api/me/library','GET',undefined,testUser.token)
  const metaPreviewResult = await userRequest('/api/meta','GET',undefined,testUser.token)
  await userRequest('/api/me','DELETE',undefined,testUser.token)
  await evaluate("document.querySelector('#users-refresh').click();true")
  await waitFor("document.querySelector('#users-empty').hidden === false && document.querySelector('#behavior-pager').hidden === true")
  assert.equal(await evaluate("document.querySelector('#user-detail').hasAttribute('data-user-id')"),false)
  // Exercise the real expanded collection through the HTTP bulk import and the
  // browser editor, while keeping this test's database entirely in memory.
  const collection = JSON.parse(await fs.readFile(new URL('../catalog/howtocook/recipes.json', import.meta.url), 'utf8')).items
  const already = new Set(db.prepare('SELECT name FROM recipes').all().map(row => row.name))
  const additions = collection.filter(item => !already.has(item.name))
  const importedResponse = await fetch(base + '/api/admin/import', { method: 'POST', headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ items: additions }) })
  assert.equal(importedResponse.status, 201)
  assert.equal((await importedResponse.json()).imported, additions.length)
  await evaluate("document.querySelector('nav a[href=\"#library-section\"]').click();document.querySelector('#refresh').click();true")
  await waitFor(`document.querySelector('#recipe-page-summary').textContent.startsWith('共 ${already.size + additions.length} 道')`)
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"), Math.min(10, already.size + additions.length))
  const complex = additions.find(item => item.name.includes('宫保鸡丁') && item.name.includes('进阶')) || additions[0]
  await evaluate(`document.querySelector('#search').value=${JSON.stringify(complex.name)};document.querySelector('#search').dispatchEvent(new Event('input'));document.querySelector('.item-actions button').click();document.querySelector('[name=description]').value='自动化核验：'+document.querySelector('[name=description]').value;document.querySelector('#recipe-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true`)
  await waitFor("document.querySelector('#status').textContent === '菜谱已保存'")
  const editedFullRecipe = JSON.parse(db.prepare('SELECT content FROM recipes WHERE name=?').get(complex.name).content)
  for (const key of ['ingredients', 'steps', 'preparations', 'notes', 'sourceText', 'sourceIdentity']) assert.deepEqual(editedFullRecipe[key], complex[key], key)
  assert.equal(editedFullRecipe.nutrition, null)
  // Every cuisine picker uses the API vocabulary. Counts are facets of the
  // current collection; a valid zero-result choice must remain selected.
  await evaluate("document.querySelector('#recipe-filter-reset').click();true")
  const cuisinePickerNames = await evaluate("Array.from(document.querySelector('#recipe-cuisine').options).filter(option=>option.value!=='all').map(option=>option.value)")
  assert.deepEqual(cuisinePickerNames, cuisines)
  assert.deepEqual(await evaluate("Array.from(document.querySelector('[name=cuisine]').options).map(option=>option.value)"), cuisines)
  assert.deepEqual(await evaluate("Array.from(document.querySelector('#lab-cuisine').options).filter(option=>option.value!=='').map(option=>option.value)"), cuisines)
  const cuisineTotals = {}
  for (const { content } of db.prepare('SELECT content FROM recipes WHERE deleted_at IS NULL').all()) {
    const cuisine = JSON.parse(content).cuisine
    cuisineTotals[cuisine] = (cuisineTotals[cuisine] || 0) + 1
  }
  for (const cuisine of cuisines) {
    const text = await evaluate(`Array.from(document.querySelector('#recipe-cuisine').options).find(option=>option.value===${JSON.stringify(cuisine)}).textContent`)
    assert.equal(text, `${cuisine} · ${cuisineTotals[cuisine] || 0}道`)
  }
  await evaluate(`document.querySelector('#recipe-cuisine').value='川菜';document.querySelector('#recipe-cuisine').dispatchEvent(new Event('change'));document.querySelector('#search').value=${JSON.stringify(complex.name)};document.querySelector('#search').dispatchEvent(new Event('input'));document.querySelector('.item-actions button').click();true`)
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"), 1)
  assert.equal(await evaluate("document.querySelector('.cuisine-review').dataset.reviewStatus"), 'source-explicit')
  assert.match(await evaluate("document.querySelector('#recipe-cuisine-evidence').textContent"), /来源明确记载.*川/)
  await evaluate("document.querySelector('#recipe-filter-reset').click();document.querySelector('#recipe-cuisine').value='粤菜';document.querySelector('#recipe-cuisine').dispatchEvent(new Event('change'));document.querySelector('#search').value='蒜蓉虾';document.querySelector('#search').dispatchEvent(new Event('input'));true")
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"), 1)
  assert.equal(await evaluate("document.querySelector('.recipe-main strong').textContent"), '蒜蓉虾')
  const emptyCuisine = cuisines.find(cuisine => !cuisineTotals[cuisine])
  assert.ok(emptyCuisine)
  await evaluate(`document.querySelector('#recipe-filter-reset').click();document.querySelector('#recipe-cuisine').value=${JSON.stringify(emptyCuisine)};document.querySelector('#recipe-cuisine').dispatchEvent(new Event('change'));true`)
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"), 0)
  assert.equal(await evaluate("document.querySelector('#recipe-cuisine').value"), emptyCuisine)
  assert.equal(await evaluate("document.querySelector('#empty').hidden"), false)
  await evaluate("document.querySelector('#recipe-filter-reset').click();document.querySelector('#recipe-cuisine').value='待确认';document.querySelector('#recipe-cuisine').dispatchEvent(new Event('change'));document.querySelector('.item-actions button').click();document.querySelector('#recipe-editor').scrollIntoView({behavior:'instant',block:'start'});true")
  assert.equal(await evaluate("document.querySelector('#recipe-cuisine-evidence').dataset.reviewStatus"), 'pending')
  const cuisineShot = await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await fs.writeFile(path.join(reportDir,'admin-cuisine-review.png'),Buffer.from(cuisineShot.data,'base64'))
  await evaluate(`document.querySelector('#recipe-filter-reset').click();document.querySelector('#search').value=${JSON.stringify(complex.name)};document.querySelector('#search').dispatchEvent(new Event('input'));document.querySelector('.item-actions button').click();document.querySelector('[name=cuisine]').value='桂菜';document.querySelector('[name=cuisine]').dispatchEvent(new Event('change'));true`)
  assert.match(await evaluate("document.querySelector('#recipe-cuisine-evidence').textContent"), /保存后将记录为管理员确认/)
  await evaluate("document.querySelector('#status').textContent='';document.querySelector('#recipe-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true")
  await waitFor("document.querySelector('#status').textContent === '菜谱已保存'")
  const manuallyClassified = JSON.parse(db.prepare('SELECT content FROM recipes WHERE name=?').get(complex.name).content)
  assert.equal(manuallyClassified.cuisine, '桂菜')
  assert.equal(manuallyClassified.metadataFlags.cuisineReviewStatus, 'manual')
  assert.equal(manuallyClassified.sourceText, complex.sourceText)
  assert.equal(await evaluate("document.querySelector('#recipe-cuisine-evidence').dataset.reviewStatus"), 'manual')
  await evaluate("document.querySelector('#new-recipe').click();true")
  assert.equal(await evaluate("document.querySelector('[name=cuisine]').value"), '待确认')
  // Combined category / cuisine / keyword / availability filtering must be
  // reflected by selection, and destructive actions require a confirmation.
  const fullLibraryCount = already.size + additions.length
  await evaluate("document.querySelector('#recipe-filter-reset').click();document.querySelector('#recipe-categories [data-category=\"素菜\"]').click();document.querySelector('#recipe-cuisine').value='粤菜';document.querySelector('#recipe-cuisine').dispatchEvent(new Event('change'));document.querySelector('#search').value='白灼';document.querySelector('#search').dispatchEvent(new Event('input'));true")
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"), 1)
  assert.equal(await evaluate("document.querySelector('.recipe-main strong').textContent"), '白灼菜心')
  await evaluate("document.querySelector('.recipe-select').click();true")
  assert.match(await evaluate("document.querySelector('#selected-count').textContent"), /1/)
  await evaluate("document.querySelector('#availability').value='disabled';document.querySelector('#availability').dispatchEvent(new Event('change'));true")
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"), 0)
  assert.equal(await evaluate("document.querySelector('#bulk-trash').disabled"), true)
  await evaluate("document.querySelector('#recipe-filter-reset').click();true")
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"), Math.min(10, fullLibraryCount))
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false})
  await evaluate("document.querySelector('#library-section').scrollIntoView({behavior:'instant',block:'start'});true")
  const categoryShot = await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await fs.writeFile(path.join(reportDir,'admin-library-categories.png'),Buffer.from(categoryShot.data,'base64'))
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:1050,deviceScaleFactor:1,mobile:true})
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'))
  const categoryMobile = await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await fs.writeFile(path.join(reportDir,'admin-library-categories-mobile.png'),Buffer.from(categoryMobile.data,'base64'))
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false})
  await evaluate(`document.querySelector('#search').value=${JSON.stringify(complex.name)};document.querySelector('#search').dispatchEvent(new Event('input'));document.querySelector('.item-actions button').click();true`)
  const complexRow = db.prepare('SELECT * FROM recipes WHERE name=?').get(complex.name)
  const interactionsBeforeTrash = db.prepare('SELECT COUNT(*) n FROM interactions').get().n
  dialogDecisions.push(false)
  await evaluate("document.querySelector('.recipe-delete').click();true")
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes WHERE deleted_at IS NOT NULL').get().n, 0)
  await evaluate("document.querySelector('.recipe-select').click();true")
  dialogDecisions.push(true)
  await evaluate("document.querySelector('#bulk-trash').click();true")
  await waitFor("document.querySelector('#trash-count').textContent.includes('1') && document.querySelectorAll('.recipe-item').length === 0")
  assert.ok(db.prepare('SELECT deleted_at FROM recipes WHERE id=?').get(complexRow.id).deleted_at)
  assert.equal(await evaluate("document.querySelector('[name=name]').value"), '')
  await evaluate("document.querySelector('#recipe-filter-reset').click();document.querySelector('#library-trash').click();true")
  await waitFor("document.querySelectorAll('.recipe-restore').length === 1")
  assert.equal(await evaluate("document.querySelectorAll('.recipe-delete').length"), 0)
  await evaluate("document.querySelector('.recipe-select').click();true")
  await evaluate("document.querySelector('#bulk-restore').click();true")
  await waitFor("document.querySelectorAll('.recipe-item').length === 0 && document.querySelector('#trash-count').textContent.includes('0')")
  const restored = db.prepare('SELECT * FROM recipes WHERE id=?').get(complexRow.id)
  assert.equal(restored.deleted_at, null)
  assert.equal(restored.enabled, 0)
  assert.equal(restored.content, complexRow.content)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM interactions').get().n, interactionsBeforeTrash)
  await evaluate("document.querySelector('#library-active').click();true")
  await waitFor(`document.querySelector('#recipe-page-summary').textContent.startsWith('共 ${fullLibraryCount} 道')`)
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"), Math.min(10, fullLibraryCount))
  assert.ok(dialogs.some(message=>message.includes('回收站')))
  const wikiCollection = JSON.parse(await fs.readFile(new URL('../catalog/wikibooks/recipes.json', import.meta.url), 'utf8')).items
  const currentNames = new Set(db.prepare('SELECT name FROM recipes').all().map(row => row.name))
  const wikiRecipe = wikiCollection.find(item => !currentNames.has(item.name))
  assert.ok(wikiRecipe)
  const wikiImport = await fetch(base + '/api/admin/import', { method: 'POST', headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ items: [wikiRecipe] }) })
  assert.equal(wikiImport.status, 201)
  await evaluate("document.querySelector('#refresh').click();true")
  await waitFor(`document.querySelector('#recipe-page-summary').textContent.startsWith('共 ${fullLibraryCount + 1} 道')`)
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"), Math.min(10, fullLibraryCount + 1))
  await evaluate(`document.querySelector('#search').value=${JSON.stringify(wikiRecipe.name)};document.querySelector('#search').dispatchEvent(new Event('input'));document.querySelector('.item-actions button').click();document.querySelector('[name=description]').value='浏览器验证开放食谱的归因保留';document.querySelector('#status').textContent='';document.querySelector('#recipe-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true`)
  await waitFor("document.querySelector('#status').textContent === '菜谱已保存'")
  const savedWiki = JSON.parse(db.prepare('SELECT content FROM recipes WHERE name=?').get(wikiRecipe.name).content)
  for (const key of ['sourceText', 'sourceIdentity', 'sourceRevision', 'sourceLicense', 'sourceLicenseUrl', 'sourceHistoryUrl', 'sourceChanges']) assert.equal(savedWiki[key], wikiRecipe[key], key)
  const exportedWiki = JSON.parse(await evaluate("(async()=>{const create=URL.createObjectURL,click=HTMLAnchorElement.prototype.click;let exported;URL.createObjectURL=blob=>{exported=blob.text();return 'blob:local-test'};HTMLAnchorElement.prototype.click=function(){};try{document.querySelector('#export').click();return await exported}finally{URL.createObjectURL=create;HTMLAnchorElement.prototype.click=click}})()"))
  for (const key of ['sourceLicenseUrl', 'sourceHistoryUrl', 'sourceChanges']) assert.equal(exportedWiki.items[0][key], wikiRecipe[key], `export ${key}`)
  // A real browser can calculate, review and adopt an estimate; previewing must
  // not change the stored recipe. All values below are isolated test fixtures.
  const calculationFixture = { ...JSON.parse(db.prepare('SELECT content FROM recipes WHERE id=1').get().content),
    name:'配方估算联调（自动化测试）', ingredients:['测试番茄200克'], steps:['自动化测试：核对称量。','自动化测试：完成拌匀。'],
    source:'仅自动化测试，非实际配方', tastes:[], ingredientNames:[], metadataFlags:{}, portion:null, nutrition:null, servings:2 }
  const calculationCreated = await fetch(base+'/api/admin/recipes',{method:'POST',headers:{Authorization:`Bearer ${adminToken}`,'Content-Type':'application/json'},body:JSON.stringify(calculationFixture)})
  assert.equal(calculationCreated.status,201)
  const calculationId = (await calculationCreated.json()).id
  await evaluate("document.querySelector('#refresh').click();true")
  await waitFor(`document.querySelector('#count').textContent === '· 活动 ${db.prepare('SELECT COUNT(*) n FROM recipes WHERE deleted_at IS NULL').get().n}'`)
  await evaluate(`document.querySelector('#recipe-filter-reset').click();document.querySelector('#search').value=${JSON.stringify(calculationFixture.name)};document.querySelector('#search').dispatchEvent(new Event('input'));document.querySelector('.item-actions button').click();document.querySelector('[name=tastes]').value='清淡,咸鲜';document.querySelector('[name=ingredientNames]').value='测试番茄';document.querySelector('#status').textContent='';document.querySelector('#recipe-form').dispatchEvent(new Event('submit',{cancelable:true}));true`)
  await waitFor("document.querySelector('#status').textContent === '菜谱已保存'")
  assert.deepEqual(JSON.parse(db.prepare('SELECT content FROM recipes WHERE id=?').get(calculationId).content).tastes,['清淡','咸鲜'])
  await evaluate("document.querySelector('#recipe-completeness').value='missing-tastes';document.querySelector('#recipe-completeness').dispatchEvent(new Event('change'));true")
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"),0)
  await evaluate("document.querySelector('#recipe-completeness').value='missing-nutrition';document.querySelector('#recipe-completeness').dispatchEvent(new Event('change'));document.querySelector('.nutrition-editor').open=true;document.querySelector('#nutrition-estimate-open').click();true")
  await waitFor("!document.querySelector('#nutrition-estimate-panel').hidden && !document.querySelector('#nutrition-estimate-run').disabled")
  assert.equal(await evaluate("document.querySelectorAll('.nutrition-estimate-row').length"),1)
  await evaluate("document.querySelector('#nutrition-estimate-run').click();true")
  assert.match(await evaluate("document.querySelector('#nutrition-estimate-status').textContent"),/选择对应食材/)
  await evaluate("document.querySelector('.nutrition-estimate-row select').value='browser-only-tomato';document.querySelector('.nutrition-estimate-row select').dispatchEvent(new Event('change'));document.querySelector('.nutrition-estimate-grams').value='200';document.querySelector('#nutrition-estimate-cooked-grams').value='200';document.querySelector('#nutrition-estimate-servings').value='2';document.querySelector('#nutrition-estimate-run').click();true")
  await waitFor("!document.querySelector('#nutrition-draft').hidden && !document.querySelector('#nutrition-estimate-run').disabled")
  assert.equal(JSON.parse(db.prepare('SELECT content FROM recipes WHERE id=?').get(calculationId).content).nutrition,null)
  assert.match(await evaluate("document.querySelector('#nutrition-draft').textContent"),/待人工复核/)
  await evaluate("document.querySelector('#nutrition-draft').scrollIntoView({behavior:'instant',block:'start'});true")
  const nutritionShot = await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await fs.writeFile(path.join(reportDir,'admin-nutrition-review.png'),Buffer.from(nutritionShot.data,'base64'))
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true})
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'))
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false})
  await evaluate("document.querySelector('#nutrition-draft-apply').click();true")
  assert.equal(await evaluate("document.querySelector('[name=energyKcal]').value"),'40')
  assert.equal(JSON.parse(db.prepare('SELECT content FROM recipes WHERE id=?').get(calculationId).content).nutrition,null)
  await evaluate("document.querySelector('#status').textContent='';document.querySelector('[name=nutritionReviewConfirmed]').checked=true;document.querySelector('#recipe-form').dispatchEvent(new Event('submit',{cancelable:true}));true")
  await waitFor("document.querySelector('#status').textContent === '菜谱已保存'")
  const calculated = JSON.parse(db.prepare('SELECT content FROM recipes WHERE id=?').get(calculationId).content)
  assert.equal(calculated.nutrition.energyKcal,40);assert.equal(calculated.nutrition.estimated,true)
  assert.equal(calculated.metadataFlags.nutritionEstimateDraft.status,'applied')
  assert.equal(calculated.metadataFlags.nutritionReviewStatus,'reviewed-estimate')
  await evaluate("document.querySelector('#recipe-completeness').value='complete-nutrition';document.querySelector('#recipe-completeness').dispatchEvent(new Event('change'));true")
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"),1)
  await evaluate("document.querySelector('#recipe-completeness').value='missing-nutrition';document.querySelector('#recipe-completeness').dispatchEvent(new Event('change'));true")
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"),0)
  await evaluate("document.querySelector('#recipe-filter-reset').click();true")
  // Name-only authorization creates administrator drafts, never empty recipes.
  const recipeCountBeforeNames = db.prepare('SELECT COUNT(*) n FROM recipes').get().n
  const nameFixtures = [
    { name: '联调菜名甲（自动化测试）', sourceUrl: 'https://home.meishichina.com/recipe-100000001.html' },
    { name: '联调菜名乙（自动化测试）', sourceUrl: 'https://home.meishichina.com/recipe-100000002.html' }
  ]
  const nameResponse = await fetch(base + '/api/admin/recipe-names/import', { method: 'POST', headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ items: nameFixtures }) })
  assert.equal(nameResponse.status, 201)
  const nameIds = (await nameResponse.json()).ids
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes').get().n, recipeCountBeforeNames)
  await evaluate("document.querySelector('#refresh').click();true")
  await waitFor("document.querySelector('#pending-name-count').textContent === '2'")
  await evaluate("document.querySelector('#library-names').click();document.querySelector('#library-section').scrollIntoView({behavior:'instant',block:'start'});true")
  assert.equal(await evaluate("document.querySelectorAll('[data-recipe-name-id]').length"), 2)
  assert.equal(await evaluate("document.querySelector('#recipe-editor').hidden"), true)
  assert.equal(await evaluate("document.querySelector('#recipe-library-filters').hidden"), true)
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false})
  await evaluate("document.querySelector('#library-section').scrollIntoView({behavior:'instant',block:'start'});true")
  await pause(200)
  const nameDesktop = await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await fs.writeFile(path.join(reportDir,'admin-name-candidates.png'),Buffer.from(nameDesktop.data,'base64'))
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true})
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'))
  const nameMobile = await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await fs.writeFile(path.join(reportDir,'admin-name-candidates-mobile.png'),Buffer.from(nameMobile.data,'base64'))
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false})
  await evaluate("document.querySelector('#recipe-name-search').value='联调菜名甲';document.querySelector('#recipe-name-search').dispatchEvent(new Event('input'));true")
  assert.equal(await evaluate("document.querySelectorAll('[data-recipe-name-id]').length"), 1)
  dialogDecisions.push(false)
  await evaluate("document.querySelector('.recipe-name-remove').click();true")
  assert.equal(db.prepare('SELECT status FROM recipe_name_candidates WHERE id=?').get(nameIds[0]).status, 'pending')
  dialogDecisions.push(true)
  await evaluate("document.querySelector('.recipe-name-remove').click();true")
  await waitFor("document.querySelector('#pending-name-count').textContent === '1'")
  assert.equal(db.prepare('SELECT status FROM recipe_name_candidates WHERE id=?').get(nameIds[0]).status, 'ignored')
  await evaluate("document.querySelector('#recipe-name-search').value='';document.querySelector('#recipe-name-search').dispatchEvent(new Event('input'));document.querySelector('.recipe-name-complete').click();true")
  assert.equal(await evaluate("document.querySelector('#candidate-editor-note').hidden"), false)
  assert.equal(await evaluate("document.querySelector('[name=name]').value"), nameFixtures[1].name)
  assert.equal(await evaluate("document.querySelector('[name=name]').readOnly"), true)
  for (const key of ['ingredients', 'steps', 'description', 'energyKcal']) assert.equal(await evaluate(`document.querySelector('[name=${key}]').value`), '')
  await evaluate("document.querySelector('#status').textContent='';document.querySelector('#recipe-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true")
  await waitFor("document.querySelector('#status').textContent.includes('简介')")
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes').get().n, recipeCountBeforeNames)
  await evaluate("document.querySelector('[name=description]').value='自动化测试独立录入的配方，不作为真实菜谱使用';document.querySelector('[name=ingredients]').value='测试豆腐 100克\\n清水 适量';document.querySelector('[name=steps]').value='自动化测试步骤：将豆腐切成块。\\n自动化测试步骤：加清水煮熟后盛出。';document.querySelector('#status').textContent='';document.querySelector('#recipe-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));true")
  await waitFor("document.querySelector('#status').textContent.includes('已补全并加入活动菜谱')")
  assert.equal(await evaluate("document.querySelector('#library-active').getAttribute('aria-pressed')"), 'true')
  assert.equal(await evaluate("document.querySelector('#pending-name-count').textContent"), '0')
  assert.equal(await evaluate("document.querySelector('[name=name]').readOnly"), false)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes').get().n, recipeCountBeforeNames + 1)
  const nameRecipe = JSON.parse(db.prepare('SELECT content FROM recipes WHERE name=?').get(nameFixtures[1].name).content)
  assert.equal(nameRecipe.metadataFlags.nameOnlySource, true)
  assert.equal(nameRecipe.sourceText, undefined)
  assert.equal(nameRecipe.nutrition, null)
  assert.match(nameRecipe.sourceLicense, /菜名已获授权/)
  await evaluate("document.querySelector('#library-names').click();true")
  assert.equal(await evaluate("document.querySelector('#empty').hidden"), false)
  assert.equal(await evaluate("document.querySelectorAll('[data-recipe-name-id]').length"), 0)
  // Two top-level cuisine groups are separate from regional cuisine and role.
  const groupRecipeId = db.prepare('SELECT id FROM recipes WHERE name=?').get(nameFixtures[1].name).id
  db.prepare('UPDATE recipes SET content=? WHERE id=?').run(JSON.stringify({ ...nameRecipe, cuisineGroup: '其他菜谱', metadataFlags: { ...nameRecipe.metadataFlags, browseOnly: true } }), groupRecipeId)
  await evaluate("document.querySelector('#library-active').click();refresh().then(()=>true)")
  await evaluate("document.querySelector('#recipe-filter-reset').click();document.querySelector('#recipe-cuisine-group').value='其他菜谱';document.querySelector('#recipe-cuisine-group').dispatchEvent(new Event('change'));true")
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"), 1)
  assert.equal(await evaluate("document.querySelector('.recipe-item').dataset.cuisineGroup"), '其他菜谱')
  assert.match(await evaluate("document.querySelector('.recipe-main p').textContent"), /不参与推荐/)
  await evaluate("document.querySelector('.item-actions button').click();true")
  assert.equal(await evaluate("document.querySelector('[name=cuisineGroup]').value"), '其他菜谱')
  await evaluate("document.querySelector('[name=cuisineGroup]').value='中华菜谱';document.querySelector('#recipe-form').dispatchEvent(new Event('submit',{cancelable:true}));true")
  await waitFor("document.querySelector('#status').textContent === '菜谱已保存'")
  assert.equal(JSON.parse(db.prepare('SELECT content FROM recipes WHERE id=?').get(groupRecipeId).content).metadataFlags.browseOnly, true)
  assert.equal(await evaluate("document.querySelectorAll('.recipe-item').length"), 0)
  await evaluate("document.querySelector('#recipe-filter-reset').click();true")
  assert.deepEqual(errors,[])
  await evaluate("document.querySelector('#logout').click();true")
  assert.equal(await evaluate("document.querySelector('#workspace').hidden"),true)
  assert.equal(await evaluate("document.querySelector('#users-list').children.length"),0)
  assert.equal(await evaluate("document.querySelector('#recipes').children.length"),0)
  assert.equal(await evaluate("document.querySelector('#lab-columns').children.length"),0)
  assert.equal(await evaluate("document.querySelector('#pending-name-count').textContent"),'0')
  // Approximate WXML/WXSS in a separate document; this does not verify native WeChat rendering.
  await send('Page.navigate', { url: 'data:text/html;charset=utf-8,' + encodeURIComponent(await homePreview()) })
  await waitFor("document.querySelector('.preview-tabs') !== null")
  await pause(150)
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'))
  const miniapp = await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await fs.writeFile(path.join(reportDir,'miniapp-home-static.png'),Buffer.from(miniapp.data,'base64'))
  const sandbox=compareAlgorithms(db,{},undefined,{source:'sandbox'}),columns=sandbox.columns.map(recommendationView.columnView)
  columns[3].items[0].expanded=true
  await send('Page.navigate',{url:'data:text/html;charset=utf-8,'+encodeURIComponent(await pagePreview('pages/recommendation-lab/recommendation-lab',{report:sandbox,columns,current:columns[3]}))})
  await waitFor("document.querySelector('.lab-result-heading') !== null")
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'))
  const nativeLab=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await fs.writeFile(path.join(reportDir,'miniapp-lab-static.png'),Buffer.from(nativeLab.data,'base64'))
  await send('Page.navigate',{url:'data:text/html;charset=utf-8,'+encodeURIComponent(await pagePreview('pages/assistant/assistant',{
    message:'两个人，半小时，不辣',analysis:intent,draft:{people:4,maxTime:20,maxSpicy:0,ingredientsText:'',excludeIngredientsText:''},
    answer:assistantResult.answer,items:assistantResult.items,modeLabel:assistantResult.modeLabel,algorithmText:recommendationView.algorithmNames[assistantResult.algorithm]
  }))})
  await waitFor("document.querySelector('.intent-grid') !== null")
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'))
  const nativeAssistant=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
  await fs.writeFile(path.join(reportDir,'miniapp-assistant-static.png'),Buffer.from(nativeAssistant.data,'base64'))
  const preference = profilePreviewResult.preference
  const chosenFood = recipeToFood(homePreviewResult.item,base)
  const homeData = { catalogConnected:true,catalogSourceLabel:'统一菜谱库 · 已同步',catalogNotice:'隔离教学测试目录，非正式用户数据。',candidateCount:homePreviewResult.candidateCount,decisionStage:'result',
    filters:{mode:'preference',category:'全部',maxSpicy:'all',diet:'不限',mealTime:'不限',people:preference.people},
    selectedMode:{key:'preference',label:'喜好推荐',description:'结合口味、食材、菜系和账号反馈推荐'},
    recommendationNotice:'在线推荐 · '+homePreviewResult.notice,showRecommendationDetails:true,
    currentFood:{...chosenFood,mealTimeLabel:chosenFood.mealTimes.join(' · '),perServingNutritionLabel:'教学测试资料，仅用于样式预览',
      recommendation:{...homePreviewResult.item.recommendation,source:'在线推荐'}} }
  const profileData = { connected:true,baseUrl:base,user:profilePreviewResult.user,nickname:profilePreviewResult.user.nickname,authMode:'wechat',preference,
    ...libraryPreviewResult,history:libraryPreviewResult.history.map(item=>({...item,dateText:new Date(item.createdAt).toLocaleString('zh-CN')})),
    cuisineChoices:metaPreviewResult.cuisines.map(name=>({name,checked:preference.cuisines.includes(name)})),
    allergyChoices:metaPreviewResult.allergens.map(name=>({name,checked:preference.allergies.includes(name)})),status:'已连接 · 32道教学菜谱 · 模拟测试环境' }
  const assistantData = { message:'两个人，半小时，不辣',analysis:intent,draft:{people:4,maxTime:20,maxSpicy:0,ingredientsText:'',excludeIngredientsText:''},
    answer:assistantResult.answer,items:assistantResult.items,modeLabel:assistantResult.modeLabel,demoData:assistantResult.demoData,algorithmText:recommendationView.algorithmNames[assistantResult.algorithm] }
  const scenes = [
    ['home','pages/index/index',{}],['home-online','pages/index/index',homeData],
    ['recipes-redirect','pages/recipes/recipes',{}],
    ['detail','pages/recipe-detail/recipe-detail',{...detailPreviewResult,loading:false,checkedIngredients:[true]}],
    ['detail-wikibooks','pages/recipe-detail/recipe-detail',{...detailPreviewResult,recipe:{...wikiRecipe,id:999},loading:false}],
    ['profile','pages/cloud-profile/cloud-profile',profileData],['profile-connect','pages/cloud-profile/cloud-profile',{baseUrl:base,showService:true}],
    ['assistant','pages/assistant/assistant',assistantData],['lab','pages/recommendation-lab/recommendation-lab',{report:sandbox,columns,current:columns[3]}],
    ['menu','pages/menu/menu',{}],['history','pages/history/history',{}],['settings','pages/settings/settings',{}],
    ['home-error','pages/index/index',{recommendationNotice:'在线推荐暂时无法连接，使用当前服务已同步菜谱的本机规则。'}],
    ['home-empty','pages/index/index',{catalogConnected:true,candidateCount:0,recommendationNotice:'暂无满足当前筛选和账号饮食限制的菜谱'}],
    ['recipes-redirect-error','pages/recipes/recipes',{redirectError:true,destination:'首页推荐'}],
    ['profile-long-name','pages/cloud-profile/cloud-profile',{...profileData,user:{...profileData.user,nickname:'这是用于检查长展示昵称换行的二十四个汉字样本'}}]
  ]
  for (const width of [320,390,430]) {
    await send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:true})
    for (const [name,route,overrides] of scenes) {
      await send('Page.navigate',{url:'data:text/html;charset=utf-8,'+encodeURIComponent(await pagePreview(route,overrides,{width}))})
      await waitFor("document.readyState === 'complete' && document.querySelector('.page-shell') !== null")
      assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'),`Horizontal overflow: ${name} at ${width}px`)
      if (name === 'home' || name === 'home-online') {
        assert.equal(await evaluate("document.querySelectorAll('.mode-button').length"),3)
        assert.equal(await evaluate("document.querySelectorAll('.preview-tab').length"),5)
        assert.equal(await evaluate("document.body.textContent.includes('进入智能推荐')"),false)
      }
      if (name === 'recipes-redirect' || name === 'recipes-redirect-error') {
        assert.equal(await evaluate("document.querySelectorAll('.recipe-pick,.recipe-modes,.preview-tab').length"),0)
      }
      if (width === 390) {
        const shot = await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
        await fs.writeFile(path.join(reportDir,`miniapp-${name}-static.png`),Buffer.from(shot.data,'base64'))
        if (name === 'home-online' || name === 'detail' || name === 'assistant') {
          const selector = name === 'home-online' ? '.result-content' : name === 'detail' ? '.ingredient-card' : '.intent-heading'
          await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({behavior:'instant',block:'start'});true`)
          const focus = await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
          await fs.writeFile(path.join(reportDir,`miniapp-${name}-focus-static.png`),Buffer.from(focus.data,'base64'))
        }
      }
    }
  }
  assert.deepEqual(errors,[])
  console.log('PASS: authenticated admin + user isolation; recipe/user management; four-algorithm comparison, sandbox feedback/rank changes, reset, honest cold-start, real read-only mode, editable intent confirmation, responsive layout and logout clearing; no JavaScript exceptions. Native previews are static, not WeChat runtime verification.')
  console.log('PASS: native markup visual approximation for registered pages, unified home modes, legacy redirect, connection/error/empty/long-name states at 320/390/430px; five tabs and no second recommendation list. No horizontal overflow; WeChat compilation and real-device rendering still require native verification.')
  console.log('PASS: cuisine metadata is shared by all admin pickers; real collection counts, corrected regional examples, zero-result selection, pending evidence, manual cuisine persistence and new-recipe default.')
  console.log('PASS: open recipe attribution and share-alike license survive browser editing and JSON export; attribution controls fit the responsive detail preview.')
  console.log('PASS: name-only drafts stay out of recipe counts, support search/cancel/remove, require complete administrator input, promote atomically and clear on logout; responsive queue has no horizontal overflow.')
  console.log('PASS: fixed left navigation on desktop, top navigation at 900px and below; recipe library/editor use two columns from 1100px and stack on narrower screens; users/details and algorithm results stay vertical. No horizontal overflow across the checked widths.')
  console.log('PASS: flavor/standard ingredient editing, completeness filters, reference selection and measured-portion nutrition preview; only manual adoption and save writes an estimated result, with sources and review state retained.')
  console.log(`Screenshots: ${reportDir}`)
} finally {
  socket?.close()
  browser.kill()
  server.closeAllConnections();await new Promise(r=>server.close(r));db.close()
  // Validate this exact temporary profile before cleanup; never remove the user's browser profile.
  if(path.dirname(path.resolve(profile))===tempRoot && path.basename(profile).startsWith('recipe-browser-')) {
    await pause(400)
    try{await fs.rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200})}catch{console.warn('Temporary browser profile is still in use:',profile)}
  }
}
