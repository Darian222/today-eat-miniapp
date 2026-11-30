# 四个指定来源的菜谱增补

2026-10-18 已按用户确认的“中华与其他菜谱都收取”范围，向现有 `server/data/recipes.db` 新增 **101 道**：HowToCook 97 道、厨房计划 4 道。导入完成时共 **456 道、427 道上架**，分组为中华菜谱 373 道、其他菜谱 83 道。其中 12 项为辅助配方，只供浏览与制作参考，不参与选餐推荐；上架数量不等于实际推荐候选数量。

本次沿用同一个 SQLite 运行库。`server/catalog/source-review-20261018/` 保存来源快照、许可、审查清单和构建材料，不是另一个在线菜谱库。原 `server/catalog/howtocook/` 的 277 道中华范围快照保留，不能与本次全风味构建或运行库总量混用。

## 四个网址的来源关系

- [Aiursoft HowToCook](https://howtocook.aiursoft.com/Dashboard) 是原始 [Anduin2017/HowToCook](https://github.com/Anduin2017/HowToCook) README 指向的浏览站。本次统一取原仓库固定版本的 Markdown，不重复计入浏览站内容。
- [king-jingxiang 图片版](https://king-jingxiang.github.io/HowToCook/#/category/staple) 引用同一 HowToCook 原文。固定版本中 342 份菜谱可对应原仓，另外 18 份是准备、技巧和安全文章，未发现独有菜谱。不下载生成图片、不进行 OCR，不重复导入镜像正文。
- [whatToEat](https://github.com/ryanuo/whatToEat) 的 `recipes.json` 只有 373 条菜名、分类和路径，没有食材与步骤。线上索引与固定仓库文件字节一致；372 条原路径相同，陈皮排骨汤为 1 条旧路径映射，均对应 HowToCook，独立完整菜谱新增为 0。
- [厨房计划](https://proj.kitchen/) 的 341 个 JSON 中，336 个对应 HowToCook，复用原仓正文；另有 5 个独立文字版本候选。番茄炒蛋与已有菜谱同名，保留原记录并跳过，最终新增宫保鸡丁（鸡胸肉版）、红烧肉、麻婆豆腐（豆瓣酱版）、糖醋排骨（炖煮版）4 道。不同文字版本不等于认定作者首创。

去重使用规范化菜名、已审别名和稳定 `sourceIdentity`。HowToCook 身份为 `HowToCook:<原始路径>[#变体]`，厨房计划独立候选为 `ProjKitchen:<原始ID>`。下架及回收站记录同样参与去重，扩库不会重新上架已有同名菜或用镜像网址制造第二份记录。

## 固定版本、许可与归因

HowToCook 固定为 `743d7f46b7644c43673e0b2e255c745f6fa8ca5e`，采用该版本的 [Unlicense](https://github.com/Anduin2017/HowToCook/blob/743d7f46b7644c43673e0b2e255c745f6fa8ca5e/LICENSE)。373 份原文全部下载成功，370 份形成 374 条配方；替代做法拆分版本，未把所有替代步骤串成必做流程。示例模板、缺少单道完整配方的桂林十八酿，以及原文含“冰糖 5 桶”异常用量的虎皮肘子共 3 份保留原文但不导入。

厨房计划固定为 `faa89fa8008a87b45c264078a3c960deb5470f05`。[开放协议说明](https://github.com/chenranj/proj.kitchen/blob/faa89fa8008a87b45c264078a3c960deb5470f05/src/pages/Guidelines.tsx#L40-L42) 明确将 MIT 适用到仓库菜谱，判断并非仅依据软件许可证。保留 [MIT 全文](https://github.com/chenranj/proj.kitchen/blob/faa89fa8008a87b45c264078a3c960deb5470f05/LICENSE) 及 `Copyright (c) 2026 Open Kitchen Contributors`；导入记录、导出和同步副本继续携带归因、许可与整理说明。4 条源食材清单漏列的油、水、盐仅按各自原步骤补列，不猜用量。

whatToEat 固定为 `346c78e24e6fa09fe6e0b18de59c33bf6e1279f7`，应用为 [MIT](https://github.com/ryanuo/whatToEat/blob/346c78e24e6fa09fe6e0b18de59c33bf6e1279f7/LICENSE)；king-jingxiang 固定为 `5eacdadecac3708c3ec59aa2bcd32aaaa804e22e`，衍生项目为 [MIT](https://github.com/king-jingxiang/HowToCook/blob/5eacdadecac3708c3ec59aa2bcd32aaaa804e22e/LICENSE)。软件许可不替代 HowToCook 原文的 Unlicense，本次均未作为独立正文来源重复入库。

逐份文件摘要、许可摘要、原文链接及排除理由见各来源目录的 `manifest.json`、`source-review.json`、`review.json` 和 `pinned-source-hashes.json`。构建核对已审快照与许可证 SHA-256，不匹配则拒绝。没有执行上游项目代码或安装其依赖。

## 分类与未知资料

`cuisineGroup` 为“中华菜谱”或“其他菜谱”，是目录整理分组，与荤菜、主食等品类以及川菜、粤菜等 `cuisine` 分别维护。旧记录未填写时兼容归为中华。新记录按标题、简介及原范围审查证据整理；明确异国风味以及暂不能确定为中华的新增通用条目归其他。该分组不代表菜系起源、国别或营养人工核验，地域不明的 `cuisine` 继续为“待确认”。

后台与菜单可按两组查找。调味料、番茄红酱、披萨饼皮、牛油火锅底料共 12 项标记 `metadataFlags.browseOnly=true`，后台单列“辅助配方”，即使上架也不参与三个模式、助手选餐和饮食搭配。

本批新增 `portion` 和 `nutrition` 均为 `null`。“适量”、缺少的克数、用油和用盐不按零计算，不从上游预估总卡路里补出每人份六项营养。因此新增菜谱不因这次导入获得减脂资格。

源文未给人数或总用时的记录带 `metadataFlags.servingsUnknown/cookingTimeUnknown` 或相应 `Estimated` 标记；强制字段中的 2 人、20 分钟只是兼容存储值。`servingsUnknown` 或 `servingsEstimated` 为真时人数显示待核对，不计算配方倍数，详情 `portionScale:null`。`cookingTimeUnknown` 显示待核对，`cookingTimeEstimated` 可显示预计值，但有 `maxTime` 条件时均排除；限制用时要求已核对时间。管理员核实并修改对应数值后清除未知与估计标记。营养计算仍以人工复核后的 `portion.servings` 为准。

## 使用与复现命令

管理员刷新后台即可查找、编辑或管理；用户需在小程序重新同步当前后台的已上架目录。离线缓存只有联网同步后才含这次新增。后续上下架和回收站操作会改变数量，下列报告只是导入完成时的快照。

在项目根目录执行，使用 Node.js 22.13 或更高版本；本机无 `node` 命令时，可将它替换为 `& 'D:\nodejs\node.exe'`：

```powershell
# 从已保存原文重建候选，不写运行库
node server/scripts/import-howtocook.mjs --build-only --scope=all --directory=server/catalog/source-review-20261018/howtocook
node server/catalog/source-review-20261018/proj-kitchen/build-candidates.mjs

# 仅核对同源索引，不导入
node server/catalog/source-review-20261018/whattoeat/review-index.mjs

# 联合去重预览，不写运行库
node server/scripts/import-requested-sources.mjs --dry-run

# 本批已经完成；需要实际导入已审新内容时才显式使用
node server/scripts/import-requested-sources.mjs --apply
```

不要把全风味构建写回旧中华快照目录。联合导入核验固定来源、许可和摘要，再按同名／同源去重；有新增时先建立并校验 SQLite 在线备份，新增使用事务。不要直接用别人的数据库替换 `recipes.db`。

## 实际导入与备份

报告为 `server/data/requested-sources-import-latest.json`。执行前 355 道；合并来源后 378 条不重复候选，跳过已有 277 条，新增 101 条，其中中华 20 条、其他 81 条。

原有 355 道的编号、食材步骤、营养、上下架及删除状态保留。仅咖喱炒蟹（ID 33）和罗宋汤（ID 195）补充“其他菜谱”分组，未改原配方；最后得到中华 373、其他 83、总计 456 道，427 道上架。用户及相关数据表计数不变，SQLite `integrity_check=ok`；复导预览新增 0 条、再分组修改 0 条。

自动备份为 `server/data/backups/before-requested-sources-20261018-2026-10-18T06-17-04-197Z-de9944a739.db`。备份与报告保存在本机忽略目录，不提交仓库。恢复会回退之后的数据，不能在运行服务时直接覆盖数据库。
