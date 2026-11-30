# 百炼模型配置（历史参考）

2026-10-25用户已选择DeepSeek官方API，当前操作见[DeepSeek接入说明](deepseek-ai.md)。下文保留历史百炼北京配置与当时匿名验证记录，不代表当前云端已配置或仍使用百炼。

历史选择为华北2（北京）的 `qwen3.8-flash`。API Key 用于身份与权限校验，调用时由 `LLM_MODEL` 指定模型；同一个 Key 可调用的模型受地域、业务空间授权和 Key 的访问模型范围限制。以下配置仅作历史参考，不要用它覆盖当前DeepSeek配置。

```dotenv
LLM_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
LLM_MODEL=qwen3.8-flash
LLM_API_KEY=在本机填写实际密钥
LLM_ENABLE_THINKING=false
LLM_TIMEOUT_MS=12000
```

`LLM_BASE_URL` 不包含 `/chat/completions`，程序会自动追加。API Key 必须属于北京地域，并有权调用所选模型。不要将示例密钥占位文字当成实际配置。

当前页面使用非流式 JSON 结果，需要选用支持该调用方式和 JSON Object 输出的模型。模型确定后，按其支持情况设置 `LLM_ENABLE_THINKING`；支持关闭思考的模型可设为 `false`。该参数可选，仅 `true` 或 `false` 会发送到模型服务，留空则不发送。

可在 `server` 目录运行：

```powershell
npm run check:model
```

检查只发送固定的匿名测试需求，不读取或写入正式数据库。输出“模型调用成功”才表示实际请求通过；后台“已配置”只表示三项配置非空。没有密钥时检查会明确指出缺少 `LLM_API_KEY`。

完整验证需求识别、库内推荐解释和指定菜谱做法问答时，可在 `server` 目录运行 `npm run verify:model`。它最多进行三次真实模型调用，发送固定的匿名需求和测试菜谱，临时用户、问答与曝光仅写入内存数据库，结束后释放。结果只输出通过状态、用时和数量，不输出密钥或模型回复正文。

2026-10-16 已完成北京地域密钥认证与 `qwen3.8-flash` 三项真实调用验证，三项均返回模型模式：需求识别约1.44秒、三道菜推荐解释约3.66秒、指定菜谱问答约2.68秒。本机后台已重启并确认模型配置生效。以上用时仅代表本次测试。

配置保存后需要重启后端，运行中的后端不会自动读取新配置。API Key 不会出现在检查输出中，也不需要发送到聊天。`server/.env` 已被版本管理忽略。

接通后可用于饮食助手的需求识别、库内候选菜谱的推荐解释和具体菜谱制作问答。首页随机、喜好、减脂选菜仍使用算法；减脂页新增身体描述识别与已有搭配的 AI 解释，接口为 `/api/ai/nutrition`。身体描述每次单独确认，仅发送当次输入，不保存问答历史；营养由当前库重算，AI 不生成营养数值。

2026-10-18 运行 `node --env-file-if-exists=.env scripts/verify-nutrition-ai.js`，使用固定匿名描述和内存数据库合成菜谱完成两次真实调用，识别约1.24秒、搭配解释约8.67秒，均返回模型模式。此脚本最多两次计费请求，不读取正式数据库，不输出描述、回复或密钥。该验证不补齐真实菜谱营养，也不替代真机验收。

官方说明：[获取 API Key 与北京基础地址](https://help.aliyun.com/zh/model-studio/get-api-key)、[兼容 Chat 接口](https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions/)、[结构化输出](https://help.aliyun.com/zh/model-studio/qwen-structured-output)、[思考模式](https://help.aliyun.com/zh/model-studio/deep-thinking/)。
