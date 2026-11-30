# HowToCook 全风味来源审查（2026-10-18）

本目录是新的导入审查素材，不是第二个运行菜谱库。既有 `server/catalog/howtocook/` 中华范围快照保持原样；运行库仍由项目原有 SQLite 数据库负责。

## 来源关系

- [HowToCook 原始仓库](https://github.com/Anduin2017/HowToCook) 的 README 将 [Aiursoft 浏览站](https://howtocook.aiursoft.com/Dashboard) 作为官方可视化入口。该浏览站的菜谱详情同时给出 GitHub 原文、历史及社区内容 Unlicense 声明，例如[炒方便面详情](https://howtocook.aiursoft.com/Recipes/Detail/363)。
- [king-jingxiang 图片版](https://king-jingxiang.github.io/HowToCook/#/category/staple) 的 [README](https://github.com/king-jingxiang/HowToCook) 明确说明原始菜谱与结构来自 Anduin2017/HowToCook，图片由 AI 生成。该衍生项目使用 MIT 许可；本次不采集生成图片，也不通过 OCR 回填食材和步骤。
- 图片版固定版本 `5eacdadecac3708c3ec59aa2bcd32aaaa804e22e` 下 `public/content/dishes/` 含 360 份 Markdown：342 份食谱都能按文件名对应原仓，另 18 份为厨房准备、技巧、安全等文章。未发现独有食谱；其介绍文本是不同版本，不能把它们当作新增菜谱重复入库。

因此本次统一使用 canonical 原文，来源身份为 `HowToCook:<原始路径>[#变体]`，每个食谱只收录一次。所有来源依据保存在 `source-evidence.json`、`king-comparison.json` 及 `evidence/`，均为公开文本资料，不执行上游代码。

## 原文和结果

- 2026-10-18 检查时 master 仍为 `743d7f46b7644c43673e0b2e255c745f6fa8ca5e`，提交时间为 2026-10-15 UTC；与原中华范围快照版本相同。
- 新目录独立下载 373 份 `dishes/**/*.md`，0 失败，每份保留 Git blob、SHA-256、字节数及固定版本链接。
- 370 份合格来源构成 374 条食谱，宫保鸡丁、回锅肉、太阳蛋、牛奶燕麦拆分替代版本。
- 保留三项质量排除：`桂林十八酿` 为组合概念而非单道配方；`虎皮肘子` 原文写“冰糖 5 桶”；`示例菜` 为模板。原文仍可审计，不擅自修成可执行配方。
- 解析产物 0 警告，归组为中华菜谱 291、其他菜谱 83。归组使用标题、简介、原范围审查记录；并不等同菜系起源或营养人工核验。含 `cuisineGroupEvidence`、`cuisineGroupReviewStatus` 和 `sourceContentUnverified`，不明确地域的 `cuisine` 继续为“待确认”。
- 独立调味料、番茄红酱、披萨饼皮、牛油火锅底料共 12 项标记 `metadataFlags.browseOnly=true`，可浏览制作参考，不进入一餐菜品推荐。
- 食材、步骤、备料和附加说明保留原文；营养 `nutrition=null`、未知可食重量 `portion=null`。人数、用时占位均有估计标记；原文整份“预估卡路里”不能直接用于减脂计算。

初次只读预览在 `dry-run.json`：374 条中潜在新增 97 条，其余 277 条因同名或来源身份相同而跳过。导入器保护所有现存记录，包括下架和已删除状态；不更新旧正文、ID、营养或发布状态。

## 复现构建

项目根目录执行（PowerShell）：

```powershell
& 'D:\nodejs\node.exe' server/scripts/import-howtocook.mjs --build-only --scope=all --directory=server/catalog/source-review-20261018/howtocook
& 'D:\nodejs\node.exe' server/scripts/import-howtocook.mjs --dry-run --scope=all --directory=server/catalog/source-review-20261018/howtocook
```

不加 `--apply` 不写运行库。全风味构建强制使用独立目录，防止覆盖原中华快照。`manifest.json` 给出菜谱文件总哈希、逐份排除理由及链接修正审计；`LICENSE.txt` 为固定版本的 Unlicense 原文。
