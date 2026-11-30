import test from 'node:test'
import assert from 'node:assert/strict'
import { modelJSON, parseIntent } from '../src/ai.js'

test('思考模式环境参数只接受明确的 true 或 false', async () => {
  const previous = process.env.LLM_ENABLE_THINKING
  try {
    for (const [input, expected] of [[undefined, undefined], ['', undefined], ['false', false], ['true', true], ['FALSE', undefined], ['0', undefined]]) {
      if (input === undefined) delete process.env.LLM_ENABLE_THINKING
      else process.env.LLM_ENABLE_THINKING = input
      const { config } = await import(`../src/config.js?thinking=${encodeURIComponent(String(input))}`)
      assert.equal(config.llmEnableThinking, expected)
    }
  } finally {
    if (previous === undefined) delete process.env.LLM_ENABLE_THINKING
    else process.env.LLM_ENABLE_THINKING = previous
  }
})

test('DeepSeek官方根地址与v1地址使用thinking.type，默认关闭思考且保留JSON输出', async () => {
  for (const base of ['https://api.deepseek.com', 'https://api.deepseek.com/v1/']) {
    for (const enabled of [undefined, false, true]) {
      let sent
      const result = await modelJSON({ llmBaseUrl: base, llmApiKey: 'fixture-only', llmModel: 'deepseek-flash', llmEnableThinking: enabled,
        fetcher: async (url, options) => {
          assert.equal(url.href, base.replace(/\/$/, '') + '/chat/completions')
          sent = JSON.parse(options.body)
          return { ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }] }) }
        }
      }, '请返回 JSON {"ok":true}', { test: true })
      assert.deepEqual(result, { ok: true })
      assert.deepEqual(sent.thinking, { type: enabled === true ? 'enabled' : 'disabled' })
      assert.equal(Object.hasOwn(sent, 'enable_thinking'), false)
      assert.deepEqual(sent.response_format, { type: 'json_object' })
      assert.ok(sent.max_tokens >= 2048)
      assert.equal(Object.hasOwn(sent, 'temperature'), enabled !== true)
    }
  }
})

test('DeepSeek空内容、截断和非对象结果触发规则回退，不把推理文字当最终JSON', async () => {
  for (const choice of [
    { finish_reason: 'stop', message: { content: '', reasoning_content: '{"maxTime":99}' } },
    { finish_reason: 'length', message: { content: '{"maxTime":99}' } },
    { finish_reason: 'stop', message: { content: '[]' } },
    { finish_reason: 'stop', message: { content: 'null' } }
  ]) {
    const result = await parseIntent({ llmBaseUrl: 'https://api.deepseek.com', llmApiKey: 'fixture-only', llmModel: 'deepseek-flash',
      fetcher: async () => ({ ok: true, json: async () => ({ choices: [choice] }) }) }, '不吃花生，20分钟')
    assert.equal(result.mode, 'fallback')
    assert.equal(result.filters.maxTime, 20)
    assert.ok(result.filters.excludeIngredients.includes('花生'))
  }
})

test('思考模式仅在明确配置布尔值时传给兼容模型接口', async () => {
  for (const input of [undefined, false, true, 'false']) {
    let sent
    const result = await parseIntent({
      llmBaseUrl: 'https://model.example.invalid/v1',
      llmApiKey: 'test-only',
      llmModel: 'test-model',
      llmEnableThinking: input,
      fetcher: async (url, options) => {
        assert.equal(url.href, 'https://model.example.invalid/v1/chat/completions')
        sent = JSON.parse(options.body)
        return { ok: true, json: async () => ({ choices: [{ message: { content: '{"maxTime":20}' } }] }) }
      }
    }, '想快速做好')
    assert.equal(result.mode, 'model')
    assert.equal(result.filters.maxTime, 20)
    assert.deepEqual(sent.response_format, { type: 'json_object' })
    if (typeof input === 'boolean') assert.equal(sent.enable_thinking, input)
    else assert.equal(Object.hasOwn(sent, 'enable_thinking'), false)
  }
})
