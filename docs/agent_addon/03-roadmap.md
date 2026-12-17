# 03 · Agent 扩展路线图（2026-12）

> **历史路线图**。保留当时分期与验收标准，不代表现有待办。打包和 1.0.0 → 1.0.1 升级已有[后续记录](11-github-releases.md)。

> 依据：[01-memory.md](01-memory.md) 的现状审计与 [02-local-data-access.md](02-local-data-access.md) 的架构结论。
> 原则：先修一致性，再扩能力；本地数据能力必须经过沙箱、批准与审计。

## 阶段 0 · 文档与基线（本轮）

- [x] 记忆库保存/检索/注入链路审计
- [x] B/S vs C/S 与网页访问本地数据的路线文档
- [x] 本地部署经验沉淀到 `docs/qoder_rag`
- [x] 为记忆注入补一条可重复的回归用例（AI 后端路径，`test/cdp-test33-memory-inject.mjs`）

## P0 · 让现有记忆“真的可用”

| 任务 | 改动点 | 验收 |
| --- | --- | --- |
| P0-1 AI 后端注入记忆 · 已完成（S1） | `hxAISystem()` / `hxAIStep()` 首轮注入 `agentMemLine()`；只注入一次 | 用 Ollama 作为 Harness 大脑，勾选「注入关联记忆」后，模型回答能复述记忆中的约定；不勾选时不出现 |
| P0-2 最近优先 · 已完成（S1） | `agentMemLine()` 按 `ts` 倒序取 6 条 | 新建第 7 条记忆后，自动注入包含最新一条；旧条目按时间淘汰 |
| P0-3 写入失败可见 · 已完成（S1） | `persistMemory()` 检查 `store.set` 返回值 | 模拟 localStorage 配额失败时，界面提示“未保存”，草稿保留 |
| P0-4 注入清单可见 · 已完成（S1） | 步骤轨/状态栏显示“本轮注入 N 条记忆” | 用户能看到实际注入了哪些标题，便于排查 |
| P0-5 去重 · 已完成（S1） | 手动注入与自动注入同一标题时不重复拼接；手动条目计入 6 条预算 | 目标框只出现一份正文 |

## P1 · 从“便签”到“可检索记忆”

| 任务 | 设计 | 验收 |
| --- | --- | --- |
| P1-1 记忆工具化 · 已完成（S3） | Harness/Agent 工具表增加 `memory.search` / `memory.write`；复用 MCP 实现，做点号/下划线映射 | 模型在循环中主动检索记忆，而不是每轮硬塞 6 条 |
| P1-2 混合检索 | **S2 关键词倒排 + S4 本地向量核心已完成**；LanceDB 已由 011 接入；`test/embed-bench.mjs` 已提供，nomic-embed-text 实测（768 维，冷 8.1s/热 60ms）；bge-m3/bge-zh 未安装，质量评测待补 | 关键词与 mock 语义查询可命中；LanceDB 运行时链路 9/9 suites 通过；bge 中文召回待下载后评测 |
| P1-2b 聚合自动关联 | **S2.6 已完成**：聚合栏「关联记忆」按提问检索，命中后注入所有站点/大脑；无需手动注入单个 Agent | 未关联会话的全局记忆在聚合对话中按提问命中；关闭开关不注入 |
| P1-3 自动提取候选 | Agent 终答已有「存入记忆库」按钮（用户确认后写入，source=agent-final）；自动生成摘要候选待补 | 不确认不写入；确认后出现在记忆库 |
| P1-4 生命周期 | 已完成重复合并、孤儿提示与保存自动转全局；过期标记仍待做 | 重复条目可整理；孤儿关联会话删除后提示并可保存为全局 |
| P1-5 导入导出 | 已完成 JSON/Markdown 导出、JSON 导入去重、失联会话归全局 | 不依赖整份 profile 也能迁移记忆；套件 52 |
| P1-7 向量库适配 | 已完成：Electron 45 + LanceDB `0.42.1` 主进程懒加载；默认 LanceDB、JSON 自动回退；游客字段/目录已加；S9 打包/升级待完成 | 套件 37 11/11、套件 18 78/78；LanceDB 不可用不阻塞发送 |

## P1 · 本地数据网关（如果要做浏览器 UI）

> 状态：未启动（条件性；仅完成方案评审，见 009-local-data-gateway.md）。

| 任务 | 设计 | 验收 |
| --- | --- | --- |
| P1-6 独立 Agent 网关 | 新端口/路由，不复用整个 MCP；默认关闭 | 浏览器可完成 `workspace.list/read`，写入需桌面批准 |
| P1-7 配对与短期令牌 | 桌面显示配对码；Web UI 换 10 分钟令牌；内存保存 | 刷新页面需重新配对；令牌过期后 401 |
| P1-8 CORS/PNA | 精确 Origin、OPTIONS、PNA 许可、Host 校验 | Chrome/Edge 真机预检通过；非允许 Origin 被拒 |
| P1-9 路径沙箱补强 | `realpath` + 根目录校验 + 拒绝 junction/symlink 逃逸 | 构造指向工作区外的 junction，读写被拒 |
| P1-10 审计 | 记录来源、能力、参数摘要、结果、批准 | 用户可查看最近 100 条；支持撤销令牌 |

## P2 · 多 Agent 与协作

- 作用域令牌：按工作区/会话/标签限制 `memory.search` 可见范围。
- Agent 会话隔离：每个 Agent 运行有独立工作区视图与批准队列。
- 事件流：SSE/WebSocket 输出步骤，支持前端断线重连。
- 评测：固定任务集 + 本地模型，度量成功率、步数、批准次数、上下文消耗。

## P2 · 单机游客账户 + 多租户字段预留

> 2026-12-08 决议：每个安装一个游客账户，数据固定 `accounts/local/`；OAuth 仅绑定身份，不做本地多账号切换。

| 任务 | 设计 | 验收 |
| --- | --- | --- |
| P2-1 账号字段 | 已完成：记忆/向量补 `tenantId/accountId/ownerId/visibility/sharedWith/schemaVersion`，固定 local | 套件 38 5/5、40 27/27 |
| P2-2 本地数据目录 | profile、向量与 MCP 令牌固定 `accounts/local/`；旧身份目录启动时归并 | 套件 40 验证登录/解绑不切目录 |
| P2-3 访问上下文 | 已完成：`accessContext()` 统一生成，`accountId='local'`；MCP 单令牌 | 登录/解绑令牌不变、缓存不失效 |
| P2-4 迁移与回滚 | 根 profile/令牌、旧身份目录归并 local；旧文件保留 | 迁移幂等；套件 40 覆盖 |
| P2-5 共享字段 | `visibility/sharedWith` 已写入 schema；不开放共享 UI | 默认 private；服务端多租户时再启用 |

## 暂不做

- 把 PolyChat 改成纯 B/S。
- 给第三方站点 webview 本地权限。
- 关闭 `webSecurity` / `contextIsolation` 换便利。
- 在网页前端写死长期 MCP 令牌。
- 把模型文件、运行日志、测试临时文件提交到 git。
- 引入 RAGFlow/Chroma/Qdrant/Milvus 等外部 RAG 服务，或适配 Hermes/OpenCode 的记忆格式。
- 在未做隔离测试前开放跨账号共享或多租户并发写入。

## 相关文档

- [记忆库实现审计](01-memory.md)
- [网页端本地数据访问](02-local-data-access.md)
- [使用文档 · 本地部署](../usage/README.md)
- [Qoder RAG 部署经验](../qoder_rag/README.md)