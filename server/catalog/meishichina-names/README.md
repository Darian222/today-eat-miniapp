# 美食天下已授权名称清单

用户已确认获得菜名文字展示授权；不推定涵盖图片、完整配方或商用。本目录只记录菜谱名称及原文链接，每条数据仅含 `name`、`sourceUrl`，不含食材、做法、简介、作者、图片、人数或营养数据，也不访问菜谱详情页。该授权不是网站公共开放许可，不应给此清单标注 CC、Unlicense 等开放许可。

来源为美食天下普通公开列表中的热菜、凉菜、汤羹、主食。品类仅用于覆盖不同名称，不当作菜系。脚本串行请求，间隔至少两秒，最多 20 次请求、500 个去重名称；遇公开访问限制或验证页面停止，不绕过验证。HTTP 429 遵守 `Retry-After`，长时间等待会留待下次执行。

```powershell
python server/scripts/download-meishichina-names.py --max-requests 20 --max-names 500
```

脚本仅保存 `names.json` 和 `manifest.json`，网页在内存中读取后丢弃，不保存原始 HTML。清单中的名称按空白和大小写归一化去重，链接统一为 `https://home.meishichina.com/recipe-数字.html`。下载清单不等于完整菜谱，不可直接投入需要食材、做法或营养信息的推荐流程。

`names.json` 格式为 `{ "source": "美食天下", "authorizationScope": "recipe-name-only", "items": [{ "name": "菜名", "sourceUrl": "原文链接" }] }`。`manifest.json` 记录授权范围、列表请求地址、时间、每页名称数量、增量、内容哈希及失败原因。顶层 `namesSha256` 为 `names.json` 实际文件字节的 SHA-256。数据入库由独立步骤完成，本下载工具不操作数据库。
