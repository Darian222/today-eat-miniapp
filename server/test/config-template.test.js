import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

test('共享配置模板不包含微信、模型或管理员真实密钥', () => {
  const template = fs.readFileSync(new URL('../.env.example', import.meta.url), 'utf8')
  for (const name of ['WECHAT_APP_SECRET', 'LLM_API_KEY', 'ADMIN_TOKEN']) {
    const line = template.split(/\r?\n/).find(value => value.startsWith(`${name}=`))
    // Compare booleans so a failure never prints a credential as an assertion diff.
    assert.ok(typeof line === 'string' && line.slice(name.length + 1).trim() === '', `${name} 模板应留空，仅在服务端私有环境填写`)
  }
})
