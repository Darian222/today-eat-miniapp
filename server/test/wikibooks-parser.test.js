import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanWikibooksText, parseWikibooksPage } from '../src/wikibooks-parser.js'
import { recipe } from '../src/validation.js'

const baseText = `豆腐是这里的主料。\n==材料==\n*豆腐 200克\n*酱油 1匙\n==做法==\n#将豆腐切成小块，沥干水分。\n#把豆腐放入锅中煮熟，再加入酱油调味。\n==注意事项==\n豆腐需保持冷藏，发现变质请勿食用。`
const page = (extra = {}) => ({ pageid: 123, title: '食谱/清煮豆腐', revid: 98765, text: baseText, categories: ['Category:食谱'], ...extra })
const parsed = extra => parseWikibooksPage(page(extra))

test('complete recipe retains exact original, revision and full share-alike attribution', () => {
  const original = baseText + '\n'
  const result = parsed({ text: original })
  assert.equal(result.exclusion, null)
  const item = result.items[0]
  assert.doesNotThrow(() => recipe(item))
  assert.equal(item.sourceIdentity, 'Wikibooks:zh:123')
  assert.equal(item.sourceRevision, '98765')
  assert.equal(item.sourceUrl, 'https://zh.wikibooks.org/w/index.php?oldid=98765')
  assert.match(item.sourceHistoryUrl, /title=%E9%A3%9F%E8%B0%B1%2F/)
  assert.equal(item.sourceLicense, 'CC BY-SA 4.0')
  assert.equal(item.sourceLicenseUrl, 'https://creativecommons.org/licenses/by-sa/4.0/')
  assert.match(item.sourceChanges, /未进行繁简转换/)
  assert.equal(item.sourceText, original)
  assert.equal(item.nutrition, null)
  assert.equal(item.portion, null)
  assert.equal(item.cuisine, '待确认')
  assert.equal(item.cookingTime, 20)
  assert.equal(item.servings, 2)
  assert.equal(item.metadataFlags.cookingTimeEstimated, true)
  assert.equal(item.metadataFlags.servingsEstimated, true)
  assert.ok(item.notes.some(value => /变质请勿食用/.test(value)))
  assert.ok(item.notes.some(value => /20分钟占位/.test(value)))
})

test('simplified display never changes original text, title attribution or revision', () => {
  const traditional = baseText.replaceAll('酱油', '醬油')
  const item = parsed({ title: '食譜/清煮豆腐', text: traditional, simplifiedTitle: '食谱/清煮豆腐', simplifiedText: baseText, simplifiedCategories: ['Category:食谱/川菜'] }).items[0]
  assert.equal(item.sourceText, traditional)
  assert.equal(item.sourcePath, '食譜/清煮豆腐')
  assert.match(item.sourceChanges, /繁简转换/)
  assert.equal(item.cuisine, '川菜')
  assert.match(item.cuisineEvidence, /原文分类/)
})

test('explicit cuisine title survives removing nested cuisine path from display name', () => {
  const item = parsed({ title: '食谱/鄂菜/清煮豆腐' }).items[0]
  assert.equal(item.name, '清煮豆腐')
  assert.equal(item.cuisine, '鄂菜')
  assert.match(item.cuisineEvidence, /鄂菜\/清煮豆腐/)
  assert.equal(parsed({ text: baseText.replace('豆腐是这里的主料。', '采用四川产的豆腐。') }).items[0].cuisine, '待确认')
})

test('requires explicit materials and at least two complete cooking steps', () => {
  for (const text of ['这是一种著名的菜。', baseText.replace('==材料==', '==相关页面=='), baseText.replace(/#将豆腐[^\n]+\n/, ''), baseText.replace(/#将豆腐[^\n]+\n#把豆腐[^\n]+/, '#好吃\n#完成')]) assert.equal(parsed({ text }).items.length, 0)
  assert.equal(parsed({ revid: 'invented' }).items.length, 0)
  assert.equal(parsed({ pageid: 0 }).items.length, 0)
})

test('supports explicit bold/colon headings, sub-ingredients and clean wiki tables', () => {
  const text = `材料：\n{| class="wikitable"\n! 食材 !! 用量\n|-\n|豆腐||200克\n|-\n|酱油||1匙\n|}\n'''做法：'''\n1、将豆腐切成块后沥干水分。\n2、将豆腐放在锅中煮熟，加酱油调味。`
  const item = parsed({ text }).items[0]
  assert.deepEqual(item.ingredients, ['豆腐 200克', '酱油 1匙'])
  assert.equal(item.steps.length, 2)
  assert.doesNotThrow(() => recipe(item))
  const nested = parsed({ text: baseText.replace('*酱油 1匙', '===辅料===\n*青椒70克\n===调料===\n*酱油 1匙') }).items[0]
  assert.ok(nested.ingredients.includes('辅料：青椒70克'))
})

test('preserves note templates and skips image-only step lines', () => {
  const text = baseText.replace('#将豆腐切成小块，沥干水分。', '#将豆腐切成小块{{noteTag|1=注意刀具安全}}，沥干水分。\n#: [[File:Tofu.jpg|thumb|caption]]')
  const item = parsed({ text }).items[0]
  assert.equal(item.steps.length, 2)
  assert.match(item.steps[0], /注意刀具安全/)
  assert.doesNotMatch(item.steps.join('\n'), /\[\[|File:|\{\{|^:$/m)
  assert.equal(cleanWikibooksText('[[w:豆腐|豆腐]]和[[File:X.jpg|thumb|[[豆腐]]]]'), '豆腐和')
  assert.equal(cleanWikibooksText('青椒]]70克'), '青椒70克')
})

test('unknown core templates and step tables are excluded rather than silently omitted', () => {
  assert.match(parsed({ text: baseText.replace('*豆腐 200克', '*{{未知食材|豆腐}} 200克') }).exclusion.reason, /模板/)
  assert.match(parsed({ text: baseText.replace('#把豆腐', '{| class="wikitable"\n|步骤说明\n|}\n#把豆腐') }).exclusion.reason, /表格/)
})

test('parallel variants cannot concatenate different recipes or ingredient quantities', () => {
  const text = baseText.replace('==做法==', '==做法==\n===作法1===') + '\n===作法2===\n#将豆腐切成薄片。\n#把豆腐下锅炒熟。'
  assert.match(parsed({ text }).exclusion.reason, /多种独立做法/)
  assert.equal(parsed({ text: baseText + '\n==做法==\n#将豆腐切成片。\n#把豆腐放入锅中煮熟。' }).items.length, 0)
})

test('foreign recipes, isolated sauces and author chains requiring additional work are excluded', () => {
  for (const title of ['食谱/抹茶拿铁', '食谱/意粉', '食谱/烤豚鼠', '食谱/冷中华', '食谱/焦糖饼干', '食谱/简易烤棉花糖']) {
    const text = title.endsWith('烤豚鼠') ? baseText.replace('豆腐是这里的主料。', '这是秘鲁的食品。') : baseText
    assert.match(parsed({ title, text }).exclusion.reason, /非本批次中华菜谱/)
  }
  assert.match(parsed({ categories: ['Category:食谱/酱料'] }).exclusion.reason, /酱料/)
  for (const text of [baseText + '\n{{CC-notice|by3}}', baseText + '\n{{Wikipedia|豆腐}}', baseText + '\n转载自某作者']) assert.equal(parsed({ text }).items.length, 0)
  assert.match(parsed({ categories: ['Category:食谱/站外导入食谱'] }).exclusion.reason, /授权链/)
})

test('plant mushrooms, cinnamon and butter avoid false animal/shellfish classification', () => {
  for (const ingredient of ['杏鲍菇', '肉桂', '羊肚菌', '桂圆肉', '龙眼肉']) {
    const item = parsed({ text: baseText.replace('豆腐 200克', ingredient) }).items[0]
    assert.equal(item.dietType, '纯素', ingredient)
    assert.ok(!item.allergens.includes('贝类'))
    assert.ok(!item.allergens.includes('鱼类'))
  }
  const butter = parsed({ text: baseText.replace('豆腐 200克', '黄油（牛油）') }).items[0]
  assert.equal(butter.dietType, '蛋奶素')
  assert.ok(butter.allergens.includes('乳制品'))
  const pigeon = parsed({ text: baseText.replace('豆腐 200克', '乳鸽') }).items[0]
  assert.equal(pigeon.dietType, '荤食')
  assert.ok(!pigeon.allergens.includes('乳制品'))
})

test('bare eggs, whole eggs, pigeon eggs and sauces expose allergens conservatively', () => {
  for (const value of ['蛋', '全蛋2个', '蛋1颗', '鸽蛋', '鴿蛋']) {
    const item = parsed({ text: baseText.replace('豆腐 200克', value) }).items[0]
    assert.equal(item.dietType, '蛋奶素', value)
    assert.ok(item.allergens.includes('鸡蛋'), value)
  }
  const fishBall = parsed({ text: baseText.replace('豆腐 200克', '鱼蛋') }).items[0]
  assert.equal(fishBall.dietType, '荤食')
  assert.ok(!fishBall.allergens.includes('鸡蛋'))
  const oyster = parsed({ text: baseText.replace('豆腐 200克', '鲜蚵300公克') }).items[0]
  assert.equal(oyster.dietType, '荤食')
  assert.ok(oyster.allergens.includes('贝类'))
})

test('common source section labels, column wrappers and parenthesized numbering remain readable', () => {
  const text = '==所需材料==\n{{col-begin}}\n{{col-2}}\n豆腐200克，酱油1匙，葱、姜末各2克。\n{{col-end}}\n==制法==\n（一)将豆腐切成小块并沥干水分。\n（二）把豆腐放入锅中煮熟后加酱油调味。'
  const item = parsed({ text }).items[0]
  assert.deepEqual(item.ingredients, ['豆腐200克', '酱油1匙', '葱、姜末各2克。'])
  assert.equal(item.steps.length, 2)
  assert.doesNotMatch(item.ingredients.join('\n') + item.steps.join('\n'), /col-begin|\{\{/)
  const bold = parsed({ text: baseText.replace('==材料==', "'''材料'''").replace('==做法==', "'''做法'''") })
  assert.equal(bold.items.length, 1)
})

test('specific sweets and rice cakes receive a useful meal role without sugar-based guessing', () => {
  for (const name of ['烧仙草', '地瓜球', '枸杞糕', '班兰茶果', '糯米糍']) assert.equal(parsed({ title: `食谱/${name}` }).items[0].mealRole, '甜品')
  assert.equal(parsed({ title: '食谱/萝卜糕' }).items[0].mealRole, '主食')
  assert.equal(parsed({ title: '食谱/糖醋排骨' }).items[0].mealRole, '菜肴')
  assert.equal(parsed({ title: '食谱/竹蔗水' }).items[0].mealRole, '饮品')
  assert.equal(parsed({ title: '食谱/叉烧包', categories: ['Category:食谱/甜品'] }).items[0].mealRole, '主食')
  assert.equal(parsed({ title: '食谱/蚵仔面线' }).items[0].mealRole, '主食')
  const fusion = parsed({ text: baseText.replace('豆腐是这里的主料。', '融合多种地区文化的菜式（fusion food），结合客家与东南亚风格。') }).items[0]
  assert.equal(fusion.cuisine, '待确认')
})
