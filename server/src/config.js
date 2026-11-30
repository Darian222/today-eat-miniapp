import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const config = {
  trustedProxies: (process.env.TRUSTED_PROXIES || '').split(',').map(value => value.trim()).filter(Boolean),
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 3000),
  databasePath: process.env.DATABASE_PATH || path.join(root, 'data', 'recipes.db'),
  demoData: process.env.DEMO_DATA === 'true',
  authMode: process.env.AUTH_MODE || 'wechat',
  wechatAppId: process.env.WECHAT_APP_ID || '',
  wechatAppSecret: process.env.WECHAT_APP_SECRET || '',
  adminToken: process.env.ADMIN_TOKEN || '',
  corsOrigin: process.env.CORS_ORIGIN || '',
  llmBaseUrl: process.env.LLM_BASE_URL || '',
  llmApiKey: process.env.LLM_API_KEY || '',
  llmModel: process.env.LLM_MODEL || '',
  llmEnableThinking: process.env.LLM_ENABLE_THINKING === 'true' ? true : process.env.LLM_ENABLE_THINKING === 'false' ? false : undefined,
  llmTimeoutMs: Math.min(20000, Math.max(500, Number(process.env.LLM_TIMEOUT_MS) || 12000))
}
