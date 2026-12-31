# 书间 · AI Novel Pro

作者掌舵的本机中文小说工作台。讨论设定与剧情，逐章生成、修改和定稿；作品及历史保存在本地。

支持 SQLite 或 PostgreSQL、多套 OpenAI Chat Completions 兼容 API，以及正文回填、设定卡和关系图谱。小说、版本和配置由你掌握。

## 界面预览

以下为独立演示库的实际界面截图，使用虚构小说和设定，不包含个人作品或模型凭据。

![书架：管理作品与章节，导入旧稿，备份与恢复](docs/screenshots/library.png)

| 正文编辑与本章计划 | 设定卡与关系图谱 |
| --- | --- |
| [![正文编辑界面](docs/screenshots/editor.png)](docs/screenshots/editor.png) | [![知识与关系图谱](docs/screenshots/atlas.png)](docs/screenshots/atlas.png) |

## 最近更新

| 能力 | 使用方式 |
| --- | --- |
| 登录与账号 | 首次启动在界面创建账号，或用 `pnpm account create <账号>`；书架右上角账号按钮可修改密码、退出登录；服务运行时也可直接执行 `pnpm account list/create/password/invite/invites/revoke` |
| 邀请码注册 | 运行 `pnpm account invite [备注] [--uses N] [--days N]` 生成邀请码，对方在登录页点「有邀请码？注册账号」完成注册；支持次数上限、有效期与吊销，邀请码只保存哈希 |
| 公网访问 | 账号登录保护 + 公网模式，按 [公网部署指南](scripts/public/README-书间公网部署.md) 使用 `scripts/public/` 脚本与 NPS 隧道 |
| Android App | `apps/android` 原生 WebView 壳：顶部显示连接状态，设置中查看版本与检测连接，恢复前台自动检查更新，顶部下拉刷新；支持文件上传与导出到下载目录；`pnpm app:build` 构建到 `artifacts/app`（当前 1.0.2） |
| 继续写作与统计 | 书架顶部「继续写作」直接打开最近修改的章节；写作统计展示今日码字、连续创作天数、近 7 天、全书总字数与近 14 天趋势 |
| 全库搜索 | 书架搜索框跨作品、章节标题/计划/正文与故事资料/图谱查找，命中章节可直接进入 |
| 导出格式 | 支持 TXT、Markdown、Word（`.docx`）与 EPUB 3（`.epub`），手机 App 可导出到系统下载目录 |
| 正文回填知识与图谱 | 定稿后打开“正文回填”，预览费用，按章分析，再确认实体匹配、原文证据、关系和状态；[操作指南](docs/BACKFILL_GUIDE.md) |
| 删除、引用与归档 | 删除前自动备份；被引用章节可查看依赖、归档及取消归档，保留出处与历史 |
| 备份管理 | 本地备份列表、恢复预览、保留周期与清理确认，保护最后一份作品、章节及版本副本 |
| 更轻的首屏与移动端 | 编辑器和工具面板按需加载；书架入口 JS 约 245 KB，移动端次要功能收进工具菜单 |

## 启动

需要 Node.js 24 与 pnpm 11。

```bash
git clone https://github.com/Rayz3rk/ai_novel_pro.git
cd ai_novel_pro
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

打开 http://127.0.0.1:4318 。首次打开需要在页面创建账号（已有账号时直接登录）；也可以在项目目录运行 `pnpm account create <账号>`，忘记密码时用 `pnpm account password <账号>` 重设。需要邀请新成员时，运行 `pnpm account invite [备注] [--uses N] [--days N]` 生成邀请码，对方在登录页点击「有邀请码？注册账号」注册。Windows 可双击 `start.bat`：服务在后台运行，看到启动成功提示后按任意键关闭启动窗口即可，停止时双击 `stop.bat`。开发模式为 `pnpm dev` 或 `start-dev.bat`（前端地址 http://127.0.0.1:5173），同样在后台运行并用 `stop.bat` 停止；在终端直接运行 `pnpm start` 或 `pnpm dev` 时仍在前台，按 Ctrl+C 停止。后台运行日志位于 `logs/`。

公网部署使用 `scripts/public/start-shujian-public.bat`（监听 `0.0.0.0:4318`，公网模式关闭公开注册），详见 [公网部署指南](scripts/public/README-书间公网部署.md)。Android App 使用 `pnpm app:build` 构建，最新安装包与更新清单输出到 `artifacts/app/`，首次启动时在 App 内填写服务器地址（局域网 IP 或公网地址）。

## 功能

- 账号登录、修改密码、退出登录；密码加盐哈希保存，会话仅存储在 HttpOnly Cookie 中，登录失败自动限流；支持凭邀请码注册新账号（可限次数、有效期、吊销）。
- 书架、章节、正文编辑、自动保存、版本检查、应急副本与冲突稿导出。
- 小说和章节删除、引用明细、章节归档与恢复、删除前自动备份、空作品新增章节。
- 备份管理、恢复预览、容量统计、保留周期和清理预览；按需加载的编辑器及工具面板。
- 留稿、版本恢复、作者定稿、TXT/Markdown 导入导出、Word/EPUB 导出与完整 JSON 备份恢复。
- 书架「继续写作」、写作统计（今日字数、连续天数、14 天趋势）与跨章节/资料的全库搜索；断网/重连状态提示条。
- 多平台连接、讨论、分层规划、候选起草、选区改稿、差异查看与明确采纳。
- 持久任务、流式进度、取消、重试、断流文字保留、实际输入与费用记录。
- 资料证据、角色知情范围、旧章影响提示、创作技能、人物声音与作者偏好案例。
- 人物、地点、道具、组织、场景及便签卡；关系图、方案对照与章节状态时间线。
- 子图讨论/起草、出处回查、历史撤销；AI 关系建议先作为待确认构思。
- 从定稿批量提取知识、关系和状态，匹配实体、预览证据与差异后确认回填；定稿更新后增量分析。见[正文回填指南](docs/BACKFILL_GUIDE.md)。

模型输出不会自动变成正文或正式事实。所有生成由使用者发起；预览材料本身不调用模型。

## 配置与隐私

日常使用只连接一套作品数据库：SQLite 与 PostgreSQL 二选一，不会按小说创建多个数据库。默认 SQLite，数据为 `data/workspace.sqlite`。数据库与模型连接配置位于项目父目录的 `novel-private/`，不放进源码仓库。

- 模型配置：参考 `config-examples/connections.example.json`，保存为 `../novel-private/connections.json`，或在“模型连接”界面设置。
- 数据库配置：参考 `config-examples/database.example.json`，保存为 `../novel-private/database.json`。
- API 密钥保存于 `../novel-private/credentials/`，不进入作品数据库和应用备份。
- 如需把配置放到其它位置，可设置环境变量 `NOVEL_PRIVATE_DIR` 指向项目目录之外的文件夹；配置与凭据仍不允许放在项目目录内。
- 作品、配置、备份、日志、测试输出、参考源码副本和本机审计由 `.gitignore` 排除；发布前仍须检查实际提交文件。

连接模型时，所选正文和资料会发往配置的平台。备份及冻结评测样本可能含有作品，应按私人文件保管。

## 开发与构建

旧版 `ai_novel` PostgreSQL 小说库可在停止当前服务后执行 `pnpm import:legacy -- "D:/projects/ai_novel"` 导入。工具读取旧项目 `.env` 的数据库连接，在事务中导入小说、草稿、正文版本和设定，重复执行会跳过已导入作品。源快照、导入前备份及报告保存在 `data/backups/legacy-import-*/`。不会导入旧模型密钥；旧审阅和运行日志保留在源快照中。

书架上的“删除作品”需要输入作品名称；编辑器中的“删除本章”会先保存当前草稿。删除前的备份可直接在“备份管理”中预览、下载和恢复，也保存在 `data/backups/before-delete/`。正在执行 AI 任务时不能删除；章节若被资料、规划或 AI 历史引用，可通过“引用与归档”查看具体来源并归档，原文与出处会保留。删除和归档都不重排故事序号。移动端从“工具”打开这些功能。

“备份管理”支持立即备份、容量统计和保留设置。0 天表示永久保留；其他天数用于生成过期备份清理建议，预览后手动确认清理。每部作品、章节和历史版本的最后一份备份受到保护。源快照、无法识别及损坏的文件不会参与清理。含归档章节的新备份请使用更新后的书间恢复。

```bash
pnpm typecheck
pnpm build
pnpm smoke
pnpm account list
pnpm app:build
```

项目已移除完整测试套件与验证脚本，仅保留应用源码、构建工具、产品文档与一个隔离启动冒烟脚本：`pnpm smoke` 在临时目录以独立 SQLite 启动构建后的服务，检查健康接口、登录保护、作品列表、备份接口、Host 边界与 App 更新接口，不读取个人作品库，也不调用模型服务。README 展示截图保留为静态素材。

Windows 发布构建为 `pnpm release`，输出到 `artifacts/`；Android App 构建为 `pnpm app:build`（支持 `-- --version-name 1.0.1 --notes "更新说明"`，只给版本名时自动递增 versionCode），输出签名 APK 与 `android.json` 到 `artifacts/app/`，签名密钥位于项目外 `novel-private/android/`。仓库只保存源码与发布脚本，不包含配置、作品或构建包。

## 文档

- [整体规划](docs/PROJECT_PLAN.md) · [实现说明](docs/IMPLEMENTATION.md)
- [数据库与迁移](docs/STORAGE.md) · [Windows 说明](docs/PORTABLE_GUIDE.md)
- [基础 API](docs/M1_API.md) · [AI API](docs/M2_M3_API.md) · [图谱 API](docs/ATLAS_API.md)
- [创作技能](docs/CREATIVE_GUIDE.md) · [设定与关系图](docs/SETTING_GUIDE.md)
- [公网部署指南](scripts/public/README-书间公网部署.md) · [Android App](apps/android)
- [参考项目与取舍](docs/REFERENCES.md) · [更新记录](CHANGELOG.md)
