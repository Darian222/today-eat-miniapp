import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// The retained v2 release has the same original WeChat module; only its service
// installer's sudo preflight differs from the superseded first release.
const original = spawnSync('tar.exe', ['-xOf', path.join(root, 'output/deploy/today-eat-admin-20261022-v2.zip'), 'server/src/wechat.js'], { encoding: 'utf8', windowsHide: true })
if (original.status !== 0) throw new Error('Cannot read the known deployment source')
const oldSource = original.stdout.replace(/\r\n/g, '\n')
const newSource = fs.readFileSync(path.join(root, 'server/src/wechat.js'), 'utf8').replace(/\r\n/g, '\n')
const start = '  if (data.errcode'
const end = '  if (typeof data.openid'
const prefix = source => source.slice(0, source.indexOf(start))
const suffix = source => source.slice(source.indexOf(end))
if (!oldSource.includes(start) || !newSource.includes(start) || !oldSource.includes(end) || !newSource.includes(end) || prefix(oldSource) !== prefix(newSource) || suffix(oldSource) !== suffix(newSource)) throw new Error('Unexpected changes outside the diagnostic branch')
const oldHash = createHash('sha256').update(oldSource).digest('hex')
const payload = newSource.length ? Buffer.from(newSource).toString('base64') : (() => { throw new Error('Empty payload') })()

const script = String.raw`#!/usr/bin/env bash
# Update only the known WeChat login module; never read environment or user data.
set +x
set -euo pipefail
umask 077
target=/opt/today-eat/app/server/src/wechat.js
runtime=/opt/today-eat/runtime/current/bin/node
service=today-eat-admin
workdir=''
backup=''
applied=false

cleanup() {
  result=$?
  trap - EXIT
  if [[ "$result" != 0 && "$applied" == true ]]; then
    if cp -a -- "$backup/wechat.js" "$target" && systemctl restart "$service"; then
      echo '检查失败，已恢复原微信登录模块并重启服务。' >&2
    else
      echo "自动恢复未完成。原模块备份：$backup/wechat.js" >&2
    fi
  fi
  if [[ -n "$workdir" ]]; then
    rm -f -- "$workdir/wechat.js" "$workdir/health.json"
    rmdir -- "$workdir" || true
  fi
  exit "$result"
}
trap cleanup EXIT

[[ "$EUID" == 0 ]] || { echo '请使用 sudo -n bash 运行。' >&2; exit 1; }
[[ -f "$target" && ! -L "$target" && -x "$runtime" ]] || { echo '未找到现有服务模块或运行环境，未作修改。' >&2; exit 1; }
for tool in systemctl curl cp mv chmod chown mktemp flock; do
  command -v "$tool" >/dev/null || { echo "缺少命令：$tool" >&2; exit 1; }
done
exec 9>/opt/today-eat/.wechat-diagnostics.lock
flock -n 9 || { echo '另一项微信登录更新正在执行，请稍后重试。' >&2; exit 1; }
systemctl is-active --quiet "$service" || { echo '服务未运行，未作修改。' >&2; exit 1; }
workdir=$(mktemp -d /opt/today-eat/app/server/src/.wechat-diagnostics.XXXXXX)
stage="$workdir/wechat.js"
state=$("$runtime" --input-type=module - "$target" "$stage" <<'PATCH_MODULE'
import fs from 'node:fs';
import { createHash } from 'node:crypto';
try {
  const current = fs.readFileSync(process.argv[2], 'utf8').replace(/\r\n/g, '\n');
  const desired = Buffer.from(${JSON.stringify(payload)}, 'base64').toString('utf8');
  if (current === desired) console.log('unchanged');
  else {
    if (createHash('sha256').update(current).digest('hex') !== '${oldHash}') throw new Error();
    fs.writeFileSync(process.argv[3], desired, { flag: 'wx', mode: 0o600 });
    console.log('changed');
  }
} catch {
  console.error('微信登录模块版本不符合已知版本，未修改。请反馈此提示，不要上传配置文件。');
  process.exitCode = 1;
}
PATCH_MODULE
)
if [[ "$state" == changed ]]; then
  "$runtime" --check "$stage"
  chmod --reference="$target" "$stage"
  chown --reference="$target" "$stage"
  backup=$(mktemp -d /opt/today-eat/wechat-diagnostics-backup.XXXXXX)
  cp -a -- "$target" "$backup/wechat.js"
  applied=true
  mv -- "$stage" "$target"
  systemctl restart "$service"
elif [[ "$state" != unchanged ]]; then
  echo '更新状态异常，未作修改。' >&2; exit 1
fi

ready=false
for attempt in {1..12}; do
  if curl --noproxy '*' --fail --silent --max-time 2 http://127.0.0.1:3000/api/health -o "$workdir/health.json" &&
    "$runtime" --input-type=module - "$workdir/health.json" <<'CHECK_HEALTH'
import fs from 'node:fs';
try {
  const value = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  if (value.ok !== true || value.authMode !== 'wechat' || value.loginReady !== true) process.exitCode = 1;
} catch { process.exitCode = 1; }
CHECK_HEALTH
  then ready=true; break; fi
  sleep 1
done
[[ "$ready" == true ]] || { echo '服务健康检查未通过。' >&2; exit 1; }
status=$(curl --noproxy '*' --silent --show-error --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/api/admin/stats)
[[ "$status" == 401 ]] || { echo '管理接口鉴权检查未通过。' >&2; exit 1; }
applied=false
if [[ "$state" == changed ]]; then printf '微信错误码提示已启用，原模块备份：%s\n' "$backup"; else echo '微信错误码提示已启用，无需重复更新。'; fi
echo '服务健康检查通过，未登录管理接口仍为401。没有修改口令、微信密钥、Nginx或数据库。'
echo '请在小程序重新点击一次微信快捷登录；若失败，只需反馈页面中的微信错误码与提示。'
`
const output = path.join(root, 'output/deploy/enable-wechat-diagnostics-20261023.sh')
fs.writeFileSync(output, script, { encoding: 'utf8' })
console.log(`Created ${path.relative(root, output)} (${Buffer.byteLength(script)} bytes)`)
