# 菜谱数据规范

2026-10-18 联合开放来源增补后的运行库快照为456道、427道上架，中华373、其他83，其中12项辅助配方只供浏览。下文355道等旧批次数量是历史结果；来源、备份与去重见[四个指定来源增补](requested-sources-catalog.md)。

可选 `cuisineGroup` 为“中华菜谱／其他菜谱”，旧缺失值兼容为中华；分组不替代菜系或荤素品类。`metadataFlags.browseOnly=true` 表示仅供浏览的辅助配方，不参与选餐。`servingsUnknown` 或 `servingsEstimated` 为真时不缩放配方，详情 `portionScale=null`，人数显示待核对。`cookingTimeUnknown` 显示待核对，`cookingTimeEstimated` 可显示预计值，但有 `maxTime` 条件时均排除；管理员核实并修改数值后清除对应未知与估计标记。营养仍以复核后的完整 `portion/nutrition` 为准。

后台“导出示例”可下载当前表单的数据，再按相同结构整理导入。管理导入接口每次接受1～500道，整个JSON请求体不超过5 MiB；名称不可重复，任一记录失败整批回滚，不会覆盖已有记录。导入完成后可逐条编辑、下架。已有数据库不会因更新代码而自动重新导入。

只有名称的条目使用单独的[待完善菜名流程](meishichina-names.md)，不使用本节完整菜谱导入格式。美食天下本批仅获菜名文字展示授权，不含食材、步骤、图片或营养；171项去重后167项进入同一SQLite v5数据库的 `recipe_name_candidates` 表，不计入355道完整菜谱，也不进入推荐。候选只接收 `name`、`sourceUrl`，由管理员独立补齐完整信息后才创建正式菜谱；来源范围必须保留，不能标成原站完整菜谱或公共开放许可。

```json
{
  "items": [
    {
      "name": "蒜香西兰花",
      "cuisine": "家常菜",
      "description": "蒜香清爽的家常蔬菜。",
      "emoji": "🥦",
      "spicyLevel": 0,
      "dietType": "纯素",
      "cookingTime": 15,
      "servings": 2,
      "difficulty": "简单",
      "ingredients": ["西兰花300克", "蒜15克", "盐2克", "食用油10毫升"],
      "steps": ["西兰花切小朵洗净，蒜切末", "西兰花入沸水焯至断生", "蒜末炒香，加入西兰花炒至熟透", "加盐炒匀出锅"],
      "preparations": ["准备炒锅和漏勺"],
      "notes": ["焯水和翻炒时间按食材大小调整"],
      "videoLinks": [
        {
          "platform": "抖音",
          "title": "示例教程标题",
          "url": "https://www.iesdouyin.com/share/video/示例",
          "likeCount": 1234,
          "commentCount": 56,
          "publishedAt": "2026年1月1日12时0分",
          "query": "示例菜名 做法 教程",
          "source": "douyin-search"
        }
      ],
      "mealRole": "菜肴",
      "tastes": ["蒜香", "清淡"],
      "tags": ["快手", "蔬菜"],
      "allergens": [],
      "portion": null,
      "nutrition": null,
      "source": "自编示例，录入后请复核份量及过敏原"
    }
  ]
}
```

枚举：

- 菜系：通过管理员 `GET /api/admin/meta` 或用户 `GET /api/meta` 获取同一份29项 `cuisines`，含八大菜系、京菜/沪菜等其他地域风味、家常菜和“待确认”。以后以API响应为准，不另写固定八大菜系列表。
- 饮食类型：荤食、蛋奶素、纯素。蛋奶素筛选可包含纯素菜谱。
- 辣度：0不辣、1微辣、2中辣、3较辣。
- 难度：简单、中等、较难。
- 过敏原：花生、坚果、大豆、小麦、鸡蛋、乳制品、鱼类、甲壳类、贝类、芝麻。

`allergens` 为空表示未标注，不能作为“绝不过敏”的声明。调味品中的小麦、大豆等也应检查。图片未包含在当前结构中。不要直接搬运未授权网站的菜谱图片或长段文字。

## 完整食材、步骤与来源

- `ingredients`：1～100项，每项最多300字符；保留食材名称、用量和原文条件，不为不明确用量编造克数。
- `steps`：2～100项，每项最多2000字符；按原顺序保留制作流程，不截断长步骤或把替代版本全部串成必做流程。
- `preparations`、`notes`：可选字符串数组，各最多80项、每项2000字符，分别保存备料/工具和附加说明。后台编辑器可直接修改。
- `source`：简短来源说明，最多200字符；`sourceUrl` 为可选HTTPS原文链接，最多2000字符；`sourceLicense` 为许可标识，最多100字符。后台可编辑链接和许可，保留逐条溯源。
- `sourceLicenseUrl`、`sourceHistoryUrl`：可选许可及贡献者历史链接，各最多2000字符，与 `sourceUrl` 一样，非空时必须是有效 HTTPS URL；`sourceChanges` 为可选改编说明，最多1000字符。开放来源的归因、许可与改编声明需随详情、后台导出和批量同步保留。
- `videoLinks`：可选数组，最多 5 条公开教程链接；每条含 `platform`、`title`、`url`，可选 `likeCount`、`commentCount`、`publishedAt`、`query`、`author`、`source`。链接域名限 `douyin.com` / `iesdouyin.com` / `bilibili.com` 且为 HTTPS；只保存公开分享链接与检索元信息，不下载、不转存视频画面。
- `sourceText`：可选来源原文（Markdown或维基文本等），最多100000字符；保留原文首尾及内部空白，不做 `trim`、简繁转换或表单整理。详情接口可返回，首页与菜单共用的批量菜谱快照会省略。`sourcePath`、`sourceRevision`、`sourceIdentity` 和 `sourceCategory` 用于固定版本溯源和增补去重，不是营养实测依据。
- `mealRole` 可为主食、菜肴、汤品、甜品、饮品；`tastes`、`mealTimes`、`ingredientNames` 可补充推荐标签。来源推断或缺省人数/时间等标记保存在 `metadataFlags`，不能冒充专业审核结果。
- `cuisineEvidence`：可选菜系依据，最多1000字符，保存明确原文引用或待确认原因。`metadataFlags.cuisineReviewStatus` 可为 `source-explicit`、`general-home-style`、`pending`、`manual`；`cuisineInferred` 布尔标记表示自动来源整理，不能当作人工确认。

已有来源字段未在编辑请求中提交时会保留；修改食材、步骤、准备或说明后标记内容经过修改，避免把管理员修订内容描述为未经改动的原文。`enabled` 由独立上下架接口控制，编辑资料不会自动改变状态。

## 菜系与归属依据

荤菜、素菜、水产、主食等是品类；川菜、粤菜、待确认等是另一维度的菜系归属。后台菜系下拉带当前活动库/回收站和其他筛选下的数量，但保存和请求只传真实枚举值，例如“粤菜”，不传带数量的显示文字。某项数量变为0时保留当前选择，不自动改成全部。

固定来源菜谱仅从标题和简介整理明确的地域声明：`source-explicit` 表示原文清楚记载一个地域风格；原文仅说泛家常时为 `general-home-style`，可保留家常菜；无地域依据、多个归属冲突或跨地域描述时为 `pending`，保存“待确认”及原因。食材产地、步骤里引用的其他菜谱、辣椒或“爆炒”等做法都不能据此确定菜系。来源记载是可追溯线索，不等于人工或权威认定。

管理员直接更改 `cuisine` 并保存后，服务器将其标为 `manual`、`cuisineInferred=false`，记录管理员指定依据；后续自动回填会跳过，不能覆盖这次人工修改。修改其他菜品资料不清空原依据。后台只读展示这段依据，不需要展开整篇原文。

## 可选份量与营养

营养不知道时省略或填 `null`。仅有菜名、整锅卡路里或模糊份量不能补成每人份营养；后台原菜谱不会自动套用同名本地示例的估算值。

营养存在时必须提供有效的对应份量，并一次填齐六项非负数：

```json
{
  "portion": { "label": "整盘，供2人分食", "grams": 500, "servings": 2 },
  "nutrition": {
    "energyKcal": 300,
    "proteinG": 20,
    "fatG": 10,
    "carbsG": 32,
    "fiberG": 8,
    "sodiumMg": 800,
    "estimated": true,
    "source": "仅用于说明字段口径的示例数值，非上方菜谱营养"
  }
}
```

`grams` 为整份可食重量，`servings` 是营养对应份数，均须大于0；六项分别为千卡、蛋白质克、脂肪克、碳水克、纤维克、钠毫克。数值是整份总量，展示及筛选除以 `portion.servings` 换算每人份，不能填每100克数值后再按整份使用。与烹饪人数提醒字段 `servings` 应保持一致的配方口径；营养计算明确采用 `portion.servings`。营养来源应说明依据，`estimated` 默认true；有数据不等于已核验。

后台支持直接录入这些字段；缺少有效份量或任一营养项的菜谱不进入首页减脂推荐，但仍可用于随机和喜好推荐。首页显示待完善数量，已连接后的营养补充需在后台保存并同步。

## HowToCook固定版本增补

本项目保留初始32道自编教学菜谱，供新数据库初始化和独立教学测试。额外菜谱来自许可明确的HowToCook固定版本，覆盖清单中列出的中国家常/地方菜、水产、主食、汤粥、早餐和部分中式甜品饮品；不宣称全国全部菜谱，也不按未经核验的名称推定八大菜系覆盖。

源文件、许可、来源版本和构建详情位于 `server/catalog/howtocook/`。以[manifest.json](../server/catalog/howtocook/manifest.json)中的 `recipeCount`、分类、排除项和警告为准，`recipes.json` 是可导入数据，`raw/` 保留来源原文供核对；没有下载或导入图片。增补记录保留完整用量与制作信息，尚未核验统一营养，因此 `nutrition` 为 `null`。

在项目根目录执行：

```powershell
# 默认只预览，不改数据库
node server/scripts/import-howtocook.mjs

# 确认预览后执行：先创建并校验备份，再事务新增
node server/scripts/import-howtocook.mjs --apply
```

也可加 `--database=server/data/recipes.db` 指定项目内已存在数据库。数据库必须位于本项目内且已存在，不能借此命令创建或改写项目外文件。实际新增、跳过和已有数量以本次命令输出为准，构建清单数量不等于当前已上架数量。

增补按规范化菜名或固定 `sourceIdentity` 去重：已存在记录一律跳过，不覆盖其编号、内容、反馈或上下架状态。`--apply` 有新增时先通过SQLite在线快照创建并校验 `server/data/backups/` 下备份，再重新检查并新增；错误回滚。重复执行应新增0条。不要用直接替换数据库文件或重置种子的方式扩库。

2026-10-15 HowToCook 首批增补历史结果：277条候选中跳过12道已有同名菜，新增265道；当时数据库共297道、已上架267道。原32道编号、内容、上下架状态保持不变，复导新增0条，SQLite完整性检查通过。此次备份文件为 `server/data/backups/before-howtocook-2026-10-15T14-07-04-765Z-efd375467a.db`；这是后续维基教科书增补前的快照，当前总量见下节。

早期265条新增来源记录的占位菜系通过独立命令回填，不靠重新导入覆盖：

```powershell
# 默认dry-run，列出拟修改记录和依据
node server/scripts/repair-recipe-cuisines.mjs

# 先建立并校验SQLite备份，再事务回填
node server/scripts/repair-recipe-cuisines.mjs --apply
```

可加 `--database=server/data/recipes.db` 指定项目内已存在数据库。仅处理固定来源版本、仍为旧占位、`cuisineInferred=true` 且没有复核状态的记录；旧32条自编/人工菜谱、其他版本、已复核或人工更改记录均跳过。回填只更新菜系及相应依据/说明，编号、原料步骤、份量营养、上下架/删除状态和用户历史保留。重复执行应没有新的回填；备份及报告保存在 `server/data/backups/`。

2026-10-15 菜系回填历史结果：实际回填265道，其中来源明确记载 `source-explicit` 89道、泛家常 `general-home-style` 109道、待确认 `pending` 67道。原32道完全保留，其他菜品资料及相关用户数据数量不变；当时数据库共297道、已上架267道。二次计划拟回填0道，SQLite完整性检查为 `ok`。报告为 `server/data/cuisine-repair-latest.json`，本次备份为 `server/data/backups/before-cuisine-repair-2026-10-15T15-08-53-446Z-4480c64821.db`。

仅上述回填完成时297道数据库的历史菜系分布为：家常菜113、待确认67、粤菜25、川菜23、湘菜13、鲁菜10、东北菜6、闽菜6、浙菜4、桂菜4、陕菜4、沪菜4、苏菜3、徽菜3、京菜2、黔菜2、港澳风味2、台湾风味1、晋菜1、新疆菜1、客家风味1、豫菜1、鄂菜1。津菜、赣菜、冀菜、滇菜、琼菜、西北风味在该快照中均为0；零值仍属于29项合法枚举，不从下拉删除。这不是维基教科书增补后355道全库的地域分布，当前数量须读取后台统计。

构建清单是另一统计范围：277道候选的来源状态为97道 `source-explicit`、112道 `general-home-style`、68道 `pending`，详见 `manifest.json` 的 `cuisineReviewStatusCounts`。其中12道同名候选未覆盖已有记录，因此目录统计不等于实际回填265道或数据库297道的分布；后续维护后的当前数量以后台及最新报告为准。

## 维基教科书开放源增补

原文与构建素材位于 `server/catalog/wikibooks/`。每条以 `Wikibooks:zh:<pageid>` 作为来源身份，`sourceRevision` 固定到具体修订，`sourceUrl` 使用 `oldid`，保留贡献者、历史和 CC BY-SA 4.0 许可链接以及 `sourceChanges` 改编说明；结构化改编的菜谱内容继续采用相同许可。原文、繁简显示副本与构建分别记录摘要，不下载图片，不填造缺失的用量或流程。

2026-10-15 实际结果：310候选中64道符合完整中华食谱规则、246页排除；同名、繁简别名和来源去重跳过6道，新增58道，最终数据库 **355道、325道上架**。原297条逐行完全不变，用户相关数据计数不变，二次拟新增0条，完整性检查 `ok`。报告为 `server/data/wikibooks-import-latest.json`，备份为 `server/data/backups/before-wikibooks-2026-10-15T15-51-51-548Z-09db72bb02.db`。具体下载、OpenCC准备、审核与导入命令见[维基教科书增补说明](wikibooks-catalog.md)。

本批 `portion`、`nutrition` 均为 `null`，不参与减脂营养筛选。繁简归一化仅用于显示和去重，不改 `sourceText`；已有下架或回收站记录也参与去重，不重建或覆盖原编号与人工内容。

## 首页同步口径

后台已上架记录是唯一活动菜谱来源。首页和菜单点击“连接菜谱库”授权登录后，通过 `/api/recipe-catalog` 读取同一份完整快照；首页三种推荐按该快照本机计算，菜单仅提供分页、搜索和只读详情。活动菜谱及营养资料由管理员在浏览器后台编辑，保存后同步到小程序。

缓存按服务地址及版本分块，离线可读取当前地址上次成功快照；期间未知的下架变更要等联网同步后才能获知。尚未同步且没有可用缓存时显示连接空态，后台成功返回空库时也保持空候选。任何情况都不回退或拼入旧本地100项、自定义菜品、内置覆盖和排除记录，也不把旧100项无完整步骤的示例宣称为已并入后台。

旧版 `customFoods`、`builtInOverrides`、`excludedFoods` 等存储保留供旧版备份兼容，不自动上传、不参与活动目录或推荐。旧数字ID与后台编号不直接对应；历史手账保留菜名、分类、金额等记录快照。新历史保存 `catalogBase`，近期回避和历史偏好按当前后台来源过滤。本机收藏和降权通过统一快照查找，菜谱同步不表示本机反馈、在线收藏及账号资料已经自动合并。

清理本机数据时一并清理菜谱缓存索引和分块；备份中的旧菜品资料不会恢复成新的活动菜谱源。完整连接及边界见[三种推荐说明](local-recommendation.md)。统一来源不重新导入菜谱，后续菜系回填保留编号与上下架状态；2026-10-15 两批开放源导入后实际数据库为355道、已上架325道，后续数量以后台当前状态为准。
