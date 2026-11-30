// Render the real family WXML/WXSS with deterministic data for responsive visual QA.
// This is a static approximation, not a WeChat runtime.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { pagePreview } from '../server/scripts/miniapp-preview.js'

const executable = process.argv[2]
if (!executable) throw new Error('Pass the path to a Chrome executable.')

const reportDir = fileURLToPath(new URL('../output/ui-review-20261104-family/', import.meta.url))
await fs.mkdir(reportDir, { recursive: true })
const browserProfile = await fs.mkdtemp(path.join(reportDir, 'browser-'))
const browser = spawn(executable, [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
  `--user-data-dir=${browserProfile}`, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', 'about:blank'
], { stdio: 'ignore', windowsHide: true, cwd: browserProfile })

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const dashboard = {
  household: { id: 1, name: '林家小厨房', inviteCode: 'FAMILY', role: 'owner' },
  members: [
    { id: 1, name: '林妈妈', initial: '林', relation: '妈妈', ageGroup: '成年人', healthTags: ['控盐'], allergies: [] },
    { id: 2, name: '小满', initial: '小', relation: '孩子', ageGroup: '儿童', healthTags: ['成长'], allergies: ['花生'] }
  ],
  pantry: [
    { id: 1, name: '牛奶', quantity: 1, unit: '盒', category: '蛋奶', storageLocation: '冰箱', expiresOn: '2026-11-03', status: 'expired', lowStock: false },
    { id: 2, name: '鸡蛋', quantity: 2, unit: '个', category: '蛋奶', storageLocation: '冰箱', expiresOn: '2026-11-08', status: 'active', lowStock: true },
    { id: 3, name: '番茄', quantity: 3, unit: '个', category: '蔬菜', storageLocation: '冷藏室', expiresOn: '2026-11-05', status: 'active', lowStock: false }
  ],
  mealPlans: [
    { id: 1, date: '2026-11-02', mealType: '晚餐', servings: 3, actualServings: 3, status: 'completed', recipe: { name: '清蒸鲈鱼' } },
    { id: 2, date: '2026-11-03', mealType: '晚餐', servings: 3, actualServings: 3, status: 'completed', recipe: { name: '香菇青菜' } },
    { id: 3, date: '2026-11-04', mealType: '晚餐', servings: 3, status: 'planned', recipe: { name: '番茄炒蛋' } },
    { id: 4, date: '2026-11-06', mealType: '晚餐', servings: 3, status: 'planned', recipe: { name: '冬瓜排骨汤' } }
  ],
  shopping: [
    { id: 1, name: '鸡蛋', quantityText: '1盒', category: '蛋奶', estimatedCost: 12, purchased: false, stocked: false },
    { id: 2, name: '番茄', quantityText: '4个', category: '蔬菜', estimatedCost: 8, purchased: false, stocked: false }
  ],
  alerts: [
    { id: 'expired-1', level: 'critical', type: 'expiry', title: '牛奶已过期', detail: '1盒 · 请尽快处理' },
    { id: 'low-2', level: 'info', type: 'stock', title: '鸡蛋库存不足', detail: '仅剩2个 · 建议尽快补充' },
    { id: 'shopping-pending', level: 'info', type: 'shopping', title: '需要采购2项', detail: '鸡蛋、番茄' }
  ],
  stats: { totalSpend: 328, inventoryValue: 86, wasteRate: 3.2, completedMeals: 2, nutritionRecordedMeals: 2, nutritionTotals: { energyKcal: 1680, proteinG: 96 } },
  summary: { activePantry: 2, expiringSoon: 1, pendingShopping: 2, alertCount: 3 }
}
const dashboardView = {
  dateLabel: '2026-11-04，星期三', memberCount: 2,
  todayPlan: dashboard.mealPlans[2],
  topAlert: { ...dashboard.alerts[0], tab: 'pantry' },
  actions: [
    { ...dashboard.alerts[0], label: '过期', tab: 'pantry' },
    { ...dashboard.alerts[1], label: '补货', tab: 'pantry' },
    { ...dashboard.alerts[2], label: '采购', tab: 'shopping' }
  ],
  week: {
    completed: 3, total: 7,
    days: ['completed', 'completed', 'completed', 'empty', 'empty', 'empty', 'empty'].map((state, index) => ({ date: `2026-11-0${index + 2}`, state }))
  }
}
const shared = { loading: false, error: '', dashboard, dashboardView }
const scenes = [
  ['overview', { ...shared, activeTab: 'overview' }],
  ['pantry', { ...shared, activeTab: 'pantry' }],
  ['plans', { ...shared, activeTab: 'plans' }],
  ['shopping', { ...shared, activeTab: 'shopping' }],
  ['stats', { ...shared, activeTab: 'stats' }],
  ['new-household', { loading: false, loginRequired: false }],
  ['login-required', { loading: false, loginRequired: true }]
]
const underline = await fs.readFile(new URL('../assets/family/title-underline.png', import.meta.url))

let socket
try {
  let port
  for (let attempt = 0; attempt < 60; attempt++) {
    try { port = (await fs.readFile(path.join(browserProfile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; break } catch {}
    if (browser.exitCode !== null) throw new Error('Chrome exited before opening its inspection endpoint.')
    await pause(150)
  }
  assert.ok(port)
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }) })
  let sequence = 0
  const pending = new Map()
  const browserErrors = []
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown') browserErrors.push(message.params.exceptionDetails.text || 'Runtime exception')
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') browserErrors.push(message.params.entry.text)
    if (!message.id || !pending.has(message.id)) return
    const request = pending.get(message.id)
    clearTimeout(request.timer); pending.delete(message.id)
    message.error ? request.reject(new Error(message.error.message)) : request.resolve(message.result)
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Chrome inspection timed out: ${method}`)) }, 10000)
    pending.set(id, { resolve, reject, timer })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
    return result.result.value
  }
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable')
  const checks = []
  for (const width of [320, 390, 430]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true })
    for (const [name, data] of scenes) {
      const html = (await pagePreview('pages/family/family', data, { width }))
        .replace('/assets/family/title-underline.png', `data:image/png;base64,${underline.toString('base64')}`)
      const { frameTree } = await send('Page.getFrameTree')
      await send('Page.setDocumentContent', { frameId: frameTree.frame.id, html })
      await evaluate("document.querySelector('.preview-note')?.remove(); document.querySelector('.preview-nav')?.remove(); document.fonts.ready.then(() => true)")
      const layout = await evaluate('({width: innerWidth, scrollWidth: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight})')
      assert.ok(layout.scrollWidth <= width + 1, `${name} at ${width}px overflows to ${layout.scrollWidth}px`)
      assert.equal(await evaluate("document.querySelectorAll('.preview-tab').length"), 5)
      assert.equal(await evaluate("document.querySelector('.preview-tab.current').textContent"), '家庭')
      checks.push({ name, width, scrollWidth: layout.scrollWidth, height: layout.height })
      if (['overview', 'new-household', 'login-required'].includes(name)) {
        const fold = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
        await fs.writeFile(path.join(reportDir, `family-${name}-${width}-fold.png`), Buffer.from(fold.data, 'base64'))
        if (name === 'overview' && width === 390) {
          const full = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: layout.height, scale: 1 } })
          await fs.writeFile(path.join(reportDir, 'family-overview-390-full.png'), Buffer.from(full.data, 'base64'))
        }
      }
    }
  }
  assert.deepEqual(browserErrors, [], `Browser errors: ${browserErrors.join('; ')}`)
  await fs.writeFile(path.join(reportDir, 'checks.json'), JSON.stringify({ boundary: 'Static WXML/WXSS approximation; not a WeChat runtime.', checks }, null, 2))
  console.log(`PASS: ${scenes.length} family states at 320/390/430 px without horizontal overflow; five tabs with family selected; screenshots: ${reportDir}`)
} finally {
  if (socket) socket.close()
  browser.kill()
  if (browser.exitCode === null) await new Promise(resolve => browser.once('exit', resolve))
  await fs.rm(browserProfile, { recursive: true, force: true })
}
