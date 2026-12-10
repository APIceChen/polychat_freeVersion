# 11 · GitHub Releases 发布与在线更新管理

> 状态：已接入并发布首个基线（2026-12-09，v1.0.0）。代码仓库：`APIceChen/polychat_freeVersion`（Private）；发布仓库：`APIceChen/polychat_releaseVersion`（Public）。
> 关联：[10-packaging.md](10-packaging.md) · [017 release todo](../todo/017-release-identity-update.md)

## 0 · 已发布基线（2026-12-09）

- Release：`https://github.com/APIceChen/polychat_releaseVersion/releases/tag/v1.0.0`
- 资产：`polychat-setup-1.0.0.exe`（约 201MB）、`.blockmap`、`latest.yml`
- 状态：Published（非 Draft / 非 Pre-release）
- 打包版内置 `app-update.yml`，真实检查 GitHub Release 返回 `status=none`（当前已是最新），无 Token、无额外更新源配置。
- 首次分发使用这个 1.0.0 作为基线；之后升版本发 1.0.1，客户端即可在线更新。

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
git push origin main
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

然后在 Release 仓库创建 Release，手动上传：

```text
polychat-setup-1.0.1.exe
polychat-setup-1.0.1.exe.blockmap
latest.yml
```

Release 必须是 **Published**，不能是 Draft 或 Pre-release；否则客户端看不到。

### 3.3 验证

1. 安装上一版（例如 1.0.0，且该版本已带 `app-update.yml`）。
2. 关于 → 检查更新 → 应出现 1.0.1。
3. 下载 → 安装并重启 → 版本变为 1.0.1。
4. 验证 `accounts/local` 中 profile、记忆、LanceDB、MCP 令牌、登录身份仍在。
5. 在 GitHub Release 页面确认三个资产齐全，`latest.yml` 的版本/文件名/sha512 与安装包一致。

### 3.4 旧版本兼容

- 在线更新只对**安装了带 `app-update.yml` 的版本**生效。
- 如果用户安装的是更早的、未内置 GitHub 配置的 1.0.0，需要手动安装一次新的基线版本；从该基线之后才能自动更新。
- 因此建议把第一个带 GitHub publish 配置的构建作为正式基线（例如 1.0.1）。

## 4 · 版本与回滚

- 版本严格递增：`1.0.0 → 1.0.1 → 1.1.0`；同版本不要覆盖资产。
- 保留至少当前稳定版和上一版 Release；不要删除客户端可能正在下载的资产。
- 出问题时可：
  - 把 `latest.yml` 恢复到上一版本（客户端只会看到不高于当前版本，不会自动降级）；
  - 或让用户手动安装上一版。
- 如需支持自动降级，需要在更新器里显式设置 `allowDowngrade`，当前未开启。

## 5 · 安全与网络

- Release 仓库公开，任何人都能下载安装包；这正常，不要上传源码/密钥/模型。
- `app.asar` 不是加密，安装包内仍包含应用 JS；不要依赖 asar 隐藏敏感逻辑。
- v1.0.0 已发布资源使用旧 Electron 默认图标；新品牌图标（人/河流/星辰）从下一次构建起生效，建议以 1.0.1 发布，不能把新图标补丁直接覆盖旧版本资产。
- 代码签名证书当前暂缓；未签名安装包会触发 SmartScreen，正式发布建议 Authenticode 代码签名。
- GitHub 在国内可能慢/不稳定；如目标用户主要在国内，后续再评估 CDN/对象存储，但那会需要域名与证书。
- GitHub API 有速率限制；手动检查更新频率很低，正常使用足够。

## 6 · 维护清单

- [ ] 每次发版前改 `package.json` version。
- [ ] 代码仓库提交并推送。
- [ ] Release 仓库有对应 tag/release。
- [ ] Release 资产：exe + blockmap + latest.yml。
- [ ] Release 非 Draft。
- [ ] 从旧版实测检查/下载/安装。
- [ ] 数据目录与登录状态保留。
- [ ] 保留上一版安装包用于回滚。