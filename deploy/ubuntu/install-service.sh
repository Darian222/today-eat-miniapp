#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ "$(uname -s)" != Linux ]]; then
  echo 'Run this script in the Ubuntu server terminal, not on Windows.' >&2
  exit 1
fi
release_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
install_root=/opt/today-eat
node_binary="$install_root/runtime/current/bin/node"
unit=/etc/systemd/system/today-eat-admin.service
for required in server/src/index.js server/public/index.html server/package.json \
  server/data/recipes.db server/catalog/nutrition-reference/references.json \
  utils/ingredient-matching.js deploy/ubuntu/today-eat-admin.service release-manifest.json; do
  [[ -f "$release_root/$required" ]] || { echo "Missing release file: $required" >&2; exit 1; }
done
[[ -x "$node_binary" ]] || { echo 'Run install-runtime.sh first.' >&2; exit 1; }
for tool in systemctl sudo ss curl getent useradd install; do
  command -v "$tool" >/dev/null || { echo "Missing command: $tool" >&2; exit 1; }
done
# Cloud console sessions can already permit sudo without a password. Check that
# permission first; use interactive validation only when it is actually needed.
if ! sudo -n true 2>/dev/null; then
  sudo -v
fi

# This is an initial installation, not an update or a database restore command.
# Refuse any pre-existing application, data, configuration or unit.
for target in "$install_root/app" "$install_root/data" "$install_root/config" "$unit"; do
  if sudo test -e "$target" || sudo test -L "$target"; then
    echo "Already exists: $target. No overwrite; inspect the existing installation first." >&2
    exit 1
  fi
done
if systemctl cat today-eat-admin.service >/dev/null 2>&1; then
  echo 'A service with this name already exists; refusing to replace it.' >&2
  exit 1
fi
if id today-eat >/dev/null 2>&1 || getent group today-eat >/dev/null 2>&1; then
  echo 'The today-eat user/group already exists; inspect ownership before installing.' >&2
  exit 1
fi
if [[ -n "$(ss -ltnH 'sport = :3000')" ]]; then
  echo 'Port 3000 is already in use; inspect it before installing.' >&2
  exit 1
fi

"$node_binary" --input-type=module - "$release_root/server/data/recipes.db" <<'CHECK_DATABASE'
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(process.argv[2], { readOnly: true });
try {
  if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Recipe snapshot is damaged.');
  const count = db.prepare('SELECT COUNT(*) AS count FROM recipes').get().count;
  if (!count) throw new Error('Recipe snapshot is empty.');
  for (const table of ['users','sessions','interactions','recommendation_logs','ai_messages','wechat_identities']) {
    if (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count) throw new Error('Release contains user data; refusing installation.');
  }
  console.log(`Checked initial recipe snapshot: ${count} records; user data empty.`);
} finally { db.close(); }
CHECK_DATABASE

echo 'Choose a NEW backend login secret: 9-128 letters, digits, underscores or hyphens.'
echo 'Type it only here in the server terminal. Input is hidden and is not added to shell history.'
IFS= read -r -s -p 'Backend login secret: ' admin_token </dev/tty
printf '\n'
if [[ ! "$admin_token" =~ ^[A-Za-z0-9_-]{9,128}$ ]]; then
  unset admin_token
  echo 'Secret must contain 9-128 letters, digits, underscores or hyphens; no changes made.' >&2
  exit 1
fi
IFS= read -r -s -p 'Repeat backend login secret: ' admin_token_confirmation </dev/tty
printf '\n'
if [[ "$admin_token" != "$admin_token_confirmation" ]]; then
  unset admin_token admin_token_confirmation
  echo 'Secrets do not match; no changes made.' >&2
  exit 1
fi
unset admin_token_confirmation

sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin today-eat
sudo install -d -m 0755 "$install_root/app/server/catalog/nutrition-reference"
sudo cp -R -- "$release_root/server/src" "$install_root/app/server/src"
sudo cp -R -- "$release_root/server/public" "$install_root/app/server/public"
sudo cp -R -- "$release_root/utils" "$install_root/app/utils"
sudo install -m 0644 "$release_root/server/package.json" "$install_root/app/server/package.json"
sudo install -m 0644 "$release_root/server/catalog/nutrition-reference/references.json" \
  "$install_root/app/server/catalog/nutrition-reference/references.json"
sudo install -m 0644 "$release_root/release-manifest.json" "$install_root/app/release-manifest.json"
sudo chmod -R u=rwX,go=rX "$install_root/app"
sudo chown -R root:root "$install_root/app"
sudo install -d -o today-eat -g today-eat -m 0700 "$install_root/data"
sudo install -o today-eat -g today-eat -m 0600 "$release_root/server/data/recipes.db" "$install_root/data/recipes.db"
sudo install -d -o root -g today-eat -m 0750 "$install_root/config"
sudo install -o root -g today-eat -m 0640 /dev/null "$install_root/config/server.env"
{
  printf '%s\n' 'HOST=127.0.0.1' 'PORT=3000' 'TRUSTED_PROXIES=127.0.0.1,::1,::ffff:127.0.0.1' 'DATABASE_PATH=/opt/today-eat/data/recipes.db' \
    'DEMO_DATA=false' 'AUTH_MODE=wechat' "ADMIN_TOKEN=$admin_token"
} | sudo tee "$install_root/config/server.env" >/dev/null
unset admin_token
sudo install -o root -g root -m 0644 "$release_root/deploy/ubuntu/today-eat-admin.service" "$unit"
sudo systemctl daemon-reload
sudo systemctl enable --now today-eat-admin.service

for attempt in {1..15}; do
  if curl --fail --silent --show-error --max-time 2 http://127.0.0.1:3000/api/health 2>/dev/null; then
    printf '\nBackend is running on 127.0.0.1:3000. Next configure the admin subdomain and HTTPS.\n'
    echo 'No Nginx or public firewall rules were changed by this installer.'
    exit 0
  fi
  sleep 1
done
echo 'The service was installed, but health verification failed. Check systemctl status locally; do not rerun this initial installer over existing data.' >&2
exit 1
