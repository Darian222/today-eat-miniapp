# DeepSeek 官方 API 接入与服务器更新

2026-10-25 用户确认改用 DeepSeek 官方开放平台。当前按官方文档使用 `https://api.deepseek.com` 和 `deepseek-flash`，通过现有 Chat Completions 接口返回 JSON。官方当前模型名以[首次调用说明](https://api-docs.deepseek.com/)及[模型列表接口](https://api-docs.deepseek.com/api/list-models/)为准，旧的 `deepseek-chat` 不再作为本项目默认配置。

本次实现了 DeepSeek 的 `thinking.type` 参数，默认关闭思考以用于短需求解析和解释；其他兼容供应商的原参数仍可用。空回复、截断、非法 JSON、非对象响应均返回明确规则回退，不使用 `reasoning_content` 作为最终答案。营养、菜谱编号和账号约束仍由程序校验。依据：[Chat接口](https://api-docs.deepseek.com/api/create-chat-completion/)、[JSON输出](https://api-docs.deepseek.com/guides/json_mode/)、[思考模式](https://api-docs.deepseek.com/guides/thinking_mode/)。

## 配置项

只在后端的私有环境文件填写，不能放进小程序或聊天：

```dotenv
LLM_BASE_URL=https://api.deepseek.com
LLM_MODEL=deepseek-flash
LLM_API_KEY=在服务器私下输入
LLM_ENABLE_THINKING=false
LLM_TIMEOUT_MS=15000
```

程序追加 `/chat/completions`，不需要在基础地址中重复填写。`LLM_ENABLE_THINKING=false` 对 DeepSeek 转换为 `thinking: {"type":"disabled"}`，不能直接发送百炼的 `enable_thinking` 参数。

## 已有 Ubuntu 服务器：更新代码后配置

最新代码维护更新包为 `output/deploy/maintenance-readiness-20261025.zip`，增加后台真实资料缺口统计与筛选、评估样本诊断及回退计数。它承接先前 `maintenance-deepseek-20261025.zip`，支持已知首次部署和前次维护版本；保留原配置、数据库与备份，不需要重新填写已经验证成功的DeepSeek Key。先上传最新ZIP到 `/home/ubuntu/`，按包内 README 更新代码；小程序端还需在微信开发者工具重新编译。

```bash
cd /home/ubuntu
unzip -n maintenance-readiness-20261025.zip -d maintenance-readiness-20261025
sudo -n /opt/today-eat/runtime/current/bin/node /home/ubuntu/maintenance-readiness-20261025/install-maintenance-update.mjs
```

单文件配置脚本为 `output/deploy/configure-deepseek-20261025.sh`。将它上传到服务器 `/home/ubuntu/` 后执行：

```bash
sudo -n bash /home/ubuntu/configure-deepseek-20261025.sh
```

脚本要求在服务器终端隐藏输入两次官方 API Key，不在命令参数、输出或小程序保存密钥。它先验证当前AI模块属于已知版本，保留非模型配置，并用待安装模块发送**一次固定匿名 JSON 请求**，可能产生一次模型调用费用；不会发送用户档案或读取菜谱数据库。验证不通过就不覆盖现有服务。

验证成功后，备份原AI模块和私有配置，只替换AI模块与五项LLM字段，重启服务，并检查 `modelConfigured=true`、菜谱数量/微信模式/登录配置不变、未登录管理接口仍为401。后续检查失败则恢复两份原文件并重启。原备份位于 `/opt/today-eat/deepseek-backup.*`，仅服务器管理员可读。未知已安装版本会拒绝覆盖。

生成和本机检查：

```powershell
node deploy/build-deepseek-update.mjs
node --test deploy/deepseek-config.test.mjs
```

生成器使用保留的v2首次部署包作为旧模块基线，不读取本机私有环境或数据库。用户已执行配置脚本并反馈匿名JSON调用成功；已接通的服务器无需重复配置。

## 验证口径

2026-10-25 修改前线上模型配置不齐。用户随后执行配置脚本，终端明确显示“DeepSeek匿名JSON调用通过”并保存重启；本轮再次只读访问线上HTTPS健康接口，得到 `ok=true`、`recipeCount=427`、`authMode=wechat`、`loginReady=true`、`modelConfigured=true`，未登录管理接口为401。原配置备份仍由服务器管理员私下保管。本轮新增的后台统计界面和评估诊断还需安装最新维护包，不能据模型已接通就认为新代码已上线。

只有配置脚本显示“DeepSeek匿名调用通过”才表示服务器用当次密钥请求成功。`modelConfigured=true` 单独只表示配置齐备。小程序还需实际验收饮食助手：识别需求 → 修改并确认条件 → 推荐库内菜谱 → 询问具体做法；减脂描述每次单独确认发送，结果需人工核对后保存。

已有 `server/scripts/check-model.js`（一次调用）、`verify-model.js`（最多三次调用）、`verify-nutrition-ai.js`（两次调用）用于更完整的匿名验证，它们仅使用固定匿名输入和内存数据库。调用前须在私有运行环境注入LLM配置，不能打印或回传配置文件。本机 `.env` 的成功不会自动配置云端。不得将教学沙盒或模拟测试结果写成真实用户实验结论。

## 服务器一键验收摘要

将 `output/deploy/verify-deployment-20261025.mjs` 上传到 `/home/ubuntu/`，安装最新维护包后执行：

```bash
sudo -n /opt/today-eat/runtime/current/bin/node --env-file=/opt/today-eat/config/server.env /home/ubuntu/verify-deployment-20261025.mjs
```

该脚本只在Linux管理员终端使用固定安装路径，检查本机服务与未登录接口的鉴权，**只读统计实际菜谱库**并在同一只读事务中评估本AppID反馈，随后最多发送5次固定匿名模型请求（3项助手、2项营养AI，可能产生少量费用）。模型仅使用内存测试库，不发送真实菜谱库、用户资料或行为；不更新正式数据库。服务未就绪时跳过模型请求。

输出只保留统计、聚合评估及检查结果，不输出Key、底层错误正文或逐道菜谱记录；摘要保存至服务器 `/opt/today-eat/acceptance-*/summary.json`，仅管理员可读。`automatedChecksPassed=true` 表示脚本范围内检查通过；`fullAcceptanceComplete` 保持false，因为此脚本无法替代真实微信登录、真机编译、用户体验和正式研究。样本不足或算法全回退须如实记录，不能宣称已验证协同过滤效果。

## 菜谱资料和正式实验

维护包还包括只读资料审计与按AppID隔离的评估工具。进入 `/opt/today-eat/app` 后可运行：

```bash
/opt/today-eat/runtime/current/bin/node server/scripts/audit-recipe-readiness.js --database=/opt/today-eat/data/recipes.db
/opt/today-eat/runtime/current/bin/node server/scripts/evaluate.js --database=/opt/today-eat/data/recipes.db --app-id=wx2906ad82d28162e7
```

缺营养、过敏原或来源的项目仍需要核对具体配方和出处；审计不填假值、不写数据库。评估样本不够时如实输出缺少有效用户，不能拿模拟数据代替。完整口径见[资料复核](ingredient-and-nutrition-data.md)及[系统实验](architecture.md)。
