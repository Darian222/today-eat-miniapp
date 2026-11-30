// These are labels asserted in a recipe's title or introduction, not culinary
// origin claims inferred from its ingredients, cooking method or linked notes.
const rules = [
  ['川菜', /川菜|川味|川式|四川/],
  ['鲁菜', /鲁菜|鲁味|鲁式|山东/],
  ['粤菜', /粤菜|粤味|粤式|广式|广东|广州|潮汕|潮州/],
  ['苏菜', /苏菜|苏式|江苏|淮扬/],
  ['闽菜', /闽菜|闽味|闽式|闽南|福建|福州/],
  ['浙菜', /浙菜|浙式|浙江/],
  ['湘菜', /湘菜|湘味|湘式|湖南|湘西/],
  ['徽菜', /徽菜|徽派|徽式|安徽|徽州/],
  ['京菜', /京菜|京味|京式|北京/],
  ['沪菜', /沪菜|沪式|上海|本帮|海派/],
  ['津菜', /津菜|津味|天津/],
  ['豫菜', /豫菜|豫味|豫式|河南/],
  ['鄂菜', /鄂菜|鄂味|鄂式|湖北|武汉/],
  ['赣菜', /赣菜|赣味|赣式|江西/],
  ['晋菜', /晋菜|晋味|晋式|山西/],
  ['冀菜', /冀菜|冀味|河北/],
  ['陕菜', /陕菜|陕味|陕式|陕西|陕北/],
  ['桂菜', /桂菜|桂味|广西|桂林|阳朔|南宁/],
  ['滇菜', /滇菜|滇味|滇式|云南/],
  ['黔菜', /黔菜|黔味|黔式|贵州/],
  ['琼菜', /琼菜|琼味|海南/],
  ['东北菜', /东北菜|东北风味|东北|辽宁|吉林|黑龙江|哈尔滨/],
  ['西北风味', /西北/],
  ['新疆菜', /新疆|维吾尔/],
  ['客家风味', /客家/],
  ['港澳风味', /港式|香港|澳门|港澳/],
  ['台湾风味', /台湾|台式/]
]

const broadRegions = /江浙沪|江浙|江南|川湘|湘川|川渝|渝川|南北|北方|南方|南派|北派|西南/
const foreignStyles = /泰式|泰国|日式|日本|韩式|韩国|印度|意式|意大利|西式|俄式|俄罗斯|北非|巴基斯坦/
const weakAssociation = /菜馆[^。！？；\n]*(?:常见|口感)|(?:粤菜和川菜馆|川菜和粤菜馆)/

function value(input) { return typeof input === 'string' ? input.trim() : '' }

function introduction(markdown) {
  // Stop at the first level-two section; ingredients, instructions and their
  // references must not provide classification evidence.
  const prefix = markdown.replace(/\r\n?/g, '\n').split(/^\s*##(?:\s|$)/m)[0]
  return prefix
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/```[\s\S]*?```/g, '')
    .split('\n')
    .filter(line => !/^\s*(?:#|!\[|预估|[-*_]{3,}\s*$)/.test(line))
    .join('\n')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/(?<!!)\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '').trim()
}

function sentences(text) {
  return text.split(/(?<=[。！？；])|\n+/u).map(part => part.trim()).filter(Boolean)
}

function excerpt(text, pattern) {
  return sentences(text).find(part => pattern.test(part)) || ''
}

function quote(text) { return `“${text.slice(0, 400)}”` }

function negated(text, pattern) {
  const match = text.match(pattern)
  return Boolean(match && /(?:不是|并非|不属于|非)\s*$/.test(text.slice(Math.max(0, match.index - 6), match.index)))
}

function ingredientOrigin(text, pattern) {
  const match = text.match(pattern)
  if (!match) return false
  const before = text.slice(Math.max(0, match.index - 8), match.index)
  const after = text.slice(match.index + match[0].length)
  // An introduction can mention a producer's region without assigning the dish
  // to that cuisine, e.g. "用了产自山东的大葱".
  const product = /^的?(?:食材|原料|大葱|辣椒|小瓜|豆瓣酱|豆豉|花生|腊肠|火腿|虾|鱼|米|酱油)/.test(after)
  const producer = /(?:产自|产于|购自|买自|购买于|用了|使用|选用|采用|搭配|加入|融合了|用)\s*$/.test(before)
  // A province in a product name ("云南小瓜炒蛋") is not a dish-style assertion;
  // explicit style titles such as "黔式腊肠娃娃菜" remain usable title evidence.
  const productTitle = match.index === 0 && !/菜$|味$|式$|派$/.test(match[0]) && product
  return product && (producer || productTitle)
}

function pending(evidence) { return { cuisine: '待确认', evidence, status: 'pending' } }

/** Infer only a source-declared regional style; never overwrites an admin field. */
export function inferRecipeCuisine({ name, description, sourceText, sourcePath } = {}) {
  const recipeName = value(name)
  const original = value(sourceText)
  // A separate description may be edited or shortened; an available original
  // introduction takes precedence, even when it contains no regional label.
  const intro = original ? introduction(original) : introduction(value(description))
  const title = recipeName || original.match(/^#\s+(.+)$/m)?.[1]?.replace(/的做法\s*$/, '').trim() || ''

  if ((/^冰粉(?:（|$)/.test(title) || /\/冰粉(?:\/冰粉)?\.md$/.test(value(sourcePath))) && /石凉粉/.test(intro) && /河南|豫菜/.test(intro)) {
    return pending(`原文标题为${quote(title)}，简介以石凉粉名称说明河南／豫菜，尚未核对该配方与标题的分类关系：${quote(excerpt(intro, /石凉粉/))}`)
  }

  const matches = []
  const weak = []
  for (const [cuisine, pattern] of rules) {
    if (pattern.test(title) && !negated(title, pattern) && !ingredientOrigin(title, pattern)) {
      matches.push({ cuisine, evidence: `原文标题：${quote(title)}` })
      continue
    }
    const sentence = excerpt(intro, pattern)
    if (!sentence || negated(sentence, pattern) || ingredientOrigin(sentence, pattern)) continue
    if (weakAssociation.test(sentence)) { weak.push(sentence); continue }
    matches.push({ cuisine, evidence: `原文简介：${quote(sentence)}` })
  }

  // A named northwest region is more specific than its broad parent style.
  const specificNorthwest = matches.some(match => ['陕菜', '新疆菜'].includes(match.cuisine))
  const candidates = specificNorthwest ? matches.filter(match => match.cuisine !== '西北风味') : matches
  if (candidates.length > 1) return pending(`原文同时涉及多个菜系／地域，不能确定唯一归属：${candidates.map(match => `${match.cuisine}，${match.evidence}`).join('；')}`)
  if (candidates.length === 1) return { ...candidates[0], status: 'source-explicit' }
  if (weak.length) return pending(`原文仅描述餐馆常见做法或相似口感，不足以断定菜系：${quote(weak[0])}`)

  const broad = excerpt(intro, broadRegions) || (broadRegions.test(title) ? title : '')
  if (broad) return pending(`原文只给出跨地区或宽泛地域，不能据此指定单一菜系：${quote(broad)}`)
  const foreign = excerpt(intro, foreignStyles) || (foreignStyles.test(title) ? title : '')
  if (foreign) return pending(`原文涉及当前中华菜系枚举以外的风味，保留待确认：${quote(foreign)}`)
  const home = excerpt(intro, /家常/) || (/家常/.test(title) ? title : '')
  if (home) return { cuisine: '家常菜', evidence: `原文仅明确描述泛家常风味，没有指定地域菜系：${quote(home)}`, status: 'general-home-style' }
  return pending('原文标题与简介未明确提供菜系／地域归属；未根据食材、辣度、烹饪方式或菜名知名度推断。')
}
