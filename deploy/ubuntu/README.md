# Ubuntu 24.04 首次部署包

本包用于首次在 `159.75.146.60` 运行“今天吃食”后台，目标域名为 `admin.darianhome.cn`。不要把包解压到现有主站的网站根目录。

## 上传和解压

当前保留的首次安装包为 `today-eat-admin-20261022-v2.zip`，它修正了初版的sudo权限预检查，其他运行代码及初始菜谱快照与初版相同。2026-10-25清理时已移除被替代的初版ZIP，并将诊断补丁生成器与部署包验证器的默认读取转向v2。v2是2026-10-22的首次安装快照，不包含之后所有代码修改；已有云端服务继续使用增量更新，不重新安装或覆盖数据库。

将 `today-eat-admin-20261022-v2.zip` 上传到服务器用户目录，例如 `/home/ubuntu/`。可使用腾讯云轻量服务器的文件管理，或在本机 PowerShell 用 SCP 上传；SCP 的登录验证在本机终端完成，不向聊天提供服务器密码或私钥。

在服务器终端执行：

```sh
cd /home/ubuntu
unzip -n today-eat-admin-20261022-v2.zip -d today-eat-admin-release-20261022-v2
cd today-eat-admin-release-20261022-v2
bash deploy/ubuntu/install-runtime.sh
bash deploy/ubuntu/install-service.sh
```

如果没有 `unzip` 命令，可先执行 `sudo apt-get update` 和 `sudo apt-get install -y unzip`。安装运行时还需要 `curl`、`xz-utils`、`ca-certificates`、`tar`；Ubuntu 未带这些工具时，使用系统软件源安装缺少项。

第二个脚本会要求你输入并确认9～128个英文字母、数字、下划线或连字符组成的后台管理口令，正好9个字符也可以。输入不会显示；请自行保管，后续后台登录时使用。不要把该口令或包含它的配置文件发回聊天。

## 两个脚本的作用

`install-runtime.sh` 从 Node.js 官方站点下载固定的 `v24.22.1` Linux 运行时，按官方发布页的固定 SHA-256 校验后安装到 `/opt/today-eat/runtime/`。只建立该目录内的 `current` 链接，不替换 `/usr/bin/node`，不修改系统 Node 18、用户PATH或现有主站进程。[官方版本与校验值](https://nodejs.org/en/blog/release/v24.22.1)

`install-service.sh` 是首次安装器：若目标应用、数据、配置、系统用户或服务已存在，或3000端口被占用，就停止，避免覆盖旧部署。安装后的代码、数据和配置分别位于：

- `/opt/today-eat/app/`：后台代码与食材参考。
- `/opt/today-eat/data/recipes.db`：云端正式运行库，服务独占写入。
- `/opt/today-eat/config/server.env`：服务器端口和后台口令，权限受限。
- `today-eat-admin.service`：开机启动的 systemd 服务，只监听 `127.0.0.1:3000`。

服务安装器不修改 Nginx、DNS、主站或公网防火墙。它不自动携带本机的微信 AppSecret、百炼 API Key；这些可后续在服务器私密配置中补充，管理员浏览菜谱不依赖微信或模型密钥。

## 菜谱与用户数据范围

包内 `server/data/recipes.db` 是打包时的初始菜谱快照，保留菜谱编号、正文、来源许可、上下架、回收站状态，以及待完善菜名目录。用户、微信身份、登录会话、互动、推荐日志和AI消息表均为空；没有 `.env`、运行日志、API Key 或本机后台口令。

安装完成后，云端使用 `/opt/today-eat/data/recipes.db` 作为运行源。本机开发库不与云端自动双向同步；以后维护以实际使用的云端后台为准。不要用初始部署包覆盖已经产生新资料的云端库。

## 安装后的只读检查

```sh
sudo systemctl is-active today-eat-admin
curl --max-time 3 http://127.0.0.1:3000/api/health
curl --max-time 3 -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/admin/
curl --max-time 3 -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/api/admin/stats
```

期望服务为 `active`、健康响应 `ok:true`，登录页为200，无口令管理API为401。健康响应会真实显示当前菜谱数、`modelConfigured` 和 `loginReady`；首次仅配置后台时，后两者可能为false。

下一步才是添加 `admin` 的 DNS A 记录，取得匹配域名的 HTTPS 证书，再使用 `deploy/nginx/admin.darianhome.cn.conf.example` 添加独立 Nginx 站点。先核对其中的证书路径；执行 `sudo nginx -t` 通过后再重载。3000不需对公网开放。

2026-10-23 补充：当前正式模板还包含小程序 `/api/` 路由。已经完成后台部署的服务器不必重新运行服务安装器，使用 `enable-miniapp-api.sh` 为现有 HTTPS 站点补充接口，保留更具体的管理路由与认证。执行方法、微信合法域名和小程序地址设置见 [小程序接口部署说明](../../docs/miniapp-api-deployment.md)。微信配置未完成时，接口能连通也不能代表登录成功。

本包已在本机检查脚本语法并通过隔离服务验证，不代表已在你的 Ubuntu 服务器安装成功。出现报错应保留报错行；不要重置服务器或覆盖现有主站来解决。

## 代理限流配置（已有服务更新）

当前服务通过 `TRUSTED_PROXIES` 配置可信代理的精确连接 IP，默认不信任转发头。
使用本仓库 Nginx 模板、Node 仅监听本机时，在 `/opt/today-eat/config/server.env` 添加：

```dotenv
TRUSTED_PROXIES=127.0.0.1,::1,::ffff:127.0.0.1
```

更新服务代码并重启 `today-eat-admin` 后生效。Nginx 必须继续用 `proxy_set_header X-Real-IP $remote_addr;` 覆盖客户端传入的同名头；不要把客户端可直连的地址配置为可信代理。新安装脚本已包含本机代理配置。
