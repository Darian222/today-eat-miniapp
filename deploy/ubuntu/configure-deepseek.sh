#!/usr/bin/env bash
# Generated delivery embeds the reviewed helper and ai.js. No database access.
set +x
set -euo pipefail
umask 077
config=/opt/today-eat/config/server.env
module=/opt/today-eat/app/server/src/ai.js
runtime=/opt/today-eat/runtime/current/bin/node
service=today-eat-admin
helper_payload='__DEEPSEEK_HELPER_BASE64__'
stage=''; module_stage=''; helper=''; before=''; after=''; backup=''; applied=false
cleanup() {
  result=$?
  trap - EXIT
  unset api_key key_confirmation
  if [[ "$result" != 0 && "$applied" == true ]]; then
    if cp -p -- "$backup/ai.js" "$module" && install -o root -g today-eat -m 0640 "$backup/server.env" "$config" && systemctl restart "$service"; then
      echo '检查失败，已恢复原AI模块及配置并重启服务。' >&2
    else
      printf '自动恢复未完成，原文件备份：%s\n' "$backup" >&2
    fi
  fi
  for temporary in "$stage" "$module_stage" "$helper" "$before" "$after"; do
    [[ -z "$temporary" ]] || rm -f -- "$temporary"
  done
  exit "$result"
}
trap cleanup EXIT
[[ "$EUID" == 0 ]] || { echo '请使用 sudo -n bash 运行。' >&2; exit 1; }
[[ "$helper_payload" != __DEEPSEEK_* ]] || { echo '请运行生成后的单文件下载包。' >&2; exit 1; }
for required in curl systemctl install mktemp flock sha256sum awk base64 cp mv chmod chown; do
  command -v "$required" >/dev/null || { printf '缺少命令：%s\n' "$required" >&2; exit 1; }
done
for existing in "$config" "$module"; do
  [[ -f "$existing" && ! -L "$existing" ]] || { echo '未找到预期的普通配置或模块文件，未作修改。' >&2; exit 1; }
done
[[ -x "$runtime" ]] || { echo '未找到专用Node运行时。' >&2; exit 1; }
exec 9>/opt/today-eat/.deepseek-config.lock
flock -n 9 || { echo '另一项DeepSeek更新正在执行。' >&2; exit 1; }
systemctl is-active --quiet "$service" || { echo '服务未运行，未作修改。' >&2; exit 1; }
config_hash=$(sha256sum "$config" | awk '{print $1}')
module_hash=$(sha256sum "$module" | awk '{print $1}')
before=$(mktemp /tmp/today-eat-deepseek-before.XXXXXX)
after=$(mktemp /tmp/today-eat-deepseek-after.XXXXXX)
curl --noproxy '*' --fail --silent --show-error --max-time 5 http://127.0.0.1:3000/api/health -o "$before"
helper=$(mktemp /tmp/today-eat-deepseek-helper.XXXXXX.mjs)
printf '%s' "$helper_payload" | base64 --decode >"$helper"
unset helper_payload
echo '使用DeepSeek官方API：deepseek-flash，默认关闭思考，保留JSON校验。'
echo '密钥只在当前服务器终端输入，不会显示，也不要发到聊天。'
IFS= read -r -s -p '输入DeepSeek API Key：' api_key </dev/tty
printf '\n'
IFS= read -r -s -p '再次输入API Key：' key_confirmation </dev/tty
printf '\n'
[[ -n "$api_key" && "$api_key" == "$key_confirmation" ]] || { echo '密钥为空或两次不一致，未作修改。' >&2; exit 1; }
unset key_confirmation
stage=$(mktemp "$config.deepseek-next.XXXXXX")
module_stage=$(mktemp /opt/today-eat/app/server/src/.deepseek-next.XXXXXX.js)
printf '%s' "$api_key" | "$runtime" "$helper" prepare "$config" "$stage" "$module" "$module_stage"
unset api_key
"$runtime" --check "$module_stage"
echo '正在发送一次固定匿名JSON请求验证密钥及模型，不读取菜谱库或用户资料…'
"$runtime" "$helper" probe "$stage" "$module_stage"
[[ "$(sha256sum "$config" | awk '{print $1}')" == "$config_hash" && "$(sha256sum "$module" | awk '{print $1}')" == "$module_hash" ]] || {
  echo '验证期间文件已由其他操作改变，未覆盖。' >&2; exit 1;
}
backup=$(mktemp -d /opt/today-eat/deepseek-backup.XXXXXX)
cp -p -- "$module" "$backup/ai.js"
install -o root -g root -m 0600 "$config" "$backup/server.env"
chown --reference="$module" "$module_stage"
chmod --reference="$module" "$module_stage"
chown root:today-eat "$stage"
chmod 0640 "$stage"
applied=true
mv -- "$module_stage" "$module"; module_stage=''
mv -- "$stage" "$config"; stage=''
systemctl restart "$service"
ready=false
for attempt in {1..15}; do
  if curl --noproxy '*' --fail --silent --max-time 2 http://127.0.0.1:3000/api/health -o "$after" &&
    "$runtime" "$helper" health "$before" "$after"; then ready=true; break; fi
  sleep 1
done
[[ "$ready" == true ]] || { echo '重启后的检查失败。' >&2; exit 1; }
status=$(curl --noproxy '*' --silent --show-error --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/api/admin/stats)
[[ "$status" == 401 ]] || { echo '未登录管理接口检查失败。' >&2; exit 1; }
applied=false
echo 'DeepSeek匿名调用通过，配置已保存并重启服务：modelConfigured=true。'
printf '原AI模块和私有配置备份：%s（仅管理员可读）\n' "$backup"
echo '微信配置、管理口令、数据库和Nginx均保留。请在小程序验证饮食助手。'
