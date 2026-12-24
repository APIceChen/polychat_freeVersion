# 开发指南

[文档导航](../README.md) · [使用手册](../usage/README.md) · [UI 规范](ui-guidelines.md) · [测试分级](testing.md) · [维护模板](../maintenance.md) · [未发布改动](../releases/unreleased.md)

适用基线：`0b9ad1b` 与本地工作区。下文的文件名相对源码根目录。先看 `package.json` 的 Node 要求、脚本与打包列表，再按[源码启动说明](../../README.md#启动方式源码与安装版分离)运行。开发档案会持久化，不是可随时清空的测试夹具。

## 从一次发送追到实现

1. `src/index.html` 顺序加载 classic scripts，共享词法作用域。`src/core/app.js` 恢复界面，按已选站点接入。`src/adapters.js` 与 `src/adapters/` 负责站点差异；默认演示页是 `src/assets/demo-site.html`。
2. `src/chat/lifecycle.js` 的 `sendPrompt` 确认站点、后端与 Harness 开关，检索关联记忆，构建本轮输入。`src/chat/sessions.js` 管理本地会话和网页会话绑定；换页补发依赖共享上下文，不是长期记忆。
3. `src/chat/cards.js` 和 `src/chat/reply-render.js` 负责回复卡、站点样式适配与导出。改渲染要同时核对屏幕与 PNG；改会话切换要核对已绑定、未绑定和网页端手动新开的情况。
4. [大脑与本机工具](harness-brain-backend.md)区分聚合台 Harness 和 Agent 工作台；[Harness 框架](harness-framework.md)定义单任务 `HxRunner` 与外层 `HxOrchestrator` 分层。`preload.js` 只暴露指定 IPC；主进程 `main.js` 执行工具和写档案。先检查工具的批准路径、工作区、输出截断与取消行为。

## 外部客户端与桌面如何分工

| 链路 | 入口与约束 | 详解 |
| --- | --- | --- |
| MCP | `main.js` 中的 `MCP_TOOLS`、`mcpBuildServer`；`src/services/mcp-bridge.js` 执行站点和记忆任务。五个工具不含本机文件或命令工具。 | [客户端配置与工具表](../usage/01-polychat.md#作为-mcp-server-使用重点) |
| OpenAI 供给 | `main.js` 的 `mcpSupplyHttp` → `mcpOpenAICompletion`；网页模型返回工具决策，客户端负责实际执行。 | [路径、消息预算、流式、工具调用](integrate-openai-endpoint.md) |
| 隔离与治理 | 外部站点任务用隐藏 webview，与可见窗口共享登录态，不写聚合回复卡。`src/services/gov.js` 展示账本、排队与会话复用；区分站点 cid 和本地会话 ID。 | [治理指标](governance-panel.md) · [超长列表复盘](../issues/001-large-project-listing-truncation.md) |
| 本地生态 | `local-services.js` 读 `userData/local-services.json`，`src/services/local-services.js` 负责表单和轮询；`client-token-sync.js` 管理指定客户端配置的备份与同步。服务进程独立于窗口，不等同于大脑选择。 | [五项服务及配置优先级](../usage/01-polychat.md#本机生态服务本地生态卡) |

## 数据和运行边界

- 工作区在当前 `userData` 的 `accounts/<账号>/`，游客是 `accounts/local/`。记忆真值是 `pc.memory`，不是向量库。`src/memory-policy.js` 为两进程共用。先读[记忆实现](../agent_addon/01-memory.md)、[身份边界](../agent_addon/05-multi-account-isolation.md)、[向量时机](../agent_addon/08-vector-round-timing.md)，其余见 [Agent 专题](../agent_addon/README.md)。
- **工作区原型**：`file-store.js` 封装 `put/list/link/read`，`main.js` 映射 `file-put/list/link/read`。清单是工作区 `.pc-files/manifest.json`，上传文件落 `.pc-files/<id>/`，已有工作区文件按相对路径登记，单项上限 16 MiB。`pcfile://` 是内部引用，不是联网地址；`read` 检出零字节会拒绝按文本读取，不是 PDF/Office 抽取器。`list` 可包含无会话归属的条目，不能当权限隔离。
- 默认 Harness 根目录是源码所在目录的**上一级**，可另选并持久化。应用层路径校验和批准不等于操作系统级沙箱。执行前核对工作区、命令、文件及将传给模型的观察结果。[问题 002、003](../issues/README.md) 记录隔离和文件路线，不是交付承诺。
- [Windows 打包](../agent_addon/10-packaging.md)与[发布管理](../agent_addon/11-github-releases.md)记录历史验证。新增根目录模块必须核对 `build.files`；本地 FileStore 漏选风险见[测试说明](testing.md)。发版范围以[版本汇总](../../CHANGELOG.md)为准。
