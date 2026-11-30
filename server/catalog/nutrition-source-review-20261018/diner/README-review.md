# DiNeR 来源适用性审查（2026-10-18）

结论：DiNeR 是“从菜谱做法识别菜名”的自然语言处理研究数据集，不是《中国食物成分表》第 6 版，也不是营养成分数据库。本次只保存说明、词表、目录元数据及静态字段读取代码用于审查，不导入运行库、不运行上游代码、不下载大型训练语料。

- 仓库：[Jumpy-pku/DiNeR](https://github.com/Jumpy-pku/DiNeR)，固定版本 `b144feaa8969776c2525126e18644ad828161864`。
- [README](https://github.com/Jumpy-pku/DiNeR/blob/b144feaa8969776c2525126e18644ad828161864/README.md) 说明 `data/tmcd_data.json` 是训练、验证和 TMCD 测试集合；`glossary.json` 是食材、动作、风味到聚类标签的词表。
- [论文第 3.1 节](https://aclanthology.org/2023.emnlp-main.924.pdf) 说明来源是 XIACHUFANG 语料，其中真实菜谱来自 xiachufang.com；不是食物营养检测或成分表。第 3.2 节说明词表用于解析菜名及同义词聚类。未在仓库说明及论文数据集相关部分发现与《中国食物成分表》第 6 版的来源关系。
- 实际小型词表字段为 `food`、`action`、`flavour`，分别含 535、40、35 个名称条目；值是字符串聚类标签，如名称别名到规范名，并非克、毫克、千卡等营养数据。
- 静态阅读 `dataset.py` 看到数据读取字段 `split.instructions` 与 `split.names`。`tmcd_data.json` 在 Git 中仅为 LFS 指针，指向 125,564,505 字节文件；本次只保存 134 字节指针，未下载/全面检查大型语料。
- 未提供用于本项目计算的每 100 克可食部营养条目、营养单位、食部比例、生熟状态、完整配方用量及烹饪得率。做法中偶然出现的用量或食材名称不等于营养基准。

## 许可范围

本次固定仓库树没有 LICENSE/COPYING/NOTICE 文件；GitHub API 的 `license` 为 null，README 只有论文引用要求，未声明代码或数据的再分发/商用许可。论文出版页的论文许可不能自动扩大为第三方菜谱及仓库数据许可。本项目暂不引入其代码、词表或训练菜谱，需先确认相应复用授权。

许可澄清后，词表可作为食材别名、烹饪动作、风味命名研究参考；仍不能用来补算能量、蛋白质、膳食纤维或钠。

`review.json` 保存判断、来源链接、单位缺失及文件哈希；所有已下载小文件均以 Git blob SHA-1 对固定树核验，并额外记录 SHA-256。`data/tmcd_data.lfs-pointer.txt` 是原始 LFS 指针，不是训练 JSON。
