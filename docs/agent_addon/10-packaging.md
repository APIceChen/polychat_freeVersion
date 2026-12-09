# 10 · Windows 打包、asarUnpack 与安装包

> 状态：目录包与 NSIS 安装包已构建并验证 LanceDB 原生模块；签名、升级/卸载/回滚仍待完成。日期：2026-12-09。
> 关联：`package.json` · `docs/todo/011-lancedb-multitenant-vector.md` · `docs/agent_addon/06-lancedb-vector-store.md`

## 1 · 构建命令

```bash
npm run pack:dir   # 目录包：dist/win-unpacked
npm run dist:win   # NSIS 安装包：dist/聚言 PolyChat Setup <version>.exe
```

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
    "files": ["main.js", "preload.js", "package.json", "src/**/*", "node_modules/**/*",
      "!models/**", "!test/**", "!test-external/**", "!docs/**", "!dist/**"],
    "win": { "target": [{ "target": "dir", "arch": ["x64"] }], "signAndEditExecutable": false }
  }
}
```

- **asarUnpack 必须包含 LanceDB**：`@lancedb/lancedb-win32-x64-msvc/lancedb.win32-x64-msvc.node` 约 388MB，不能只放在 `app.asar` 内。
- `npmRebuild:false`：LanceDB 使用官方预编译 N-API，不重编译。
- `signAndEditExecutable:false`：当前未配置代码签名；安装包会标记为未签名。
- 模型目录 `models/`、测试与文档不打进安装包。

## 3 · 本机验证（2026-12-09）

| 项目 | 结果 |
| --- | --- |
| 目录包体积 | `win-unpacked` 约 753MB |
| NSIS 安装包 | `polychat-setup-1.0.0.exe` 约 201MB（含 blockmap；ASCII 名与 latest.yml 一致） |
| asarUnpack | `resources/app.asar.unpacked/node_modules/@lancedb/.../lancedb.win32-x64-msvc.node` 存在 |
| 打包应用启动 | 可通过 `--user-data-dir=... --remote-debugging-port=...` 启动并连接 CDP |
| LanceDB 加载 | `memoryVectorStats` 返回 `backend=lancedb`、`ready=true` |
| 数据目录 | `.../accounts/local/private.lance` 正常创建 |
| 中文路径 + 空格 profile | 在 `test/.tmp packaged space` 下通过套件 53（10/10） |
| 清空/重建向量 | 打包应用中 `memoryVectorClear` + reset 后回到 lancedb，未崩溃 |
| 未验证 | 安装器实际安装/升级/卸载、代码签名、开始菜单/卸载项、回滚、无权限目录 |

打包应用的 LanceDB 测试使用独立 userData，不触碰真实用户数据。

## 3.5 · 在线更新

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
  1. `POLYCHAT_UPDATE_URL=https://你的源/polychat/` 环境变量（main 读取）；
  2. 构建时 `--config.publish.provider=generic --config.publish.url=...` 生成 `app-update.yml`。
- 未内置 feed 时「关于聚言」显示管理员更新源输入；开发版可临时检查。开发模式默认拒绝执行更新，打包版才启用。
- 已验证：打包版 1.0.0 对本地 HTTP feed（latest.yml 1.0.1）检查返回 `status=available`；未执行下载/安装。
- 未签名安装包更新时 Windows 会提示风险；正式发布需代码签名。
- 当前安装包 201MB；用户下载体验需考虑分发/CDN。

## 4 · 数据与升级

- 用户数据始终在 `app.getPath('userData')/accounts/local/`：profile、`private.lance`、`mcp.vault`、`memory-vectors.json`。
- 升级安装包不会主动删除该目录；但**卸载/重装是否保留**仍需真机安装验证（S9-3）。
- LanceDB 不可用时应自动回退 JSON/关键词，不阻塞启动；当前目录包已验证原生模块可加载。
- 默认图标仍为 Electron 图标；正式发布前需补 `.ico`、签名与版本信息。

## 5 · 待办

- [ ] S9-3 安装/升级/卸载/重装不丢游客目录、向量库、令牌；旧版本回滚。
- [ ] S9-4 发布策略：现有用户默认 JSON，新安装/验证用户可切 LanceDB；保留开关。
- [ ] 代码签名、图标、安装器细节（开始菜单/卸载项/静默安装参数）。
- [ ] 无权限目录/杀毒拦截专项（当前只验证了中文+空格路径与目录占用故障注入）。
- [ ] 安装包体积说明进入 README 与安装指引。