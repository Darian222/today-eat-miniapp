const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const root = path.resolve(__dirname, '..')
const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))

// Load real page/utility code, injecting only the platform's storage/UI boundary.
function harness() {
  const saved = new Map(), modules = new Map(), modals = [], notices = [], routes = []
  const wx = {
    getStorageSync: key => saved.has(key) ? copy(saved.get(key)) : '',
    setStorageSync: (key, value) => saved.set(key, copy(value)),
    removeStorageSync: key => saved.delete(key),
    getStorageInfoSync: () => ({ keys: [...saved.keys()] }),
    showModal: options => modals.push(options), showToast: options => notices.push(options.title),
    switchTab: options => routes.push(options.url),
    request() { assert.fail('White-box branch tests must not use network access') }
  }
  function load(relative) {
    const filename = path.resolve(root, relative)
    if (modules.has(filename)) return modules.get(filename)
    const module = { exports: {} }; let page
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      wx, module, exports: module.exports, Page: definition => { page = definition },
      require: name => load(path.resolve(path.dirname(filename), name))
    }, { filename })
    if (page) {
      page.data = copy(page.data)
      page.setData = (patch, done) => { Object.assign(page.data, copy(patch)); done?.() }
    }
    const result = page || module.exports; modules.set(filename, result); return result
  }
  const storage = load('utils/storage.js')
  return { wx, saved, modals, notices, routes, load, keys: storage.KEYS }
}
const event = id => ({ currentTarget: { dataset: { id } } })
const row = (id, amount = null) => ({ id, name: `记录${id}`, category: '中餐', people: 1, amount,
  confirmedAt: '2026-10-26T06:00:00.000Z', dateKey: '2026-10-26' })

test('记录页查询控制流：缺日期提前结束、倒置清空、边界日期计入、空范围为零', () => {
  const c = harness(), page = c.load('pages/history/history.js')
  c.saved.set(c.keys.history, [row('today', 12.5), { ...row('yesterday', 8), dateKey: '2026-10-25', confirmedAt: '2026-10-25T06:00:00.000Z' }])
  page.updateQuery(); assert.equal(page.data.querySummary, '')
  page.onLoad(); page.onShow()
  page.onQueryStartChange({ detail: { value: '2026-10-26' } })
  page.onQueryEndChange({ detail: { value: '2026-10-26' } })
  assert.equal(page.data.queryRecords.length, 1); assert.equal(page.data.queryStats.spend, 12.5)
  page.onQueryStartChange({ detail: { value: '2026-10-27' } })
  assert.equal(page.data.queryRecords.length, 0); assert.match(page.data.querySummary, /开始日期不能晚于/)
  page.onQueryEndChange({ detail: { value: '2026-10-28' } })
  assert.equal(page.data.queryStats.count, 0); assert.equal(page.data.queryStats.spend, 0)
  page.onQueryThisMonth(); assert.match(page.data.queryStartDate, /-01$/)
  page.onQueryThisYear(); assert.match(page.data.queryStartDate, /-01-01$/)
  page.onGoRecommend(); assert.deepEqual(c.routes, ['/pages/index/index'])
})

test('记录金额分支：非法格式、超上限拒写，零金额可保存，取消不覆盖其他记录', () => {
  const c = harness(), page = c.load('pages/history/history.js')
  c.saved.set(c.keys.history, [row('a'), row('b', 20)])
  page.onLoad(); page.onShow(); page.onEditAmount(event('missing'))
  assert.equal(page.data.editingAmountId, '')
  page.onEditAmount(event('a')); assert.equal(page.data.amountInput, '')
  const before = JSON.stringify(c.saved.get(c.keys.history))
  for (const input of ['', '-1', '1.234', '1e2', '1000000']) {
    page.onAmountInput({ detail: { value: input } }); page.onSaveAmount()
    assert.equal(JSON.stringify(c.saved.get(c.keys.history)), before)
    assert.equal(page.data.editingAmountId, 'a')
  }
  page.onAmountInput({ detail: { value: '0' } }); page.onSaveAmount()
  assert.equal(c.saved.get(c.keys.history)[0].amount, 0)
  assert.equal(c.saved.get(c.keys.history)[1].amount, 20)
  assert.equal(page.data.editingAmountId, '')
  page.onEditAmount(event('a')); assert.equal(page.data.amountInput, '0')
  page.onAmountInput({ detail: { value: '99' } }); page.onCancelAmount()
  assert.equal(c.saved.get(c.keys.history)[0].amount, 0)
  assert.equal(page.data.amountInput, '')
})

test('记录删除状态转换：取消保留草稿、确认删除清草稿、清空取消/确认/空表均正确', () => {
  const c = harness(), page = c.load('pages/history/history.js')
  c.saved.set(c.keys.history, [row('a'), row('b', 20)])
  page.onLoad(); page.onShow(); page.onEditAmount(event('a'))
  page.onDeleteRecord(event('a')); c.modals.pop().success({ confirm: false })
  assert.equal(c.saved.get(c.keys.history).length, 2); assert.equal(page.data.editingAmountId, 'a')
  page.onDeleteRecord(event('a')); c.modals.pop().success({ confirm: true })
  assert.equal(c.saved.get(c.keys.history).length, 1); assert.equal(page.data.editingAmountId, '')
  assert.equal(page.data.history[0].id, 'b')
  page.onClearHistory(); c.modals.pop().success({ confirm: false })
  assert.equal(page.data.history.length, 1)
  page.onClearHistory(); c.modals.pop().success({ confirm: true })
  assert.equal(page.data.history.length, 0); assert.equal(page.data.stats.actualSpend, 0)
  page.onClearHistory(); assert.equal(c.modals.length, 0)
})

test('备份筛选条件组合：合法枚举和边界通过，每个非法维度均被拒绝', () => {
  const { parseBackup } = harness().load('utils/backup.js')
  const filters = { people: 1, mode: 'fat-loss', maxSpicy: 'all', diet: '素食', mealTime: '午餐', category: '全部' }
  const encode = data => JSON.stringify({ appId: 'today-eat-what', version: 1, data })
  assert.equal(parseBackup(encode({ filters })).filters.people, 1)
  for (const [key, value] of Object.entries({ people: 0, mode: 'unknown', maxSpicy: 4, diet: 'bad', mealTime: 'bad', category: 'x'.repeat(41) })) {
    assert.throws(() => parseBackup(encode({ filters: { ...filters, [key]: value } })), /filters/)
  }
  for (const people of [1, 99]) assert.equal(parseBackup(encode({ filters: { ...filters, people } })).filters.people, people)
  for (const raw of ['null', '[]', '{', encode({ favorites: [null] }), encode({ history: [row('a'), row('a')] })]) assert.throws(() => parseBackup(raw))
})

test('备份递归保护：原型键、结构过深及超长输入在写入前拒绝', () => {
  const c = harness(), { parseBackup } = c.load('utils/backup.js')
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const raw = `{"appId":"today-eat-what","version":1,"data":{"settings":{"${key}":{}}}}`
    assert.throws(() => parseBackup(raw), /无效字段/)
  }
  let value = {}; for (let i = 0; i < 32; i++) value = { child: value }
  assert.throws(() => parseBackup(JSON.stringify({ appId: 'today-eat-what', version: 1, data: { settings: value } })), /过深/)
  assert.throws(() => parseBackup('x'.repeat(2 * 1024 * 1024 + 1)), /过大/)
  assert.equal(c.saved.size, 0)
})

for (const inventory of [true, false]) {
  test(`备份回滚${inventory ? '有' : '无'}存储目录API：保留false/0和原先缺失的key，迁移失败不伪成功`, () => {
    const c = harness(), { importBackup } = c.load('utils/backup.js')
    if (!inventory) delete c.wx.getStorageInfoSync
    c.saved.set(c.keys.settings, false); c.saved.set(c.keys.filters, 0)
    const before = JSON.stringify([...c.saved].sort())
    assert.throws(() => importBackup({ history: [row('new')] }, () => { throw new Error('migration failure') }), /已恢复原数据/)
    assert.equal(JSON.stringify([...c.saved].sort()), before)
    assert.equal(c.saved.has(c.keys.history), false)
  })
}

test('备份预读取失败不发生任何写入，持续写入故障明确报告恢复不完整', () => {
  const c = harness(), { importBackup } = c.load('utils/backup.js')
  c.saved.set(c.keys.history, [row('original')])
  const get = c.wx.getStorageSync
  c.wx.getStorageSync = () => { throw new Error('read unavailable') }
  assert.throws(() => importBackup({ history: [] }, () => {}), /read unavailable/)
  assert.equal(c.saved.get(c.keys.history)[0].id, 'original')
  c.wx.getStorageSync = get
  c.wx.setStorageSync = () => { throw new Error('persistent storage failure') }
  assert.throws(() => importBackup({ history: [] }, () => {}), /未能完整恢复/)
  assert.equal(c.notices.length, 0)
})
