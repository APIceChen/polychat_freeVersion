# polychat_freeVersion
This is an innovative development for a free AI LLM interface aggregation service on the web. The free version of PolyChat is fully open-source and continuously updated. If you like it, please give it a star

## 项目结构

- `main.js` / `preload.js`：Electron 主进程（窗口、webview 沙箱、Harness 本机工具、离屏 PNG、OAuth 与备份）与上下文隔离桥接
- `src/`：渲染层，classic script 模块共享全局词法作用域（零构建），加载顺序见 `src/index.html`：
  `adapters（基类+9 站） → core → sessions → rich → shell → cards → lifecycle → relay → memory-index → memory-vector → memory → backend → harness → agent → account → mcp-bridge → gov → app`
- `test/`：**内部回归测试**（CDP 套件 10–45，仅本地演示站点发送、全量 pc.* 快照恢复）；`npm run test:vector` 运行向量化可用性流水线（生命周期/记忆工具/LanceDB/JSON/基准/每轮时机/可选注入/游客绑定/故障注入）；`shots/` 与 `.pre-*.json` 为运行产物，不入库。`local-clients-e2e.mjs` 用本机 OpenCode/Hermes 二进制对 demo 供给做真实调用闭环
- `test-external/`：**外部验证脚本**（真实站点只读探针、冒烟、诊断等一次性/外部测试），与内部回归隔离；运行产物不入库
- `docs/usage/`：使用手册（本地模型、Hermes / OpenCode / Open WebUI、Qwen4）
- `docs/agent_addon/`：Agent 扩展文档（记忆库审计、网页访问本地数据、路线图）
- `docs/qoder_rag/`：Qoder 知识库本地底稿（部署经验）
- 启动：`启动聚言.bat` 或 `npm start`（Electron）

## 运行要求

- Windows x64；Node.js >= 22.12（当前开发机 24.15.0）。
- Electron `45.6.1`（内置 Node 24.23.0）。
- 记忆向量默认使用嵌入式 LanceDB `0.42.1`（Windows x64 原生文件约 388 MB）；JSON 索引保留为回退。
- `.npmrc` 已设 `omit=optional`，避免 LanceDB 的可选 ML 依赖（openai / transformers / onnxruntime）进入安装包；Windows 原生包在 `package.json` 显式声明。
- 单机游客账户：profile、向量、MCP 令牌固定 `accounts/local/`；OAuth 只绑定身份，不切数据目录、不换令牌。
- 本地模型可选：Ollama / Strata；不引入外部 RAG 服务。

## 提交规范

conventional commits + 中文描述：`init:` / `feat:` / `fix:` / `test:` / `chore:` / `docs:`。
