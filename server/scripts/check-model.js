// Run from server with: node --env-file-if-exists=.env scripts/check-model.js
// This sends a fixed anonymous prompt without opening a database or creating logs.
import { config } from '../src/config.js'
import { isModelConfigured, parseIntent } from '../src/ai.js'

if (!isModelConfigured(config)) {
  const missing = [['LLM_BASE_URL', config.llmBaseUrl], ['LLM_MODEL', config.llmModel], ['LLM_API_KEY', config.llmApiKey]]
    .filter(([, value]) => !value).map(([name]) => name)
  console.error(`模型配置尚未完成：${missing.join('、')}`)
  process.exitCode = 1
} else {
  const started = Date.now()
  const result = await parseIntent(config, '两个人，不辣，30分钟内做好，想吃豆腐。')
  if (result.mode !== 'model') {
    console.error('模型连通性检查未通过，当前回退到规则解析。请核对接口地址、密钥、模型权限与参数。')
    process.exitCode = 1
  } else {
    console.log(`模型调用成功，已返回可解析结果，用时 ${Date.now() - started} 毫秒。`)
    console.log('本次只发送固定测试需求，未读取或写入正式用户数据。')
  }
}
