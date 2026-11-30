import { createHash } from 'node:crypto'

const managed = new Set(['LLM_BASE_URL', 'LLM_MODEL', 'LLM_API_KEY', 'LLM_ENABLE_THINKING', 'LLM_TIMEOUT_MS'])
export const normalizedHash = value => createHash('sha256').update(value.replace(/\r\n/g, '\n')).digest('hex')

function completeValue(value) {
  let quote = '', escaped = false
  for (const character of value) {
    if (escaped) { escaped = false; continue }
    if (character === '\\' && quote !== "'") { escaped = true; continue }
    if (quote) { if (character === quote) quote = ''; continue }
    if (character === '"' || character === "'") quote = character
  }
  return !quote && !escaped
}

// Preserve unrelated assignments/comments byte for byte. Refuse ambiguous
// multiline syntax rather than editing part of a credential or executing it.
export function deepseekEnvironment(source, key) {
  if (typeof source !== 'string' || source.includes('\0')) throw new Error('environment_format')
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(key)) throw new Error('key_format')
  const retained = []
  for (const record of source.match(/[^\n]*\n|[^\n]+$/g) || []) {
    const line = record.replace(/\r?\n$/, '')
    if (/^\s*(?:[#;]|$)/.test(line)) { retained.push(record); continue }
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line)
    if (!match || !completeValue(match[2])) throw new Error('environment_format')
    if (!managed.has(match[1])) retained.push(record)
  }
  let result = retained.join('')
  if (result && !result.endsWith('\n')) result += '\n'
  return result + ['LLM_BASE_URL=https://api.deepseek.com', 'LLM_MODEL=deepseek-flash',
    `LLM_API_KEY=${key}`, 'LLM_ENABLE_THINKING=false', 'LLM_TIMEOUT_MS=15000', ''].join('\n')
}

export function checkedModelModule(current, desired, allowedHashes) {
  if (!Array.isArray(allowedHashes) || !allowedHashes.includes(normalizedHash(current))) throw new Error('unknown_installed_module')
  if (!desired.includes('export async function modelJSON(') || !desired.includes("'api.deepseek.com'")) throw new Error('invalid_model_payload')
  return desired.replace(/\r\n/g, '\n')
}
