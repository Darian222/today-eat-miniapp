import { config } from './config.js'
import { openDatabase } from './database.js'
import { createApp } from './app.js'
import { randomBytes } from 'node:crypto'

if (process.argv.includes('--local-admin') && !config.adminToken) {
  if (config.host !== '127.0.0.1') throw new Error('--local-admin only supports loopback. Configure ADMIN_TOKEN for LAN access.')
  config.adminToken = randomBytes(24).toString('hex')
  console.log(`Temporary admin token (valid until restart): ${config.adminToken}`)
}

const db = openDatabase(config.databasePath, config.demoData)
const app = createApp(db, config)
app.on('error', err => { console.error(`启动失败：${err.code || err.message}`); db.close(); process.exitCode = 1 })
app.listen(config.port, config.host, () => {
  console.log(`中华菜谱服务：http://${config.host}:${app.address().port}`)
  console.log(`管理后台：http://${config.host}:${app.address().port}/admin`)
  console.log(`模拟行为数据：${config.demoData ? '开启（非真实用户）' : '关闭'}`)
  console.log(`登录模式：${config.authMode === 'guest' ? '访客调试（不用于正式发布）' : '微信登录（需配置服务端 AppID / AppSecret）'}`)
})
for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => app.close(() => { db.close(); process.exit(0) }))
