# 维基教科书开放中文食谱

本批素材来自[中文维基教科书食谱](https://zh.wikibooks.org/wiki/食谱)，通过官方 MediaWiki Action API 获取开放许可文字，整理后加入现有后台菜谱库。没有新增第二套运行时菜谱库；`server/catalog/wikibooks/` 是可审查、可复现的导入素材，线上推荐仍读取后台数据库。

本次下载快照包含 **310 个候选页面**，来自主名字空间中以 `食谱/` 或 `食譜/` 开头的非重定向页面。候选还包括目录、外国菜、基础酱料和不完整食谱，**310 不代表可用中华菜谱数，也不代表数据库新增数**。最终可用条数查看构建清单，实际新增条数查看导入报告，不能用抓取页数替代。

2026-10-15 实际执行结果：310 个候选中收录 64 道适格菜谱，排除 246 页；与现有库按同名、繁简别名及来源去重后跳过 6 道，**实际新增 58 道**。导入后库内共 **355 道，其中 325 道上架**；导入前为 297 道、267 道上架。原有 297 条记录逐行保持不变，相关用户数据计数不变，二次预演拟新增 0 道，SQLite 完整性检查为 `ok`。本次报告为 `server/data/wikibooks-import-latest.json`，备份为 `server/data/backups/before-wikibooks-2026-10-15T15-51-51-548Z-09db72bb02.db`。以后数量会随维护变化，应以当前后台为准。

## 来源、修订和许可

- `raw/pages.json` 保存 API 返回的真实原文与 `pageid`、`revid`、修订时间、分类、原页、固定修订和贡献者历史链接；`text` 不做简繁转换或补写。
- `raw/siteinfo.json` 保存站点 `general`、`rightsinfo` 元信息。本批站点许可明确为 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)，并保留[维基媒体使用条款](https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use)中的归因及改编要求。
- `download-manifest.json` 记录下载范围、失败数、许可和以 `pageid:revid:sha256` 拼接计算的汇总摘要。每篇原文也有独立 SHA256；构建会校验快照完整性与原文摘要。
- 每条导入内容以 `Wikibooks:zh:<pageid>` 作为来源身份，`sourceRevision` 固定到具体 `revid`，`sourceUrl` 使用 `oldid` 链接。这里固定的是每篇已保存的修订，而非整个站点同一时刻的版本。
- 对外展示署名“维基教科书贡献者”，提供固定修订、贡献者历史、许可链接，并说明简繁转换和结构化整理。整理后的改编菜谱内容继续使用 CC BY-SA 4.0；不能把内容许可误写成整个项目软件代码的统一许可。
- 不下载、导入或引用维基页面图片。图片有独立许可，不能从文字许可推断其可用性。原文若出现站外导入或额外归因链，本批先排除，不能用统一贡献者署名代替核实。

后台和小程序需要保留这些来源信息。新增的三个可选来源字段为：

- `sourceLicenseUrl`：菜谱文字的许可链接。
- `sourceHistoryUrl`：原页贡献者与修订历史链接。
- `sourceChanges`：说明简繁转换、食材与步骤结构化等整理改编。

两个链接字段各最多 2000 字符，非空时必须为有效 HTTPS URL；`sourceChanges` 最多 1000 字符。它们与已有的 `source`、`sourceLicense`、`sourceIdentity`、`sourceRevision`、`sourceUrl`、`sourceText` 一起保存、导出和同步；不能只保留菜名与做法后丢弃归因。`sourceText` 保留原文开头、结尾和内部空白，不以表单清理或简繁转换改写审计原文；批量推荐快照仍省略该原文。固定修订与许可检查不等于烹饪或营养数据已经专业核验。

## 下载、准备和构建

以下命令均在项目根目录运行，需要支持项目 SQLite 功能的 Node.js 和 Python 3。OpenCC 只用于构建素材，运行后台不需要 Python。

首次下载或有意更新来源快照时运行：

```powershell
python server/scripts/download-wikibooks.py
```

脚本只读访问 `https://zh.wikibooks.org/w/api.php`，串行限速，设置超时，遵守限流退避，不登录或绕过访问限制。若下载中断或出现失败，补抓缺失候选：

```powershell
python server/scripts/download-wikibooks.py --resume --interval 2
```

`--resume` 复用已有页面的修订原文，只抓缺失候选。重新运行不带 `--resume` 的完整下载会读取当时最新公开修订，形成新的素材快照；本次已审核的原文不应无意更新。失败列表在 `failures.json`；下载清单必须为 `complete` 且失败数为 0，构建才会接受。

安装固定版本的繁简转换构建工具到项目忽略的数据目录：

```powershell
python -m pip install --target server/data/catalog-tools opencc-python-reimplemented==0.1.7
python server/scripts/prepare-wikibooks.py
```

准备脚本先核验原文 SHA256，再用 OpenCC `t2s` 生成 `prepared-pages.json` 的简体显示副本。`name-normalization.json` 记录转换器版本、原始文件摘要以及繁简和明确同义菜名映射；如数据库存在，还会只读收集现有菜名，用于跨来源去重。`raw/pages.json` 保持不变。

仅构建结构化素材，不写数据库：

```powershell
node server/scripts/import-wikibooks.mjs --build-only
```

输出 `recipes.json` 和 `manifest.json`。构建清单记录原始快照摘要、结构化素材摘要、收录与排除条目、菜系分布及提示。原文、准备副本或名称映射不匹配时会拒绝构建，需检查来源并重新准备。

## 收录和人工排除

本批只收录能从原文明确提取食材、至少两步完整制作流程的中华餐品。目录页、纯外链、外国菜、单独酱料、缺少关键配方、不能可靠展开的模板及多种独立配方混合的页面会排除，不为增加数量补写原文缺失内容。

`review.json` 以 `pageid` 记录人工排除理由；`manifest.json` 的 `excluded` 汇总人工记录与解析器排除结果。人工记录用于说明原文中的缺失、额外许可链或需要进一步核实的问题，不会修改下载原文。解除排除前应先复核相应固定修订与配方，而非直接删除理由以凑足条数。

菜系只依据原文明确表达整理，无法确定则标记“待确认”。制作时间、人数等整理估计使用相应元数据标记，不能当作原文已验证数值。

## 预演、备份和导入

先预演当前数据库的新增与跳过情况：

```powershell
node server/scripts/import-wikibooks.mjs --dry-run
```

不带模式参数时也只预演。它会重建并校验素材，再展示 `wouldAdd` 与 `skipped`，不会写入菜谱记录。必要时可通过 `--database=项目内路径/recipes.db` 指定项目内的测试数据库。

检查素材、人工排除和预演结果后执行本地导入：

```powershell
node server/scripts/import-wikibooks.mjs --apply
```

导入按归一化菜名与来源身份去重，跳过已存在条目。检查范围包含现有上架、下架及回收站菜谱；不会因旧条目下架或进入回收站而再创建副本，也不覆盖旧条目的 ID、正文、人工修改或上下架状态。新增条目按现有导入规则上架。

有新增项时，脚本先用 SQLite 创建完整备份并核验备份完整性，再在事务中重新规划和写入。备份保存在 `server/data/backups/before-wikibooks-*.db`，导入明细随备份保存，最近一次结果写入 `server/data/wikibooks-import-latest.json`。没有新增时不会反复创建备份。现有用户、收藏、互动和推荐历史不作覆盖或迁移；重复导入相同素材应新增 0 条。

实际结果以本次 `--apply` 报告中的 `added`、`skipped`、`inserted` 和备份路径为准；不能把构建出的可用素材条数当作新增条数。

## 营养数据边界

本批来源缺少统一可食份量及完整营养，因此导入时 `portion`、`nutrition` 均为 `null`，并标明营养不可用。不会根据同名菜谱复制营养值、填入 0 或凭食材名称生成看似准确的数据。

这些菜谱可用于一般随机、偏好与菜单展示；缺少有效份量和营养时，不参与减脂推荐的营养筛选。后续按实际配方、食材重量和份数补录并核验后，才可参与相应营养规则。
