import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { normalizedHash } from './deepseek-config.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const baseline = spawnSync('tar.exe', ['-xOf', path.join(root, 'output/deploy/today-eat-admin-20261022-v2.zip'), 'server/src/ai.js'], { encoding: 'utf8', windowsHide: true })
if (baseline.status !== 0) throw new Error('Cannot read the retained deployment baseline')
const desired = fs.readFileSync(path.join(root, 'server/src/ai.js'), 'utf8').replace(/\r\n/g, '\n')
const allowed = [...new Set([normalizedHash(baseline.stdout), normalizedHash(desired)])]
const helper = fs.readFileSync(path.join(root, 'deploy/deepseek-config.mjs'), 'utf8') + `
import fs from 'node:fs';
import { parseEnv } from 'node:util';
import { pathToFileURL } from 'node:url';
const desired = Buffer.from(${JSON.stringify(Buffer.from(desired).toString('base64'))}, 'base64').toString('utf8');
const allowed = ${JSON.stringify(allowed)};
const [action, ...args] = process.argv.slice(2);
try {
  if (action === 'prepare' && args.length === 4) {
    const [config, stage, module, next] = args;
    if (config !== '/opt/today-eat/config/server.env' || module !== '/opt/today-eat/app/server/src/ai.js' ||
      !/^\\/opt\\/today-eat\\/config\\/server\\.env\\.deepseek-next\\.[A-Za-z0-9]+$/.test(stage) ||
      !/^\\/opt\\/today-eat\\/app\\/server\\/src\\/\\.deepseek-next\\.[A-Za-z0-9]+\\.js$/.test(next)) throw new Error('unexpected_paths');
    for (const name of [config, stage, module, next]) {
      const stat = fs.lstatSync(name);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error('not_regular');
    }
    if (fs.statSync(stage).size || fs.statSync(next).size) throw new Error('stage_not_empty');
    const key = fs.readFileSync(0, 'utf8');
    const environment = deepseekEnvironment(fs.readFileSync(config, 'utf8'), key);
    const source = checkedModelModule(fs.readFileSync(module, 'utf8'), desired, allowed);
    fs.writeFileSync(stage, environment); fs.writeFileSync(next, source);
  } else if (action === 'probe' && args.length === 2) {
    const env = parseEnv(fs.readFileSync(args[0], 'utf8'));
    const { modelJSON } = await import(pathToFileURL(args[1]).href);
    const value = await modelJSON({ llmBaseUrl: env.LLM_BASE_URL, llmModel: env.LLM_MODEL, llmApiKey: env.LLM_API_KEY,
      llmEnableThinking: false, llmTimeoutMs: 15000 }, 'Only return JSON {"ok":true}.', { check: 'anonymous-connectivity-only' });
    if (value.ok !== true) throw new Error('invalid_probe');
    console.log('DeepSeek匿名JSON调用通过。');
  } else if (action === 'health' && args.length === 2) {
    const previous = JSON.parse(fs.readFileSync(args[0], 'utf8')), current = JSON.parse(fs.readFileSync(args[1], 'utf8'));
    if (previous.ok !== true || current.ok !== true || current.modelConfigured !== true ||
      ['recipeCount', 'authMode', 'loginReady', 'demoData'].some(key => current[key] !== previous[key])) throw new Error('health_changed');
  } else throw new Error('unsupported_action');
} catch {
  console.error('检查未通过。请核对DeepSeek密钥、模型权限、网络或已安装版本；不要发送配置文件或密钥。');
  process.exitCode = 1;
}
`
const template = fs.readFileSync(path.join(root, 'deploy/ubuntu/configure-deepseek.sh'), 'utf8').replace(/\r\n/g, '\n')
if (template.split('__DEEPSEEK_HELPER_BASE64__').length !== 2) throw new Error('Unexpected template')
const output = path.join(root, 'output/deploy/configure-deepseek-20261025.sh')
fs.writeFileSync(output, template.replace('__DEEPSEEK_HELPER_BASE64__', Buffer.from(helper).toString('base64')))
console.log(`Created ${path.relative(root, output)} (${fs.statSync(output).size} bytes)`)
