# polychat_freeVersion
This is an innovative development for a free AI LLM interface aggregation service on the web. The free version of PolyChat is fully open-source and continuously updated. If you like it, please give it a star

## 项目结构

- `main.js` / `preload.js`：Electron 主进程（窗口、webview 沙箱、Harness 本机工具、离屏 PNG、OAuth 与备份）与上下文隔离桥接
- `src/`：渲染层，16 个 classic script 模块共享全局词法作用域（零构建），加载顺序见 `src/index.html`：
  `adapters（基类+9 站） → core → sessions → rich → shell → cards → lifecycle → relay → memory → backend → harness → agent → account → mcp-bridge → gov → app`
- `test/`：**内部回归测试**（CDP 套件 10–32，仅本地演示站点发送、全量 pc.* 快照恢复）；`shots/` 与 `.pre-*.json` 为运行产物，不入库。`local-clients-e2e.mjs` 用本机 OpenCode/Hermes 二进制对 demo 供给做真实调用闭环
- `test-external/`：**外部验证脚本**（真实站点只读探针、冒烟、诊断等一次性/外部测试），与内部回归隔离；运行产物不入库
- 启动：`启动聚言.bat` 或 `npm start`（Electron）

## 提交规范

conventional commits + 中文描述：`init:` / `feat:` / `fix:` / `test:` / `chore:` / `docs:`。
