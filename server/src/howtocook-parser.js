import path from 'node:path'
import { inferRecipeCuisine } from './recipe-cuisine.js'

export const HOWTOCOOK_REPOSITORY = 'https://github.com/Anduin2017/HowToCook'
export const sourceCategories = { aquatic: '水产', breakfast: '早餐', condiment: '调味料', dessert: '甜品', drink: '饮品', meat_dish: '荤菜', 'semi-finished': '半成品', soup: '汤粥', staple: '主食', template: '模板', vegetable_dish: '蔬菜菜肴' }

const excludedNames = {
  '吐司果酱': '西式吐司早餐', '微波炉蛋糕': '西式蛋糕', '意式香肠北非蛋': '意式／北非菜', '温泉蛋': '日式蛋料理', '空气炸锅面包片': '西式面包早餐', '美式炒蛋': '美式早餐', '苏格兰蛋': '苏格兰菜', '金枪鱼酱三明治': '西式三明治', '韩国麻药鸡蛋': '韩式菜', '鸡蛋三明治': '西式三明治',
  '咖啡椰奶冻': '非中式咖啡甜点', '奥利奥冰淇淋': '非中式冰淇淋', '戚风蛋糕': '西式蛋糕', '提拉米苏': '意式甜点', '无厨师机蜂蜜面包': '西式面包', '烤箱版巴斯克芝士蛋糕': '西式蛋糕', '烤蛋挞': '本批次排除西式烘焙蛋挞', '玛格丽特饼干': '西式饼干', '红柚蛋糕': '西式蛋糕', '胡萝卜甜糕': '非中式甜糕', '芋泥雪媚娘': '日式甜点', '英式司康': '英式甜点', '草莓冰淇淋': '非中式冰淇淋', '酸奶意式奶冻': '意式甜点', '魔芋蛋糕': '西式蛋糕',
  'B52轰炸机': '西式酒精调饮', 'Mojito莫吉托': '西式酒精调饮', '印度奶茶': '印度饮品', '可乐桶': '酒精调饮', '奇异果菠菜特调': '本批次排除非中式特调', '泰国手标红茶': '泰式饮品', '海边落日': '非中式特调', '牛油果拉西': '印度饮品', '百香果橙子特调': '本批次排除非中式特调', '砂糖椰子冰沙': '本批次排除非中式特调', '菠萝咖啡特调': '非中式咖啡饮品', '酸梅汤（半成品加工）': '半成品加工', '金汤力': '西式酒精调饮', '金菲士': '西式酒精调饮', '长岛冰茶': '西式酒精调饮',
  '奥尔良风味烤鸡腿': '西式风味烤鸡', '奶酪培根通心粉': '西式意面', '巴基斯坦牛肉咖喱': '巴基斯坦菜', '意式烤鸡': '意式菜', '牛排': '西式牛排', '番茄红酱': '单独酱料', '黄油鸡': '印度菜', '煎烤羊排': '西式煎烤羊排',
  '桂林十八酿': '酿菜组合概念综述，缺少单道完整配方，已有青椒酿／田螺酿另行收录',
  '虎皮肘子': '原文计算表格写冰糖 5 桶，存在明显用量异常，等待人工核验；不擅自改写为可推荐配方',
  '奶油蘑菇汤': '西式浓汤',
  '利提巧卡': '印度菜', '印度烤饼': '印度菜', '印度焖饭': '印度菜', '基础牛奶面包': '西式面包', '意式肉酱面': '意式菜', '披萨饼皮': '西式半成品饼皮', '日式咖喱饭': '日式菜', '日式肥牛丼饭': '日式菜', '火腿饭团': '日式饭团', '炒意大利面': '西式意面', '照烧鸡腿饭': '日式菜', '电饭煲三文鱼炊饭': '日式炊饭', '空气炸锅照烧鸡饭': '日式菜', '蛋包饭': '日式菜', '韩式拌饭': '韩式菜', '鲣鱼海苔玉米饭': '日式菜', '鹰嘴豆炸饼': '印度菜',
  '螺蛳粉': '原文仅为袋装螺蛳粉加工，非完整自制配方', '炒方便面': '方便面半成品加工', '煮泡面加蛋': '方便面半成品加工', '煎饺': '原文仅为速冻水饺加工，缺少饺子皮与馅料配方', '手抓饼': '原文基于成品手抓饼，缺少饼皮完整配方', '红芸豆拌饭': '原文明确为北印度 Rajma Chawal 菜', '蒜香黄油虾': '原文明确为西式海鲜菜', '黄油煎虾': '本批次排除西式黄油海鲜菜',
  '印度土豆花菜': '印度菜', '印度葫芦丸子': '印度菜', '蒲烧茄子': '日式风味菜', '炸洋葱花': '西式炸物'
}

export function exclusionReason(sourcePath, { scope = 'chinese' } = {}) {
  const segments = sourcePath.split('/')
  const category = segments[1]
  if (scope === 'all') {
    if (category === 'template') return '示例模板，非真实菜谱'
    const name = path.posix.basename(sourcePath, '.md')
    // These exclusions are source-quality problems, not cuisine-scope choices.
    if (['虎皮肘子', '桂林十八酿'].includes(name)) return excludedNames[name]
    return ''
  }
  if (category === 'condiment') return '单独调味料／酱料，作为相关教程保留原文，不作为推荐菜谱'
  if (category === 'semi-finished') return '半成品加工，非本批次完整自制菜谱'
  if (category === 'template') return '示例模板，非真实菜谱'
  return excludedNames[path.posix.basename(sourcePath, '.md')] || ''
}

export function classifyHowToCookGroup(markdown, sourcePath) {
  const intro = markdown.split(/^##\s/m)[0].replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  const name = path.posix.basename(sourcePath, '.md')
  const originalReason = excludedNames[name] || ''
  const foreign = /西式|日式|韩式|泰式|意式|美式|英式|俄式|印度|北印度|北非|巴基斯坦|苏格兰|意大利|泰国|韩国|日本(?!豆腐)|俄罗斯|越南|墨西哥|法国|法式|西班牙|希腊|中东/
  const foreignEvidence = intro.split(/[。！？\n]+/).map(line => line.trim()).find(line => foreign.test(line))
  if (foreignEvidence || /西式|日式|韩式|泰式|意式|美式|英式|非中式|印度|北非|巴基斯坦|苏格兰/.test(originalReason)) {
    return { cuisineGroup: '其他菜谱', evidence: foreignEvidence || `原有范围审查：${originalReason}`, status: 'source-style' }
  }
  const chineseEvidence = intro.split(/[。！？\n]+/).map(line => line.trim()).find(line => /中式|中餐|中国|中华|重庆|陕西|四川|湖南|广东|粤式|川菜|鲁菜|闽菜|苏菜|浙菜|徽菜|东北|港式|台式|广西|云南|贵州/.test(line))
  if (chineseEvidence) return { cuisineGroup: '中华菜谱', evidence: chineseEvidence, status: 'source-style' }
  if (!exclusionReason(sourcePath)) return { cuisineGroup: '中华菜谱', evidence: '沿用既有中华家常／地方菜整理范围；原文未明确国别，属于整理归组，等待人工复核。', status: 'prior-scope-unverified' }
  if (/凉皮|牛油火锅|速冻水饺|速冻汤圆|速冻馄饨|螺蛳粉|手抓饼|煎饺|炒方便面|煮泡面加蛋|酸梅汤/.test(name)) {
    return { cuisineGroup: '中华菜谱', evidence: `按原文菜名“${name}”及半成品使用方式归组；不代表完整自制配方或已核验地域起源。`, status: 'name-style-unverified' }
  }
  return { cuisineGroup: '其他菜谱', evidence: '原文未明确中华地域／中式风味，暂归其他菜谱，保留原始分类与正文供人工复核。', status: 'pending' }
}

export function absoluteSourceLinks(markdown, sourcePath, revision, repositoryFiles, linkAudit = []) {
  return markdown.replace(/(?<!!)\[([^\]]+)\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g, (match, label, target) => {
    if (/^(?:https?:|mailto:|#)/i.test(target)) return match
    let decoded
    try { decoded = decodeURI(target) } catch { decoded = target }
    const [relative, anchor] = decoded.split('#')
    const conventional = path.posix.normalize(path.posix.join(path.posix.dirname(sourcePath), relative))
    let resolved = conventional
    if (repositoryFiles && !repositoryFiles.has(resolved)) {
      const rootCandidate = path.posix.normalize(relative.replace(/^\/+/, ''))
      const withoutParents = relative.replace(/^(?:\.\.\/)+/, '').replace(/^\.\//, '')
      const knownCorrection = { 'dishes/condiment/糖色.md': 'dishes/condiment/简易版炒糖色.md' }[conventional]
      const correction = [rootCandidate, withoutParents, knownCorrection].find(candidate => candidate && repositoryFiles.has(candidate))
      if (correction) {
        resolved = correction
        linkAudit.push({ sourcePath, originalTarget: target, correctedPath: resolved, status: 'corrected-upstream-relative-link' })
      } else linkAudit.push({ sourcePath, originalTarget: target, resolvedPath: resolved, status: 'unresolved-upstream-link' })
    }
    const url = `${HOWTOCOOK_REPOSITORY}/blob/${revision}/${resolved.split('/').map(encodeURIComponent).join('/')}${anchor ? '#' + anchor : ''}`
    return `[${label}](${url})`
  })
}

const clean = text => text.replace(/^\s*>\s?/gm, '').replace(/\*\*|`/g, '').trim()
const ignored = line => /^\s*!\[/.test(line) || /^\s*---+\s*$/.test(line) || /如果您遵循本指南.*Issue/.test(line)
export function splitPreserving(value, max) {
  const result = []
  let rest = value.trim()
  while (rest.length > max) {
    const available = rest.slice(0, max)
    const splitAt = Math.max(available.lastIndexOf('；') + 1, available.lastIndexOf('。') + 1, available.lastIndexOf('\n'), available.lastIndexOf(' '))
    const cut = splitAt > max / 3 ? splitAt : max
    result.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) result.push(rest)
  return result
}

function sections(markdown) {
  const result = { intro: '' }
  let current = 'intro'
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const heading = line.match(/^##\s+(.+)$/)
    if (heading) { current = heading[1].trim(); result[current] = ''; continue }
    result[current] = (result[current] || '') + line + '\n'
  }
  return result
}

function paragraphs(value, max = 2000) {
  return value.split(/\n\s*\n/).map(block => block.split('\n').filter(line => !ignored(line)).join('\n')).map(clean).filter(Boolean).flatMap(value => splitPreserving(value, max))
}

export function listIngredients(value) {
  const lines = value.split('\n')
  const items = []
  let group = ''
  for (let i = 0; i < lines.length; i++) {
    const heading = lines[i].match(/^#{3,6}\s+(.+)$/)
    if (heading) { group = clean(heading[1]); continue }
    if (/^\s*\|/.test(lines[i])) {
      const cells = lines[i].trim().replace(/^\||\|$/g, '').split('|').map(clean)
      if (cells.length < 2 || cells.every(cell => /^:?-+:?$/.test(cell)) || /^(?:原料|食材|材料)$/.test(cells[0])) continue
      items.push(...splitPreserving(cells.join(' '), 300))
      continue
    }
    const bullet = lines[i].match(/^(\s*)[-*+]\s+(.+)$/)
    if (!bullet) continue
    const next = lines.slice(i + 1).find(line => line.trim()) || ''
    if (/^\s{2,}[-*+]\s/.test(next) && !bullet[1]) { group = clean(bullet[2]); continue }
    let item = clean(bullet[2])
    if (/^\d+\s*(?:汤匙|茶匙|勺)\s*=/.test(item)) continue
    if (/^(?:注[：:]|工具[：:]|原则[：:]|分可控|筷子或牙签|过滤.*纱布|一次性|遇水发光|[\d.]*\s*个?\s*(?:模具|小锅)|锅[（(]|蒸锅|干净密封|温度计|搅拌工具|模具或碗|煮锅|电磁炉|筷子一双)/.test(item)) continue
    if (/^(?:密封袋|量杯|大不锈钢碗|盆[（(、]|菜刀|笊篱|蒸笼|铁锅|塑料盘|厨房纸|蒸鱼盘|削皮刀|防烫|保鲜膜|耐热碗|电锅|锡纸|大约.*容器|大锅|杯子|水果刀|调理机|32.*炒锅|高压锅|炖煮锅|烧烤炉|空气炸锅|砂锅|电压力锅|电饭锅|小碗|粥锅|中号玻璃碗|瓦罐|平底锅|炒锅|直径.*盆|油 \+ 锅|额外的盆|鏊子|厚底煮锅|一口.*锅|洗菜盆|若干吸油纸|筷子|砵|深一点|\d+°C.*锅|放得下.*锅)/.test(item) || item === '锅') continue
    if (group && !/^工具$/.test(group)) item = `${group}：${item}`
    if (group === '工具') continue
    items.push(...splitPreserving(item, 300))
  }
  return [...new Set(items)]
}

function extractSteps(value) {
  const steps = [], context = []
  let group = '', current = '', preamble = []
  const flush = () => {
    if (current.trim()) steps.push(...splitPreserving(current, 2000))
    current = ''
  }
  const flushPreamble = () => {
    if (preamble.some(line => line.trim())) context.push(...paragraphs((group ? `【${group}】\n` : '') + preamble.join('\n')))
    preamble = []
  }
  for (const line of value.split('\n')) {
    if (ignored(line)) continue
    const heading = line.match(/^#{3,6}\s+(.+)$/)
    if (heading) { flush(); flushPreamble(); group = clean(heading[1]); continue }
    const item = line.match(/^(\s*)(?:\d+[.)、]|[-*+])\s+(.+)$/)
    if (item && item[1].length < 2) {
      flush(); flushPreamble()
      current = (group ? `【${group}】` : '') + clean(item[2])
    } else if (current) {
      if (line.trim()) current += '\n' + clean(line)
    } else preamble.push(line)
  }
  flush(); flushPreamble()
  return { steps, context }
}

function operationVariants(value, sourcePath) {
  const take = title => {
    const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return value.match(new RegExp(`^### ${escaped}\\s*\\n([\\s\\S]*?)(?=^### |$(?![\\s\\S]))`, 'm'))?.[1] || ''
  }
  const before = title => value.split(`### ${title}`)[0]
  if (sourcePath.endsWith('/宫保鸡丁/宫保鸡丁.md')) return [
    { label: '简易版', operations: '### 简易版本\n' + take('简易版本') },
    { label: '进阶版', operations: '### 稍加复杂但是更加令人垂涎欲滴的版本\n' + take('稍加复杂但是更加令人垂涎欲滴的版本') }
  ]
  if (sourcePath.endsWith('/回锅肉/回锅肉.md')) return [
    { label: '常规版', operations: before('简易版本') },
    { label: '简易版', operations: '### 简易版本\n' + take('简易版本') }
  ]
  if (sourcePath.endsWith('/太阳蛋.md')) return [
    { label: '可控火候微波炉', operations: '### 可控火候微波炉\n' + take('可控火候微波炉') },
    { label: '不可控火候微波炉', operations: '### 不可控火候微波炉\n' + take('不可控火候微波炉') }
  ]
  if (sourcePath.endsWith('/牛奶燕麦.md')) return [
    { label: '常规燕麦版', operations: '### 燕麦烹饪常规方法\n' + take('燕麦烹饪常规方法') + '\n### 煎蛋烹饪方法\n' + take('煎蛋烹饪方法') },
    { label: '快煮燕麦版', operations: '### 燕麦烹饪快速方法\n' + take('燕麦烹饪快速方法') + '\n### 煎蛋烹饪方法\n' + take('煎蛋烹饪方法'), note: '此版本按原文将燕麦替换为快煮燕麦，用量保持原文；不需再执行常规水煮方法。' }
  ]
  // These optional forks refer back to the base procedure. Keep the complete base
  // as the executable recipe, and retain forks in notes instead of chaining them.
  if (sourcePath.endsWith('/青椒酿/青椒酿.md')) return [{ label: '', operations: before('虾滑 fork 版本'), note: '原文可选虾滑变法（替代猪肉馅，非接续步骤）：\n' + value.slice(before('虾滑 fork 版本').length) }]
  if (sourcePath.endsWith('/酒酿醪糟/酒酿醪糟.md')) return [{ label: '', operations: before('进阶版本 1：提前泡米版本'), note: '原文可选进阶变法（替代对应备米工序，非接续步骤）：\n' + value.slice(before('进阶版本 1：提前泡米版本').length) }]
  return [{ label: '', operations: value }]
}

function numeric(token) {
  if (/^\d/.test(token)) return Number(token)
  const digits = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  if (token === '半') return 0.5
  if (token.includes('十')) { const [a, b] = token.split('十'); return (a ? digits[a] : 1) * 10 + (b ? digits[b] : 0) }
  return digits[token]
}

function servingMetadata(value) {
  const equation = value.match(/=\s*([\d一二两三四五六七八九十]+)\s*人份/)
  if (equation) return { servings: numeric(equation[1]), estimated: false, note: `原文配方总份量取等式右侧：${equation[1]} 人份；可由一人分餐食用。` }
  const match = value.match(/([\d一二两三四五六七八九十]+)\s*(?:[-—–～~至到]\s*([\d一二两三四五六七八九十]+)\s*)?(?:个)?人/)
  if (match) {
    const low = numeric(match[1]), high = match[2] ? numeric(match[2]) : low
    if (low >= 1 && high <= 20) return { servings: high, estimated: low !== high, note: `原文份量：${match[0]}${low !== high ? '；界面按范围上限显示，请按实际分餐调整。' : '。'}` }
  }
  if (/\/\s*(?:人|per)(?:\s|$|[，。,；;])/im.test(value)) return { servings: 1, estimated: false, note: '原文用量以 /人 或 /per 标明，界面按 1 人份显示。' }
  return { servings: 2, estimated: true, note: '原文没有明确可食用人数，界面暂按 2 人显示；原料用量未按此人数改写，请核对原文。' }
}

function timeMetadata(intro) {
  const match = intro.match(/(?:全程|从准备到出锅|从备料到出锅|从准备到上桌|从准备到完成|制作时长|耗时|大约需要|大约需|预计制作|全程约需|只需)[^。\n]{0,35}?([\d.一二两三四五六七八九十半]+)\s*(小时|分钟)/)
  const amount = match ? numeric(match[1]) : null
  const minutes = amount ? Math.ceil(amount * (match[2] === '小时' ? 60 : 1)) : null
  if (minutes >= 1 && minutes <= 600) return { cookingTime: minutes, note: `制作时间取自原文简介估计（${match[1]}${match[2]}），含浸泡、发酵等等待时请以具体步骤为准。` }
  return { cookingTime: 20, note: '原文未明确可用于筛选的总制作分钟数，界面暂用 20 分钟占位估计；浸泡、发酵、冷藏等待请查看完整步骤。' }
}

function dietaryMetadata(ingredientText) {
  const animal = /猪|羊(?!肚菌)|牛(?!奶|乳|油果)|鸡(?!蛋)|鸭(?!蛋)|鹅(?!蛋)|兔|五花|里脊|肉|排骨|蹄|培根|火腿|香肠|腊肠|腊肉|鱼(?!香)|虾|蟹|鳝|鳗|蛤|蛎|蚝|蛏|螺|海参|鱿|鲍|鲣|高汤|骨汤|肉汤|鲜汤|鸡精|龟苓膏|明胶|吉利丁|贝柱/.test(ingredientText)
  const egg = /鸡蛋|鸭蛋|鹌鹑蛋|鹅蛋|蛋清|蛋黄|蛋液|皮蛋|松花蛋|荷包蛋|蛋花|日本豆腐|玉子豆腐|沙拉酱|(?<![\u4e00-\u9fff])蛋(?![\u4e00-\u9fff])/.test(ingredientText)
  const dairy = /奶|乳|黄油|芝士|奶酪/.test(ingredientText)
  const allergens = []
  const tests = { 花生: /花生/, 坚果: /核桃|腰果|杏仁|松仁|松子|开心果|榛子|碧根果/, 大豆: /豆腐|豆皮|豆干|香干|豆浆|大豆|黄豆|毛豆|豆瓣|豆豉|酱油|生抽|老抽|味噌|腐乳|豆油|蚝油/, 小麦: /面粉|小麦|麸|面条|挂面|面包|饺子皮|馄饨皮|饼干|酱油|生抽|老抽|豆瓣|甜面酱|蚝油/, 鸡蛋: /鸡蛋|鸭蛋|鹌鹑蛋|鹅蛋|蛋清|蛋黄|蛋液|皮蛋|松花蛋|荷包蛋|蛋花|日本豆腐|玉子豆腐|沙拉酱|(?<![\u4e00-\u9fff])蛋(?![\u4e00-\u9fff])/, 乳制品: /奶|乳|黄油|芝士|奶酪/, 鱼类: /鱼(?!香)|鳝|鳗|鲣|鲈|鲤|鲫|鲮|鲷|鳜/, 甲壳类: /虾|蟹/, 贝类: /贝|蛤|蛎|蚝|蛏|螺|鲍/, 芝麻: /芝麻|麻油|香油/ }
  for (const [name, pattern] of Object.entries(tests)) if (pattern.test(ingredientText)) allergens.push(name)
  return { dietType: animal ? '荤食' : egg || dairy ? '蛋奶素' : '纯素', allergens }
}

function description(intro, name) {
  const content = intro.split('\n').filter(line => !ignored(line) && !/^#|^预估/.test(line)).join(' ')
  const sentences = content.match(/[^。！？]+[。！？]?/g) || []
  let result = ''
  for (const sentence of sentences) {
    if (/蛋白|维生素|胶原|健脾|促进|消化|营养|补充|补血|增强|卡路里|富含|脂肪酸|清热|滋阴|养颜|祛湿|暖胃/.test(sentence)) continue
    if (result.length + sentence.length > 280) break
    result += clean(sentence)
  }
  return result || `${name}，来自 HowToCook 的开放家常食谱。原料用量与制作步骤按固定版本原文收录。`
}

export function parseHowToCook(markdown, { sourcePath, revision, repositoryFiles, scope = 'chinese' }) {
  const reason = exclusionReason(sourcePath, { scope })
  if (reason) return { items: [], exclusion: { path: sourcePath, reason }, warnings: [] }
  const linkAudit = []
  const resolved = absoluteSourceLinks(markdown, sourcePath, revision, repositoryFiles, linkAudit)
  const data = sections(resolved)
  const headingName = data.intro.match(/^#\s+(.+)$/m)?.[1]?.replace(/的做法\s*$/, '').trim()
  const name = headingName || path.posix.basename(sourcePath, '.md')
  const category = sourceCategories[sourcePath.split('/')[1]] || '家常菜'
  const calculation = data['计算'] || ''
  const required = data['必备原料和工具'] || ''
  let ingredients = listIngredients(calculation)
  if (!ingredients.length) ingredients = listIngredients(required)
  else {
    const requiredItems = listIngredients(required)
    const quantityText = ingredients.join('\n')
    for (const entry of requiredItems) {
      const key = entry.replace(/^[^：:]{1,25}[：:]/, '').replace(/[（(].*$/, '').replace(/[=＝：:\d].*$/, '').replace(/[^\p{L}]/gu, '').trim()
      if (key && !quantityText.includes(key)) ingredients.push(...splitPreserving(`原文必备（未在计算段列明用量）：${entry}`, 300))
    }
  }
  if (sourcePath.endsWith('/羊排焖面/羊排焖面.md')) {
    const appendixIngredients = (data['附加内容'] || '').split('(和面小指南 之 操作）')[0]
    ingredients.push(...listIngredients(appendixIngredients).map(entry => `手工面皮（原文附加内容）：${entry}`))
  }
  const serving = servingMetadata(calculation)
  const time = timeMetadata(data.intro)
  const dietary = dietaryMetadata(ingredients.join('\n') + '\n' + required)
  const stars = data.intro.match(/预估烹饪难度[：:]\s*(★+)/)?.[1]?.length || 2
  const sourceUrl = `${HOWTOCOOK_REPOSITORY}/blob/${revision}/${sourcePath}`
  const preparations = [...paragraphs('原文备料与工具：\n' + required), ...paragraphs('原文份量及用量说明：\n' + calculation)]
  const commonNotes = [...paragraphs(data['附加内容'] || ''), serving.note, time.note, '营养值未核验；原文整份卡路里估计不视为每人份营养。过敏原和荤素类型仅按原料保守识别，调味料配方请核对包装。']
  const items = [], warnings = []
  for (const variant of operationVariants(data['操作'] || '', sourcePath)) {
    const extracted = extractSteps(variant.operations)
    const recipeName = name + (variant.label ? `（${variant.label}）` : '')
    const recipeDescription = description(data.intro, name)
    const cuisine = inferRecipeCuisine({ name: recipeName, sourcePath, description: recipeDescription, sourceText: resolved.trim() })
    if (!ingredients.length || extracted.steps.length < 2) {
      warnings.push({ path: sourcePath, variant: variant.label, reason: '缺少可完整解析的原料或至少两步制作流程' })
      continue
    }
    const notes = [...commonNotes, ...extracted.context, ...(variant.note ? paragraphs(variant.note) : []), `菜系来源依据：${cuisine.evidence}`]
    if (ingredients.length > 100 || extracted.steps.length > 100 || preparations.length > 80 || notes.length > 80 || resolved.length > 100000) throw new Error(`${sourcePath}: parsed content exceeds schema; review without truncation`)
    const item = {
      name: recipeName, cuisine: cuisine.cuisine, cuisineEvidence: cuisine.evidence, description: recipeDescription, emoji: { 水产: '🐟', 早餐: '🍳', 甜品: '🍮', 饮品: '🍵', 荤菜: '🍖', 汤粥: '🥣', 主食: '🍚', 蔬菜菜肴: '🥬' }[category] || '🍲',
      spicyLevel: /辣椒|小米辣|干辣椒|二荆条|豆瓣酱|辣酱/.test(ingredients.join(' ')) ? 1 : 0,
      dietType: dietary.dietType, cookingTime: time.cookingTime, servings: serving.servings, difficulty: stars <= 2 ? '简单' : stars === 3 ? '中等' : '较难',
      mealRole: category === '主食' || /饭$|面$|粥$|饼$|花卷|糍粑|烧卖|水饺/.test(name) || (category === '早餐' && /燕麦|玉米/.test(name)) ? '主食' : category === '饮品' ? (/冰粉|酒酿醪糟/.test(name) ? '甜品' : '饮品') : category === '甜品' ? '甜品' : category === '汤粥' ? '汤品' : '菜肴',
      ingredients: [...ingredients], steps: extracted.steps, tags: [category, 'HowToCook', ...(variant.label ? [variant.label] : [])], allergens: dietary.allergens,
      source: `HowToCook / Unlicense；${sourceUrl}`, sourceUrl, sourcePath, sourceRevision: revision, sourceLicense: 'Unlicense', sourceCategory: category,
      sourceIdentity: `HowToCook:${sourcePath}${variant.label ? '#' + variant.label : ''}`, preparations, notes,
      sourceText: resolved.trim(), nutrition: null,
      metadataFlags: { cookingTimeEstimated: true, servingsEstimated: serving.estimated, cuisineInferred: true, cuisineReviewStatus: cuisine.status, mealRoleInferred: true, nutritionUnavailable: true, allergensInferred: true, dietTypeInferred: true, spicyLevelInferred: true, sourceTextLinksResolved: true, sourceContentUnverified: true }
    }
    if (scope === 'all') {
      const group = classifyHowToCookGroup(resolved, sourcePath)
      item.cuisineGroup = group.cuisineGroup
      item.portion = null
      item.notes.push(`菜谱归组依据（来源整理，尚未人工复核）：${group.evidence}`)
      item.metadataFlags.cuisineGroupInferred = true
      item.metadataFlags.cuisineGroupEvidence = group.evidence.slice(0, 100)
      item.metadataFlags.cuisineGroupReviewStatus = group.status
      if (sourcePath.split('/')[1] === 'condiment' || ['番茄红酱', '披萨饼皮', '牛油火锅底料'].includes(name)) {
        item.metadataFlags.browseOnly = true
        item.notes.push('本项为独立调味料、酱料或基础配料，仅供菜单浏览及制作参考，不参与一餐菜品推荐。')
      }
    }
    if (variant.label === '快煮燕麦版') item.ingredients = item.ingredients.map(value => value.replace(/(?<!快煮)燕麦/g, '快煮燕麦'))
    if (item.source.length > 200) item.source = `HowToCook / Unlicense；${HOWTOCOOK_REPOSITORY}/tree/${revision}（详见原文链接）`
    items.push(item)
  }
  return { items, exclusion: items.length ? null : { path: sourcePath, reason: '原文无法完整解析为可制作菜谱；详见 warnings' }, warnings, linkAudit }
}
