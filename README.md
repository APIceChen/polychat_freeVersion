# polychat_freeVersion
This is an innovative development for a free AI LLM interface aggregation service on the web. The free version of PolyChat is fully open-source and continuously updated. If you like it, please give it a star

## 项目结构

- `main.js` / `preload.js`：Electron 主进程（窗口、webview 沙箱、Harness 本机工具、离屏 PNG、OAuth 与备份）与上下文隔离桥接
- `src/`：渲染层，classic script 模块共享全局词法作用域（零构建），加载顺序见 `src/index.html`。按功能分区：
  - `core/`：全局工具与界面外壳（core / app / shell / topbar / appearance / caps）
  - `chat/`：会话与回复链路（sessions / rich / cards / lifecycle / relay / filelinks / reply-render）
  - `harness/`：Harness 循环与 Agent 工作台（harness / agent）
  - `memory/`：记忆索引与向量（`src/memory-policy.js` 与主进程共用，固定在根目录）
  - `services/`：模型后端、本地大脑、账号、关于、MCP 桥、治理（backend / brainwin / account / about / mcp-bridge / gov）
  - `adapters/` + `adapters.js`：站点适配插件（基类 + 9 站 + 聚合出口）
  - `assets/`：品牌图标、站点 logo、演示站页面（`demo-site.html`）
  - 入口与公共资源：`index.html`、`styles.css`、`theme-boot.js`、`logos.js`
- `test/`：**内部回归测试**（CDP 套件 10–68，仅本地演示站点发送、全量 pc.* 快照恢复；67 覆盖供给执行层：messages 保真/整包缓存/真流式/abort/跨站并发/会话 ID 与站点会话复用/截断与 trace 账本；68 覆盖 `/v1` OpenAI tool calling 翻译：单/多调用、tool 结果回传、修复与降级、流式 tool_calls、缓存绕过）；`npm run test:vector` 运行向量化可用性流水线（生命周期/记忆工具/LanceDB/JSON/基准/每轮时机/可选注入/游客绑定/故障注入）；`shots/` 与 `.pre-*.json` 为运行产物，不入库。`local-clients-e2e.mjs` 用本机 OpenCode/Hermes 二进制对 demo 供给做真实调用闭环
- `test-external/`：**外部验证脚本**（真实站点只读探针、冒烟、诊断等一次性/外部测试），与内部回归隔离；运行产物不入库
- `docs/usage/`：使用手册（本地模型、Hermes / OpenCode / Open WebUI、Qwen4）
- `docs/agent_addon/`：Agent 扩展文档（记忆库审计、网页访问本地数据、路线图）
- `docs/qoder_rag/`：Qoder 知识库本地底稿（部署经验）

## 启动方式（源码与安装版分离）

| 方式 | 入口 | 数据目录 | 用途 |
| --- | --- | --- | --- |
| 源码开发版 | `启动源码开发版.bat` 或 `npm start` | `.pc-run/dev/` | 改代码、调试、跑测试；不碰安装版数据 |
| 已安装版 | `启动已安装版.bat` 或开始菜单「聚言 PolyChat」 | 安装版默认 userData | 日常使用、验证在线更新 |

源码开发版固定使用项目内 `.pc-run/dev`，与安装版相互独立，可同时运行（MCP 端口自动顺延 17322→17323…）。`npm run start:raw` 仅用于需要默认 userData 的特殊调试。打包输出、临时构建目录与测试快照均不入库；双击 `清理临时打包文件.bat` 可清理，若提示 `app.asar` 被占用，先完全退出 Qoder 再运行。

开发热刷新（仅源码运行，安装包不含；且要求已登录并处于开发版视图）：

- 保存 `src/` 下的 JS/CSS/HTML/图标 → 自动重载窗口；对话档案与站点登录会话保留。
- `Ctrl+R` 或 `F5` 立即重载；`Ctrl+Shift+R` 重启应用；`Ctrl+Shift+I` 开关开发者工具（焦点在站点内时打开该站点 DevTools）。
- 修改 `main.js` / `preload.js` / `src/memory-policy.js` / `package.json` 只弹出重启提示，不自动打断；按 `Ctrl+Shift+R` 完成重启。
- 问答生成过程中自动重载会延后到本轮结束；手动快捷键不受此限制。
- 切到账号弹层的 `用户版`、退出登录变游客或使用正式安装包时，热刷新与快捷键立即停止；重新登录并切回 `开发版` 恢复。
- 不需要热刷新时，源码启动前设置 `POLYCHAT_DEV_WATCH=0`。

开发版专属界面按「开发版构建 + 已登录 + 当前开发视图」三重条件启用：源码运行且登录 Gitea 后，账号弹层才提供 `用户版 / 开发版` 切换与「开发工具」卡；切到 `用户版`、退出登录变游客、或使用正式安装包时，开发视图、原始 HTML 右键、关于页开发信息、内部调试面以及热刷新快捷键全部立即停用。可用 `POLYCHAT_EDITION=user` 在源码里模拟用户版。

## 运行要求

- Windows x64；Node.js >= 22.12（当前开发机 24.15.0）。
- Electron `45.6.1`（内置 Node 24.23.0）。
- 记忆向量默认使用嵌入式 LanceDB `0.42.1`（Windows x64 原生文件约 388 MB）；JSON 索引保留为回退。
- `.npmrc` 已设 `omit=optional`，避免 LanceDB 的可选 ML 依赖（openai / transformers / onnxruntime）进入安装包；Windows 原生包在 `package.json` 显式声明。
- 单机游客账户：profile、向量、MCP 令牌固定 `accounts/local/`；OAuth 只绑定身份，不切数据目录、不换令牌。
- 本地模型可选：Ollama / Strata；不引入外部 RAG 服务。

## 提交规范

conventional commits + 中文描述：`init:` / `feat:` / `fix:` / `test:` / `chore:` / `docs:`。
