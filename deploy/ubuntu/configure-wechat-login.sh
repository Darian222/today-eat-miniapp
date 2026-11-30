#!/usr/bin/env bash
# Configure only the existing installation's WeChat identity credentials.
set +x
set -euo pipefail
umask 077

config=/opt/today-eat/config/server.env
runtime=/opt/today-eat/runtime/current/bin/node
expected_app_id=wx2906ad82d28162e7
stage=''
health=''
backup=''
applied=false

cleanup() {
  result=$?
  trap - EXIT
  unset app_secret secret_confirmation
  if [[ "$result" != 0 && "$applied" == true ]]; then
    if install -o root -g today-eat -m 0640 "$backup" "$config" && systemctl restart today-eat-admin; then
      echo '配置检查失败，已恢复原配置并重启服务。' >&2
    else
      echo "配置检查失败，自动恢复未完成。原配置备份：$backup" >&2
    fi
  fi
  [[ -z "$stage" ]] || rm -f -- "$stage"
  [[ -z "$health" ]] || rm -f -- "$health"
  exit "$result"
}
trap cleanup EXIT

[[ "$EUID" == 0 ]] || { echo '请使用 sudo -n bash 运行此脚本。' >&2; exit 1; }
[[ -f "$config" && ! -L "$config" && -x "$runtime" ]] || {
  echo '未找到预期的现有服务配置或运行环境，未作修改。' >&2; exit 1;
}
for required in awk curl systemctl install mktemp chown chmod flock; do
  command -v "$required" >/dev/null || { echo "缺少命令：$required" >&2; exit 1; }
done
exec 9>/opt/today-eat/config/.wechat-config.lock
flock -n 9 || { echo '另一项微信配置正在执行，请稍后重试。' >&2; exit 1; }
systemctl is-active --quiet today-eat-admin || {
  echo '现有服务没有运行，请先检查服务状态，未修改配置。' >&2; exit 1;
}

printf '本项目 AppID：%s\n' "$expected_app_id"
echo '请确认你取得的是同一小程序的 AppSecret，只在此服务器终端输入。'
IFS= read -r -p '小程序 AppID（直接回车使用上述值）：' app_id </dev/tty
app_id=${app_id:-$expected_app_id}
[[ "$app_id" == "$expected_app_id" ]] || {
  echo 'AppID 与本项目不一致，未作修改。请先核对微信开发者工具中的 AppID。' >&2; exit 1;
}
IFS= read -r -s -p '输入小程序 AppSecret（输入时不显示字符）：' app_secret </dev/tty
printf '\n'
[[ "$app_secret" =~ ^[A-Za-z0-9_-]+$ && ${#app_secret} -le 256 ]] || {
  echo 'AppSecret 为空或含不支持的字符，请重新复制，未作修改。' >&2; exit 1;
}
IFS= read -r -s -p '再次输入 AppSecret：' secret_confirmation </dev/tty
printf '\n'
[[ "$app_secret" == "$secret_confirmation" ]] || {
  echo '两次输入不一致，未作修改。' >&2; exit 1;
}
unset secret_confirmation

stage=$(mktemp "$config.wechat-next.XXXXXX")
# Preserve all unrelated one-line systemd EnvironmentFile assignments verbatim.
# Refuse multiline/unknown syntax instead of changing a fragment of a value.
if ! awk '
  function complete_value(line, value, quote, i, c, escaped) {
    value = line
    sub(/^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*=/, "", value)
    quote = ""; escaped = 0
    for (i = 1; i <= length(value); i++) {
      c = substr(value, i, 1)
      if (escaped) { escaped = 0; continue }
      if (c == "\\" && quote != sprintf("%c", 39)) { escaped = 1; continue }
      if (quote != "") { if (c == quote) quote = ""; continue }
      if (c == "\"" || c == sprintf("%c", 39)) quote = c
    }
    return quote == "" && !escaped
  }
  /^[[:space:]]*([#;]|$)/ { print; next }
  !/^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*=/ { exit 1 }
  !complete_value($0) { exit 1 }
  /^[[:space:]]*(AUTH_MODE|WECHAT_APP_ID|WECHAT_APP_SECRET)=/ { next }
  { print }
' "$config" >"$stage"; then
  echo '现有配置包含未支持的格式，未作修改；请勿把配置全文发到聊天。' >&2
  exit 1
fi
printf '%s\n' 'AUTH_MODE=wechat' "WECHAT_APP_ID=$app_id" "WECHAT_APP_SECRET=$app_secret" >>"$stage"
unset app_secret
chown root:today-eat "$stage"
chmod 0640 "$stage"
backup=$(mktemp "$config.wechat-backup.XXXXXX")
install -o root -g root -m 0600 "$config" "$backup"
applied=true
mv -- "$stage" "$config"
stage=''
systemctl restart today-eat-admin

health=$(mktemp /tmp/today-eat-wechat-health.XXXXXX)
ready=false
for attempt in {1..15}; do
  if curl --noproxy '*' --fail --silent --max-time 2 http://127.0.0.1:3000/api/health -o "$health" &&
    "$runtime" --input-type=module - "$health" <<'CHECK_HEALTH'
import { readFileSync } from 'node:fs';
try {
  const health = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  if (health.ok !== true || health.authMode !== 'wechat' || health.loginReady !== true) process.exitCode = 1;
} catch { process.exitCode = 1; }
CHECK_HEALTH
  then
    ready=true
    break
  fi
  sleep 1
done
[[ "$ready" == true ]] || { echo '重启后的微信配置健康检查未通过。' >&2; exit 1; }
applied=false
echo '微信登录配置已保存，服务已重启：ok=true，authMode=wechat，loginReady=true。'
printf '原配置备份：%s（仅服务器管理员可读取）\n' "$backup"
echo '这仅说明配置齐备；请在小程序连接 https://admin.darianhome.cn 后，点击微信快捷登录进行实际验证。'
