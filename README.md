# 聚言 PolyChat

<a id="polychat_freeversion"></a>

在 Windows 桌面同时查看多个网页模型的回答，管理会话和记忆，也可以单独连接本地模型。试用时只选演示站点 `demo`；真实站点会收到问题和随附上下文，请遵守各平台条款。

| 我想…… | 入口 |
| --- | --- |
| 先试一次对话、接入本地模型 | [使用手册](docs/usage/README.md) · [聚合对话](docs/usage/01-polychat.md#基本使用) · [记忆库](docs/usage/06-memory.md) |
| 了解代码、接口和回归边界 | [开发指南](docs/development/README.md) · [测试分级](docs/development/testing.md) |
| 查版本差异 | [完整 Changelog](CHANGELOG.md) · [Unreleased](docs/releases/unreleased.md) · [1.0.2](docs/releases/1.0.2.md) · [1.0.1](docs/releases/1.0.1.md) · [1.0.0](docs/releases/1.0.0.md) |
| 找旧资料或补文档 | [文档总导航](docs/README.md) · [维护规范与模板](docs/maintenance.md) |

当前文档对应 `1.0.2`。安装包和下载说明在 [polychat_releaseVersion](https://github.com/APIceChen/polychat_releaseVersion)。已安装的 1.0.1 可在关于页更新到本版。

## 项目结构

- `main.js` / `preload.js`：Electron 主进程（窗口、webview 沙箱、Harness 本机工具、离屏 PNG、OAuth 与备份）与上下文隔离桥接
- `local-services.js` / `client-token-sync.js`：管理本机配套程序与客户端配置；`file-store.js` 为工作区文件登记原型（仅工作区）。
- `src/`：渲染层，classic script 模块共享全局词法作用域（零构建），加载顺序见 `src/index.html`。按功能分区：
  - `core/`：全局工具与界面外壳（core / app / shell / topbar / appearance / caps）
  - `chat/`：会话与回复链路（sessions / rich / cards / lifecycle / relay / filelinks / reply-render）
  - `harness/`：Harness 循环与 Agent 工作台（harness / agent）
  - `memory/`：记忆索引与向量（`src/memory-policy.js` 与主进程共用，固定在根目录）
  - `services/`：模型后端、本地大脑、账号、关于、MCP 桥、治理（backend / brainwin / account / about / mcp-bridge / gov / local-services）
  - `adapters/` + `adapters.js`：站点适配插件（基类 + 9 站 + 聚合出口）
  - `assets/`：品牌图标、站点 logo、演示站页面（`demo-site.html`）
  - 入口与公共资源：`index.html`、`styles.css`、`theme-boot.js`、`logos.js`
- `test/`：单元自检、Electron/CDP 回归、基准与真实客户端脚本混在同一目录；不能按目录判定安全。具体用例与隔离要求见[测试分级](docs/development/testing.md)。
- `test-external/`：**外部验证脚本**（真实站点只读探针、冒烟、诊断等一次性/外部测试），与内部回归隔离；运行产物不入库
- `docs/development/`：实现、接口、测试与发布边界
- `docs/usage/`：使用手册（本地模型、Hermes / OpenCode / Open WebUI、Qwen4）
- `docs/agent_addon/`：Agent 扩展文档（记忆库审计、网页访问本地数据、路线图）
- `docs/qoder_rag/`：Qoder 知识库本地底稿（部署经验）

## 启动方式（源码与安装版分离）

源码运行需先满足下方运行要求，在仓库根目录用 `npm ci` 按锁文件安装依赖（需要下载时会联网），再运行 `npm start`。不要在保留现有依赖的工作区直接执行 `npm ci`，它会重建 `node_modules`。

| 方式 | 入口 | 数据目录 | 用途 |
| --- | --- | --- | --- |
| 源码开发版 | `启动源码开发版.bat` 或 `npm start` | `.pc-run/dev/` | 改代码、调试；与安装版档案分开，仍可访问本机服务 |
| 已安装版 | `启动已安装版.bat` 或开始菜单「聚言 PolyChat」 | 安装版默认 userData | 日常使用、验证在线更新 |

源码开发版固定使用项目内 `.pc-run/dev`，与安装版相互独立，可同时运行（MCP 与供给共用一个端口，在 17322–17326 中依次尝试）。`npm run start:raw` 仅用于需要默认 userData 的特殊调试。构建输出与测试快照不要入库；`清理临时打包文件.bat` 会移除文件，先核对清单，保留仍需使用的构建与备份。

开发热刷新（仅源码运行，安装包不含；且要求已登录并处于开发版视图）：

- 保存 `src/` 下的 JS/CSS/HTML/图标 → 自动重载窗口；对话档案与站点登录会话保留。
- `Ctrl+R` 或 `F5` 立即重载；`Ctrl+Shift+R` 重启应用；`Ctrl+Shift+I` 开关开发者工具（焦点在站点内时打开该站点 DevTools）。
- 修改 `main.js` / `preload.js` / `src/memory-policy.js` / `package.json` 只弹出重启提示，不自动打断；按 `Ctrl+Shift+R` 完成重启。
- 问答生成过程中自动重载会延后到本轮结束；手动快捷键不受此限制。
- 切到账号弹层的 `用户版`、退出登录变游客或使用正式安装包时，热刷新与快捷键立即停止；重新登录并切回 `开发版` 恢复。
- 不需要热刷新时，源码启动前设置 `POLYCHAT_DEV_WATCH=0`。

开发版专属界面按「开发版构建 + 已登录 + 当前开发视图」三重条件启用：源码运行且登录 Gitea 后，账号弹层才提供 `用户版 / 开发版` 切换与「开发工具」卡；切到 `用户版`、退出登录变游客、或使用正式安装包时，开发视图、原始 HTML 右键、关于页开发信息、热刷新快捷键随之停用；源码中的 `PolyChatDebug` 由构建条件控制，不等同于界面开关。可用 `POLYCHAT_EDITION=user` 在源码里模拟用户版。

## 运行要求

- Windows x64；Node.js >= 22.12（以 `package.json` 的 `engines` 为准）。
- Electron `45.6.1`（内置 Node 24.23.0）。
- 记忆向量默认使用嵌入式 LanceDB `0.42.1`（Windows x64 原生文件约 388 MB）；JSON 索引保留为回退。
- `.npmrc` 已设 `omit=optional`，避免 LanceDB 的可选 ML 依赖（openai / transformers / onnxruntime）进入安装包；Windows 原生包在 `package.json` 显式声明。
- 每个登录账号一份工作区：`accounts/<账号>/` 放 profile、向量、MCP 令牌和沙箱路径；游客是 `accounts/local/`。同一把账号钥匙以后可以接到统一后端。GitHub 与 Gitea 可把工作区备份到私有仓库。
- 本地模型可选：Ollama / Strata；不引入外部 RAG 服务。

项目许可见仓库根目录 `LICENSE`（MIT）。

## 提交规范

conventional commits + 中文描述：`init:` / `feat:` / `fix:` / `test:` / `chore:` / `docs:`。
