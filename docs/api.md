# 后端 API

2026-10-25：`GET /api/admin/recipes` 额外返回当前菜谱列表的 `revision`；新增仅管理员可调用的 `GET /api/admin/recipes/readiness`，返回当前未删除菜谱的 `summary`、`enabledSummary`、逐道缺口 `items` 与 `catalogRevision`。上架口径只统计明确上架项，全部口径包含下架但不包含回收站或待完善菜名；两个接口版本不一致时后台要求刷新，不使用旧缺口筛选新目录。检查不修改菜谱、营养或人工复核状态，详见[资料复核](ingredient-and-nutrition-data.md)。

2026-10-18 菜谱目录新增可选 `cuisineGroup`（中华菜谱／其他菜谱，旧缺失值兼容中华），用户与管理员元数据同时返回 `cuisineGroups`。`GET /api/recipes` 可用 `cuisineGroup` 查询，非法分组返回400；同步快照与编辑、导入、导出保留该字段。`metadataFlags.browseOnly=true` 的辅助配方可浏览但不进入推荐。`servingsUnknown` 或 `servingsEstimated` 为真时详情 `portionScale=null`；有 `maxTime` 条件时排除 `cookingTimeUnknown` 或 `cookingTimeEstimated` 为真的菜谱。

联合去重后共456道、427道上架，中华373、其他83，其中12项辅助配方仅浏览；这是导入时快照，后续数量随后台状态变化。新增内容 `portion/nutrition` 均为 `null`，固定来源、许可和备份见[四个指定来源增补](requested-sources-catalog.md)。下文355道等旧批次数量为历史结果。

管理菜谱支持分类筛选与回收站。分类由管理页面根据既有来源分类、餐品类型、明确标签及荤素字段整理为荤菜、素菜、水产、主食、汤粥、早餐、甜品、饮品，可叠加关键词、菜系、荤素和上下架筛选；不把“蔬菜菜肴”来源目录直接等同于素食。

管理员接口新增：`GET /api/admin/recipes/trash` 读取回收站，`POST /api/admin/recipes/trash` 携带 `{ "ids": [1, 2] }` 将所选菜谱移入回收站，`POST /api/admin/recipes/restore` 用同样格式恢复。单项也可使用 `DELETE /api/admin/recipes/:id`。批量每次1～500个不重复正整数编号，事务中校验全部记录，任一不存在或状态冲突时整批不变。成功返回 `affected` 和 `ids`，并包含 `deleted` 或 `restored` 数量。

删除将菜谱下架并记录 `deleted_at`，从活动库、推荐、同步快照和公开详情中移除；不物理删除原菜谱、用户行为或用餐历史。管理员与用户的历史仍保留菜名，管理员行为明细有 `recipeDeleted` 标记。恢复保留原编号与内容，状态为已下架，需手动上架后才恢复推荐。回收站内同名菜仍保留名称与来源身份，增补脚本不会把它自动重新导入或复活。`/api/admin/stats` 的 `recipes` 是活动库数量，`deletedRecipes` 是回收站数量。

管理端逐条或批量删除均需确认，切换分类、搜索或视图会清空勾选。当前只提供可恢复删除；回收站不提供永久删除。模型请求等待期间若相关菜谱被删除或下架，返回404提示重新选择，不输出旧推荐或写入曝光。

基础地址：`http://127.0.0.1:3000`。JSON 请求使用 `Content-Type: application/json`。
除健康检查和登录，其余用户 API 均需要 `Authorization: Bearer <token>`。身份取自服务器会话，客户端传入的 `userId` 或 `openid` 不作为身份依据。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/health` | 服务状态、菜谱数量、模型配置、演示开关、`authMode` 与 `loginReady`；不返回密钥 |
| POST | `/api/auth/wechat` | `{code:wx.login取得的一次性凭证}`，服务器校验后返回 user、token、expiresAt、authMode |
| POST | `/api/auth/guest` | 仅 AUTH_MODE=guest 开启；`{credential:64位小写十六进制随机串}`，返回会话与30天过期时间 |
| GET | `/api/meta` | 用户鉴权后读取统一29项 `cuisines` 和过敏原；菜系与管理员元数据同名单 |
| GET | `/api/me` | 当前用户和偏好 |
| PUT | `/api/me/profile` | `{nickname:string}`，1～24字符，修改当前用户主动填写的展示昵称，不是获取微信昵称 |
| PUT | `/api/me/preferences` | 覆盖当前用户偏好 |
| DELETE | `/api/me` | 删除当前在线用户及其个人数据、会话 |
| GET | `/api/recipe-catalog` | 首页三种推荐与菜单共用的全部已上架菜谱快照，含版本号；需要用户登录，详见下文 |
| GET | `/api/recipes` | `keyword,cuisine,page,pageSize` 查询；不应用个人忌口，是全库浏览 |
| GET | `/api/recipes/:id` | 完整菜谱与当前用户反馈状态 |
| POST | `/api/recommendations` | `{filters,algorithm,limit}`；返回菜谱、原始分项/实际贡献、有效权重、推荐原因、实际算法及过滤诊断；正常记录曝光 |
| POST | `/api/recommendations/unified` | 首页随机、喜好、减脂期共用入口；执行账号与本次条件的硬筛选后按模式推荐 |
| POST | `/api/recommendations/compare` | `{source,filters?,limit?,seed?,scenario?,feedback?}`；当前账号的四算法只读对比，教学或真实数据，不记录曝光 |
| POST | `/api/behaviors` | `{recipeId,type,value,eventId}`；同一用户同一事件号幂等 |
| GET | `/api/me/library` | 当前收藏、屏蔽及最近100次制作记录 |
| POST | `/api/ai/parse` | `{message}`；返回已校验的 filters、解析来源和当前账号偏好供确认，不保存问答或曝光 |
| POST | `/api/ai/recommend` | `{message,recipeId?,confirmedFilters?}`；传菜谱编号则问该菜做法，否则使用确认条件或自动解析后推荐 |
| GET | `/api/ai/messages` | 最近20条问答消息 |

偏好示例：`{ "cuisines":["粤菜"], "maxSpicy":0, "dietType":"不限", "allergies":["花生"], "people":2, "avoidDays":3 }`。

即时约束：`maxSpicy`、`maxTime`、`people`、`cuisine`、`dietType`、`ingredients`、`excludeIngredients`。指定现有食材时为“至少包含一种”，并非只需这些食材；人数用于份量提醒，菜谱不会因人数多而被排除。

算法选项：`hybrid`（默认）、`usercf`、`popularity`、`random`。返回 `algorithm` 可能为 `Content-ColdStart` 或 `Popularity-Fallback`，表示数据条件不足后的实际策略。`demoData` 标识是否允许模拟群体参与。

推荐结果的 `weights` 表示当前策略真正生效的权重。每个菜谱的 `components` 为未加权的 cf/content/ingredientFit/popularity/random；`contributions` 为对应分项乘权重，求和与 `score` 的差仅为显示精度。`evidence` 只包含聚合支持数量、匹配食材及内容相似度，不包含相似用户身份。`diagnostics.exclusions` 按首个不满足条件的原因互斥计数，可加总为排除数量。

### 四算法比较与需求确认

`/api/recommendations/compare` 的 `source` 为 `sandbox` 或 `real`（默认）；`limit` 为1～10（默认5），`seed` 为0～2147483647（默认2026）。四种算法共享目录、行为、偏好、约束与一次时间快照，随机基线使用固定种子。响应包含 `columns`、`dataLabel`、`warning`、`synthetic`、`snapshotAt` 和实际算法诊断。

教学请求示例：`{ "source":"sandbox", "scenario":"warm", "feedback":[{"recipeId":29,"type":"favorite","value":1}] }`。场景为 warm 或 cold；反馈数组最多50项，仅接受已存在的教学菜谱和 favorite/dislike 的0或1、rate 的1～5。使用内存中独立教学目录与合成行为，不创建模拟账号、不修改菜谱、不记录曝光或问答。首次调用前的登录仍按普通登录流程处理。

真实请求示例：`{ "source":"real", "filters":{"maxTime":30} }`。只使用当前会话账号，不采纳客户端 `userId`；无论 `DEMO_DATA` 配置如何，都排除模拟用户。微信模式只使用当前AppID的微信行为。真实比较不接受 `scenario` 或 `feedback`，也不会写入反馈。小程序若主动收藏/评分/不喜欢，须另调用 `/api/behaviors`。

`/api/ai/parse` 只供预览和修改。确认后将编辑后的 `confirmedFilters` 传给 `/api/ai/recommend`，后端直接校验并使用这组即时条件，不再从原始文本覆盖它；已保存的辣度、饮食与过敏原硬约束仍执行。解析和推荐共用每账号每分钟8次的AI请求限流。解析等待模型期间若注销或会话撤销，不返回结果或偏好，也不保存日志。没有确认条件时保留原自动解析接口，指定 `recipeId` 时仍是菜谱问答。

行为：`view`、`cook` 值为1；`favorite`、`dislike` 使用0/1撤销或启用；`rate` 使用1～5。相同 `eventId` 若改变菜谱、类型或值会返回409。

### 首页与菜单统一菜谱快照

`GET /api/recipe-catalog` 仍需有效普通用户会话，未登录返回401。响应为 `{items,count,revision,source:"backend",fetchedAt}`：`items` 包含当前全部 `enabled=true` 菜谱，不按用户偏好分页或排序；`revision` 是返回菜谱内容的 SHA-256，编辑、上架或下架均会改变快照内容。每条保留完整 `ingredients`、`steps`、`preparations`、`notes`、来源链接与已录入的份量/营养字段；省略重复的 Markdown 原文 `sourceText`，原文仍可通过正常详情接口获取。后台是唯一活动菜谱源，首页三种推荐和菜单使用相同快照；菜单的搜索和分页在客户端展示层完成，页面只读。新增、编辑和上下架通过管理员接口完成。返回空 `items` 是有效的后台空库。

首页或菜单首次需用户点击“连接菜谱库”并同意现有登录及数据说明；之后只在已有当前版本同意记录、有效缓存会话且未要求重新连接时自动拉取。该 GET 不上传首页本地口味、收藏、历史或身高体重等资料，也不记录推荐曝光。

日常推荐统一在首页三个模式发起 `POST /api/recommendations/unified`。首页口味、食材、菜系、忌口及本餐条件作为当次推荐条件发给后端，不自动改写账号长期偏好；账号已有忌口与请求忌口共同生效。减脂只传本餐营养阈值，不传身高、体重等身体原始资料。无会话或网络失败时客户端可使用当前服务的缓存规则并显示本机来源；服务端明确无候选时不得回退放宽，登录失效或服务切换时中止旧请求。

收藏与“不想吃”复用 `/api/behaviors`，连接时同步当前账号状态；离线待发送状态按服务地址和账号归属隔离，只向原账号补发这两类状态。离线制作仅保存在本机历史，不自动补发。菜单是唯一全库浏览搜索页面；旧推荐页只兼容路由，不再发送推荐或浏览请求。

统一推荐请求示例：

```json
{
  "mode": "preference",
  "candidateIds": [1, 2],
  "localPreferences": {
    "tastes": ["清淡"],
    "ingredients": ["番茄"],
    "cuisines": [],
    "excludeIngredients": ["花生"]
  },
  "weightedFeedback": true,
  "avoidRecentDays": 3
}
```

`mode` 仅接受 `random`、`preference`、`fat-loss`。`candidateIds` 为最多5000个不重复正整数编号，只能缩小服务端当前已上架候选，不能绕过账号忌口、屏蔽或近期制作约束；`excludeId` 可排除当前菜谱。可选 `localFavoriteIds` 与 `localDislikeCounts` 提供当前来源的本机反馈。减脂模式必须额外提交完整 `nutritionRules`：`maxEnergyKcal`、`minProteinG`、`minFiberG`、`maxSodiumMg`，均为每人本餐数值。服务端重新按真实份量计算，不接收客户端自报营养替代菜谱资料。

响应的 `item` 为单道菜谱或 `null`，另有 `algorithm`、`reason`、`scoreRows`、`notice`、`neighborCount`、`candidateCount`、`coldStart`；无候选不记录曝光，有结果记录本次实际算法。随机模式展示抽选权重，喜好展示实际偏好和在线贡献，减脂展示营养分；分数不是喜欢概率。首页不把该接口描述成大模型生成菜谱。

客户端按服务地址隔离缓存，菜谱映射为 `recipe:后台编号`，不与旧本地100项数字编号合并。新用餐记录同时保存 `catalogBase`，近期回避和历史偏好按当前服务地址过滤，避免不同后台同号菜串用。完整快照按 UTF-8 大小分块，每块不超过500 KiB；内容总量上限8 MiB，并受微信实际可用存储限制。所有分块写完才发布新索引；写入失败保留上次完整快照，成功后仅删除同地址旧快照分块。缺块、版本不符或数据损坏的快照不会混合读取。切换地址、忘记会话后的迟到请求不得写回快照。清理本机数据时一并清理菜谱缓存索引和分块，缓存不作为可编辑或备份恢复的本地菜单源。

### 家庭膳食与食材生命周期

以下接口均要求普通用户会话，服务端按账号所属家庭隔离数据；家庭成员档案的新增、修改和删除仅限家庭管理员。库存、菜单和采购操作允许已加入家庭的成员协作。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET / POST | `/api/family/dashboard` / `/api/family` | 读取家庭总览或创建家庭；总览含提醒、库存、菜单、采购和统计 |
| POST | `/api/family/join` | 使用邀请码加入家庭 |
| DELETE | `/api/family/membership` | 退出家庭；管理员自动移交给最早加入者，独户则级联解散 |
| POST / PUT / DELETE | `/api/family/members`、`/api/family/members/:id` | 新增、修改或删除成员健康档案 |
| GET | `/api/family/recommendations` | 汇总所有成员过敏原作为硬约束，结合健康标签、库存与临期食材排序 |
| POST | `/api/family/weekly-plan/preview` | 按开始日期、天数（最多7天）和每餐人数生成一周三餐预览；硬过滤家庭过敏原，优先临期食材并控制周内重复 |
| POST | `/api/family/weekly-plan/apply` | 采用预览中的菜单项；逐项校验日期、餐次、菜谱上架状态和家庭忌口，已存在的餐次自动跳过 |
| POST / PUT | `/api/pantry/items`、`/api/pantry/items/:id` | 批次入库或盘点；支持生产、采购、到期日期、位置和库存预警线 |
| POST | `/api/pantry/items/:id/use` | 按实际数量登记食用或废弃；过期批次不能登记食用 |
| POST / DELETE | `/api/meal-plans`、`/api/meal-plans/:id` | 安排或移除尚未执行的家庭菜单 |
| GET | `/api/meal-plans/:id/deductions` | 按菜谱份数预览名称、数量和单位均可可靠匹配的先进先出库存扣减 |
| POST | `/api/meal-plans/:id/complete` | 原子完成菜单、扣减预览批次并记录制作；库存变化时返回409要求重新预览 |
| POST | `/api/shopping-list/generate` | 按日期范围从菜单生成缺货采购项，已过期库存不计为可用 |
| POST / PUT / DELETE | `/api/shopping-list/items`、`/api/shopping-list/items/:id` | 新增、更新或删除尚未入库的采购项 |
| POST | `/api/shopping-list/items/:id/purchase` | 将采购项一次性转为库存批次，重复入库返回409 |

自动扣减只处理能从菜谱原文解析出明确数值单位、且库存名称与单位类别均匹配的部分；未匹配食材随预览返回，须按实际用量手工登记。健康标签只影响有可靠营养资料的排序说明，不能替代医疗建议；过敏原始终作为硬约束。缺失营养保持未知，不在统计中补零。

账号注销会先执行同一家庭退出逻辑，避免留下没有管理员的家庭；有其他协作者时自动移交管理员，独户注销时解散家庭并由外键级联清理家庭生命周期数据。

网络失败时，菜单可浏览当前地址上次成功的后台快照；存在账号或连接历史时，首页须在本次使用已核对账号饮食限制后才允许离线推荐，否则提示联网并暂停推荐及配餐，不新缓存过敏资料。离线期间无法获知服务器下架变更；成功同步会替换候选。无缓存、空库、营养不足或登录失效均不回退旧100项；营养缺失保持 `null`。

旧版 `customFoods`、`builtInOverrides`、`excludedFoods` 等本机资料只为旧版备份兼容保留，不自动上传、不参与首页或菜单。设置页本机收藏、降权和手动记录的菜品查找改用统一快照；历史手账保留原记录内容，不按同号或模糊菜名自动迁移。客户端收口不重新导入数据，后续菜系回填保留编号与上下架状态。2026-10-15 维基教科书开放源增补后，实际数据库为355道、已上架325道；实际返回数量随后台维护变化，见[增补说明](wikibooks-catalog.md)。

管理员使用独立 `ADMIN_TOKEN`，至少9个字符；用户会话不能访问管理 API：

管理员可通过 `GET /api/admin/nutrition-references` 读取固定食材参考，以及 `POST /api/admin/recipes/:id/nutrition-estimate` 按逐项可食克重、熟重和份数预览估算。预览不写数据库；复核后通过已有菜谱保存接口采用，保留估算及来源。字段和边界见[食材与营养资料说明](ingredient-and-nutrition-data.md)。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/admin/meta` | 管理员鉴权后返回 `{cuisines:[...]}`，与用户 `/api/meta` 使用同一份29项菜系名单 |
| GET | `/api/admin/stats` | 实际访客、模拟用户、事件和推荐曝光计数 |
| GET | `/api/admin/users` | `keyword,type,page,pageSize` 搜索与分页；type 为 real（默认非模拟）、wechat、guest、demo 或 all |
| GET | `/api/admin/users/:id` | 只读账号资料、偏好、推荐曝光计数、分页菜谱反馈；page/pageSize 作用于反馈，默认每页20条，最大100条 |
| GET / POST | `/api/admin/recipes` | 活动菜谱 / 新增 |
| PUT | `/api/admin/recipes/:id` | 编辑，不修改上下架状态 |
| PUT | `/api/admin/recipes/:id/status` | `{enabled:boolean}` |
| POST | `/api/admin/import` | `{items:[...]}`，事务批量导入 |
| POST | `/api/admin/experiments/compare` | 教学沙盒或真实账号只读比较；真实模式须明确 source=real 并传非模拟 userId，不能替用户提交反馈 |

所有小程序登录及 `/api/me`、昵称更新响应中的 `role` 固定为 `user`。这个字段用于说明身份，实际权限仍取决于服务端验证；不会根据客户端上传的 `role`、`isAdmin` 或 `userId` 提升权限。管理员口令不能代替普通用户会话调用个人接口。

### 待完善菜名

仅获菜名文字展示授权的美食天下条目保存在同一数据库的独立待完善表，不进入用户菜谱、同步快照或推荐；`/api/admin/stats` 另返回 `pendingRecipeNames`。以下接口均需管理员鉴权，JSON请求体上限512000字节：

- `GET /api/admin/recipe-names` 返回 `{items,count}`，仅含待完善项；每条为 `{id,name,sourceUrl,sourceName,createdAt}`。
- `POST /api/admin/recipe-names/import` 接收 `{items:[{name,sourceUrl}]}`，每次1～500项，条目只允许这两个字段；返回201及 `{imported,skipped,ids}`。规范化名称或来源重复项跳过，含已忽略、已完善、下架及回收站记录；接口不自动备份。
- `DELETE /api/admin/recipe-names/:id` 将条目标为忽略，返回 `{ok:true}`，不永久删除；已忽略可重复调用，已完善返回409，后续复导不复活。
- `POST /api/admin/recipe-names/:id/recipe` 接收管理员独立录入的完整菜谱，不能修改候选名称，拒绝 `sourceText`；通过校验后事务创建正式菜谱并标记候选已完善，返回201及 `{id}`。来源身份及仅菜名授权范围由服务器固定写入，食材、做法不标为原站配方。同名正式菜谱或已处理候选返回409，不存在返回404。

来源链接仅支持 `https://home.meishichina.com/recipe-数字.html`，不接受附加参数；名称须为1～60字符纯文本。预览、清单摘要校验与备份属于独立CLI流程，见[授权菜名导入说明](meishichina-names.md)。营养缺失保持空值，不能据菜名填造数据。

### 菜系元数据、分面统计与依据

当前统一菜系名单有29项，来自 `server/src/cuisines.js`，含八大菜系、其他地域风味、家常菜和“待确认”。用户API和管理员API共享该名单；后台管理筛选、表单和推荐实验室动态读取 `/api/admin/meta`，不能另写固定八大菜系列表。管理员元数据仍需 `ADMIN_TOKEN`，普通用户会话不能读取。

管理页面的 `cuisineCounts(items,filters,cuisines)` 根据当前活动库或回收站、关键词、品类、荤素和上下架状态计算数量，忽略已选菜系本身。下拉文本可显示“粤菜 · 12道”，其 `value` 和请求字段仍为“粤菜”。当前选择即使为0道也保留，不自动切换到全部；品类如荤菜、主食与地域菜系分别筛选。实验室使用同一菜系枚举，但不借用管理库数量冒充其独立沙盒数量。

菜谱可包含 `cuisineEvidence`（最多1000字符）和 `metadataFlags.cuisineReviewStatus`：`source-explicit` 表示标题/简介明确记载单一地域，`general-home-style` 表示原文只说泛家常，`pending` 表示依据不足、跨区域或冲突，`manual` 表示管理员直接修改后保存。来源推断可有 `cuisineInferred=true`，不是人工或权威核验标记。后台用独立依据文字和状态标签展示，不将完整 `sourceText` 拼入这段依据。

管理员 `PUT /api/admin/recipes/:id` 实际更改 `cuisine` 后，服务器设置 `metadataFlags.cuisineInferred=false`、`cuisineReviewStatus="manual"`，并记录管理员指定依据；更新其他字段时保留现有菜系依据。原文整理只使用标题/简介的明确声明，不根据食材、辣度或烹饪方式猜测地域归属，也不把缺少归属的菜谱统归家常菜。

`node server/scripts/repair-recipe-cuisines.mjs` 默认只读预览；显式 `--apply` 先创建并校验SQLite备份，再事务回填匹配固定版本、仍是旧占位且未复核的来源记录。此次范围为旧增补265条，旧32条自编/人工记录不处理；任何已复核、人工修改或来源版本不同的记录跳过。回填保留编号、食材、步骤、营养、上下架及删除状态和用户历史，不重新导入菜谱。

2026-10-15 菜系回填历史快照：实际回填265条，其中 `source-explicit=89`、`general-home-style=109`、`pending=67`；原32条未修改。当时全库297条、上架267条，其中家常菜113条、待确认67条，历史地域分布见[数据规范](data-format.md)。二次计划为0条、完整性检查为 `ok`；结果报告为 `server/data/cuisine-repair-latest.json`。这些数量以及 HowToCook 277条构建目录的97/112/68来源状态分布均不能用作维基教科书增补后355条数据库的当前分布。

管理后台可编辑完整食材与步骤、`preparations`（备料/工具）、`notes`（附加说明）、HTTPS 原文链接 `sourceUrl` 与许可标识 `sourceLicense`。导入接口限制为整个 JSON 请求体不超过5 MiB、每批1～500条；同名冲突等任何记录错误使整批事务回滚。食材最多100项、每项300字符，步骤2～100项、每项2000字符；说明与准备各最多80项、每项2000字符。可选 `portion` 和 `nutrition` 使用整份总量口径，填写营养时必须同时有有效份量及完整六项非负数；字段与示例见[菜谱数据规范](data-format.md)。编辑合并保留未提交的来源字段，编辑原料/步骤/准备/说明会标记内容经过修改。

可选 `sourceLicenseUrl`（最多2000字符）、`sourceHistoryUrl`（最多2000字符）与 `sourceChanges`（最多1000字符）用于开放菜谱许可、贡献者历史及改编说明；前两个字段与 `sourceUrl` 非空时均须为有效 HTTPS URL。它们随详情、后台导出/编辑和批量菜谱快照保留。`sourceText` 是最多100000字符的原文审计记录，保留首尾和内部空白，不作 `trim` 或简繁改写；详情可返回，批量快照省略。维基教科书条目使用 CC BY-SA 4.0，并保留固定 `oldid`、贡献者历史及整理改编标记，改编菜谱内容继续同许可。

可选 `videoLinks` 为最多 5 条公开教程链接，每条含 `platform`、`title`、`url`，以及可选 `likeCount`、`commentCount`、`publishedAt`、`query`、`author`、`source`；链接域名限 `douyin.com` / `iesdouyin.com` / `bilibili.com` 且必须为 HTTPS。详情接口原样返回，后台编辑合并时保留；系统只保存公开分享链接与元信息，不下载或转存视频画面。

仓库增补命令 `node server/scripts/import-howtocook.mjs` 与管理接口不同：默认只预览，显式 `--apply` 才在创建并校验 SQLite 备份后只新增菜谱。已有菜名或固定来源标识一律跳过，不覆盖内容、编号或上下架状态。审核范围、固定来源版本与实际构建数量以 `server/catalog/howtocook/manifest.json` 为准；命令本次新增/跳过数量以其报告为准。

维基教科书增补命令 `node server/scripts/import-wikibooks.mjs` 使用相同的备份和事务新增流程，额外校验原文快照、固定修订与许可归因，按繁简及明确别名跳过同名或来源重复项（包括下架及回收站记录）。2026-10-15 实际从310候选构建64道，排除246页，跳过已有6道、新增58道，最终355道/325道上架；原297条及相关用户数据未改、二次拟新增0条、完整性检查为 `ok`。报告为 `server/data/wikibooks-import-latest.json`，命令与边界见[开放食谱导入说明](wikibooks-catalog.md)。

用户列表返回 `{items,total,page,pageSize}`；每个账号字段限定为 `id,nickname,createdAt,lastLoginAt,isDemo,loginType,behaviorCount`。详情返回 `{user,preference,recommendationCount,behaviors:{items,total,page,pageSize}}`。反馈只包含菜谱编号/名称/上下架状态、行为类型/值与时间，不暴露内部 eventId。撤销收藏记录仍计入累计反馈，不能把该计数当作当前收藏数。

管理员用户接口不返回 OpenID、AppID、设备凭据、会话令牌或这些凭据的哈希，也不返回微信密钥、手机号、头像或问答原文。账号删除后详情返回404、列表不再包含该账号。用户详情仅支持GET，未提供管理员修改或删除用户的接口。旧账号的 `lastLoginAt` 允许为null，表示升级后尚未再次登录。

用户请求在接收完整请求体后验证会话；账号注销或原会话撤销后，尚未结束的请求返回401，不能继续修改或查询后来重用同一编号的账号。大模型异步返回后也重新校验原会话，不把会话失效伪装成模型故障回退；已撤销请求不会保存问答或推荐曝光。

仅仍存在但已到期的会话返回 `{message,code:"SESSION_EXPIRED"}`；不存在或已撤销的会话返回 `{message,code:"SESSION_INVALID"}`。客户端遇到任一种401或发现本机会话已过期，均终止当前请求，须由用户主动重新登录，不自动重登或重放旧操作。主动登录成功后只执行用户新发起的操作，避免其他设备删除账号后旧请求重新创建账号并写入。菜单手动刷新可使用剩余不足60秒但尚未过期的会话；后台自动同步仍保留60秒余量。

错误通常为 `{message}`；用户会话失效的401额外返回上述白名单 `code`，不输出内部异常代码。400为格式错误、401为未认证、403为登录模式不允许、404为不存在、409为记录冲突、413为请求过大、415为类型错误、429为频率限制、502为微信上游异常、503为登录配置缺失或管理员入口未启用。500不返回内部堆栈或供应商密钥。

默认 AUTH_MODE=wechat。缺少微信配置返回503；微信凭证失效返回401，调用过频返回429，微信上游故障返回502。访客入口在微信模式返回403。旧访客会话、其他AppID的微信会话不能访问当前微信模式的用户接口。微信身份按(AppID, OpenID)映射，不接收客户端自报身份，不自动合并访客数据，不存储或返回session_key。

微信模式推荐默认仅使用当前AppID的非模拟微信用户行为，旧访客调试行为不混入；DEMO_DATA=true是显式演示例外，不用于真实用户实验。管理员口令仍仅用于受控开发环境；正式部署需加固管理权限并经安全审查。

## 减脂 AI

`POST /api/ai/nutrition` 使用普通用户会话，每分钟与其他 AI 请求共享次数限制。

- 身体描述识别：`{operation:'parseProfile',message:string,consent:true}`，描述1～800字；只允许这三项，不接受整份档案或历史。返回 `{mode,preview}`，预览须用户填入并保存，不写账号偏好、问答或曝光日志。
- 搭配解释：`{operation:'explainPlan',kind:'meal'|'day',meals:[{label,items:[{recipeId,portionScale}]}],targets:{dailyEnergyKcal,dailyProteinG,dailyFiberG,dailySodiumMg},localExcludeIngredients:[]}`。只允许当前库的正整数编号、0.5或1份；三餐不得重复。服务端重算营养，检查账号忌口、不喜欢、餐次、有效营养和预算，再让模型解释；不接受客户端自报营养。返回 `{mode,explanation,preview}`，模型无法替换菜品或数值。

`mode` 为 `model`、`rules` 或 `fallback`。模型等待期账号失效返回401，菜谱或限制改变返回409；旧结果不会回填。新增和修改人工营养资料须传请求级 `nutritionReviewConfirmed:true`；配方或份量变化且未复核时旧营养失效，编辑成功响应的 `nutritionInvalidated:true` 用于提示管理员。创建、批量导入、待完善菜名转菜谱和编辑均遵守相同规则。该确认不作为菜谱内容字段保存。
