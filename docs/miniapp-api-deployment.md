# 小程序连接现有云端服务

目标地址为 `https://admin.darianhome.cn`。现有后台继续通过 `/admin/` 访问，小程序通过 `/api/` 访问同一 Node 服务。服务仍仅监听 `127.0.0.1:3000`，通过已有 HTTPS 站点转发，无需新建域名或开放公网3000端口。

2026-10-23 部署前，公网后台页面200，但 `/api/health`、`/api/meta` 为404。用户随后已执行接口启用与微信配置脚本；独立公网HTTPS复核 `/api/health` 为200，`ok:true`、`authMode:"wechat"`、`loginReady:true`，未登录 `/api/me` 和 `/api/admin/stats` 均为401，`/admin/` 为200。接口已连通，后台鉴权仍生效。用户随后实际登录返回微信校验失败，排查见第5节；真实登录尚未通过，也未单独确认微信后台request合法域名已保存。以下脚本步骤保留为部署说明，无需因文档再次执行已成功的步骤。

## 1. 在服务器启用接口

将 `output/deploy/enable-miniapp-api-20261023.sh` 上传至 `/home/ubuntu/`，然后在腾讯云服务器终端执行：

```bash
sudo -n bash /home/ubuntu/enable-miniapp-api-20261023.sh
```

脚本修改 `/etc/nginx/conf.d/today-eat-admin.conf`：在原来的管理接口旁增加以下路由，保留其他站点配置。`proxy_pass` 不附加 URI，以保留原始请求路径；更具体的 `/api/admin/` 仍使用原路由及服务端管理口令验证。

```nginx
location ^~ /api/ {
    proxy_pass http://127.0.0.1:3000;
}
```

脚本先检查已有服务、配置与微信认证模式，备份当前站点文件，再检查配置并平滑重载。失败时恢复本次站点修改。验证预期为：

- `/api/health`：200，JSON 中 `ok:true`、`authMode:"wechat"`。
- 未登录 `/api/me`：401。
- 未登录 `/api/admin/stats`：401。
- `/admin/`：200。

脚本不请求真实登录、不读取口令或微信密钥、不操作菜谱和用户数据，不修改现有服务、端口或防火墙。源码工具在 `deploy/ubuntu/enable-miniapp-api.sh`。

本机验证：两份脚本字节一致，Bash语法检查及12组配置夹具通过，覆盖当前模板、旧紧凑格式、CRLF、重复执行和8种未知配置零写入拒绝；发行包文件清单已包含该工具，2项脱敏快照测试通过。临时夹具已清理。本机未运行真实Ubuntu的Nginx，实际重载、HTTPS与401验证由服务器执行脚本时完成。

依据：[Nginx location 匹配规则](https://nginx.org/en/docs/http/ngx_http_core_module.html#location)、[proxy_pass 请求路径](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_pass)。

## 2. 核对微信身份配置

已开放接口但显示 `loginReady:false` 时，可将 `output/deploy/configure-wechat-login-20261023.sh` 上传至 `/home/ubuntu/`，然后执行：

```bash
sudo -n bash /home/ubuntu/configure-wechat-login-20261023.sh
```

脚本默认使用本项目 `project.config.json` 中的 AppID `wx2906ad82d28162e7`。AppID 提示处直接回车即可；两次 AppSecret 输入隐藏，从 `/dev/tty` 读取，不放入命令参数或历史。使用同一小程序的密钥，不要使用公众号或其他应用的密钥。脚本只替换三个微信相关配置项，保留管理员、模型、数据库等其他配置，备份为仅 root 可读文件；重启服务后检查本机 `loginReady:true`，失败则恢复原配置。不会主动向微信请求真实登录，也不验证密钥是否与 AppID 匹配。

仅支持现有安装器生成的单行 EnvironmentFile 格式；遇到未知格式会停止。若以后更换小程序 AppID，需要同步核对项目与脚本中的 AppID。

配置脚本已通过 Bash 语法、8组虚构配置夹具（保留无关项、去重、完整单双引号、拒绝未闭合引号与续行等）、LF和下载副本一致性检查。没有读取真实环境配置或执行云端服务重启；隐藏输入、服务重启及恢复仍需在实际服务器执行时验收。

如果健康检查显示 `loginReady:false`，还需在服务器的 `/opt/today-eat/config/server.env` 设置 `AUTH_MODE=wechat`、`WECHAT_APP_ID`、`WECHAT_APP_SECRET`。AppID须与本项目 `project.config.json` 一致。只编辑对应项，保留管理员口令、模型和数据库配置；AppSecret仅在服务器填写，不发聊天或放入小程序代码。修改后重启：

```bash
sudo -n systemctl restart today-eat-admin
curl --fail --silent --show-error https://admin.darianhome.cn/api/health
```

`loginReady:true` 仅表示所需配置格式齐备，仍需用微信取得的真实临时code验收，不能用随机code做登录成功证明。

## 3. 配置微信允许请求的域名

在微信公众平台的小程序后台，进入“开发管理 → 开发设置 → 服务器域名”，已核对 `request合法域名` 为 `https://admin.darianhome.cn`。本项目通过 `wx.request` 调用接口，普通菜谱数据读取不需要 web-view 业务域名。

2026-11-23 登录后台核对：当前小程序 AppID 为 `wx2906ad82d28162e7`，**主体类型为个人**。微信对内嵌网页（web-view）能力暂不开放给个人类型账号；同时业务域名只支持主体可控、已 ICP 备案并能在域名根目录放置校验文件的自有域名，`douyin.com`、`iesdouyin.com`、`bilibili.com` 属于第三方平台，本站无法上传校验文件。因此本项目真机/正式版不能用 `web-view` 内嵌打开第三方分享页，线上可行方案是详情页“复制链接”，由用户粘贴到对应平台打开。`web-view` 页面与跳转入口仅保留用于开发者工具调试；若后续主体变更为非个人企业/组织类型，才可另行评估配置自有 H5 中转页域名。以微信后台显示的备案和域名校验结果为准。

在开发者工具刷新域名信息并重新编译，真机保持域名和证书校验开启。

依据：[微信官方网络与服务器域名说明](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/domain.html)、[业务域名配置规则](https://developers.weixin.qq.com/doc/oplatform/developers/basic_func/domain.html)，2026-11-23 已核对。

## 4. 小程序登录后自动连接

2026-10-23 用户明确要求普通用户不设置服务器。当前用户端 `utils/service-config.js` 已固定地址为 `https://admin.darianhome.cn`，登录页和个人页删除服务器设置，菜单未登录点击同步时进入微信登录页。用户勾选协议、点击“微信快捷登录”后，经固定服务器交换微信会话；首页自动同步菜谱和账号限制，个人页自动读取偏好、收藏与历史。

开发者工具重新编译当前源码后生效，发布用户需上传并发布新版本。服务器已配置的HTTPS/API/微信凭据不因这次客户端修改而改变；服务端正确性与真实微信登录仍须实际验证。首次迁移自动覆盖旧保存地址，无需用户清空存储或输入域名。

连接配置和反馈作用域统一调用 `storage.getServiceBase()`。覆盖旧地址之前，先将旧无scope菜谱反馈归原地址（未保存地址按历史127默认，无效地址隔离）；即使首次读取指定scope，也先完成此迁移。旧地址的会话、授权、缓存、推荐同步队列和带scope反馈保留原归属，不复制到云端；已有云端有效微信会话继续使用。生产构建拒绝 `api.setBaseUrl()` 覆盖地址，显式开发覆盖仅通过独立开发静态配置或测试模拟启用。微信登录失败不降级访客，在线推荐与普通请求共用有效会话规则。

## 5. 已配置但微信校验失败

2026-10-23 用户实际点击登录，页面显示“微信登录校验失败，请检查服务端配置或稍后重试”。该固定提示来自服务端收到微信错误后的通用分支，表明请求已到后端、微信交换未成功；不能仅凭此判断AppSecret错误，也不能将`loginReady:true`当作密钥真实性证明。

当前源码 `server/src/wechat.js` 已改为只显示规范化数字错误码及固定提示，绝不回传微信`errmsg`原文、请求URL、AppSecret、临时code、OpenID或session_key。官方说明：40013为invalid appid，40125为invalid appsecret，40164为invalid ip/not in whitelist；40226为微信登录安全拦截，40029为无效code，45011为频率限制，-1为系统繁忙。具体处置须以真实登录返回的码为依据，不因通用提示直接重置凭据或更改白名单。[微信登录凭证校验](https://developers.weixin.qq.com/miniprogram/dev/server/API/user-login/api_code2session.html)、[通用错误码](https://developers.weixin.qq.com/doc/oplatform/developers/errCode/)。

旧云端版本需先将 `output/deploy/enable-wechat-diagnostics-20261023.sh` 上传至 `/home/ubuntu/`，执行：

```bash
sudo -n bash /home/ubuntu/enable-wechat-diagnostics-20261023.sh
```

脚本由 `deploy/build-wechat-diagnostics-patch.mjs` 从已知原部署源码和当前模块生成，拒绝未知版本，支持重复执行和CRLF；只备份并替换微信模块、重启服务，检查本机健康及管理API未登录401，失败恢复模块。不会读取环境密钥、改写Nginx或操作数据库，也不会主动请求真实微信登录。执行成功后回小程序重新点击微信快捷登录，仅反馈页面的错误码与固定提示。

本地7项微信登录测试（包括数值/字符串错误码、未知/畸形响应、不泄密、失败零账号写入、零错误码成功）与5组补丁夹具、Bash语法检查通过。下载脚本与模块payload一致，临时夹具已清理。用户随后已看到40125提示并重新填写AppSecret，说明云端已有数字诊断；最后一次保存后是否真实登录成功仍待用户实测，不能因配置齐备就报告登录已修复。2026-10-25早先公开复核模型配置不齐；用户之后完成DeepSeek固定匿名实调并保存配置，最新HTTPS健康接口200，authMode=wechat、loginReady=true、modelConfigured=true，未登录管理接口401。模型成功不等于微信身份登录成功，两项继续分开验收。
