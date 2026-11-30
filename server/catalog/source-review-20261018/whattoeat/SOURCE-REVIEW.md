# whatToEat 来源核对（2026-10-18）

- 仓库：<https://github.com/ryanuo/whatToEat>
- 固定版本：`346c78e24e6fa09fe6e0b18de59c33bf6e1279f7`，通过公开 `git ls-remote` 核对。
- 应用代码许可证为 MIT，原始 `LICENSE` 已保留。它不被用来替第三方菜谱正文授予许可。
- 固定版本 `public/recipes.json` 与页面实际使用的 <https://eat.ryanuo.cc/recipes.json> 字节一致，共 373 条。
- JSON 仅含名称、分类、链接、源文件路径，没有食材和步骤，因此不是 373 道独立完整菜谱。
- README 指向 Anduin2017/HowToCook。372 条路径与本项目固定的 HowToCook 原文快照直接一致；陈皮排骨汤为一处旧路径，现为 `dishes/soup/陈皮排骨汤/陈皮排骨汤.md`。
- 原始正文统一归于 HowToCook 来源身份及其 Unlicense，交由现有的 HowToCook 构建／导入流程处理。这里不生成第二套菜谱库，不制造重复来源身份。独立完整菜谱可新增数为 **0**。
- 未下载图片，未执行上游代码，未安装依赖，未修改正式数据库；不从名称推测份量、营养或八大菜系。

`review-index.mjs` 是本地只读比较脚本，读取同目录快照及已有 HowToCook 下载清单；输出完整映射及哈希到 `source-review.json`。它不访问数据库。原始 README、MIT 许可证、接口代码和两份 JSON 均保留，以便核对。
