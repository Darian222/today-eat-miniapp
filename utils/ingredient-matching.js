// Shared by the mini program and server. Synonyms preserve specific cuts;
// category membership is checked only from an ingredient toward a user's rule.
const INGREDIENT_SYNONYMS = {
  鸡: '鸡肉', 鸡胸: '鸡胸肉', 鸡腿: '鸡腿肉', 猪里脊: '猪里脊肉', 五花: '五花肉', 排骨: '猪排骨',
  牛里脊: '牛里脊肉', 羊里脊: '羊里脊肉', 西红柿: '番茄', 马铃薯: '土豆',
  蛋白: '蛋清', 芝士: '奶酪', 鲜奶: '牛奶', 扁桃仁: '巴旦木'
}
const INGREDIENT_CATEGORIES = {
  鸡肉: ['鸡肉', '鸡胸肉', '鸡腿肉', '鸡翅', '鸡丁', '鸡块', '鸡爪', '鸡肝', '鸡胗', '鸡汤', '整鸡', '童子鸡', '三黄鸡'],
  猪肉: ['猪肉', '猪里脊肉', '五花肉', '猪排骨', '猪排', '猪瘦肉', '瘦猪肉', '猪肉末', '猪肉馅', '猪肚', '猪肝', '猪蹄', '猪油'],
  牛肉: ['牛肉', '牛里脊肉', '牛排', '肥牛', '牛腩', '牛腱', '牛肚', '牛舌'],
  羊肉: ['羊肉', '羊里脊肉', '羊排', '羊腿', '羊蝎子'],
  鸭肉: ['鸭肉', '鸭腿', '鸭胸', '鸭翅', '鸭肝', '整鸭'],
  鸡蛋: ['鸡蛋', '蛋清', '蛋黄', '蛋液', '全蛋'],
  蛋: ['鸡蛋', '鸭蛋', '鹅蛋', '鹌鹑蛋', '蛋清', '蛋黄', '蛋液', '全蛋'],
  乳制品: ['牛奶', '羊奶', '奶粉', '奶油', '奶酪', '酸奶', '黄油', '炼乳', '乳酪', '乳清', '乳蛋白', '酪蛋白'],
  坚果: ['坚果', '核桃', '杏仁', '巴旦木', '腰果', '榛子', '开心果', '碧根果', '夏威夷果', '松子'],
  小麦: ['小麦', '面粉', '面条', '挂面', '面包', '馒头', '馄饨皮', '饺子皮', '面筋', '烤麸', '谷朊粉'],
  贝类: ['贝', '蛤蜊', '蛏子', '蚬', '生蚝', '牡蛎', '贻贝', '鲍鱼', '青口', '文蛤', '蚝油', '蚝汁'],
  鱼: ['鱼', '鱼肉', '鱼片', '鱼头', '鱼骨', '鱼丸', '鱼糜', '鱼汤', '鱼露', '草鱼', '鲤鱼', '鲫鱼', '鲈鱼', '带鱼', '黄鱼', '鳕鱼', '三文鱼', '鲑鱼', '沙丁鱼', '金枪鱼', '鳗鱼', '鲳鱼', '罗非鱼', '鲢鱼', '黑鱼', '鳝鱼', '鲅鱼', '青鱼', '鲟鱼', '桂鱼', '鲶鱼'],
  虾: ['虾', '虾仁', '虾米', '虾皮', '虾酱', '对虾', '基围虾', '明虾', '龙虾'],
  大豆: ['大豆', '黄豆', '豆腐', '豆皮', '腐竹', '豆浆', '豆奶', '豆干', '豆豉']
}

function normalizeWidth(value) {
  return String(value || '').replace(/[！-～]/g, character => String.fromCharCode(character.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, ' ')
}

function normalizeIngredientName(value) {
  if (typeof value !== 'string') return ''
  let name = normalizeWidth(value).trim().replace(/^[-*•·]\s*/, '')
    .replace(/[（(【\[][^(（【\[)）】\]]*[)）】\]]/g, '')
    .replace(/^(?:主料|辅料|调料|原料)\s*[:：]\s*/, '')
  const amount = '[\\d.\\/一二两三四五六七八九十百半]+(?:\\s*[-~～至]\\s*[\\d.一二两三四五六七八九十百半]+)?\\s*(?:千克|公斤|毫升|公克|克|斤|两|升|kg|ml|g|l|个|只|枚|颗|根|片|块|条|勺|匙|杯|碗|袋|盒|把|段)'
  name = name.replace(new RegExp(`^${amount}\\s*`, 'i'), '')
    .replace(new RegExp(`\\s*[:：]?\\s*${amount}.*$`, 'i'), '')
    .replace(/\s*[:：]?\s*(?:适量|少许|若干|适当|按需).*$/, '')
    .replace(/\s*[,，;；].*$/, '').replace(/\s+/g, '').trim()
    .replace(/^(?:新鲜|冰鲜|冷冻|去皮|去骨|无骨|带皮)+/, '')
  return INGREDIENT_SYNONYMS[name] || name
}

function containsIngredient(name, rule) {
  // A flavor label or herb name does not establish the presence of fish.
  if (rule === '鱼') return /鱼(?:肉|片|头|骨|丸|糜|汤|露|子|籽|油|干|皮|肠)?$/.test(name) &&
    !/(?:鱿鱼|墨鱼|章鱼|鲍鱼|鳄鱼|木鱼|鱼香|鱼腥草)/.test(name)
  if (rule === '鸡') return name === '鸡'
  if (['鸡腿', '鸡腿肉'].includes(rule) && name.includes('鸡腿菇')) return false
  if (rule === '鸡蛋' && /鸡蛋(?:果|花)/.test(name)) return false
  if (['蛋清', '蛋白'].includes(rule) && /(?:植物|大豆|豌豆|乳清)蛋白|蛋白质/.test(name)) return false
  return name.includes(rule)
}

function ingredientMatches(ingredient, requested) {
  const name = normalizeIngredientName(ingredient)
  const rule = normalizeIngredientName(requested)
  if (!name || !rule) return false
  if (name === rule) return true
  const members = INGREDIENT_CATEGORIES[rule]
  if (members) return members.some(member => containsIngredient(name, member)) ||
    Object.keys(INGREDIENT_SYNONYMS).some(alias => members.includes(INGREDIENT_SYNONYMS[alias]) && containsIngredient(name, alias))
  // Keep useful derivative matches such as 花生 -> 花生油, without expanding
  // a narrow rule (鸡胸肉) into its entire parent category (鸡肉).
  return containsIngredient(name, rule) || Object.keys(INGREDIENT_SYNONYMS)
    .some(alias => INGREDIENT_SYNONYMS[alias] === rule && containsIngredient(name, alias))
}

function ingredientNames(food = {}) {
  const names = []
  for (const values of [food.ingredients, food.ingredientNames]) for (const raw of Array.isArray(values) ? values : []) {
    if (typeof raw !== 'string') continue
    const brackets = normalizeWidth(raw).match(/[（(【\[][^)）】\]]*[)）】\]]/g) || []
    for (const text of [raw, ...brackets.map(value => value.slice(1, -1))]) {
      for (const part of text.split(/[、,，;；\n]/)) {
        const name = normalizeIngredientName(part)
        if (name) names.push(name)
      }
    }
  }
  return [...new Set(names)]
}

function hasExcludedIngredient(food, excluded) {
  if (!Array.isArray(excluded) || !excluded.length) return false
  const names = ingredientNames(food)
  return !names.length || excluded.some(rule => names.some(name => ingredientMatches(name, rule)))
}

const INGREDIENT_TERMS = [...new Set([
  ...Object.keys(INGREDIENT_SYNONYMS), ...Object.values(INGREDIENT_SYNONYMS),
  ...Object.keys(INGREDIENT_CATEGORIES), ...Object.values(INGREDIENT_CATEGORIES).flat(),
  '豆腐', '番茄', '土豆', '茄子', '青椒', '白菜', '香菇', '花生', '牛奶',
  '鸡腿菇', '鸡蛋果', '鸡蛋花', '鱼腥草', '鱿鱼', '墨鱼', '章鱼', '鲍鱼'
])].sort((a, b) => b.length - a.length)

function ingredientMentions(message) {
  const source = normalizeWidth(message)
  const result = []
  for (let index = 0; index < source.length; index++) {
    if (source.startsWith('鱼香', index)) continue
    const term = INGREDIENT_TERMS.find(value => source.startsWith(value, index))
    if (!term || (term === '鱼' && /[鱿墨章鲍鳄木]/.test(source[index - 1] || ''))) continue
    result.push({ name: normalizeIngredientName(term), index, end: index + term.length })
    index += term.length - 1
  }
  return result
}

module.exports = { normalizeWidth, normalizeIngredientName, ingredientMatches, ingredientNames, hasExcludedIngredient, ingredientMentions }
