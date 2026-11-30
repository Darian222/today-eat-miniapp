# 可追溯的配方营养估算参考

本目录是按原料可食克重计算的营养估算工具与来源记录，不是同名菜营养表。计算结果始终为待人工复核草稿。没有把六道候选缺失的数据补成有效值，也没有修改真实数据库。

## 来源与身份

`references.json` 现保存18条 USDA FoodData Central SR Legacy 食材。原有6条（红色成熟生番茄、颗粒白砂糖、通用瓶装水、生去皮去骨鸡胸肉、3.25%乳脂全脂牛奶〔未额外添加维生素A/D〕、普通餐桌盐）逐项保持原样。每条保留英文身份、生熟状态、FDC编号、每100克六项营养、每项来源证据、版本和原始响应文件的SHA-256。它们供管理员精确选择，未自动声称与现有菜谱原料完全相同。

官方来源：

- [USDA API Guide](https://fdc.nal.usda.gov/api-guide/)：数据属于CC0；官方明确允许DEMO_KEY用于初步探索，并限制30次/小时、50次/日。这里只使用了官方允许的探索访问，未搜索他人的密钥，未将访问凭据写入文件。
- [数据类型文档](https://fdc.nal.usda.gov/data-documentation/)：SR Legacy为2018年4月最终版；当前所取FDC记录的publicationDate为2019-04-01。没有声称这是新采样的实验实测。
- [官方下载目录](https://fdc.nal.usda.gov/download-datasets/)：提供SR Legacy 2018-04历史发布。

`raw/foods-sr-legacy.json` 为6个食材的官方完整响应，`download-manifest.json` 保留获取方式、官方文档、版本及完整性校验。原始搜索响应仅用于候选身份核对，不自动成为有效参考。来源中明确提供的0值可使用；缺失项不会补0。通用瓶装水的钠为2mg/100g，不能因为它是水就写成0。

### 2026-10-25补充：12条精确身份参考

新增：鲜生鸡蛋全蛋（不含壳）、干生长粒未强化白米、生土豆（肉与皮）、生胡萝卜、生带皮黄瓜、生洋葱、生大白菜（pe-tsai）、硫酸钙凝固的未烹调firm/regular豆腐各1条、生鲜猪里脊分离瘦肉、生去骨Select级牛里脊牛排分离瘦肉（表面脂肪修至0英寸）、沙拉或烹调用橄榄油。均不是对普通“中国大米”“豆腐”“猪肉”“牛肉”或“食用油”的泛化匹配；品种、部位、凝固剂、修脂、去皮和生熟状态不符时不能直接套用。

- 本次只发起6次食品API探索请求（4次搜索、2次批量身份/详情），另读取1次官方API规范文档，未使用私有Key。原始响应 `raw/foods-sr-legacy-20261025.json` 直接保存官方完整响应字节，包含12条最终选定记录；`download-manifest-20261025.json` 记录请求参数（不含凭据）、SHA-256、许可、版本、原6条对象校验和及被排除的身份不符候选。
- 12条均有来源明确给出的六项营养，单位分别为kcal、g、mg，未换算或填补缺失值。逐项证据保留来源nutrient编号、foodNutrient编号、数值、单位、推导说明与数据点数；来源没有推导说明时明确写“Not specified in source”，不冒称实测。数据版本仍是SR Legacy 2018-04最终版与FDC 2019-04-01发布日期，不是2026年新测量。
- 两种豆腐额外保存来源水分证据：firm为69.83g/100g、regular为84.55g/100g，均明确以硫酸钙凝固；来源未明确额外沥水/压榨状态，不作推断。不能自动等同南北豆腐、内酯豆腐、卤水豆腐、豆腐干或煎炸豆腐。
- 每100克可食部分的基准依据为[USDA SR Legacy原始说明](https://www.ars.usda.gov/ARSUserFiles/80400525/Data/SR-Legacy/SR-Legacy_Doc.pdf)第4.5节Table 6的`Nutr_Val`；并非每个鸡蛋、每杯米或每份成品。没有把个/毫升自动换为克，也没有修改任何现有菜谱、营养草稿或真实数据库。
- 本目录数据属于美国历史食物参考，不代替《中国食物成分表》，也不表示已经人工复核了菜谱配方。完整克重、整份熟成品重量、调味油盐和人工复核仍是生成/采用草稿的前提。

离线核验命令（项目根目录）：`node server/catalog/nutrition-reference/verify-supplement-20261025.mjs`。核验原6条对象未变、18条格式与原始文件哈希、新增72个营养数值及两条豆腐水分与原始响应完全一致；不请求网络，不读写数据库。

## 计算入口

`server/src/nutrition-estimation.js` 导出 `estimateRecipeNutrition({ recipe, references, measurements, excluded, cookedGrams, servings, assumptions, computedAt })`，成功返回 `{draft}`，不足则返回 `{issues}`。

- `references` 可传整个 `references.json` 或它的 `items` 数组。
- `measurements` 每项为 `{original,name,grams,referenceId}`。`original` 须逐字对应当前 `recipe.ingredients` 原料行；`name` 须为选中参考的 `name`；`grams` 为管理员确认的实际可食克重。没有自动把个、瓣、毫升、适量转成克。
- 配方每一条原料必须恰好测量或明确排除一次。`excluded` 每项为 `{original,category,reason}`，仅允许明确器具 `equipment`、原文明示不食用的工艺用水 `processing-medium`。油盐及未确定克重的可食原料不得排除。
- `cookedGrams` 是整份成品可食重量，独立于生料总重；若仅有估算熟重，必须在 `assumptions` 中说明依据，并在采用前称重确认。`servings` 是实际分餐人数，须填写。
- 六项营养按 `每100克参考值 × 可食克重 ÷ 100` 合计**整份**，没有除以人数。保留率暂为100%的估算假设明确写入草稿：有弃汤、沥油、不可食损失时需要补充依据后重新计算，不能当作实测营养。
- 所有原料、来源版本、原始原料行、排除原因和复核假设进入草稿。指纹绑定具体配方，不能挪用到同名菜。

`recipe.ingredients` 本身必须包含步骤中全部可食原料。工具不会从做法推断额外油盐及用量；管理员须在采用前逐项核对清单是否完整。

## 只读准备命令

在 `server` 目录运行 `node scripts/prepare-nutrition-estimates.mjs`，读取真实数据库但只写本目录的 `drafts.json` 与 `report.json`。默认审核 `review-candidates.json` 的6道候选，列出真实缺口；不强行生成完整草稿。

若已有实际测量，可传 `--measurements 文件路径`；文件结构为 `{items:[{recipeId,measurements,excluded,cookedGrams,servings,assumptions}]}`。还支持 `--database 路径` 和 `--output-dir 目录`。命令只读打开SQLite，不导入、不应用、不修改菜谱。

数据许可与署名：U.S. Department of Agriculture, Agricultural Research Service. FoodData Central, SR Legacy April 2018 (FDC publication 2019-04-01). [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)。
