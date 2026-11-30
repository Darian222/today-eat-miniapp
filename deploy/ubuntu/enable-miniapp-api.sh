#!/usr/bin/env bash
# Enable the existing authenticated mini-program API on the admin HTTPS host.
# Run with sudo -n bash; no application data or secret configuration is read.
set -euo pipefail
set +x

site=/etc/nginx/conf.d/today-eat-admin.conf
runtime=/opt/today-eat/runtime/current/bin/node
host=admin.darianhome.cn
workdir=
stage=
backup=
rollback=0

if [[ $(id -u) -ne 0 ]]; then
    echo '请使用 sudo -n bash 运行此脚本。'
    exit 1
fi
for program in nginx systemctl curl mktemp cp mv; do
    command -v "$program" >/dev/null || { echo '服务器缺少所需系统工具，未修改配置。'; exit 1; }
done
[[ -f "$site" && ! -L "$site" && -x "$runtime" ]] || {
    echo '未找到已部署的后台配置或独立 Node 运行时，未修改配置。'
    exit 1
}

cleanup() {
    result=$?
    trap - EXIT
    if [[ "$result" -ne 0 && "$rollback" -eq 1 ]]; then
        echo '启用后的检查未通过，正在恢复原站点配置。'
        if cp -a -- "$backup" "$site" && nginx -t && systemctl reload nginx; then
            echo '已恢复原配置。请保留错误输出后反馈，不要关闭证书校验。'
        else
            printf '自动恢复未完成，请检查 Nginx。原配置备份：%s\n' "$backup"
        fi
    fi
    [[ -z "$stage" ]] || rm -f -- "$stage"
    if [[ -n "$workdir" ]]; then
        rm -f -- "$workdir/upstream.json" "$workdir/health.json" "$workdir/next.conf"
        rmdir -- "$workdir" 2>/dev/null || true
    fi
    exit "$result"
}
trap cleanup EXIT

nginx -t
workdir=$(mktemp -d /tmp/today-eat-miniapp.XXXXXX)
curl --noproxy '*' --fail --silent --show-error --connect-timeout 3 --max-time 10 \
    http://127.0.0.1:3000/api/health -o "$workdir/upstream.json"
"$runtime" - "$workdir/upstream.json" <<'HEALTH'
const fs = require('node:fs');
try {
    const value = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    if (value.ok !== true || value.authMode !== 'wechat' || typeof value.loginReady !== 'boolean') throw new Error();
} catch {
    console.error('后台健康检查未通过，或服务并非微信登录模式。未修改 Nginx。');
    process.exit(1);
}
HEALTH

change=$("$runtime" - "$site" "$workdir/next.conf" <<'PATCH'
const fs = require('node:fs');
// BEGIN CONFIG PATCH CORE (pure function, also used by fixture verification)
function patchConfiguration(source) {
    const fail = () => { throw new Error('站点配置与已知部署格式不一致，未修改配置。'); };
    const tokens = [];
    for (let i = 0; i < source.length;) {
        if (/\s/.test(source[i])) { i++; continue; }
        if (source[i] === '#') { while (i < source.length && source[i] !== '\n') i++; continue; }
        const start = i;
        if ('{};'.includes(source[i])) { tokens.push({ value: source[i++], start, end: i }); continue; }
        let value = '';
        while (i < source.length && !/[\s{};#]/.test(source[i])) {
            if (source[i] === '"' || source[i] === "'") {
                const quote = source[i++];
                while (i < source.length && source[i] !== quote) {
                    if (source[i] === '\\') { i++; if (i >= source.length) fail(); }
                    value += source[i++];
                }
                if (source[i++] !== quote) fail();
            } else if (source[i] === '\\') {
                if (++i >= source.length) fail();
                value += source[i++];
            } else value += source[i++];
        }
        tokens.push({ value, start, end: i });
    }
    let cursor = 0;
    function parse(nested = false) {
        const nodes = [];
        while (cursor < tokens.length) {
            if (tokens[cursor].value === '}') {
                if (!nested) fail();
                cursor++;
                return nodes;
            }
            const start = tokens[cursor].start, head = [];
            while (cursor < tokens.length && !['{', '}', ';'].includes(tokens[cursor].value)) head.push(tokens[cursor++].value);
            if (!head.length || cursor >= tokens.length || tokens[cursor].value === '}') fail();
            const delimiter = tokens[cursor++].value;
            const children = delimiter === '{' ? parse(true) : null;
            nodes.push({ head, children, start, end: tokens[cursor - 1].end });
        }
        if (nested) fail();
        return nodes;
    }
    const roots = parse();
    if (roots.length !== 2 || roots.some(node => node.head.join(' ') !== 'server' || !node.children)) fail();
    const directives = (node, name) => node.children.filter(child => child.head[0] === name);
    const exact = (node, name, expected) => {
        const found = directives(node, name);
        if (found.length !== 1 || found[0].children || JSON.stringify(found[0].head.slice(1)) !== JSON.stringify(expected)) fail();
    };
    for (const root of roots) exact(root, 'server_name', ['admin.darianhome.cn']);
    const secure = roots.filter(root => directives(root, 'listen').some(item => item.head.slice(1).join(' ') === '443 ssl'));
    if (secure.length !== 1) fail();
    const server = secure[0];
    exact(server, 'listen', ['443', 'ssl']);
    exact(roots.find(root => root !== server), 'listen', ['80']);
    exact(server, 'ssl_certificate', ['/etc/letsencrypt/live/admin.darianhome.cn/fullchain.pem']);
    exact(server, 'ssl_certificate_key', ['/etc/letsencrypt/live/admin.darianhome.cn/privkey.pem']);
    const allowed = new Set(['listen', 'server_name', 'ssl_certificate', 'ssl_certificate_key', 'ssl_protocols',
        'client_max_body_size', 'proxy_http_version', 'proxy_set_header', 'proxy_read_timeout',
        'gzip', 'gzip_types', 'gzip_vary', 'gzip_min_length', 'gzip_comp_level', 'gzip_proxied', 'location']);
    if (server.children.some(node => !allowed.has(node.head[0]) || (node.head[0] !== 'location' && node.children))) fail();
    const expectedHeaders = new Map([
        ['Connection', ''], ['Host', '$host'], ['Authorization', '$http_authorization'],
        ['X-Real-IP', '$remote_addr'], ['X-Forwarded-For', '$proxy_add_x_forwarded_for'], ['X-Forwarded-Proto', '$scheme']
    ]);
    const headers = directives(server, 'proxy_set_header');
    if (headers.length !== expectedHeaders.size) fail();
    for (const [name, value] of expectedHeaders) {
        if (headers.filter(node => node.head.length === 3 && node.head[1] === name && node.head[2] === value).length !== 1) fail();
    }
    const locations = directives(server, 'location');
    const required = new Map([
        ['location = /', ['return', '302', '/admin/']],
        ['location = /admin', ['return', '302', '/admin/']],
        ['location ^~ /admin/', ['proxy_pass', 'http://127.0.0.1:3000']],
        ['location ^~ /api/admin/', ['proxy_pass', 'http://127.0.0.1:3000']],
        ['location /', ['return', '404']]
    ]);
    const apiHeader = 'location ^~ /api/';
    for (const node of locations) {
        const key = node.head.join(' ');
        const expected = required.get(key) || (key === apiHeader ? ['proxy_pass', 'http://127.0.0.1:3000'] : null);
        if (!expected || !node.children || node.children.length !== 1 || node.children[0].children ||
            JSON.stringify(node.children[0].head) !== JSON.stringify(expected)) fail();
    }
    for (const key of required.keys()) if (locations.filter(node => node.head.join(' ') === key).length !== 1) fail();
    const api = locations.filter(node => node.head.join(' ') === apiHeader);
    if (api.length > 1) fail();
    if (api.length === 1) return source;
    const anchor = locations.find(node => node.head.join(' ') === 'location ^~ /api/admin/');
    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    const addition = [
        '', '', '    location ^~ /api/ {',
        '        # Keep the URI and inherit server-level Authorization proxy headers.',
        '        proxy_pass http://127.0.0.1:3000;', '    }'
    ].join(newline);
    return source.slice(0, anchor.end) + addition + source.slice(anchor.end);
}
// END CONFIG PATCH CORE
try {
    const original = fs.readFileSync(process.argv[2], 'utf8');
    const next = patchConfiguration(original);
    if (next === original) process.stdout.write('unchanged');
    else {
        fs.writeFileSync(process.argv[3], next, { mode: 0o600, flag: 'wx' });
        process.stdout.write('changed');
    }
} catch {
    console.error('站点配置与已知部署格式不一致，未修改配置。请反馈此提示。');
    process.exit(1);
}
PATCH
)

if [[ "$change" == changed ]]; then
    backup=$(mktemp "$site.bak.XXXXXX")
    cp -a -- "$site" "$backup"
    stage=$(mktemp "$site.next.XXXXXX")
    cp -a -- "$site" "$stage"
    cat -- "$workdir/next.conf" > "$stage"
    rollback=1
    mv -- "$stage" "$site"
    stage=
    nginx -t
    systemctl reload nginx
elif [[ "$change" != unchanged ]]; then
    echo '未能生成可识别的配置更新，未修改站点。'
    exit 1
fi

check_https() {
    local path=$1 expected=$2 destination=$3 status=000 attempt
    for attempt in 1 2 3 4; do
        status=$(curl --noproxy '*' --silent --show-error --connect-timeout 3 --max-time 8 \
            --resolve "$host:443:127.0.0.1" -o "$destination" -w '%{http_code}' "https://$host$path") || status=000
        if [[ "$status" == "$expected" ]]; then return 0; fi
        [[ "$attempt" -eq 4 ]] || sleep 1
    done
    printf 'HTTPS 检查未通过：%s HTTP %s（应为 %s）。\n' "$path" "$status" "$expected"
    return 1
}

check_https /api/health 200 "$workdir/health.json"
"$runtime" - "$workdir/health.json" <<'HEALTH'
const fs = require('node:fs');
try {
    const value = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    if (value.ok !== true || value.authMode !== 'wechat' || typeof value.loginReady !== 'boolean') throw new Error();
    console.log(`服务状态：ok=${value.ok}，authMode=${value.authMode}，loginReady=${value.loginReady}`);
    if (!value.loginReady) console.log('接口已可达，但微信登录尚未配置：下一步在服务器私下配置小程序 AppID / AppSecret，勿发到聊天。');
} catch {
    console.error('HTTPS 健康检查返回的内容不符合预期。');
    process.exit(1);
}
HEALTH
check_https /api/me 401 /dev/null
check_https /api/admin/stats 401 /dev/null
check_https /admin/ 200 /dev/null
rollback=0
if [[ "$change" == changed ]]; then
    printf '小程序 HTTPS 接口已开放，管理接口鉴权检查通过。原配置备份：%s\n' "$backup"
else
    echo '小程序 HTTPS 接口已存在，检查通过，本次未修改配置。'
fi
echo '小程序接口地址：https://admin.darianhome.cn（不要填写 /admin/）'
echo '请在微信公众平台的服务器域名中，将此地址加入 request 合法域名。'
