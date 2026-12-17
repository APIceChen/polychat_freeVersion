# 10 · Windows 打包、asarUnpack 与安装包

> **历史构建记录**。旧包验证不等于当前工作区通过。当前 `build.files` 对 FileStore 的漏选风险及核验范围见[测试说明](../development/testing.md)。

> 状态：目录包与 NSIS 安装包已构建并验证 LanceDB 原生模块；应用图标已接入（多尺寸 ICO + 顶栏/关于 UI）；v1.0.1 已发布并完成 1.0.0 → 1.0.1 在线更新实测；代码签名暂缓，卸载/重装保留数据与旧版回滚仍待完成。日期：2026-12-10。
> 关联：`package.json` · `docs/todo/011-lancedb-multitenant-vector.md` · `docs/agent_addon/06-lancedb-vector-store.md`

## 1 · 构建命令

```bash
npm run pack:dir   # 目录包：dist/win-unpacked
npm run dist:win   # NSIS 安装包：dist/polychat-setup-<version>.exe
```

源码与安装版分离启动：

| 方式 | 入口 | 数据目录 |
| --- | --- | --- |
| 源码开发版 | `启动源码开发版.bat` 或 `npm start` | `.pc-run/dev/` |
| 已安装版 | `启动已安装版.bat` 或开始菜单 | 安装版默认 userData |

源码开发版不再使用安装版的默认 userData，可同时运行；需要原始默认数据时用 `npm run start:raw`。

开发热刷新（仅源码运行，`dev-reload.js` 不进安装包）：保存 `src/` 下代码自动重载窗口；`Ctrl+R`/`F5` 重载，`Ctrl+Shift+R` 重启，`Ctrl+Shift+I` 开发者工具。改 `main.js`/`preload.js` 只提示重启，不自动打断。

开发版界面按「源码运行 + 已登录 + 当前开发视图」启用：切到用户版、退出登录（游客）或正式安装包都不显示开发视图/开发工具卡，不启用原始 HTML 右键、关于页开发信息与热刷新快捷键。`PolyChatDebug` 仅按构建条件挂载。源码里可用 `POLYCHAT_EDITION=user` 模拟用户版做回归。为避免用户版仍能用菜单快捷键，主进程启动时移除了 Electron 默认菜单（复制粘贴等仍由 Chromium 处理）。

清理前先检查 `clean-builds.ps1` 的目标和文件归属。构建目录可能含需保留的旧包，`test/.pre-*` 可能是用户数据快照，不能按通配符直接删除。

若 Windows 提示 `app.asar` 被占用，通常是编辑器/索引器仍持有句柄；完全退出 Qoder 后重试即可。

本机为了避开 Windows 杀毒/索引对 `default_app.asar` 的临时锁，`build.electronDist` 指向 `node_modules/electron/dist`，使用已安装的 Electron 发行版而不是重新解压下载包；构建输出目录可用 `--config.directories.output=...` 改到临时目录。

## 2 · 配置要点

`package.json`：

```json
{
  "build": {
    "appId": "com.polychat.desktop",
    "productName": "聚言 PolyChat",
    "asar": true,
    "asarUnpack": [
      "node_modules/@lancedb/**",
      "node_modules/apache-arrow/**"
    ],
    "npmRebuild": false,
    "electronDist": "node_modules/electron/dist",
    "files": ["main.js", "preload.js", "local-services.js", "client-token-sync.js", "package.json", "src/**/*", "node_modules/**/*",
      "!models/**", "!test/**", "!test-external/**", "!docs/**", "!dist/**"],
    "win": {
      "target": [{ "target": "dir", "arch": ["x64"] }],
      "icon": "build/icon.ico",
      "signAndEditExecutable": true
    }
  }
}
```

- **asarUnpack 必须包含 LanceDB**：`@lancedb/lancedb-win32-x64-msvc/lancedb.win32-x64-msvc.node` 约 388MB，不能只放在 `app.asar` 内。
- `npmRebuild:false`：LanceDB 使用官方预编译 N-API，不重编译。
- `signAndEditExecutable:true`：让 electron-builder 写入 exe 图标与版本元数据；未配置证书时会跳过签名并继续构建（当前 OV/EV 证书暂缓购买）。
- 模型目录 `models/`、测试与文档不打进安装包。

## 3 · 本机验证（2026-12-09）

| 项目 | 结果 |
| --- | --- |
| 目录包体积 | `win-unpacked` 约 753MB |
| NSIS 安装包 | v1.0.1：`polychat-setup-1.0.1.exe` 210,979,018 字节（约 201MB），另有 221,411 字节 blockmap；ASCII 名与 latest.yml 一致 |
| asarUnpack | `resources/app.asar.unpacked/node_modules/@lancedb/.../lancedb.win32-x64-msvc.node` 存在 |
| 打包应用启动 | 可通过 `--user-data-dir=... --remote-debugging-port=...` 启动并连接 CDP |
| LanceDB 加载 | `memoryVectorStats` 返回 `backend=lancedb`、`ready=true` |
| 数据目录 | `.../accounts/local/private.lance` 正常创建 |
| 中文路径 + 空格 profile | 在 `test/.tmp packaged space` 下通过套件 53（10/10） |
| 清空/重建向量 | 打包应用中 `memoryVectorClear` + reset 后回到 lancedb，未崩溃 |
| 在线更新实测 | 1.0.0 检查到 1.0.1 → 下载 100%（缓存 210,979,018 字节）→ 安装重启；安装目录 ProductVersion `1.0.1.0`、FileVersion `1.0.1`；新版检查更新返回 `none` |
| 未验证 | 卸载/重装是否保留数据、旧版本回滚、开始菜单/卸载项、无权限目录、代码签名/SmartScreen |

打包应用的 LanceDB 测试使用独立 userData，不触碰真实用户数据。

## 3.5 · 应用图标

- 设计意象：人、河流、星辰合一；深靛夜空底，人物由发光河流塑形，头顶星冠与星座。
- 源图：`build/icon.png`（1024，透明圆角）；Windows 图标：`build/icon.ico`（16/20/24/32/40/48/64/128/256 共 9 档）。
- 运行时窗口图标：`src/assets/brand-icon.ico`（从同一 ICO 复制，供 BrowserWindow 在开发/打包态使用）；这是任务栏/标题栏与顶栏统一的关键。
- UI：
  - 顶栏：`src/assets/brand-icon.png`（42×42，与安装包/关于页共用同一张品牌图）；
  - 关于页：`src/assets/brand-icon.png`（56×56 完整图标）；
  - 窗口图标：`main.js` 的 `APP_ICON = src/assets/brand-icon.ico`，并显式 `win.setIcon(APP_ICON)`；Windows 任务栏分组：`app.setAppUserModelId('com.polychat.desktop')`。
- 验证：已构建目录包与 NSIS 安装包，PE 资源中均含 9 个 `RT_ICON`；安装包构建时提示 `no code signing certificate configured, signing is skipped`，图标资源仍正常写入。源启动的窗口图标也已提取验证为品牌图。
- 注意：源启动早期使用 PNG 作为窗口图标时，Windows 会回退到 Electron 默认原子图标；改用 ICO + `setIcon` 后已修正。若任务栏仍显示旧图标，退出全部 PolyChat/Electron 进程后重开，或取消固定再固定以刷新缓存。
- 注意：v1.0.0 已发布资源仍是旧图标；v1.0.1 起安装包、快捷方式与运行时窗口均使用新品牌图标（人/河流/星辰）。已发布版本不可覆盖资产，图标变更随新版本生效。

## 3.6 · 在线更新

- 已配置 GitHub Releases：
  - owner/repo：`APIceChen/polychat_releaseVersion`（Public）
  - `package.json build.publish` 使用 `provider: github`
  - `npm run dist:publish` 构建并上传
  - 构建后 `resources/app-update.yml` 自动生成；客户端无需填 feed
- 详细发版/回滚流程见 [11-github-releases.md](11-github-releases.md)。


- 运行时依赖：`electron-updater@6.6.2`；主进程暴露 `app-info` / `update-check` / `update-download` / `update-install` / `update-status`。
- 更新源：electron-builder generic provider。发布时把以下文件放到同一静态目录：
  - `latest.yml`
  - `polychat-setup-<version>.exe`
  - `.exe.blockmap`
- `build.artifactName` 固定为 ASCII `polychat-setup-${version}.${ext}`，避免中文产品名导致 latest.yml URL 对不上。
- 正式版两种配置方式：
  1. 打包版可设置 `POLYCHAT_UPDATE_URL=https://你的源/polychat/` 环境变量作为兜底（main 读取）；源码运行不读取该变量，必须手动填写；
  2. 构建时 `--config.publish.provider=generic --config.publish.url=...` 生成 `app-update.yml`。
- 未内置 feed 时「关于聚言」显示自定义更新源输入；源码运行只允许检查版本，不允许下载/安装，安装包才启用完整更新流程。
- 关于页现在始终提供「自定义更新源」输入，安装版/源码运行都可手动填写；默认不预填、不展示内置源地址。输入框占位文案不再使用具体 URL：安装版提示「留空使用内置更新源」，源码运行提示「填写自定义源（源码运行必填）」。
- 源码运行填写手动源后通过 `autoUpdater.forceDevUpdateConfig` 仅检查版本，返回 `devProbe=true`；下载/安装按钮隐藏，主进程也拒绝执行，避免替换开发目录。
- 打包版优先使用内置 `app-update.yml`；手动源会覆盖为 generic provider，可正常下载/安装；清除手动源后回到内置源。
- 「安装形态」显示「用户版（安装包）」或「开发版（源码运行）」，与游客/登录账号身份相互独立，避免把账号模式误读为开发模式。
- 已验证：源码运行对本地临时 feed（latest.yml 9.9.9）检查返回 `status=available`、`devProbe=true`，说明文案不含 feed 地址；安装版/源码运行均显示自定义源输入，占位文案不含 URL。
- 已验证：源码运行留空检查不使用隐藏默认源，返回「源码运行未设置更新源」提示。
- 已验证：打包版 1.0.0 对本地 HTTP feed（latest.yml 1.0.1）检查返回 `status=available`；未执行下载/安装。
- 已验证（真实链路，2026-12-10）：1.0.0 打包版对内置 GitHub 源检查到 1.0.1，下载、安装、重启后版本为 1.0.1；新版启动后检查返回 `none`。安装包未签名，Windows 会提示风险。
- 当前安装包 201MB；用户下载体验需考虑分发/CDN。

## 4 · 数据与升级

- 用户数据始终在 `app.getPath('userData')/accounts/local/`：profile、`private.lance`、`mcp.vault`、`memory-vectors.json`。
- 升级安装包不会主动删除该目录；但**卸载/重装是否保留**仍需真机安装验证（S9-3）。
- LanceDB 不可用时应自动回退 JSON/关键词，不阻塞启动；当前目录包已验证原生模块可加载。
- 品牌图标已接入：安装包/快捷方式使用 `build/icon.ico`；顶栏 42×42、关于页 56×56 与安装包共用 `src/assets/brand-icon.png`。

## 5 · 待办

- [ ] S9-3 安装/升级/卸载/重装不丢游客目录、向量库、令牌；旧版本回滚。
- [ ] S9-4 发布策略：现有用户默认 JSON，新安装/验证用户可切 LanceDB；保留开关。
- [ ] 代码签名证书（Authenticode PFX/EV Token）、签名验证与 SmartScreen 观察。
- [ ] 安装器细节（开始菜单/卸载项/静默安装参数）。
- [ ] 无权限目录/杀毒拦截专项（当前只验证了中文+空格路径与目录占用故障注入）。
- [ ] 安装包体积说明进入 README 与安装指引。