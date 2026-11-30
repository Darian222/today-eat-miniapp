# 厨房计划公开来源审查（2026-10-18）

已读取用户指定的 https://proj.kitchen/ ，固定公开仓库 `chenranj/proj.kitchen` 的提交 `faa89fa8008a87b45c264078a3c960deb5470f05`。原始 JSON、许可和站点实现保留在 `snapshot/`，未执行该仓库代码、安装依赖或修改正式数据库。

## 来源与许可

- 原始仓库：https://github.com/chenranj/proj.kitchen
- 固定版本菜谱：https://github.com/chenranj/proj.kitchen/tree/faa89fa8008a87b45c264078a3c960deb5470f05/recipes
- 许可原文：https://github.com/chenranj/proj.kitchen/blob/faa89fa8008a87b45c264078a3c960deb5470f05/LICENSE
- **菜谱内容专属许可依据**：https://github.com/chenranj/proj.kitchen/blob/faa89fa8008a87b45c264078a3c960deb5470f05/src/pages/Guidelines.tsx#L40-L42 。该“开放协议”明确把 MIT 授权范围写到仓库中的菜谱，并允许复制、修改、发布、分发和出售，要求保留版权声明。判断依据不只是软件根目录的 MIT 文件。
- 署名：`Copyright (c) 2026 Open Kitchen Contributors`，保留 MIT 版权与许可全文（本目录 `LICENSE.txt`，且逐条附在标准候选的 `notes` 中，确保同步 JSON、导出及小程序副本随带完整声明）。
- 公开免认证数据：`https://proj.kitchen/api/recipes`（索引）、`https://proj.kitchen/api/recipes/{id}`（单条）、`https://proj.kitchen/api/all-recipes.json`（全量）。本次全量接口的 341 个菜谱对象与固定提交的 JSON 一致。

## 去重与数据质量

341 项中，336 项可对应 HowToCook 原文，仓库 `scripts/import-howtocook.ts` 明确提供了其批量导入方式。335 项还能在当前项目保留的上游 Markdown 中匹配到逐字步骤；“炸鲜奶”有同名源路径，但两个快照之间做法文字已发生变化。应复用当前项目 `server/scripts/import-howtocook.mjs` 与更完整的原文解析器，避免把同一来源镜像重复导入。

厨房计划的镜像解析有实际缺陷：“上汤娃娃菜”被归为“素菜”，但含午餐肉；食材表漏列步骤中的葱姜蒜、蚝油等；部分步骤混入 Markdown 图片。分类不能直接当成素食与过敏安全证明。站脚把 HowToCook 称为 MIT，但当前项目比较的上游固定快照实际为 Unlicense，应分别保留各源许可，不能沿用错误署名。

另外 5 个 Latin-ID JSON 为不同文字版本，保留为独立候选，均按其原始“家常菜”或“川菜”分类归入“中华菜谱”：番茄炒蛋、宫保鸡丁（鸡胸肉版）、红烧肉、麻婆豆腐（豆瓣酱版）、糖醋排骨（炖煮版）。这是来源结构与文字比对结果，不等于证明它们由仓库维护者首创。

## 可供项目导入的文件

- `recipes.json`：上述 5 条经过当前 `server/src/validation.recipe` 校验的候选。源菜名、步骤和原始 JSON 字节保留，使用 `ProjKitchen:<原始ID>` 作为 `sourceIdentity`。
- `independent-candidates.json`：原始 JSON 候选与源步骤补列说明。
- `review.json` / `recipe-index.json`：全量数量、逐条对应、许可依据及已知问题。
- `build-candidates.mjs`：本项目编写的 5 条候选构建程序；只读取本地快照与校验，不连接正式数据库。
- `build-candidates.test.mjs`：6 项检查覆盖来源 SHA256 拒绝伪 hash、源文字保全、明确许可、未知营养/时间/人数、忌口及跳过已有下架菜名，全部通过。
- 构建时严格核对自建 `tree.json` 的仓库/版本及 5 份原始菜谱字节 SHA256；另用 `pinned-source-hashes.json` 固定并核对已审 `LICENSE` 和 `Guidelines.tsx` 的 SHA256。缺失或不符即拒绝构建。这是本次已审下载材料的 SHA256 清单，**不是 Git blob/tree 校验**。

5 条都没有营养与对应可食份量，`nutrition`、`portion` 为 `null`。源文未给人数和总时间，`servings=2`、`cookingTime=20` 仅是当前强制字段的存储兼容值，`servingsUnknown/cookingTimeUnknown` 与 `Estimated` 标记同时为真，并在 `notes/sourceChanges` 明示；界面和时间筛选必须按未知处理，不能显示为真实数据或据此缩放配方。4 条食材表漏列的油、水、盐，只按该配方原步骤逐字补列，未推算用量。

导入前继续沿用既有菜名、来源 ID 及上下架保护。已知“番茄炒蛋”在正式库同名且下架，必须跳过，不能因扩库重新上架。其他候选也应由最终导入计划统一去重；本审查未更改任何正式菜谱。
