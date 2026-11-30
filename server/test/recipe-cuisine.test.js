import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { cuisines } from '../src/cuisines.js'
import { inferRecipeCuisine } from '../src/recipe-cuisine.js'

const catalog = JSON.parse(fs.readFileSync(new URL('../catalog/howtocook/recipes.json', import.meta.url), 'utf8')).items
const infer = name => inferRecipeCuisine(catalog.find(item => item.name === name))

test('按照原文明确的菜系和地域分类，并保留可核对的片段', () => {
  for (const [name, cuisine, evidence] of [
    ['白灼虾', '粤菜', '粤式经典快手菜'],
    ['蒜蓉虾', '粤菜', '广东传统名菜'],
    ['宫保鸡丁（简易版）', '川菜', '川味名菜'],
    ['宫保鸡丁（进阶版）', '川菜', '川味名菜'],
    ['油焖大虾', '鲁菜', '鲁菜经典'],
    ['干锅花菜', '湘菜', '湘味家常菜'],
    ['徽派红烧肉', '徽菜', '徽派红烧肉'],
    ['扬州炒饭', '苏菜', '淮扬菜系'],
    ['阳朔啤酒鱼', '桂菜', '阳朔啤酒鱼'],
    ['老友猪肉粉', '桂菜', '南宁家常味'],
    ['山西过油肉', '晋菜', '山西过油肉'],
    ['陕西油泼面', '陕菜', '陕西油泼面'],
    ['新疆大盘鸡', '新疆菜', '新疆大盘鸡'],
    ['热干面', '鄂菜', '鄂菜系'],
    ['反沙芋头', '粤菜', '潮汕传统小吃'],
    ['梅菜扣肉', '客家风味', '客家传统名菜'],
    ['台式卤肉饭', '台湾风味', '台式卤肉饭'],
    ['杨枝甘露', '港澳风味', '港式甜品'],
    ['澳门湿版免治牛肉饭', '港澳风味', '澳门湿版免治牛肉饭']
  ]) {
    const result = infer(name)
    assert.equal(result.cuisine, cuisine, name)
    assert.equal(result.status, 'source-explicit', name)
    assert.ok(result.evidence.includes(evidence), name)
  }
})

test('不把多地域、餐馆口感类比或尚未核对的标题关系强归为一个菜系', () => {
  for (const name of ['炒凉粉', '蚝油生菜', '椒盐玉米', '冰粉', '响油鳝丝', '小龙虾', '小酥肉', '南派红烧肉']) {
    const result = infer(name)
    assert.equal(result.cuisine, '待确认', name)
    assert.equal(result.status, 'pending', name)
    assert.ok(result.evidence, name)
  }
})

test('泛家常保留家常，无来源的知名菜名和无信息项保持待确认', () => {
  const home = infer('凉拌黄瓜')
  assert.equal(home.cuisine, '家常菜')
  assert.equal(home.status, 'general-home-style')
  assert.equal(infer('麻婆豆腐').cuisine, '待确认')
  assert.equal(inferRecipeCuisine({ name: '未知菜', description: '香辣，适合蒸制。' }).cuisine, '待确认')
  assert.equal(inferRecipeCuisine().cuisine, '待确认')
})

test('不扫描配料、步骤、附注、链接地址或图片说明，不让描述覆盖原文', () => {
  const result = inferRecipeCuisine({ name: '清炒时蔬', description: '经典川菜', sourcePath: 'dishes/川菜/清炒时蔬.md',
    sourceText: '# 清炒时蔬的做法\n\n![广东风味](四川.jpg)\n\n一道家常菜。\n\n## 必备原料和工具\n湖南辣椒\n## 操作\n1. 参考川菜做法\n## 附加内容\n来自东北菜。' })
  assert.equal(result.cuisine, '家常菜')
  assert.equal(result.status, 'general-home-style')
  const noIntro = inferRecipeCuisine({ name: '清炒时蔬', description: '经典川菜', sourceText: '# 清炒时蔬的做法\n\n## 操作\n采用粤菜手法。' })
  assert.equal(noIntro.cuisine, '待确认')
  const inline = inferRecipeCuisine({ name: '清炒时蔬', description: '一道家常菜，配图![四川风味](photo.jpg)，[做法](https://example.test/广东)。' })
  assert.equal(inline.cuisine, '家常菜')
})

test('不把原料产地和否定句当成菜谱归属', () => {
  const producer = inferRecipeCuisine({ name: '清炒蔬菜', description: '一道家常菜，用了产自山东的大葱。' })
  assert.equal(producer.cuisine, '家常菜')
  const negated = inferRecipeCuisine({ name: '清炒蔬菜', description: '这不是川菜，而是普通家常菜。' })
  assert.equal(negated.cuisine, '家常菜')
  const ingredient = inferRecipeCuisine({ name: '普通炒肉', description: '一道家常菜，用了四川豆瓣酱。' })
  assert.equal(ingredient.cuisine, '家常菜')
  assert.equal(inferRecipeCuisine({ name: '云南小瓜炒蛋', description: '一道普通家常菜。' }).cuisine, '家常菜')
})

test('地域标签输出始终在统一枚举内，纯函数不修改来源数据', () => {
  for (const item of catalog) {
    const original = JSON.stringify(item)
    const result = inferRecipeCuisine(item)
    assert.ok(cuisines.includes(result.cuisine), item.name)
    assert.ok(['source-explicit', 'general-home-style', 'pending'].includes(result.status), item.name)
    assert.equal(typeof result.evidence, 'string')
    assert.ok(result.evidence.length > 0 && result.evidence.length <= 1000, item.name)
    assert.equal(JSON.stringify(item), original, item.name)
  }
})
