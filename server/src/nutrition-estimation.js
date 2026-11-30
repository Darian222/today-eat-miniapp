import { NUTRIENTS, normalizeNutritionDraft, recipeNutritionFingerprint } from './nutrition-drafts.js'

const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1000000
const nonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1000000
const record = value => value && typeof value === 'object' && !Array.isArray(value)
const text = (value, max = 1000) => typeof value === 'string' && Boolean(value.trim()) && value.length <= max
const https = value => { try { return new URL(value).protocol === 'https:' } catch { return false } }
const round = value => Math.round((value + Number.EPSILON) * 1000) / 1000
// Match the entire line rather than treating a utensil mentioned in a cooking
// instruction as proof that the whole ingredient line is inedible.
const equipment = /^(?:冰箱|冷藏柜|电饭[煲锅]|蒸锅|微波炉|平底锅|炒锅|煮锅|锅具|燃气灶|电饼铛|菜刀|刀具|砧板|案板|计时器|定时器|秒表|漏勺|筷子|搅拌器|圆碟子|蒸架|蒸箱|烤箱|模具|保鲜膜)\s*(?:(?:[1-9]\d*|[一二两三四五六七八九十百]+)\s*(?:台|个|只|把|张|副|双|根|套|卷))?[。. ]?$/
const waterName = '(?:水|清水|饮用水|凉开水|冷水|温水|热水|开水|沸水|纯净水|矿泉水|山泉水)'
const waterAmount = '(?:\\d+(?:\\.\\d+)?\\s*(?:kg|ml|g|l|克|千克|毫升|升))?'
const waterPurpose = '(?:仅?用于蒸锅|蒸锅用|仅?用于焯水|焯水用|仅?用于汆烫|汆烫用|煮后倒掉|仅用于冷却|清洗用|仅?用于清洗|仅作工艺用水|非食用|不食用)(?:[，,；;]\\s*(?:不食用|不进入成品|使用后倒掉|弃去))?'
const cookingWater = new RegExp(`^${waterName}\\s*${waterAmount}\\s*(?:[（(]\\s*${waterPurpose}\\s*[）)]|[，,：:]\\s*${waterPurpose})[。.]?$`, 'i')
function equipmentOnly(original) {
  const value = original.replace(/^原文必备（未在计算段列明用量）：/, '').trim()
  return equipment.test(value)
}

export function nutritionReferenceIssues(reference) {
  const issues = []
  const add = (code, message) => issues.push({ code, referenceId: String(reference?.id ?? ''), message })
  if (!record(reference)) return [{ code: 'INVALID_REFERENCE', message: '食材参考条目必须为对象' }]
  if (!text(reference.id, 100) || !text(reference.name, 100) || !text(reference.description) || !text(reference.state, 100)) {
    add('INVALID_REFERENCE_IDENTITY', '食材参考须保留明确名称、原文身份描述、生熟状态和唯一编号')
  }
  if (!https(reference.sourceUrl) || !text(reference.sourceId, 100) || !text(reference.sourceVersion, 150)) {
    add('INVALID_REFERENCE_SOURCE', '食材参考须保留 HTTPS 来源、来源编号和版本')
  }
  for (const nutrient of NUTRIENTS) {
    if (!record(reference.nutrientsPer100g) || !nonnegative(reference.nutrientsPer100g[nutrient])) {
      add('MISSING_REFERENCE_NUTRIENT', `食材参考缺少有效的每100克 ${nutrient}；缺失值不会补0`)
    }
  }
  return issues
}

// All weights are edible grams supplied by an administrator. This entry point
// deliberately performs no unit conversion, name inference, or remote/model call.
export function estimateRecipeNutrition({
  recipe, references, measurements = [], excluded = [], cookedGrams, servings,
  assumptions = [], computedAt = new Date().toISOString()
} = {}) {
  const issues = []
  const add = (code, message, original) => issues.push({ code, ...(original ? { original } : {}), message })
  if (!record(recipe) || !Array.isArray(recipe.ingredients) || !recipe.ingredients.length ||
      recipe.ingredients.length > 100 || recipe.ingredients.some(item => !text(item, 300))) {
    return { issues: [{ code: 'INVALID_RECIPE_INGREDIENTS', message: '须提供当前配方的完整原料清单' }] }
  }
  if (!Array.isArray(measurements) || !Array.isArray(excluded)) {
    return { issues: [{ code: 'INVALID_MEASUREMENTS', message: '可食原料克重与排除项必须为列表' }] }
  }
  if (!positive(cookedGrams)) add('MISSING_COOKED_WEIGHT', '须填写整份熟成品可食重量（克）；不能以生料总重冒充熟重')
  if (!positive(servings)) add('MISSING_SERVINGS', '须填写这份配方的实际食用人数')
  if (!Array.isArray(assumptions) || assumptions.length > 18 || assumptions.some(item => !text(item))) {
    add('INVALID_ASSUMPTIONS', '假设说明最多18条，每条须为不超过1000字的文字')
  }
  if (!text(computedAt, 50) || !Number.isFinite(Date.parse(computedAt))) add('INVALID_COMPUTED_AT', '计算时间无效')

  const list = Array.isArray(references) ? references : references?.items
  if (!Array.isArray(list)) return { issues: [...issues, { code: 'INVALID_REFERENCES', message: '须提供带来源版本的每100克食材营养参考' }] }
  const referenceMap = new Map()
  for (const ref of list) {
    if (!record(ref) || !text(ref.id, 100)) continue
    if (referenceMap.has(ref.id)) add('DUPLICATE_REFERENCE', `参考编号重复：${ref.id}`)
    referenceMap.set(ref.id, ref)
  }
  const originals = new Set(recipe.ingredients)
  if (originals.size !== recipe.ingredients.length) add('AMBIGUOUS_INGREDIENT', '配方有完全相同的原料行，须先明确拆分用量再估算')
  const covered = new Set()
  const totals = Object.fromEntries(NUTRIENTS.map(key => [key, 0]))
  const calculatedIngredients = []
  const usedReferences = new Map()
  const exclusions = []

  for (const measurement of measurements) {
    if (!record(measurement) || !text(measurement.original, 300) || !originals.has(measurement.original)) {
      add('UNKNOWN_INGREDIENT', '每个测量项须逐字对应当前配方的一条原料', measurement?.original)
      continue
    }
    const original = measurement.original
    if (covered.has(original)) { add('DUPLICATE_INGREDIENT', '同一原料只能测量或排除一次', original); continue }
    covered.add(original)
    if (!positive(measurement.grams)) { add('MISSING_EDIBLE_GRAMS', '须填写实际可食克重；个、瓣、毫升、适量均不能直接当克数', original); continue }
    const ref = referenceMap.get(measurement.referenceId)
    if (!ref) { add('UNKNOWN_REFERENCE', '未选择有效的食材营养参考', original); continue }
    const invalid = nutritionReferenceIssues(ref)
    if (invalid.length) { issues.push(...invalid.map(issue => ({ ...issue, original }))); continue }
    if (measurement.name !== ref.name) { add('REFERENCE_NAME_MISMATCH', '测量项名称须与选定参考名称一致；请核对身份、部位及生熟状态', original); continue }
    for (const nutrient of NUTRIENTS) totals[nutrient] += ref.nutrientsPer100g[nutrient] * measurement.grams / 100
    calculatedIngredients.push({ original, name: ref.name, grams: measurement.grams, referenceId: ref.id, sourceUrl: ref.sourceUrl })
    usedReferences.set(ref.id, ref)
  }

  for (const item of excluded) {
    if (!record(item) || !text(item.original, 300) || !originals.has(item.original)) {
      add('UNKNOWN_EXCLUSION', '排除项须逐字对应当前配方的一条原料', item?.original)
      continue
    }
    if (covered.has(item.original)) { add('DUPLICATE_INGREDIENT', '同一原料只能测量或排除一次', item.original); continue }
    covered.add(item.original)
    if (!text(item.reason, 300) || !(
      item.category === 'equipment' && equipmentOnly(item.original) ||
      item.category === 'processing-medium' && cookingWater.test(item.original.trim())
    )) {
      add('INVALID_EXCLUSION', '仅可排除明确器具或原文明示不食用的工艺用水，且须填写原因；油盐及用量不明食材不可排除', item.original)
      continue
    }
    exclusions.push(`明确排除（${item.category}）：${item.original}；原因：${item.reason}`)
  }
  for (const original of originals) if (!covered.has(original)) add('UNMATCHED_INGREDIENT', '原料尚未提供可食克重与精确参考，不能生成完整营养草稿', original)
  if (!calculatedIngredients.length) add('NO_EDIBLE_INGREDIENTS', '至少须有一项完成匹配的可食原料')
  if (NUTRIENTS.some(key => !nonnegative(totals[key]))) add('TOTAL_OUT_OF_RANGE', '计算总值超出允许范围，请核对克重和单位')
  if (issues.length) return { issues }

  const versions = [...new Set([...usedReferences.values()].map(ref => `${ref.sourceId}@${ref.sourceVersion}`))]
  const providers = [...new Set([...usedReferences.values()].map(ref => ref.sourceName || '食材营养数据库'))]
  const source = `按实际可食克重合计整份估算，待人工复核；${providers.join('、')}；${versions.join('；')}`
  if (source.length > 300) return { issues: [{ code: 'TOO_MANY_SOURCE_VERSIONS', message: '来源版本过多，请拆分配方审核' }] }
  const draft = {
    version: 1, recipeFingerprint: recipeNutritionFingerprint(recipe), status: 'pending',
    portion: { label: '整份熟成品（可食部分，待人工复核）', grams: cookedGrams, servings },
    nutrition: { ...Object.fromEntries(NUTRIENTS.map(key => [key, round(totals[key])])), estimated: true, source },
    ingredients: calculatedIngredients,
    assumptions: [
      '待人工复核：逐项确认参考食材的身份、部位、生熟状态与实际可食克重；本结果不是成品实测值。',
      '六项营养按食材每100克参考值与可食克重合计整份，未除以人数；没有自动换算个、瓣、毫升或适量。',
      '暂按所列可食原料全部留在成品中计算，未校正烹调损失、油脂沥出及弃汤；如有损失须补充实测或可追溯保留率后重新估算。',
      '熟成品克重由管理员填写；若填写的是估算熟重，须在下方记录估算依据并在采用前称重确认。',
      '待人工核对步骤中是否还有未列入原料清单的油、盐、调味品；未列项不代表其营养为0。',
      ...assumptions, ...exclusions
    ],
    computedAt
  }
  if (draft.assumptions.length > 30) return { issues: [{ code: 'TOO_MANY_ASSUMPTIONS', message: '复核说明和排除项超过30条，请拆分配方审核' }] }
  try { return { draft: normalizeNutritionDraft(draft) } } catch {
    return { issues: [{ code: 'INVALID_RESULT', message: '估算结果未通过草稿格式检查，请核对份量、来源和说明' }] }
  }
}
