const test = require('node:test')
const assert = require('node:assert/strict')
const { normalizeIngredientName, ingredientMatches, ingredientNames, hasExcludedIngredient } = require('../utils/ingredient-matching.js')

test('标准食材名处理全角用量、前置用量、括注和同义名，原配方保持不变', () => {
  for (const [raw, expected] of [
    ['鸡胸肉２００克（去皮）', '鸡胸肉'], ['２００克鸡胸（切丁）', '鸡胸肉'],
    ['猪里脊（切丝） 150 g', '猪里脊肉'], ['五花肉二百克', '五花肉'],
    ['排骨：半斤', '猪排骨'], ['西红柿 ２个', '番茄'], ['牛奶适量', '牛奶']
  ]) assert.equal(normalizeIngredientName(raw), expected, raw)
  const food = { ingredients: ['鸡胸肉２００克（用花生酱腌制）'], ingredientNames: ['豆腐'] }
  assert.deepEqual(ingredientNames(food), ['鸡胸肉', '用花生酱腌制', '豆腐'])
  assert.ok(hasExcludedIngredient(food, ['花生']))
  assert.equal(food.ingredients[0], '鸡胸肉２００克（用花生酱腌制）')
})

test('食材大类只向具体原料匹配，窄忌口不会扩成整个肉类或蛋奶类', () => {
  for (const [food, rule] of [
    ['鸡胸肉２００克', '鸡肉'], ['鸡腿（去骨）2只', '鸡肉'], ['猪里脊150克', '猪肉'],
    ['五花200克', '猪肉'], ['排骨500克', '猪肉'], ['蛋清2个', '鸡蛋'],
    ['鸭蛋1个', '蛋'], ['芝士20克', '乳制品'], ['花生油10克', '花生'], ['排骨汤200克', '排骨'],
    ['秋刀鱼200克', '鱼'], ['鸡半只', '鸡肉']
  ]) assert.ok(ingredientMatches(food, rule), `${food} / ${rule}`)
  for (const [food, rule] of [
    ['鸡腿肉200克', '鸡胸'], ['鸡肉200克', '鸡胸肉'], ['鸭蛋1个', '鸡蛋'],
    ['酸奶100克', '牛奶'], ['植物蛋白粉10克', '蛋'], ['鱼香调味汁20克', '鱼'], ['鸡蛋2个', '鸡肉'],
    ['鸡腿菇100克', '鸡肉'], ['鸡腿菇100克', '鸡腿'], ['鸡蛋果1个', '蛋'],
    ['鱼腥草50克', '鱼'], ['鲍鱼100克', '鱼'], ['鱿鱼100克', '鱼']
  ]) assert.equal(ingredientMatches(food, rule), false, `${food} / ${rule}`)
})

test('过敏大类覆盖坚果别名、小麦制品、乳清和蚝油，具体原料不会反向扩大', () => {
  for (const [food, rule] of [
    ['巴旦木20克', '坚果'], ['扁桃仁20克', '坚果'], ['扁桃仁20克', '巴旦木'],
    ['烤麸100克', '小麦'], ['油面筋50克', '小麦'], ['谷朊粉20克', '小麦'],
    ['乳清蛋白粉10克', '乳制品'], ['乳清粉10克', '乳制品'], ['酪蛋白10克', '乳制品'],
    ['蚝油10克', '贝类'], ['蚝汁10克', '贝类']
  ]) assert.ok(ingredientMatches(food, rule), `${food} / ${rule}`)
  for (const [food, rule] of [
    ['核桃20克', '巴旦木'], ['豆腐100克', '小麦'], ['植物蛋白粉10克', '乳制品'],
    ['鸡腿菇100克', '鸡肉'], ['鱼香调味汁10克', '鱼'], ['鱼腥草100克', '鱼']
  ]) assert.equal(ingredientMatches(food, rule), false, `${food} / ${rule}`)
})
