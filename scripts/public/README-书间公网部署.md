# 书间公网部署指南

这份指南把书间写作服务通过局域网 + NPS（或其它内网穿透工具）暴露到公网。书间必须登录后才能读写作品；公网模式下关闭公开注册，只允许已创建的账号登录。部署脚本都在项目的 `scripts/public/` 目录。

## 准备配置

复制示例配置并按你的网络环境修改（`shujian-config.json` 已被 `.gitignore` 忽略，不会进入仓库）：

```powershell
Copy-Item scripts/public/shujian-config.example.json scripts/public/shujian-config.json
```

```json
{
  "projectDir": "C:\\path\\to\\ai_novel_pro",
  "bindHost": "0.0.0.0",
  "lanIp": "192.168.1.10",
  "port": 4318,
  "publicHost": "example.example.com",
  "publicPort": 43180,
  "allowedHosts": ["example.example.com", "192.168.1.10"]
}
```

| 字段 | 说明 |
| --- | --- |
| `projectDir` | 书间项目在本机的绝对路径（需先完成 `pnpm build`） |
| `bindHost` | 公网脚本监听地址，默认 `0.0.0.0`（日常本机启动仍是 `127.0.0.1`） |
| `lanIp` | 本机局域网 IP（用 `ipconfig` 查看） |
| `port` | 服务端口，默认 `4318` |
| `publicHost` | 内网穿透分配的公网域名（仅用 IP 访问时可留空） |
| `publicPort` | 内网穿透分配的公网端口；尚未创建隧道时可填 `0` 或留空 |
| `allowedHosts` | 允许的 Host 名单：公网域名与局域网 IP；留空数组会接受任意 Host（不推荐，仅临时调试使用） |

- 电脑换了网络：更新 `lanIp` 与 `allowedHosts`，并同步修改穿透隧道的目标地址。
- `allowedHosts` 对域名只比较主机名，不限制端口，所以公网端口变化不用改这里。
- 在 NPS 等内网穿透后台新建 TCP 隧道，目标填 `<lanIp>:<port>`，把生成出来的公网域名/端口填入 `publicHost` 与 `publicPort`。

## 启动与验证

1. 在项目目录运行 `pnpm build`。更新代码或发布新版 App 后，需要重新构建，并用 `stop-shujian-public.bat` 停止旧进程后再运行 `start-shujian-public.bat`，新的接口与 App 更新清单才会生效。
2. 双击 `scripts/public/start-shujian-public.bat`（或执行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/public/start-shujian-public.ps1`）。看到绿色「书间公网服务已启动」后按任意键关闭窗口，服务继续在后台运行（日志位于 `scripts/public/logs/`）。
3. 运行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/public/verify-shujian-public.ps1` 做检查。脚本会验证：
   - 本机与局域网 `/api/health`、登录页返回 200；
   - 局域网与公网未登录访问 `/api/books` 返回 401；
   - 配置了 `publicHost` 与 `publicPort` 时，检查公网健康检查与登录页返回 200。
4. 用手机**关闭 Wi-Fi、改用移动数据**打开 `http://<publicHost>:<publicPort>/`，应看到登录界面；用已有账号登录后进入书架。
5. 停止服务：双击 `stop-shujian-public.bat`（只停止公网脚本启动的进程，不影响本机 `start.bat` 启动的服务）。

### 防火墙

如果局域网或穿透工具访问不到服务，用**管理员** PowerShell 放行入站端口：

```powershell
New-NetFirewallRule -DisplayName "Shujian Public 4318" -Direction Inbound -Protocol TCP -LocalPort 4318 -Action Allow -Profile Private,Public
```

## 安全说明

- 如果公网入口使用 TCP 隧道且没有 HTTPS，当前是 **HTTP 明文**：登录密码与会话 Cookie 会经过公网传输，请只在可信网络使用，并尽快修改初始密码（登录后点书架右上角账号入口 → 更新密码）；有条件时请在前方增加 HTTPS 反向代理。
- 登录失败 8 次会锁定该账号 + 来源 IP 10 分钟；会话 Cookie 为 `HttpOnly; SameSite=Strict`，有效期 30 天。
- 公网模式仅允许凭邀请码注册：在服务器本机运行 `pnpm account invite [备注] [--uses N] [--days N]` 生成邀请码，把邀请码发给对方，对方在登录页点击「有邀请码？注册账号」完成注册；也可以用 `pnpm account create <账号>` 直接创建。`pnpm account list/create/password/invite/invites/revoke` 在公网服务运行时都可直接执行。
- 公网模式仍会拒绝跨站请求和非 JSON 写请求；`/api/health`、登录接口、`/api/app/version` 与 App 安装包下载是公开的，其余 `/api/*` 都需要登录。
- 电脑关机、睡眠或停止脚本后公网即不可访问；不要在公共电脑上保持登录状态。
- 手机 App 的服务器地址填公网地址（或局域网地址）。App 1.0.2 起顶部显示连接状态，设置中可查看版本与检测连接，页面顶部下拉可刷新并自动检查更新。

## 常用命令

```powershell
# 查看账号
pnpm account list

# 创建账号（不填密码时自动生成）
pnpm account create <账号>

# 生成邀请码（默认 1 次、7 天有效；--days 0 永久有效）
pnpm account invite <备注> --uses 1 --days 7

# 查看 / 吊销邀请码
pnpm account invites
pnpm account revoke <邀请码编号>

# 重设密码（旧会话全部失效，服务运行中也可执行）
pnpm account password <账号>

# 手动检查公网接口
curl.exe -i http://<publicHost>:<publicPort>/api/health
curl.exe -i http://<publicHost>:<publicPort>/api/books
```
