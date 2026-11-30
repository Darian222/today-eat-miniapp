# 腾讯云轻量服务器：后台子域名

目标地址为 `https://admin.darianhome.cn/`，进入项目后台 `/admin/`。主站继续使用 `www.darianhome.cn`。

2026-10-23 当前进度：Ubuntu 24.04 的独立后台服务已运行，`admin.darianhome.cn` 已解析到 `159.75.146.60`，HTTPS 管理页面与证书已通过公网检查；管理接口未登录返回401，HTTP ACME 路径与原主站仍正常。续期 hook 的安装和手动检查、Certbot 续期试运行均已成功。云端已更新为至少9个字符，用户已重设口令且本机认证200，公网登录页的9字符下限也已验证；网页实际登录与菜谱列表仍待用户验收。下文保留逐步部署记录，不能将准备好的配置视为已经在线生效。

2026-11-04 23:04：家庭后端已实际部署，已登录家庭面板经本机和公网 HTTPS 验证返回200；数据库迁移为v7，保留427道上架菜谱、原账号与微信/DeepSeek配置。升级前的完整代码和SQLite快照留在服务器，仅root可读。详见[家庭功能线上更新记录](family-release-20261104.md)。

## 当前保留的部署包（2026-11-04）

- `output/deploy/maintenance-family-20261104.zip`：最新家庭功能维护包，47份代码及公开资料载荷，已通过服务器副本业务测试并实际部署。本次使用 `deploy/ubuntu/apply-family-update.mjs` 执行完整快照、复制验证和停服切换，详见上述更新记录。
- `output/deploy/maintenance-readiness-20261025.zip`：前次维护包，增加后台资料检查和筛选、评估样本及回退诊断；保留为家庭版升级基线。保留配置、密钥、数据库与备份，已接通DeepSeek无需重新填写Key。配套独立验收脚本为 `verify-deployment-20261025.mjs`，见[接入与验收](deepseek-ai.md)。
- `output/deploy/maintenance-deepseek-20261025.zip`：上一版已交付维护包，保留为升级基线和可追溯交付物，不覆盖或删除。用户已另行执行DeepSeek配置脚本并实际调用成功；该配置保留于服务器私有环境。
- `output/deploy/today-eat-admin-20261022-v2.zip`：保留的首次安装快照，修正了初版的sudo权限预检查；不包含之后所有修改，不用于覆盖现有云端数据库。
- `output/deploy/admin-recipe-split-20261023.zip`：历史后台界面整合更新，包含独立栏目、分页和左右布局；三份静态文件与本轮修改前源码一致，当前维护使用上述新包。
- `output/deploy/admin-page-navigation-20261023.zip`、`output/deploy/admin-recipe-pagination-20261023.zip`：作为历史构建基线保留。后续生成器会读取并校验它们的固定SHA-256，不能当成无用压缩包删除；当前界面更新使用split包。

首次包的初版已由v2替代并清理；部署脚本、配置、数据库、备份及来源材料均保留。`build-admin-release.mjs` 的旧默认文件名仅是生成输出名，重新打包当前源码时请显式指定新名称，例如 `node deploy/build-admin-release.mjs --name=today-eat-admin-20261025.zip`，并按新包路径验证。此次清理没有构建或部署新版本。

## 添加解析

进入腾讯云 DNSPod 的 `darianhome.cn` 解析记录，新增一条：

- 主机记录：`admin`
- 记录类型：`A`
- 线路：默认
- 记录值：`159.75.146.60`
- TTL：保留默认值（通常为600秒）

保留已有 `@` 和 `www` 记录。若域名实际使用其他 DNS 服务商，应在其权威解析控制台操作，而不是更换整套 DNS 服务器。[腾讯云添加解析说明](https://cloud.tencent.com/document/product/1207/81333)

## 先检查服务器

在腾讯云轻量应用服务器详情中点击“登录”，于 Ubuntu 终端逐行执行下列只读命令。它们不读取环境密钥、数据库内容或 Nginx 配置正文：

```sh
cat /etc/os-release | head -n 6
node --version
nginx -v
sudo ss -ltnp 'sport = :3000'
curl --max-time 3 --silent --show-error http://127.0.0.1:3000/api/health
```

命令不存在或连接失败也可保留报错用于判断；不要因此重装现有站点。若3000端口已占用，先确认对应服务，再决定本项目使用哪个本机端口。

用户随后返回：系统 Node.js 为 `v18.19.1`，3000端口连接失败。说明该端口当前没有可连接的服务，不能据此认定磁盘上从未上传过代码。系统 Node 版本低于项目要求。

已准备独立运行时与首次安装脚本：[Ubuntu部署包说明](../deploy/ubuntu/README.md)。打包命令为 `node deploy/build-admin-release.mjs`，包输出到本机 `output/deploy/`。包按白名单打包运行代码和仅含菜谱目录的数据快照，不携带密钥或用户会话；独立 Node 24 与 systemd 服务不会替换系统 Node 18。云端安装仍需在服务器实际执行并验收。

## 中断后从部署命令重新开始

以下首次安装命令使用当前保留的v2部署包。先回到 `ubuntu@...$` 普通命令提示符；如仍在密码输入提示中，使用键盘快捷键 Ctrl+C 返回，不把下面命令粘贴进密码提示。

先单独执行：

```sh
sudo -n true && printf '管理员权限可用\n'
```

看到 `管理员权限可用` 即可继续。若该命令提示需要密码，先确认实际登录账号和控制台登录方式，不重复猜测密码。需要正常密码验证时，仅在服务器终端输入ubuntu用户的系统密码，输入不显示，也不向聊天发送密码。

验证成功后再复制这一段；用 `&&` 保证某一步失败后不执行后续步骤：

```sh
cd /home/ubuntu &&
ls -lh today-eat-admin-20261022-v2.zip &&
sudo apt-get update &&
sudo apt-get install -y unzip curl xz-utils ca-certificates &&
sudo unzip -n today-eat-admin-20261022-v2.zip -d today-eat-admin-release-20261022-v2 &&
cd today-eat-admin-release-20261022-v2 &&
bash deploy/ubuntu/install-runtime.sh &&
bash deploy/ubuntu/install-service.sh
```

`unzip -n` 保留已有解压文件。独立Node运行时已安装时会校验并复用，不必卸载系统Node。服务安装器仍只用于首次安装：如提示已有目录、用户或服务，应停止检查现状，不能删除云端目录后强行重跑。进入 `Backend login secret:` 时才是设置新的菜谱后台口令，和前面的sudo身份验证属于不同步骤；该口令也只在服务器终端输入。

2026-10-22 用户已确认 `whoami` 为 `ubuntu`，且 `sudo -n true` 成功。针对已上传的首版包，可只在解压目录修正服务安装脚本原来的独立 `sudo -v` 行，使其优先使用现有免密或缓存权限；此操作不修改 sudoers，也不放宽账户权限：

```sh
cd /home/ubuntu/today-eat-admin-release-20261022 &&
sudo sed -i 's/^sudo -v$/sudo -n true 2>\/dev\/null || sudo -v/' deploy/ubuntu/install-service.sh &&
bash -n deploy/ubuntu/install-service.sh &&
bash deploy/ubuntu/install-service.sh
```

只替换脚本的sudo预检查，不改变菜谱快照、后台口令或服务器鉴权配置。上面是首版安装的历史修复记录；v2部署包已经直接使用免密权限优先逻辑。2026-10-25核对两包所有成员后确认，仅安装器和对应manifest不同，首版ZIP已被v2替代并清理；诊断补丁所需的原微信模块在v2中完全相同，生成器已改读v2。

## 部署当前项目

后台需要服务器常驻运行本项目，DNS 解析本身不会上传电脑中的代码和菜谱。当前项目需要 Node.js 22.13 或更高版本，使用内置 SQLite。

部署须保留项目根目录下 `server/` 与 `utils/` 的相对结构，以及 `server/catalog/nutrition-reference/references.json`，不能仅上传 `server/src`。当前项目不依赖主站的技术栈。正式数据库位置由 `DATABASE_PATH` 指定；先核对云端是否已有运行库，已有库不得被本机副本直接覆盖。

如迁移本机菜谱库，使用 SQLite 在线备份或停服后的完整备份；服务运行时不要只复制 `recipes.db` 而漏掉尚在 WAL 中的数据。密钥与 `.env` 在服务器单独配置，不通过聊天粘贴；不要将本机开发日志或整份工程目录直接作为公开网站根目录。

同机 Nginx 反向代理时保持 `HOST=127.0.0.1`、`PORT=3000`（端口冲突时同步修改服务和反代）。管理入口需在服务器配置固定的 `ADMIN_TOKEN`，至少9个字符；不使用会在重启后变化的 `--local-admin` 作为线上登录方式。进程应由 systemd 等服务管理器保持运行，避免关闭网页终端后退出。

## 绑定独立 Nginx 站点和 HTTPS

配置草稿位于 [admin.darianhome.cn.conf.example](../deploy/nginx/admin.darianhome.cn.conf.example)。它使用单独 `server_name`，不包含主站域名；根地址跳转到 `/admin/`，仅转发后台静态资源及管理 API，其他路径返回404。该子域名不会自动提供小程序登录和推荐的用户 API。

先为 `admin.darianhome.cn` 取得有效证书，核对示例的证书与私钥绝对路径，再将其作为独立站点安装。不要假定现有 `www` 的证书覆盖 `admin`；证书须明确包含该域名或相应通配符。[腾讯云 HTTPS 说明](https://cloud.tencent.com/document/product/1207/84359)

Nginx 只向本机端口转发，3000无需开放公网。管理页面和 API 同源，不需额外打开跨域访问。应用目前依据 TCP 对端地址限流，经过 Nginx 后共享每分钟300次总限额，不应把转发头误认为已经生效的真实IP限流。

安装配置后先执行 `sudo nginx -t`，只有通过才执行 `sudo systemctl reload nginx`。当前本机未安装 Nginx，示例仅做静态检查，不能代替服务器上的语法和证书验证。

## 完成标准

- `admin.darianhome.cn` 解析到目标服务器。
- HTTPS 证书匹配该域名，根地址进入后台登录页。
- 后台脚本和样式加载正常；无管理员口令访问 `/api/admin/stats` 应返回401。
- 正确口令登录后能读到预期菜谱数量，先做只读检查。
- `www.darianhome.cn` 的页面和 HTTPS 仍正常。

2026-10-22 后续进度：`admin.darianhome.cn` 已解析到 `159.75.146.60`。用户在云端完成了后台服务安装，systemd 开机启动链接已建立；服务返回 `ok:true`、上架菜谱427、`demoData:false`。云端 `modelConfigured:false`、`loginReady:false` 表示微信和模型密钥尚未配置，不影响独立管理员口令登录。后台当前仅监听本机3000；独立 Nginx 站点与匹配域名的 HTTPS 仍待配置和验收。

用户随后确认 Nginx 语法通过，主配置包含 `/etc/nginx/conf.d/*.conf` 和 `/etc/nginx/sites-enabled/*`。主站独立文件为 `/etc/nginx/conf.d/darianhome.cn.conf`；目前没有后台站点块。因此计划单独增加 `/etc/nginx/conf.d/today-eat-admin.conf`，不覆盖主站文件。

证书流程采用 Certbot `certonly --webroot`，避免停止现有 Nginx 或自动改写主站。临时HTTP配置见 `deploy/nginx/admin.darianhome.cn.bootstrap.conf.example`：仅公开 `/var/lib/today-eat-acme` 下的ACME验证文件，其他路径404，不提供HTTP后台登录。验证文件公网可达后，再为 `admin.darianhome.cn` 单独申请证书。邮箱和服务条款由用户在服务器交互确认。

正式HTTPS配置也须保留HTTP的ACME路径例外，不能在HTTP server块直接无条件跳转，否则后续webroot续期可能无法取到验证文件。续期部署hook仅在当前证书lineage为 `/etc/letsencrypt/live/admin.darianhome.cn` 时执行 `nginx -t` 和reload；定时续期是否配置及试运行结果需要在云端实际检查。[Certbot webroot说明](https://eff-certbot.readthedocs.io/en/stable/using.html#webroot)

当前HTTP验证站点已生效：2026-10-22 从公网读取 `http://admin.darianhome.cn/.well-known/acme-challenge/ready` 返回200且正文为 `today-eat-acme-ready`。用户再次运行创建命令时，已存在保护正常停止；不需删除配置或重跑创建步骤。

下一步在服务器直接运行以下命令，已有Certbot时复用；没有时从系统软件源安装。证书申请保留交互，由用户自行输入邮箱并阅读确认服务条款，没有预填邮箱或自动同意参数：

```sh
sudo -n sh -c 'if ! command -v certbot >/dev/null 2>&1; then apt-get update && apt-get install -y certbot; fi' &&
sudo -n certbot certonly --webroot -w /var/lib/today-eat-acme --cert-name admin.darianhome.cn -d admin.darianhome.cn
```

此命令只为该管理域名获取证书，不自动安装或改写Nginx站点。申请成功后，仍需将独立站点切换到HTTPS模板并验证；不要把私钥、后台口令或环境配置内容发回聊天。

用户已确认取得证书：`/etc/letsencrypt/live/admin.darianhome.cn/fullchain.pem`，私钥路径为同目录下的 `privkey.pem`，到期日为2027-01-20；Certbot 报告已设置自动续期任务。本机正式模板已使用这两个实际路径。下一步脚本见本机 `output/deploy/enable-admin-https-20261022.sh`：仅替换已有的后台站点文件，备份不使用 `.conf` 后缀；先语法检查再平滑重载，失败恢复原文件；安装仅针对该证书的续期重载 hook。这个脚本没有包含在用户此前上传的 ZIP 中，需在云端复制执行同样内容，不能假定解压目录已经有它。

脚本启用后需要检查 HTTPS 后台页面200、未登录管理API401、HTTP验证文件仍可读取，以及原主站仍正常；再由用户自行用已设置的后台口令登录。最后在云端执行 `sudo -n certbot renew --cert-name admin.darianhome.cn --dry-run`，该命令测试续期验证，默认不运行 deploy hook。不能在未执行前报告 HTTPS、登录或续期已验收。[Certbot 续期与 hook 说明](https://eff-certbot.readthedocs.io/en/stable/using.html#renewing-certificates)

用户随后执行了 HTTPS 启用段：Nginx 检查及重载通过，原后台配置备份为 `/etc/nginx/conf.d/today-eat-admin.conf.bak.SIbeJF`，hook 的语法检查和手动重载也通过；紧接着回环地址 TLS 检查报 curl60（证书域名不匹配），脚本在首个 curl 后终止。随后从公网进行保持 TLS 校验的独立检查：根地址302到 `/admin/`，后台页面200，实际证书 CN/SAN 均为 `admin.darianhome.cn`，到期时间为2027-01-20；未登录管理接口401，管理域名的 `/api/health` 为404；`www.darianhome.cn` 为200，HTTP ACME 探针200且正文正确。初次报错可能是异步重载尚未完成，此原因仍为推断，未与服务器回环证书再次对比。本机脚本的两条 curl 已增加有限重试并排除环境代理，始终保留证书验证；不需要因此覆盖主站或重新签发证书。[Nginx 重载机制](https://nginx.org/en/docs/control.html)

用户已返回云端 `sudo -n certbot renew --cert-name admin.darianhome.cn --dry-run` 的最终输出：`Congratulations, all simulated renewals succeeded`，且该证书路径标记为 `(success)`。证书续期验证已通过；该次 dry-run 未带 `--run-deploy-hooks`，不据此声称续期时的 hook 已随演练执行，hook 的手动检查记录见上文。目前仅剩用户在 HTTPS 后台自行输入既有管理口令登录，并确认菜谱列表可见；无需提供口令内容。

用户随后确认忘记后台口令并请求重新设置，先要求10字符，最新明确改为至少9个字符。代码 `server/src/auth.js` 和登录页已调整为至少9个字符，安装与重设工具允许9～128个英文字母、数字、下划线或连字符；此前 ZIP 的24字符限制仍保留在历史包中，需单独更新已运行的云端版本。已准备本机 `output/deploy/reset-admin-secret-20261022.sh`，供在更新后的云端以 sudo Bash 复制执行；不在此前上传的 ZIP 中。脚本从 `/dev/tty` 隐藏输入新口令两次，仅更新已有配置的单行 `ADMIN_TOKEN`，保留其他环境设置，原子替换为 root:today-eat 0640 文件；不保留额外旧口令副本。重启独立后台服务后，使用标准输入传递认证头进行本机只读认证检查，仅输出 HTTP 状态，不打印口令、不读取日志、不操作菜谱数据库。云端版本更新、重设和实际登录均尚待用户执行确认。

2026-10-23 历史10字符方案的本地修改验收：API、用户管理鉴权和共享配置模板共17项测试通过，包含正好10个字符成功、9个字符配置禁用、错误口令401、未配置503、原有长口令继续工作、登录页下限与服务端一致；安装和重设 Bash 语法检查通过。此为变更为9字符前的结果，最新结果见下文。

历史10字符方案的单文件为 `output/deploy/set-admin-secret-10-20261022.sh`，先隐藏输入并确认新口令，再校验并更新 `/opt/today-eat/app/server/src/auth.js` 和 `/opt/today-eat/app/server/public/index.html` 的已知24字符版本；然后重设口令、重启后台并验证认证200。源代码备份在 `/opt/today-eat/admin-policy-backup-*`，不包含环境或数据库。已通过原部署ZIP源码的隔离补丁检查、重复执行、半更新恢复和4种未知或歧义版本零写入拒绝检查；隔离环境与数据库哨兵未改变。此文件保留历史10字符逻辑，用户最新要求9字符，当前请使用下方新文件；不能把本地通过视为已更新云端。

2026-10-23 最新9字符方案已完成本地验收：上述API、用户管理鉴权和共享配置模板共17项再次通过，实际验证正好9字符成功、8字符配置禁用、错口令401、未配置503、既有长口令及登录页下限一致。安装、重设和合并脚本均通过Bash语法检查。当前云端使用 `output/deploy/set-admin-secret-9-20261023.sh`，补丁源码为 `output/deploy/admin-secret-policy-patch-9-20261023.mjs`，支持24或10字符版本更新为9、已经是9时重复执行、半更新恢复，并在未知/歧义标记时停止且不写入；已用历史部署ZIP及10字符补丁生成的隔离文件验证这些路径与4种拒绝场景，环境和数据库哨兵未改变，合并脚本内嵌代码与补丁源文件一致。用户需上传到 `/home/ubuntu/`，运行 `sudo -n bash /home/ubuntu/set-admin-secret-9-20261023.sh` 并隐藏输入两次新口令后，云端才会更新；此前10字符脚本为历史产物，不能代替本次脚本。

用户随后已在云端成功执行9字符更新和口令重设：原代码备份为 `/opt/today-eat/admin-policy-backup-kV15Rk`，最终输出新口令认证 HTTP 200。新口令由用户在服务器终端隐藏输入，未向聊天或本机提供。独立公网复核 `/admin/` 返回200，登录框 `minlength="9"`；不携带口令的 `/api/admin/stats` 仍返回401。代码与凭据更新已生效；网页登录及菜谱列表还需用户自行确认，不能报告已经看过登录后的数据。

用户之后确认已进入后台，但点击登录后等待很久。代码中登录先等待 `refresh()`：并行取得统计、全量菜谱、分类和待完善菜名，再加载用户列表，最后才显示工作区，且当时没有登录进度。对原部署包的脱敏菜谱快照进行只读测量：456道活动菜谱（包含下架项）的管理响应为2,655,564字节，gzip level5为454,735字节，减少约83%；此为部署快照测量，不冒充带口令获取的云端实时响应。公网携带 `Accept-Encoding: gzip, br` 读取HTML已压缩，app.js、分类脚本和CSS仍为identity；本次静态资源约57～98毫秒，此前app.js有一次10秒超时，不能把单次传输波动当成持续服务故障。已更新本机Nginx模板并准备 `output/deploy/enable-admin-gzip-20261023.sh`，仅在管理域名已有HTTPS块中增加JSON/JS/CSS压缩，先备份并 `nginx -t` 再reload，失败恢复。云端启用及用户实测耗时仍待完成，不宣称已经提速。[Nginx gzip说明](https://nginx.org/en/docs/http/ngx_http_gzip_module.html)

用户随后返回Nginx检查通过并已启用传输压缩。2026-10-23 独立公网复核：HTML、app.js、theme.css均返回200和 `Content-Encoding: gzip`；主脚本从57,637字节压缩到15,522字节（约减少73%），theme.css从24,470字节压缩到6,195字节。无口令管理API仍为401。此次公网静态资源约75～112毫秒；未读取真实管理员口令，也未代用户请求带口令的完整菜谱响应，因此实际登录等待时间仍需用户刷新后确认。用户已实际进入过后台，当前待验收的是压缩后点击登录的耗时改善。

用户完成刷新及重新登录后确认“很快了”。至此实际网页登录、至少9字符口令策略和压缩后的登录体验均获用户确认；登录等待问题已解决。用户未报告精确秒数，不编造登录耗时或加速倍数。本次没有改动菜谱数据或读取管理员口令。

2026-10-23 后台导航按用户要求改为独立栏目显示：菜谱管理、用户管理、推荐实验室、数据概览、使用说明每次仅显示所选内容；保留左侧导航及列表在上、编辑或详情在下的布局。栏目标题、高亮、地址锚点和浏览器前进后退同步；切页保留筛选及未保存的编辑内容。退出按钮移到公共标题区，使用说明移入登录后的独立栏目。

本地使用隔离内存数据库和 DOM 联调通过五栏互斥、导航历史、直接链接、编辑/筛选/用户详情保留、键盘跳过导航、说明页退出与再次登录，未登录管理API仍为401；另有8项分类筛选测试通过。本轮没有可用的交互浏览器，未声称完成真实浏览器视觉验收。增量包为 `output/deploy/admin-page-navigation-20261023.zip`，仅含三份静态文件与安装说明/脚本，安装前校验已部署文件版本，备份并保留权限。静态文件按请求读取，更新后无需重启后台，刷新页面即可。

云端尚未执行此次栏目更新。将包上传到 `/home/ubuntu/` 后运行 `unzip -n /home/ubuntu/admin-page-navigation-20261023.zip -d /home/ubuntu/admin-page-navigation-20261023`，再运行 `sudo -n bash /home/ubuntu/admin-page-navigation-20261023/install.sh`；完成后在浏览器 Ctrl+F5。不能将本地验证结果当作云端已部署。

2026-10-23 用户追加菜谱分页。活动菜谱、回收站、待完善菜名现默认每页10条，可选20或50条，提供有限页码及上下页。分页在完整筛选后进行；搜索、分类、筛选及视图切换回第一页，删除/恢复/移除导致末页消失时自动夹到有效页。翻页保留编辑表单和跨页选择，“全选筛选结果（全部页）”继续作用于完整匹配集合。移除列表内部固定高度滚动。此为界面分页，管理API仍按原方式取得全量数据。

隔离内存库与DOM联调通过83道菜谱遍历无重复遗漏、每页条数、空结果与筛选重置、跨页选择、未保存编辑保留、删除/恢复后的末页修正、23个待完善菜名分页及移除边界；此前五栏目导航联调再次通过。浏览器检查脚本已调整分页预期并通过语法检查，本轮没有可用的交互浏览器，未运行该浏览器脚本。

当时分页增量包为 `output/deploy/admin-recipe-pagination-20261023.zip`（含前次独立栏目修改，后续已由下述split整合包覆盖），兼容尚未更新导航或已安装导航的已知版本。安装包隔离验证通过升级、幂等、未知版本拒绝、回滚及权限保留，当时云端尚未执行。以下是历史安装方式；当前界面更新使用下一节的split包。上传到 `/home/ubuntu/` 后运行 `unzip -n /home/ubuntu/admin-recipe-pagination-20261023.zip -d /home/ubuntu/admin-recipe-pagination-20261023`，再运行 `sudo -n bash /home/ubuntu/admin-recipe-pagination-20261023/install.sh`；完成后 Ctrl+F5，无需重启服务。

2026-10-23 用户最新改为菜谱内容库与编辑左右布局。仅菜谱页在视口宽度至少1100px时左侧列表、右侧编辑，窄屏继续上下排列；其他栏目不变。回收站及未打开编辑的待完善菜名使用整行，打开待完善编辑后恢复双列；分页、独立栏目切换及表单内部单列保持。样式限定在 `#library-section`，列及卡片允许收缩，页码控件可换行。样式表解析与DOM顺序检查通过；浏览器检查脚本已调整1100/1099等边界预期并通过语法检查，当时未完成真实浏览器视觉验收。

当时整合包为 `output/deploy/admin-recipe-split-20261023.zip`，包含导航、分页、左右布局三项，可从已知原部署版、导航版或分页版直接升级。上传到 `/home/ubuntu/` 后运行 `unzip -n /home/ubuntu/admin-recipe-split-20261023.zip -d /home/ubuntu/admin-recipe-split-20261023`，再运行 `sudo -n bash /home/ubuntu/admin-recipe-split-20261023/install.sh`；完成后 Ctrl+F5。2026-10-25本轮修改前公网只读核对发现HTML、app.js、theme.css与当时本机三份源码一致，说明旧界面整合已经上云；本轮新增复核功能仍需安装上述维护更新包。

2026-10-23 用户提出开放小程序云端接口。只读公网检查确认 `/admin/` 为200，管理域名 `/api/health`、`/api/meta` 及主站 `/api/health` 均为404。此前站点只开放管理路径，不能直接将其当作小程序服务地址。最新正式模板补充 `location ^~ /api/`，保留更具体的 `/api/admin/`、现有认证和其余站点设置；已部署服务器使用 `deploy/ubuntu/enable-miniapp-api.sh` 增量启用，无需重新安装后台或开放3000端口。下载副本为 `output/deploy/enable-miniapp-api-20261023.sh`。完整步骤见 [小程序接口部署说明](miniapp-api-deployment.md)。本地准备不代表云端已执行，微信真实登录和合法域名配置仍待用户侧验收。小程序已保存的地址须主动切换，不批量清除或搬移本机数据。

用户随后返回接口启用成功及 `loginReady:false`，Nginx原配置备份为 `/etc/nginx/conf.d/today-eat-admin.conf.bak.krXKiQ`。再执行 `configure-wechat-login-20261023.sh`，由用户在服务器隐藏输入AppSecret，最终状态 `ok:true`、`authMode:"wechat"`、`loginReady:true`，配置备份为 `/opt/today-eat/config/server.env.wechat-backup.OuH72r`（root专用）。2026-10-23 独立公网HTTPS只读复核：`/api/health` 200且上述状态一致、无登录 `/api/me` 401、无管理口令 `/api/admin/stats` 401、`/admin/` 200。未读取配置或密钥，未发送真实登录请求。当前只剩微信平台request合法域名保存、客户端主动切换线上地址及实际微信登录验收，不需要重装服务或再次运行已成功的配置脚本。

最新客户端连接方式已改为固定线上服务：`utils/service-config.js` 配置 `https://admin.darianhome.cn`，普通用户没有服务器设置入口，微信登录后自动同步菜谱与个人资料；旧保存地址由安全迁移自动切换。上述“客户端主动切换”是此前阶段操作，当前只需重新编译/发布客户端后实际登录验证。此改动不需要重新上传服务器程序或重设AppSecret，既有微信校验问题仍以真实登录结果为准。
