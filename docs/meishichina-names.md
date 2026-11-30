# 美食天下授权菜名与待完善流程

用户确认的授权范围为“仅使用菜谱名称，仅使用文字，允许展示”。本批只保存菜名和原页面链接，不导入原站食材、做法、简介、图片或营养信息；该授权不等于公共开放许可，也不推定获得完整菜谱或商用授权。

## 本批结果与数据位置

2026-10-16 的名称清单共171项，跳过4个已有同名项，实际新增 **167个待完善菜名**。正式菜谱仍为355道，原355条记录逐行未变；导入时326道已上架，后续数量随管理员操作变化。重复预览拟新增0条，SQLite完整性检查为 `ok`。实际报告为 `server/data/meishichina-names-import-latest.json`。

待完善清单保存在原有 `server/data/recipes.db` 的 `recipe_name_candidates` 表中，数据库增量升级至版本5；没有创建另一套运行中的菜谱库。表内保留菜名、来源链接与身份、状态、创建/更新时间及完善后的菜谱编号。`pending`、`ignored`、`completed` 分别表示待完善、已忽略、已完善。只有正式 `recipes` 表中的已上架菜谱才进入用户目录和推荐，待完善菜名不计入完整菜谱数，也不参加首页三种推荐、在线推荐或用户同步快照。

名称清单与采集说明位于 [server/catalog/meishichina-names/](../server/catalog/meishichina-names/README.md)。其中 `names.json` 仅包含来源、`recipe-name-only` 范围标识及各条的 `name`、`sourceUrl`；`manifest.json` 保留列表请求记录、授权范围和清单字节 SHA-256。采集仅访问公开列表页，串行限速，不请求详情页，不保存原始HTML。

## 后台操作

后台桌面使用左侧导航，右侧菜谱列表在上、编辑区在下；窄屏自动改为顶部导航，内容仍上下排列。在菜谱内容库切换“待完善菜名”，可按名称搜索，逐条查看来源、完善或移除。

点击“完善”后，菜名与来源保持固定；食材、用量、简介、步骤及营养等从空白表单开始，由管理员独立录入。提交须通过与正式菜谱相同的完整性校验；保存成功后，新增正式菜谱并把候选标为 `completed`，两步在同一事务中完成。后续在活动菜谱中管理内容和上下架状态。来源说明会明确区分获授权的菜名和管理员录入的食材、做法，不将其表述为原站完整配方。

“移除”将候选标为 `ignored`，不物理删除记录；之后重复导入同一名称或来源不会使其重新出现。已有正式菜谱（含下架及回收站）也参与去重。已经完善的候选应在正式菜谱内容库中管理，不能继续从待完善接口移除或再次完善。

营养未知时保持 `null`，不能按菜名猜测或套用其他版本数值。缺少有效份量及完整六项营养的正式菜谱仍不进入减脂推荐。菜系缺少依据时使用“待确认”，不要依据菜名、辣度或食材猜归属。字段口径见[菜谱数据规范](data-format.md)。

## 预览与导入命令

在项目根目录执行，默认仅只读预览，不迁移数据库、不插入记录：

```powershell
node server/scripts/import-meishichina-names.mjs
```

显式执行后先创建并校验SQLite在线备份，再增量迁移并事务新增：

```powershell
node server/scripts/import-meishichina-names.mjs --apply
```

可添加 `--database=server/data/recipes.db` 指定项目内已存在的数据库。命令校验清单的授权范围、摘要和字段白名单，每批1～500项，只接受菜名与规范化来源链接；不会覆盖正式菜谱、上下架状态或用户历史。无新增时不创建备份。新增后的备份和报告保存在 `server/data/backups/`，成功新增还更新 `server/data/meishichina-names-import-latest.json`。

本批备份为 `server/data/backups/before-meishichina-names-2026-10-16T02-46-56-216Z-d3a24fec5e.db`。不要直接替换正在使用的数据库文件。下载清单只生成来源素材，运行导入命令才会写入待完善表；两者均不会把只有名称的条目变成完整菜谱。

## 管理接口

以下接口均需独立管理员口令，普通用户会话不能访问。JSON请求使用 `Content-Type: application/json`，请求体上限512000字节。

- `GET /api/admin/recipe-names`：返回 `{items,count}`，仅列出未被同名正式菜谱覆盖的 `pending` 条目。条目为 `{id,name,sourceUrl,sourceName,createdAt}`。
- `POST /api/admin/recipe-names/import`：请求 `{items:[{name,sourceUrl}]}`，每次1～500项；条目不允许额外字段。返回201及 `{imported,skipped,ids}`。重复项跳过，不复活忽略或已完善记录。此接口只做事务插入，不执行CLI的文件清单摘要校验或自动备份。
- `DELETE /api/admin/recipe-names/:id`：将待完善条目标为忽略，返回 `{ok:true}`；重复忽略为幂等操作，已完善返回409。
- `POST /api/admin/recipe-names/:id/recipe`：请求完整正式菜谱，名称不能与候选不同；返回201及新菜谱 `{id}`。拒绝提交 `sourceText`；来源身份、菜名授权范围及管理员独立录入说明由服务端写入，不能以开放许可或原站完整原文替代。

`GET /api/admin/stats` 增加 `pendingRecipeNames`，与完整菜谱 `recipes`、回收站 `deletedRecipes` 分开计数。记录不存在返回404，已处理或同名正式菜谱冲突返回409，字段不合法返回400。完整管理接口见[API说明](api.md)。
