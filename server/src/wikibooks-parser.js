import { inferRecipeCuisine } from './recipe-cuisine.js'
import { splitPreserving } from './howtocook-parser.js'

export const WIKIBOOKS_LICENSE = 'CC BY-SA 4.0'
export const WIKIBOOKS_LICENSE_URL = 'https://creativecommons.org/licenses/by-sa/4.0/'

const ingredientHeading = /^(?:主料|原料|原材料|材料|所需材料|材料工具|食材|配料|备料|備料|用料|调料|調料|调味料|調味料|佐料|辅料|輔料|腌料|醃料|配方)(?:[（(].*[）)])?$/
const stepHeading = /^(?:做法|制作|製作|制作方法|製作方法|制作过程|製作過程|烹饪方法|烹飪方法|烹调方法|烹調方法|作法|作法步骤|作法步驟|制法|製法|步骤|步驟|方法|操作)(?:[（(].*[）)])?$/
const noteHeading = /注意|提示|贴士|貼士|说明|說明|备注|備註|小窍门|小竅門|诀窍|訣竅|要点|要點|关键|關鍵|技巧|提醒|禁忌|注释|註釋/
const action = /洗|切|剁|拍|捣|搗|拌|搅|攪|揉|擀|卷|压|壓|腌|醃|泡|浸|焯|烫|燙|煎|炒|煸|炸|煮|熬|炖|燉|蒸|烤|烧|燒|卤|滷|烘|焖|燜|加|倒|放|装|裝|盛|筛|篩|淋|撒|铺|鋪|冷藏|冷却|冷卻|冷冻|冷凍|沥|瀝|捞|撈|搓|搽|抹|涂|塗|盖|蓋|滤|濾|打散|去皮|去骨|挤|擠|和面|和麵|封口|刷|晾|摊|攤|插|夹|夾|搥|敲|煨|汆|攒|攢|煲|焗|扒|熏|燻|烩|燴/
const foreignStyle = /意大利|义大利|義大利|意式|印度|泰国|泰國|泰式|日本|日式|韩式|韓式|韩国|韓國|朝鲜|朝鮮|法国|法國|法式|西式|西餐|西班牙|墨西哥|俄罗斯|俄羅斯|越南|马来西亚|馬來西亞|印尼|印度尼西亚|印度尼西亞|新加坡|北非|美式|美国|美國|德式|德国|德國|英式|英国|英國|土耳其|巴基斯坦|南美洲|秘鲁|秘魯|荷兰|荷蘭|比利时|比利時|披萨|披薩|比萨|比薩|提拉米苏|提拉米蘇|意面|意粉|通心粉|三明治|寿司|壽司|沙拉|沙律|汉堡|漢堡|蛋糕|曲奇|饼干|餅乾|布丁|拿铁|拿鐵|奶酪包饭|奶酪包飯|冷中华|冷中華|烤棉花糖|pizza|spaghetti|sandwich|tiramisu/i
const thirdParty = /(?:转载|轉載|转自|轉自|摘自|选自|選自|抄自|版权所有|版權所有|保留所有权利|保留所有權利|禁止转载|禁止轉載|未经许可|未經許可|all rights reserved|copyright\s*(?:©|\(c\)|\d))/i

function categoryNames(page, simplified = true) {
  const values = (simplified ? page.simplifiedCategories : undefined) || page.categories || []
  return values.map(value => typeof value === 'string' ? value : value?.title || '').filter(Boolean).map(value => value.replace(/^(?:Category|分类|分類):/i, ''))
}

function replaceWikiLinks(text) {
  let result = '', offset = 0
  while (offset < text.length) {
    const start = text.indexOf('[[', offset)
    if (start < 0) { result += text.slice(offset); break }
    result += text.slice(offset, start)
    let depth = 1, end = start + 2
    for (; end < text.length && depth; end++) {
      if (text.slice(end, end + 2) === '[[') { depth++; end++ }
      else if (text.slice(end, end + 2) === ']]') { depth--; end++ }
    }
    if (depth) { result += text.slice(start); break }
    const inner = text.slice(start + 2, end - 2)
    if (!/^\s*:?(?:File|Image|文件|檔案|图像|圖像|Category|分类|分類):/i.test(inner)) {
      const parts = inner.split('|')
      const label = parts.length > 1 ? parts.at(-1) : parts[0].replace(/^:?(?:w|wikipedia|维基百科|維基百科):(?:zh:)?/i, '')
      result += replaceWikiLinks(label)
    }
    offset = end
  }
  return result
}

/** Render ordinary inline wikitext to readable text; never guesses template data. */
export function cleanWikibooksText(value) {
  let text = String(value || '').replace(/<!--[^]*?-->/g, '')
  text = replaceWikiLinks(text)
  text = text.replace(/\{\{(?:noteTag|refn)\|([^{}]*)\}\}/gi, (_, content) => `（原文注：${content.replace(/^1=/, '')}）`)
    .replace(/\{\{(?:nowrap|nobr|lang|lang-[a-z-]+)\|([^{}]*)\}\}/gi, (_, content) => content.split('|').at(-1))
    .replace(/\{\{(?:!|=)\}\}/g, match => match.includes('!') ? '|' : '=')
    .replace(/\{\{[^{}]*\}\}/g, '')
    .replace(/\[(https?:\/\/[^\s\]]+)\s+([^\]]+)\]/g, '$2（$1）')
    .replace(/\[(https?:\/\/[^\s\]]+)\]/g, '$1')
    .replace(/<br\s*\/?\s*>/gi, '\n').replace(/<\/?(?:p|div|li|ul|ol|blockquote)[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '').replace(/'{2,5}/g, '')
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Math.min(Number(code), 0x10ffff)))
    .replace(/&#x([a-f\d]+);/gi, (_, code) => String.fromCodePoint(Math.min(parseInt(code, 16), 0x10ffff)))
    .replace(/\[\[|\]\]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n')
  return text.trim()
}

function sections(text) {
  const result = [{ title: '', level: 0, text: '' }]
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const heading = line.match(/^\s*(={1,6})\s*(.*?)\s*\1\s*$/)
    if (heading) result.push({ title: cleanWikibooksText(heading[2]), level: heading[1].length, text: '' })
    else {
      const boldTitle = line.match(/^\s*'{2,5}([^'\n]+)'{2,5}\s*$/)?.[1]
      if (boldTitle && (ingredientHeading.test(boldTitle) || stepHeading.test(boldTitle) || noteHeading.test(boldTitle))) { result.push({ title: boldTitle, level: 2, text: '' }); continue }
      const inline = line.match(/^\s*(?:'{2,5})?([^\n：:]{1,16})(?:'{2,5})?[：:](?:'{2,5})?\s*(.*)$/)
      const inlineTitle = inline ? cleanWikibooksText(inline[1]) : ''
      if (inline && (ingredientHeading.test(inlineTitle) || stepHeading.test(inlineTitle) || noteHeading.test(inlineTitle))) result.push({ title: inlineTitle, level: 2, text: inline[2] + '\n' })
      else result.at(-1).text += line + '\n'
    }
  }
  return result
}

function splitIngredientList(value) {
  const items = []
  let depth = 0, start = 0
  for (let index = 0; index < value.length; index++) {
    if (/[（(【\[]/.test(value[index])) depth++
    else if (/[）)】\]]/.test(value[index])) depth = Math.max(depth - 1, 0)
    else if (depth === 0 && (/[，,；;]/.test(value[index]) || (value[index] === '、' && !value.includes('各')))) { const item = value.slice(start, index).trim(); if (item) items.push(item); start = index + 1 }
  }
  const rest = value.slice(start).trim()
  if (rest) items.push(rest)
  return items
}

function materialItems(text) {
  const result = [], context = []
  let group = ''
  let tableRow = []
  const flushRow = () => {
    const cells = tableRow.map(cleanWikibooksText).filter(Boolean)
    tableRow = []
    if (cells.length && !/^(?:名称|名稱|材料|食材|原料|品名)$/.test(cells[0])) result.push(cells.join(' '))
  }
  for (const raw of text.split('\n')) {
    if (/^\s*\{\||^\s*\|\+|^\s*!/.test(raw)) continue
    if (/^\s*\|[-}]/.test(raw)) { flushRow(); continue }
    if (/^\s*\|/.test(raw)) {
      const cells = raw.replace(/^\s*\|/, '').split('||').map(cell => cell.replace(/^\s*(?:style|class|rowspan|colspan|align|width)\s*=[^|]*\|\s*/i, ''))
      tableRow.push(...cells)
      continue
    }
    flushRow()
    const text = cleanWikibooksText(raw.replace(/^\s*[*#;:]+\s*/, '')).trim()
    if (!text) continue
    if (/^\s*;/.test(raw) || /[：:]$/.test(text) || /^(?:[A-Z]\s*料|面皮|麵皮|馅料|餡料|狮子丸|獅子丸|副料|调味料|調味料|腌鸡肉|醃雞肉|酱汁|醬汁|主料|材料|食材|原料|配料|调料|調料|做法|作法)$/.test(text)) { group = text.replace(/[：:]$/, ''); continue }
    if (/^https?:\/\//.test(text) || /^(?:请|請|如果|以上|煮好备用|煮好備用|或是其他|白米及水的比例)|^(?:[一二两三四五六七八九十\d]+)人份/.test(text) || (text.length > 70 && action.test(text) && !/[克斤两兩毫升杯匙支个個颗顆]/.test(text))) { context.push(text); continue }
    for (const item of splitIngredientList(text)) {
      if (/^(?:不要|不加|切成|洗净|洗淨|先|P\.S\.)/.test(item)) { context.push(item); continue }
      result.push((group ? `${group}：` : '') + item)
    }
  }
  flushRow()
  return { items: result.flatMap(value => splitPreserving(value, 300)), context }
}

function stepItems(text) {
  const lines = text.replace(/<br\s*\/?\s*>/gi, '\n').split('\n')
  const numbered = lines.some(line => /^\s*(?:[#*]|\d+[.、．)）]|[一二三四五六七八九十]+[、.．]|[（(][\d一二三四五六七八九十]+[)）])/u.test(line))
  const steps = []
  let current = ''
  const flush = () => { if (current.trim()) steps.push(...splitPreserving(current, 2000)); current = '' }
  for (const raw of lines) {
    const start = raw.match(/^\s*(?:[#*]+|\d+[.、．)）]|[一二三四五六七八九十]+[、.．]|[（(][\d一二三四五六七八九十]+[)）])\s*(.*)$/u)
    const line = cleanWikibooksText((start ? start[1] : raw).replace(/^\s*:+\s*/, ''))
    if (!line) { if (!numbered) flush(); continue }
    if (start || !numbered) { flush(); current = line }
    else if (current) current += '\n' + line
    else current = line
  }
  flush()
  return steps
}

function dietaryMetadata(text) {
  const animalText = text.replace(/肉桂|桂圆肉|桂圓肉|龙眼肉|龍眼肉|果肉|椰肉|杏鲍菇|杏鮑菇|鲍鱼菇|鮑魚菇|牛肝菌|羊肚菌|鸡腿菇|雞腿菇|鸡油菌|雞油菌|牛油|黄油|黃油|牛奶|牛乳|羊奶|羊乳|羊奶酪|牛油果/g, '').replace(/蚵/g, '牡蛎')
  const animal = /猪|豬|羊|牛|鸡(?!蛋)|雞(?!蛋)|鸭(?!蛋)|鴨(?!蛋)|鹅(?!蛋)|鵝(?!蛋)|鸽(?!蛋)|鴿(?!蛋)|兔|豚鼠|肉|排骨|蹄|火腿|肠|腸|鱼(?!香)|魚(?!香)|虾|蝦|蟹|鳝|鱔|鳗|鰻|蛤|蛎|蠣|蚝|蠔|蛏|蟶|螺|海参|海參|鱿|魷|鲍|鮑|鲣|鰹|贝|貝|高汤|高湯|上汤|上湯|鲜汤|鮮湯|骨汤|骨湯|鸡精|雞精|明胶|明膠|吉利丁|燕窝|燕窩/.test(animalText)
  const eggPattern = /鸡蛋|雞蛋|鸭蛋|鴨蛋|鹌鹑蛋|鵪鶉蛋|鹅蛋|鵝蛋|鸽蛋|鴿蛋|蛋清|蛋白|蛋黄|蛋黃|蛋液|皮蛋|松花蛋|荷包蛋|蛋花|日本豆腐|玉子豆腐|沙拉酱|沙拉醬|(?:^|[\s：:,，、;；.(（\d])(?:全)?蛋(?:$|[\s：:,，、;；.)）\d个個颗顆枚公克g])/m
  const egg = eggPattern.test(text)
  const dairyText = text.replace(/腐乳|豆乳|豆奶|椰奶|椰乳|花生奶|米乳|米奶|燕麦奶|燕麥奶|乳鸽|乳鴿|乳猪|乳豬/g, '')
  const dairy = /奶|乳|黄油|黃油|牛油|芝士|奶酪/.test(dairyText)
  const tests = { 花生: /花生/, 坚果: /核桃|腰果|杏仁|松仁|松子|开心果|開心果|榛子|碧根果/, 大豆: /豆腐|豆皮|豆干|豆乾|香干|香乾|豆浆|豆漿|大豆|黄豆|黃豆|毛豆|豆瓣|豆豉|酱油|醬油|生抽|老抽|味噌|腐乳|豆油|蚝油|蠔油/, 小麦: /面粉|麵粉|小麦|小麥|麸|麩|面条|麵條|挂面|掛麵|面包|麵包|饺子皮|餃子皮|馄饨皮|餛飩皮|饼干|餅乾|酱油|醬油|生抽|老抽|豆瓣|甜面酱|甜麵醬|蚝油|蠔油/, 鸡蛋: /鸡蛋|雞蛋|鸭蛋|鴨蛋|鹌鹑蛋|鵪鶉蛋|鹅蛋|鵝蛋|蛋清|蛋白|蛋黄|蛋黃|蛋液|皮蛋|松花蛋|荷包蛋|蛋花|日本豆腐|玉子豆腐|沙拉酱|沙拉醬/, 乳制品: /奶|乳|黄油|黃油|芝士|奶酪/, 鱼类: /鱼(?!香)|魚(?!香)|鳝|鱔|鳗|鰻|鲣|鰹|鲈|鱸|鲤|鯉|鲫|鯽/, 甲壳类: /虾|蝦|蟹/, 贝类: /贝|貝|蛤|蛎|蠣|蚝|蠔|蛏|蟶|螺|鲍|鮑/, 芝麻: /芝麻|麻油|香油/ }
  tests.鸡蛋 = eggPattern
  tests.乳制品 = /奶|乳|黄油|黃油|牛油|芝士|奶酪/
  return { dietType: animal ? '荤食' : egg || dairy ? '蛋奶素' : '纯素', allergens: Object.entries(tests).filter(([name, pattern]) => pattern.test(name === '乳制品' ? dairyText : ['鱼类', '甲壳类', '贝类'].includes(name) ? animalText : text)).map(([name]) => name) }
}

function sourceName(title) { return title.replace(/^(?:食谱|食譜|菜谱|菜譜|烹饪|烹飪)[:：/]/, '').replace(/^(?:中餐|中国菜|中國菜)[:：/]/, '').split('/').at(-1).trim() }

function metadata(intro, title, categories) {
  const evidence = `${title}\n${intro}\n${categories.join('\n')}`
  const time = evidence.match(/(?:制作时间|製作時間|烹饪时间|烹飪時間|烹调时间|烹調時間|耗时|耗時|用时|用時|所需时间|所需時間)[：: ]*([\d.]+)\s*(分钟|分鐘|小时|小時)/)
  const minutes = time ? Math.ceil(Number(time[1]) * (time[2].includes('时') || time[2].includes('時') ? 60 : 1)) : 0
  const serving = evidence.match(/(?:份量|分量|人数|人數)[：: ]*(\d+)\s*(?:人|份)|(?:适合|適合|供|可供)\s*(\d+)\s*人/)
  const servings = serving ? Number(serving[1] || serving[2]) : 0
  const sweetName = /仙草|地瓜球|枸杞糕|班兰茶果|班蘭茶果|糯米糍|芝麻糖|糖水|鲜奶酪|鮮奶酪|果冻|果凍|米通|京果|桂花香薯片/.test(title)
  const stapleName = /叉烧包|叉燒包|面线$|麵線$|粽$|萝卜糕|蘿蔔糕|碗粿/.test(title)
  let mealRole = sweetName ? '甜品' : stapleName ? '主食' : /汤|湯|羹/.test(title) ? '汤品' : /甜品|甜点|甜點|糖水|糕点|糕點/.test(categories.join(' ')) ? '甜品' : /饮品|飲品|饮料|飲料/.test(categories.join(' ')) || /竹蔗水|红枣茶|紅棗茶/.test(title) ? '饮品' : /主食|面食|麵食/.test(categories.join(' ')) || /饭$|飯$|粥$|面$|麵$|馒头|饅頭|饺子|餃子|馄饨|餛飩|包子|花卷|饼$|餅$/.test(title) ? '主食' : '菜肴'
  return { cookingTime: minutes >= 1 && minutes <= 600 ? minutes : 20, cookingTimeEstimated: !(minutes >= 1 && minutes <= 600), servings: servings >= 1 && servings <= 20 ? servings : 2, servingsEstimated: !(servings >= 1 && servings <= 20), mealRole }
}

/** Only source-complete, single Chinese recipes are accepted; no generated fills. */
export function parseWikibooksPage(page) {
  const title = page?.simplifiedTitle || page?.title || ''
  const original = page?.text
  const text = page?.simplifiedText || original || ''
  const path = page?.title || title
  const reject = reason => ({ items: [], exclusion: { path, pageid: page?.pageid, reason }, warnings: [] })
  if (!Number.isSafeInteger(Number(page?.pageid)) || Number(page.pageid) < 1 || !/^\d+$/.test(String(page?.revid || '')) || !original || !title) return reject('缺少真实页面编号、固定修订号、标题或原文')
  if (original.length > 100000) return reject('原文超出可完整保存的长度，需人工整理')
  if (thirdParty.test(original)) return reject('原文含转载、摘录或第三方权利声明，暂不导入')
  if (/\{\{\s*(?:CC[- _]?notice|wikipedia|维基百科|維基百科)\b/i.test(original)) return reject('原文含站外许可或百科移入模板，需先保留并核实额外作者归因链')
  const categories = categoryNames(page)
  const data = sections(text)
  const intro = cleanWikibooksText([data[0].text, ...data.slice(1).filter(section => /^(?:介绍|介紹|简介|簡介|概述|背景)$/.test(section.title)).map(section => section.text)].join('\n'))
  if (categories.some(value => /站外导入|站外導入/.test(value))) return reject('原文分类标为站外导入，需先核实原作者授权链')
  if (foreignStyle.test(`${title}\n${intro}\n${categories.join('\n')}`)) return reject('原文标题、简介或分类明确涉及非本批次中华菜谱风味')
  const name = cleanWikibooksText(sourceName(title))
  if (!name || name.length > 60 || /^(?:食谱|食譜|菜谱|菜譜|目录|目錄|索引|中餐|中国菜|中國菜)$/.test(name)) return reject('概述、目录或无明确单道菜名')
  if (categories.some(value => /酱料|醬料/.test(value)) || /^(?:高汤|高湯|红豆泥|紅豆泥|辣椒酱|辣椒醬)$/.test(name)) return reject('单独酱料、馅料或基础高汤，非本批次完整餐品')
  const variants = data.filter(section => /^(?:做法|作法|方法|版本|配方)\s*[一二三四五六七八九十\d]+/.test(section.title))
  if (variants.length > 1) return reject('原文包含多种独立做法，需人工拆分以免混用食材或串接流程')

  const ingredients = [], steps = [], preparations = [], notes = []
  let mode = '', modeLevel = 0, ingredientGroups = 0, stepGroups = 0
  for (const section of data.slice(1)) {
    const heading = section.title.replace(/[：:]$/, '')
    if (ingredientHeading.test(heading)) { mode = 'ingredient'; modeLevel = section.level; ingredientGroups++ }
    else if (stepHeading.test(heading)) { mode = 'step'; modeLevel = section.level; stepGroups++ }
    else if (noteHeading.test(heading)) { mode = 'note'; modeLevel = section.level }
    else if (section.level <= modeLevel) mode = ''
    const cleaned = cleanWikibooksText(section.text)
    const unsupportedTemplate = [...replaceWikiLinks(section.text).matchAll(/\{\{\s*([^|}\n]+)(?:\||\}\})/g)].map(match => match[1].trim()).find(name => !/^(?:nowrap|nobr|lang|lang-[a-z-]+|!|=|noteTag|refn|wikipedia|noteFoot|col-begin|col-end|col-\d+|div col|div col end)$/i.test(name))
    if (unsupportedTemplate && ['ingredient', 'step'].includes(mode)) return reject(`核心食材或步骤含无法可靠展开的模板：${unsupportedTemplate}`)
    if (/\{\{|\}\}|\[\[|\]\]|\{\||\|\}|^\s*\|-/m.test(cleaned) && mode === 'step') return reject('核心步骤含无法可靠展开的模板、链接或表格语法')
    if (!cleaned) continue
    if (mode === 'ingredient') {
      const extracted = materialItems(section.text)
      ingredients.push(...extracted.items.map(item => ingredientGroups > 1 ? `${heading}：${item}` : item))
      notes.push(...extracted.context.flatMap(item => splitPreserving(`原文食材补充：${item}`, 2000)))
    }
    else if (mode === 'step') steps.push(...stepItems(section.text).map(item => section.level > modeLevel ? `【${heading}】${item}` : item))
    else if (mode === 'note') notes.push(...splitPreserving(`【${heading}】${cleaned}`, 2000))
    else if (/准备|準備|工具|器材|厨具|廚具/.test(heading)) preparations.push(...splitPreserving(`【${heading}】${cleaned}`, 2000))
  }
  if (!ingredientGroups || ingredients.length < 2) return reject('缺少明确食材区或至少两项可读取食材')
  if (!stepGroups || steps.filter(item => item.length >= 6 && action.test(item)).length < 2) return reject('缺少明确做法区或至少两步完整制作步骤')
  if (stepGroups > 1) return reject('存在多个并列做法区，需人工拆分以免串接不同配方')
  if (ingredients.length > 100 || steps.length > 100 || notes.length > 70 || preparations.length > 80) return reject('原文结构超出完整保存限制，需人工拆分')

  const detail = metadata(intro, name, categories)
  const cuisineIntro = intro.replace(/[^。！？\n]*(?:产自|產自|产于|產於|产的|產的|出产|出產|产地|產地|产区|產區)[^。！？\n]*/g, '')
  const cuisine = /融合多种地区|融合多種地區|fusion food/i.test(cuisineIntro)
    ? { cuisine: '待确认', status: 'pending', evidence: '原文明确为融合多个地区文化的菜式，未指定主要菜系，保留待确认。' }
    : inferRecipeCuisine({ name: title.replace(/^(?:食谱|食譜|菜谱|菜譜)[:：/]/, ''), description: `${cuisineIntro}\n${categories.map(value => `原文分类：${value.replace(/食谱\/台菜|食譜\/台菜/, '$&（台湾风味）')}`).join('\n')}` })
  const dietary = dietaryMetadata(ingredients.join('\n'))
  const sourceUrl = `https://zh.wikibooks.org/w/index.php?oldid=${page.revid}`
  const sourceHistoryUrl = `https://zh.wikibooks.org/w/index.php?title=${encodeURIComponent(page.title)}&action=history`
  const sourceChanges = `${page.simplifiedText !== undefined || page.simplifiedTitle !== undefined ? '展示字段由原文进行繁简转换；' : '保留原文用字，未进行繁简转换；'}按食材、步骤及提示分栏整理，移除导航、排版标记和图片；未补写原文缺少的做法或营养值。完整原文保留，结构化改编采用 CC BY-SA 4.0。`
  notes.push(detail.cookingTimeEstimated ? '原文未给出总制作时间，界面暂以20分钟占位估计；浸泡、发酵、冷藏等等待请以原文步骤为准。' : `总制作时间取自原文：${detail.cookingTime}分钟。`)
  notes.push(detail.servingsEstimated ? '原文未给出食用人数，界面暂按2人占位；原料数量未经改写，请核对实际分餐。' : `食用人数取自原文：${detail.servings}人。`)
  notes.push('营养数据与可食重量尚未核验，保持空值；荤素、辣度及过敏原仅按原料保守识别，调味料成分和交叉接触须核对包装。')
  notes.push(`菜系依据：${cuisine.evidence}`, `来源：维基教科书贡献者；历史记录：${sourceHistoryUrl}`, `许可：CC BY-SA 4.0（${WIKIBOOKS_LICENSE_URL}）。${sourceChanges}`)
  const description = `${name}，来自维基教科书开放食谱。食材、做法和提示按固定修订原文整理，份量与时间缺失时另行标明。`
  const item = {
    name, cuisine: cuisine.cuisine, cuisineEvidence: cuisine.evidence, description, emoji: detail.mealRole === '主食' ? '🍚' : detail.mealRole === '汤品' ? '🥣' : '🍲',
    spicyLevel: /辣椒|小米辣|辣酱|辣醬|豆瓣酱|豆瓣醬|干辣|乾辣/.test(ingredients.join(' ')) ? 1 : 0,
    dietType: dietary.dietType, cookingTime: detail.cookingTime, servings: detail.servings, difficulty: '中等', mealRole: detail.mealRole,
    ingredients, steps, preparations, notes, allergens: dietary.allergens, tags: ['维基教科书', '开放菜谱'],
    source: '维基教科书贡献者 / CC BY-SA 4.0；固定版本原文见链接', sourceUrl, sourcePath: page.title, sourceIdentity: `Wikibooks:zh:${page.pageid}`,
    sourceRevision: String(page.revid), sourceLicense: WIKIBOOKS_LICENSE, sourceLicenseUrl: WIKIBOOKS_LICENSE_URL, sourceHistoryUrl, sourceChanges,
    sourceCategory: detail.mealRole, sourceText: original, nutrition: null, portion: null,
    metadataFlags: { cookingTimeEstimated: detail.cookingTimeEstimated, servingsEstimated: detail.servingsEstimated, cuisineInferred: true, cuisineReviewStatus: cuisine.status, mealRoleInferred: true, nutritionUnavailable: true, allergensInferred: true, dietTypeInferred: true, spicyLevelInferred: true, difficultyInferred: true, sourceContentUnverified: true, sourceTextOriginalPreserved: true, displaySimplified: page.simplifiedText !== undefined || page.simplifiedTitle !== undefined }
  }
  return { items: [item], exclusion: null, warnings: [] }
}
