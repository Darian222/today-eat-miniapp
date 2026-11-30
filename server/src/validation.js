import { normalizeNutritionDraft } from './nutrition-drafts.js'

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status }
}
export function object(value) {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new HttpError(400, '需要 JSON 对象')
  return value
}
export function text(value, name, max = 100, optional = false) {
  if (optional && (value === undefined || value === '')) return ''
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new HttpError(400, `${name}格式不正确`)
  return value.trim()
}
export function integer(value, name, min, max, fallback) {
  if (value === undefined && fallback !== undefined) return fallback
  if (value === '' || value === null || typeof value === 'boolean') throw new HttpError(400, `${name}格式不正确`)
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${name}须在 ${min}～${max} 之间`)
  return n
}
export function strings(value, name, max = 20, itemMax = 80, unique = true) {
  if (!Array.isArray(value) || value.length > max) throw new HttpError(400, `${name}须为数组`)
  const items = value.map(item => text(item, name, itemMax))
  return unique ? [...new Set(items)] : items
}
const videoLinkAllowedHosts = ['douyin.com', 'iesdouyin.com', 'bilibili.com']
const videoLinkHost = host => {
  const root = host.replace(/^www\./, '')
  return videoLinkAllowedHosts.some(allowed => root === allowed || root.endsWith(`.${allowed}`))
}
function videoLink(input) {
  object(input)
  const link = {
    platform: text(input.platform || '抖音', '视频平台', 20),
    title: text(input.title, '视频标题', 120),
    url: text(input.url, '视频链接', 2000)
  }
  let url
  try { url = new URL(link.url) } catch { throw new HttpError(400, '视频链接格式不正确') }
  if (url.protocol !== 'https:' || !videoLinkHost(url.hostname)) throw new HttpError(400, '视频链接平台不正确')
  if (input.likeCount !== undefined) link.likeCount = integer(input.likeCount, '点赞数', 0, 1000000000)
  if (input.commentCount !== undefined) link.commentCount = integer(input.commentCount, '评论数', 0, 1000000000)
  if (input.publishedAt !== undefined) link.publishedAt = text(input.publishedAt, '发布时间', 40, true)
  if (input.query !== undefined) link.query = text(input.query, '检索词', 100, true)
  if (input.author !== undefined) link.author = text(input.author, '发布账号', 80, true)
  if (input.source !== undefined) link.source = text(input.source, '视频来源', 50, true)
  return link
}
import { cuisines } from './cuisines.js'
export { cuisines }
export const cuisineGroups = ['中华菜谱', '其他菜谱']
export const allergens = ['花生','坚果','大豆','小麦','鸡蛋','乳制品','鱼类','甲壳类','贝类','芝麻']
export function constraints(input = {}) {
  object(input)
  const out = {}
  if (input.maxSpicy !== undefined) out.maxSpicy = integer(input.maxSpicy, '辣度', 0, 3)
  // 用户明确说“中辣”时，辣度同时是目标；minSpicy 只由解析器或用户确认产生。
  if (input.minSpicy !== undefined) out.minSpicy = integer(input.minSpicy, '最低辣度', 0, 3)
  if (input.maxTime !== undefined) out.maxTime = integer(input.maxTime, '用时', 1, 600)
  if (input.people !== undefined) out.people = integer(input.people, '人数', 1, 20)
  if (input.cuisine) {
    if (!cuisines.includes(input.cuisine)) throw new HttpError(400, '菜系不存在')
    out.cuisine = input.cuisine
  }
  if (input.cuisineGroup !== undefined) {
    if (!cuisineGroups.includes(input.cuisineGroup)) throw new HttpError(400, '菜谱范围不正确')
    out.cuisineGroup = input.cuisineGroup
  }
  if (input.dietType !== undefined) {
    if (!['不限','荤食','蛋奶素','纯素'].includes(input.dietType)) throw new HttpError(400, '饮食类型不正确')
    out.dietType = input.dietType
  }
  for (const key of ['ingredients','excludeIngredients']) if (input[key] !== undefined) out[key] = strings(input[key], key)
  return out
}
export function preference(input) {
  const value = constraints(input)
  const preferredCuisines = strings(input.cuisines || [], '偏好菜系')
  if (preferredCuisines.some(item => !cuisines.includes(item))) throw new HttpError(400, '偏好菜系不存在')
  const avoids = strings(input.allergies || [], '过敏原')
  if (avoids.some(item => !allergens.includes(item))) throw new HttpError(400, '请选择列表中的过敏原')
  return { cuisines: preferredCuisines, allergies: avoids, maxSpicy: value.maxSpicy ?? 3, dietType: value.dietType || '不限', people: value.people || 1, avoidDays: integer(input.avoidDays, '去重天数', 0, 30, 3) }
}
export function recipe(input) {
  object(input)
  const r = {
    name: text(input.name, '名称', 60), cuisine: text(input.cuisine, '菜系', 20),
    description: text(input.description, '简介', 300), emoji: text(input.emoji || '🍲', '图标', 8),
    spicyLevel: integer(input.spicyLevel, '辣度', 0, 3),
    dietType: text(input.dietType, '饮食类型', 10),
    cookingTime: integer(input.cookingTime, '制作时间', 1, 600),
    servings: integer(input.servings, '份量', 1, 20),
    difficulty: text(input.difficulty, '难度', 10),
    ingredients: strings(input.ingredients, '食材', 100, 300, false), steps: strings(input.steps, '步骤', 100, 2000, false),
    tags: strings(input.tags || [], '标签'), allergens: strings(input.allergens || [], '过敏原'),
    source: text(input.source || '管理员录入，待复核', '来源', 200)
  }
  if (!cuisines.includes(r.cuisine) || !['荤食','蛋奶素','纯素'].includes(r.dietType) || !['简单','中等','较难'].includes(r.difficulty)) throw new HttpError(400, '菜谱分类不正确')
  if (input.cuisineGroup !== undefined) {
    if (!cuisineGroups.includes(input.cuisineGroup)) throw new HttpError(400, '菜谱范围不正确')
    r.cuisineGroup = input.cuisineGroup
  }
  if (r.ingredients.length < 1 || r.steps.length < 2 || r.allergens.some(a => !allergens.includes(a))) throw new HttpError(400, '菜谱食材、步骤或过敏原不完整')
  for (const key of ['notes', 'preparations']) if (input[key] !== undefined) r[key] = strings(input[key], key, 80, 2000, false)
  if (input.videoLinks !== undefined) {
    if (!Array.isArray(input.videoLinks) || input.videoLinks.length > 5) throw new HttpError(400, '视频链接须为数组，最多 5 条')
    r.videoLinks = input.videoLinks.map(videoLink)
  }
  const optionalText = { sourceText: 100000, sourceUrl: 2000, sourcePath: 500, sourceIdentity: 600, sourceRevision: 100, sourceLicense: 100, sourceLicenseUrl: 2000, sourceHistoryUrl: 2000, sourceChanges: 1000, sourceCategory: 100, cuisineEvidence: 1000, cookingMethod: 80, mealRole: 10 }
  for (const [key, max] of Object.entries(optionalText)) if (input[key] !== undefined) r[key] = text(input[key], key, max, true)
  // Source revisions are audit records; validation must not trim their bytes.
  if (typeof input.sourceText === 'string') r.sourceText = input.sourceText
  for (const key of ['sourceUrl', 'sourceLicenseUrl', 'sourceHistoryUrl']) if (r[key]) {
    let url
    try { url = new URL(r[key]) } catch { throw new HttpError(400, '来源链接格式不正确') }
    if (url.protocol !== 'https:') throw new HttpError(400, '原文链接须使用 HTTPS')
  }
  for (const key of ['tastes', 'mealTimes', 'ingredientNames']) if (input[key] !== undefined) r[key] = strings(input[key], key, 100, 100)
  if (r.mealRole && !['主食', '菜肴', '汤品', '甜品', '饮品'].includes(r.mealRole)) throw new HttpError(400, '餐品类型不正确')
  if (input.metadataFlags !== undefined) {
    object(input.metadataFlags)
    // Source provenance plus independent nutrition/allergen review bindings
    // must fit together when the same imported recipe is reviewed and edited.
    if (Object.keys(input.metadataFlags).length > 32) throw new HttpError(400, '来源标记过多')
    r.metadataFlags = {}
    for (const [key, value] of Object.entries(input.metadataFlags)) {
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,59}$/.test(key)) throw new HttpError(400, '来源标记格式不正确')
      if (key === 'nutritionEstimateDraft') {
        if (value === null) continue
        try { r.metadataFlags[key] = normalizeNutritionDraft(value) } catch (error) { throw new HttpError(400, error.message) }
        continue
      }
      if (typeof value !== 'boolean' && (typeof value !== 'string' || value.length > 100)) throw new HttpError(400, '来源标记值不正确')
      r.metadataFlags[key] = value
    }
  }
  const nonNegative = (value, name, positive = false) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1000000 || (positive && value === 0)) throw new HttpError(400, `${name}须为有效${positive ? '正' : '非负'}数`)
    return value
  }
  if (input.portion !== undefined) {
    r.portion = input.portion === null ? null : {
      label: text(object(input.portion).label, '份量说明', 150),
      grams: nonNegative(input.portion.grams, '可食重量', true),
      servings: nonNegative(input.portion.servings, '营养对应份数', true)
    }
  }
  if (input.nutrition !== undefined) {
    r.nutrition = null
    if (input.nutrition !== null) {
      object(input.nutrition)
      if (!r.portion) throw new HttpError(400, '营养资料必须填写对应可食份量')
      r.nutrition = Object.fromEntries(['energyKcal', 'proteinG', 'fatG', 'carbsG', 'fiberG', 'sodiumMg'].map(key => [key, nonNegative(input.nutrition[key], key)]))
      r.nutrition.estimated = input.nutrition.estimated !== false
      r.nutrition.source = text(input.nutrition.source || '管理员录入，待核验', '营养来源', 300)
    }
  }
  return r
}
