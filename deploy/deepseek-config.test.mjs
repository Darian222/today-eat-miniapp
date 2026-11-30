import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { deepseekEnvironment, checkedModelModule, normalizedHash } from './deepseek-config.mjs'

test('DeepSeek配置只替换模型字段，逐字保留微信、管理员、数据库和注释', () => {
  const keep = '# fixture only\r\nAUTH_MODE=wechat\r\nWECHAT_APP_SECRET="fixture-wechat"\r\nADMIN_TOKEN=fixture-admin\r\nDATABASE_PATH=/fixture/keep.db\r\nOTHER="keep \'quoted\' value"\r\n'
  const source = keep + 'LLM_BASE_URL=https://old.example\n LLM_API_KEY=old-fixture\nLLM_API_KEY=duplicate-fixture\nLLM_MODEL=old\nLLM_ENABLE_THINKING=true\nLLM_TIMEOUT_MS=8000\n'
  const next = deepseekEnvironment(source, 'fixture-deepseek-only')
  assert.ok(next.startsWith(keep))
  assert.equal(next.match(/^LLM_API_KEY=/gm).length, 1)
  assert.ok(next.includes('LLM_BASE_URL=https://api.deepseek.com\nLLM_MODEL=deepseek-flash\n'))
  assert.ok(next.endsWith('LLM_ENABLE_THINKING=false\nLLM_TIMEOUT_MS=15000\n'))
  assert.ok(!next.includes('old-fixture') && !next.includes('duplicate-fixture'))
  assert.equal(deepseekEnvironment(next, 'fixture-deepseek-only'), next)
})

test('配置格式歧义和密钥注入在生成任何替换内容前拒绝，错误不含原值', () => {
  for (const source of ['SECRET="first\nsecond"\n', 'SECRET=continuation\\\nnext\n', 'export SECRET=fixture\n', 'invalid line\n', 'SECRET=bad\0value\n']) {
    assert.throws(() => deepseekEnvironment(source, 'fixture-key'), error => error.message === 'environment_format')
  }
  for (const key of ['', 'line\nADMIN_TOKEN=changed', 'space key', 'quote"key', 'key$(command)']) {
    assert.throws(() => deepseekEnvironment('ADMIN_TOKEN=keep\n', key), error => error.message === 'key_format')
  }
})

test('AI模块只接受已知原版或新版，CRLF可兼容，未知改动不能被覆盖', () => {
  const old = 'known old\n', desired = "export async function modelJSON() { return 'api.deepseek.com' }\n"
  const hashes = [normalizedHash(old), normalizedHash(desired)]
  assert.equal(checkedModelModule(old.replace(/\n/g, '\r\n'), desired, hashes), desired)
  assert.equal(checkedModelModule(desired, desired, hashes), desired)
  assert.throws(() => checkedModelModule(old + 'unreviewed', desired, hashes), /unknown_installed_module/)
  assert.throws(() => checkedModelModule(old, 'empty update', hashes), /invalid_model_payload/)
})

function deliveryHelper(t) {
  const script = fs.readFileSync(new URL('../output/deploy/configure-deepseek-20261025.sh', import.meta.url), 'utf8')
  const encoded = /^helper_payload='([A-Za-z0-9+/=]+)'$/m.exec(script)?.[1]
  assert.ok(encoded, 'Generate the reviewed standalone update before running this test')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'today-eat-deepseek-test-'))
  t.after(() => {
    const resolved = fs.realpathSync(directory), parent = fs.realpathSync(os.tmpdir())
    assert.equal(path.dirname(resolved).toLowerCase(), parent.toLowerCase())
    assert.ok(path.basename(resolved).startsWith('today-eat-deepseek-test-'))
    fs.rmSync(resolved, { recursive: true })
  })
  const helper = path.join(directory, 'helper.mjs')
  fs.writeFileSync(helper, Buffer.from(encoded, 'base64'))
  const run = (...args) => spawnSync(process.execPath, [helper, ...args], { encoding: 'utf8', input: 'fixture-only-key' })
  return { script, directory, helper, run }
}

test('交付包helper语法正确且嵌入当前AI模块，错误路径拒绝而不读取私密配置', t => {
  const { directory, helper, run } = deliveryHelper(t)
  assert.equal(spawnSync(process.execPath, ['--check', helper], { encoding: 'utf8' }).status, 0)
  const source = fs.readFileSync(helper, 'utf8')
  const payload = /const desired = Buffer\.from\("([A-Za-z0-9+/=]+)"/.exec(source)?.[1]
  assert.ok(payload)
  assert.equal(Buffer.from(payload, 'base64').toString('utf8'), fs.readFileSync(new URL('../server/src/ai.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n'))
  const config = path.join(directory, 'keep.env')
  fs.writeFileSync(config, 'ADMIN_TOKEN=unchanged-fixture\n')
  const result = run('prepare', config, path.join(directory, 'next.env'), path.join(directory, 'module.js'), path.join(directory, 'next.js'))
  assert.notEqual(result.status, 0)
  assert.ok(!result.stdout.includes('fixture-only-key') && !result.stderr.includes('unchanged-fixture'))
  assert.equal(fs.readFileSync(config, 'utf8'), 'ADMIN_TOKEN=unchanged-fixture\n')
  assert.equal(fs.existsSync(path.join(directory, 'next.env')), false)
})

test('交付包匿名验证仅调用给定模型模块，不打开数据库，不输出密钥或模型正文', t => {
  const { directory, run } = deliveryHelper(t)
  const config = path.join(directory, 'probe.env'), module = path.join(directory, 'probe.mjs')
  fs.writeFileSync(config, 'LLM_BASE_URL=https://api.deepseek.com\nLLM_MODEL=deepseek-flash\nLLM_API_KEY=fixture-private-only\n')
  fs.writeFileSync(module, `export async function modelJSON(config, system, payload) {
    if (config.llmApiKey !== 'fixture-private-only' || config.llmEnableThinking !== false || !system.includes('JSON') || Object.keys(payload).join() !== 'check') throw new Error('invalid');
    return {ok:true, internal:'never-output-this'};
  }`)
  const result = run('probe', config, module)
  assert.equal(result.status, 0)
  for (const value of ['fixture-private-only', 'never-output-this']) assert.ok(!result.stdout.includes(value) && !result.stderr.includes(value))
  fs.writeFileSync(module, 'export async function modelJSON() { throw new Error("fixture-private-only") }')
  const failed = run('probe', config, module)
  assert.notEqual(failed.status, 0)
  assert.ok(!failed.stdout.includes('fixture-private-only') && !failed.stderr.includes('fixture-private-only'))
})

test('交付包重启检查要求模型启用且菜谱数量、微信和身份模式保持不变', t => {
  const { directory, run } = deliveryHelper(t)
  const old = path.join(directory, 'before.json'), next = path.join(directory, 'after.json')
  const baseline = { ok: true, modelConfigured: false, recipeCount: 427, authMode: 'wechat', loginReady: true, demoData: false }
  fs.writeFileSync(old, JSON.stringify(baseline))
  fs.writeFileSync(next, JSON.stringify({ ...baseline, modelConfigured: true }))
  assert.equal(run('health', old, next).status, 0)
  for (const patch of [{ modelConfigured: false }, { authMode: 'guest' }, { loginReady: false }, { recipeCount: 0 }, { demoData: true }]) {
    fs.writeFileSync(next, JSON.stringify({ ...baseline, modelConfigured: true, ...patch }))
    assert.notEqual(run('health', old, next).status, 0)
  }
})
