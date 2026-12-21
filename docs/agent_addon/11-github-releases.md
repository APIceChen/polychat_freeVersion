# 11 · GitHub Releases 发布与在线更新管理

> **历史发布记录与维护流程**。仓库可见性、资产和状态按当时记录，不代表在线现状。版本范围以[全版本汇总](../../CHANGELOG.md)为准。以下发布操作只能在授权的发布环境执行，不是回归测试。

> 状态：v1.0.2 安装包已于 2026-12-17（北京时间）上传。同日，已安装的 1.0.1 在关于页检查到 1.0.2，下载后安装并重启，关于页显示 v1.0.2 且已是最新。未签名，未核对安装目录文件版本。下载说明在发布仓库首页。v1.0.1 的 1.0.0 → 1.0.1 实测仍有效（2026-12-09/10）。代码仓库：`APIceChen/polychat_freeVersion`（Private）；发布仓库：`APIceChen/polychat_releaseVersion`（Public）。
> 关联：[10-packaging.md](10-packaging.md) · 本地任务 `docs/todo/017-release-identity-update.md`

## 0 · 当前发布基线（v1.0.2）

- Release：`https://github.com/APIceChen/polychat_releaseVersion/releases/tag/v1.0.2`
- 资产：`polychat-setup-1.0.2.exe`（212,297,308 字节）、`.exe.blockmap`（222,914 字节）、`latest.yml`（345 字节）
- 状态：Published（非 Draft / 非 Pre-release）；Release ID 486094451。未签名。
- 构建核对：asar 含 `file-store.js`，包内版本 `1.0.2`。
- 更新核对：2026-12-17，1.0.1 安装版关于页发现 v1.0.2 → 下载完成 → 安装并重启 → 关于页为 v1.0.2、用户版（安装包）、已是最新。没有核对安装目录 ProductVersion。
- 下载说明：发布仓库 `README.md`。
- 上一版安装包基线仍是 v1.0.1，记录如下。

## 0.1 · 上一版（v1.0.1）

- Release：`https://github.com/APIceChen/polychat_releaseVersion/releases/tag/v1.0.1`
- 资产：`polychat-setup-1.0.1.exe`（210,979,018 字节，约 201MB）、`.exe.blockmap`（221,411 字节）、`latest.yml`
- 状态：Published（非 Draft / 非 Pre-release）；Release ID 476020255。
- 1.0.1 包含新品牌图标（人/河流/星辰合一）、对话状态图标切换动画、关于页手动更新源与源码运行检查。
- 打包版内置 `app-update.yml`，检查 GitHub Release 返回 `status=none`（已是最新），无 Token、无额外更新源配置。
- 实测链路：1.0.0 打包版检查到 1.0.1 → 下载完成（缓存文件字节数与资产一致）→ 安装重启 → 安装目录 ProductVersion `1.0.1.0`、FileVersion `1.0.1`；新版检查更新返回 `none`。
- 1.0.0 仍保留为上一版基线，便于回滚和旧版验证。

## 1 · 仓库分工

| 仓库 | 可见性 | 用途 |
| --- | --- | --- |
| `APIceChen/polychat_freeVersion` | Private | 源码、测试、文档；日常 git 提交 |
| `APIceChen/polychat_releaseVersion` | Public | 只放 Release 附件：安装包、blockmap、latest.yml；不提交源码 |

Release 仓库公开是**更新必需**：客户端不需要 GitHub Token 就能下载安装包。不要在 Release 资产里放令牌、账号、模型或测试数据。

## 2 · 一次性配置

### 2.1 构建配置（已完成）

`package.json`：

```json
"publish": [
  {
    "provider": "github",
    "owner": "APIceChen",
    "repo": "polychat_releaseVersion",
    "releaseType": "release"
  }
]
```

构建 NSIS 后会生成：

```text
resources/app-update.yml
owner: APIceChen
repo: polychat_releaseVersion
provider: github
releaseType: release
```

客户端从内置 `app-update.yml` 检查更新，无需再填更新源。

### 2.2 GitHub Token

创建 **Fine-grained PAT**：

- Repository access：只选 `APIceChen/polychat_releaseVersion`
- Permissions：`Contents: Read and write`
- 过期时间按需设置

只在发布机器/CI 中设置：

```powershell
$env:GH_TOKEN = "github_pat_xxx"
```

Token 不提交、不写进文档、不放进安装包。

## 3 · 每次发版流程

### 3.1 修改版本并提交代码

```bash
# 例：1.0.0 -> 1.0.1
npm version patch --no-git-tag-version
git add package.json package-lock.json
git commit -m "chore(release): 1.0.1"
# 按项目的分支与审核流程合入；以上命令未创建源码标签
```

### 3.2 构建并发布

```powershell
$env:GH_TOKEN = "github_pat_xxx"
npm run dist:publish
```

electron-builder 会：

- 构建 `polychat-setup-1.0.1.exe`
- 生成 `.blockmap` 和 `latest.yml`
- 在 `polychat_releaseVersion` 创建 GitHub Release（releaseType=release）
- 上传三个资产

若自动发布失败，可手动兜底：

```powershell
npm run dist:win
```

本次 1.0.1 即遇到 electron-builder 自动发布 422（Release 已由重试创建、只剩 blockmap 占位）。处理方式：删除残缺资产，在已有 Release 上用 GitHub uploads API 依次补传 exe、blockmap、latest.yml，并核对 `latest.yml` 的版本、文件名、size 与 sha512。

手动上传前在 Release 仓库创建/确认 Release，然后上传：

```text
polychat-setup-1.0.1.exe
polychat-setup-1.0.1.exe.blockmap
latest.yml
```

Release 必须是 **Published**，不能是 Draft 或 Pre-release；否则客户端看不到。

另：Windows 下 electron-builder 可能因杀毒/索引锁住 `app.asar` 报 EBUSY。改为输出到全新目录即可，例如：

```bash
npx electron-builder --win --x64 --config.directories.output=build-out-release2
```

### 3.3 验证（本次已执行）

1. 安装 1.0.0（已内置 `app-update.yml`）。
2. 关于 → 检查更新 → 出现 1.0.1。
3. 下载 → 安装并重启 → 版本变为 1.0.1。
4. 用独立 userData 启动新版本，确认 packaged、内置源、图标资源与关于页状态正常；账号数据目录未被安装器改写（仍位于 `app.getPath('userData')`）。
5. 在 GitHub Release 页面确认三个资产齐全，`latest.yml` 的版本/文件名/size/sha512 与安装包一致。

**尚未实测**：安装/卸载/重装对 `accounts/local` 的保留、开始菜单与卸载项、无权限目录、代码签名/SmartScreen。更新只验证了 1.0.0 → 1.0.1 这一条路径。

### 3.4 旧版本兼容

- 在线更新只对**安装了带 `app-update.yml` 的版本**生效。
- 如果用户安装的是更早的、未内置 GitHub 配置的构建，需要手动安装一次新的基线版本；从该基线之后才能自动更新。
- 当前 1.0.0 与 1.0.1 均已内置配置，用户从 1.0.0 可自动升级到 1.0.1。

## 4 · 版本与回滚

- 版本严格递增：`1.0.0 → 1.0.1` 为历史示例，未核实的后续版本不预填；同版本不要覆盖资产。
- 保留至少当前稳定版和上一版 Release；不要删除客户端可能正在下载的资产。
- 出问题时可：
  - 把 `latest.yml` 恢复到上一版本（客户端只会看到不高于当前版本，不会自动降级）；
  - 或让用户手动安装上一版。
- 如需支持自动降级，需要在更新器里显式设置 `allowDowngrade`，当前未开启。

## 5 · 安全与网络

- Release 仓库公开，任何人都能下载安装包；这正常，不要上传源码/密钥/模型。
- `app.asar` 不是加密，安装包内仍包含应用 JS；不要依赖 asar 隐藏敏感逻辑。
- v1.0.0 已发布资源仍是旧图标；v1.0.1 起使用新品牌图标（人/河流/星辰）。已发布版本不要覆盖资产，图标更新只能随新版本发布。
- 代码签名证书当前暂缓；未签名安装包会触发 SmartScreen，正式发布建议 Authenticode 代码签名。
- GitHub 在国内可能慢/不稳定；如目标用户主要在国内，后续再评估 CDN/对象存储，但那会需要域名与证书。
- GitHub API 有速率限制；手动检查更新频率很低，正常使用足够。

## 6 · 维护清单

- [ ] 同步 `package.json`、锁文件根版本和 `main.js` 的 `MCP_SERVER_INFO.version`，复核打包清单与入口依赖。
- [ ] 按[维护规范](../maintenance.md)更新分版说明与全版本汇总，在有证据后填写发布日期与状态。
- [ ] 代码仓库提交并推送。
- [ ] Release 仓库有对应 tag/release。
- [ ] Release 资产：exe + blockmap + latest.yml。
- [ ] Release 非 Draft。
- [ ] 从旧版实测检查/下载/安装。
- [ ] 数据目录与登录状态保留。
- [ ] 保留上一版安装包用于回滚。