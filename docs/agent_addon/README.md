# PolyChat Agent 扩展开发文档

> 本目录记录 PolyChat 附属 Agent 能力的现状审计、架构决策与后续开发计划。
> 版本：2026-12-08 · 代码基线：主分支 `87d2e6e` · 运行形态：Electron 桌面端（C/S）+ 本机 MCP 网关。

## 文档地图

| 文档 | 内容 |
| --- | --- |
| [01-memory.md](01-memory.md) | 记忆库现状：数据模型、保存链路、检索方式、注入 Agent 与后续对话的完整路径，以及当前缺口 |
| [02-local-data-access.md](02-local-data-access.md) | 网页端访问本地数据的技术路线；B/S 与 C/S 的根本差异；PolyChat 的推荐架构与权限模型 |
| [03-roadmap.md](03-roadmap.md) | Agent 扩展的下一阶段拆分：P0 修复、P1 能力、验收口径 |
| [04-rag-stack-review.md](04-rag-stack-review.md) | 开源向量化/RAG 技术路线评审：Open WebUI / AnythingLLM / Mem0 / LanceDB / sqlite-vec 对比；LanceDB 已选为原型 |
| [05-multi-account-isolation.md](05-multi-account-isolation.md) | 单机游客账户：数据固定 `accounts/local/`、OAuth 只绑定身份、字段为未来服务端多租户预留；不引入 RAGFlow/Hermes/OpenCode |
| [06-lancedb-vector-store.md](06-lancedb-vector-store.md) | LanceDB 本地向量存储设计：Electron 45 / Node 24 / LanceDB 0.42.1 实测、主进程 IPC、JSON 回退、单机游客目录与 Milvus 未来边界 |
| [07-vector-testing.md](07-vector-testing.md) | 向量化可用性自动化：`npm run test:vector`、9 个 suite/132 项断言、基准阈值、故障注入、隔离与本轮修复 |
| [08-vector-round-timing.md](08-vector-round-timing.md) | 每轮对话与向量化时机：发送前查询向量化、轮后不自动写库、显式保存后同步、逐条自动/手动，以及 UI/活动栏/MCP 的体现 |
| [09-embedding-models.md](09-embedding-models.md) | Embedding 模型对比与 8GB 显存策略：nomic-embed-text 实测、bge-m3/bge-zh 对比脚本、错峰/回退 |
| [10-packaging.md](10-packaging.md) | Windows 打包：electron-builder、asarUnpack LanceDB、NSIS 安装包、在线更新 feed、中文/空格路径验证、签名/升级待办 |
| [11-github-releases.md](11-github-releases.md) | GitHub Releases 发布管理：代码/发布仓库分工、GH_TOKEN、dist:publish、版本/回滚/验证清单 |

![记忆库界面](img/memory-library.png)

## 当前 Agent 能力边界

PolyChat 目前有两条 Agent 执行路径，二者共用工具层，但提示词与上下文管理不同：

| 路径 | 入口 | 推理大脑 | 工具调用方式 | 记忆注入现状 |
| --- | --- | --- | --- | --- |
| Harness 循环 | 聚合台发送时开启 Harness | 网页端站点（JSON 协议）或 OpenAI 兼容后端（原生 tool-calling） | `sys.info` / `fs.list` / `fs.read` / `fs.write` / `shell.exec` | 两条路径都会注入（S1 已落地） |
| Agent 工作台 | 「Agent」页签 → 运行 | 只能是网页端站点 | 同一套工具，JSON 协议 | 会注入 `memoryQueryLine(goal, {fallback:true})` |

工具执行统一走主进程的 Harness 沙箱（工作区根目录 + 路径校验 + 命令白名单 + 写/执行批准闸门）。S3 起 Harness/Agent 工具表包含 `memory.search` / `memory.write`；MCP 对外还提供 5 个工具：`site_status`、`aggregate_ask`、`site_image_gen`、`memory_search`、`memory_write`，并与 Agent 工具共用同一记忆实现。

## 本轮结论（先读）

1. **记忆库不是向量库，也不是自动记忆。** 它是人工维护的本地条目集合：`localStorage` 中的 `pc.memory`，通过 350ms 防抖写穿到主进程 `safeStorage` 加密档案。S2 已把检索升级为纯 JS 倒排索引（中文 2-gram + 拉丁词 + 作用域/标签/时间过滤）；S4 增加可选的本地 embedding（nomic-embed-text）与关键词混合检索；011 已接入 LanceDB 0.42.1（默认），JSON 保留回退；仍**没有自动摘要/自动提取**。
2. **记忆进入后续对话的方式是“检索后把文本拼进提示词”。** 聚合栏「关联记忆」默认开启，按当前提问检索当前会话 + 全局记忆，命中结果注入所有站点/大脑；Harness/Agent 首轮拼成 `【记忆库 · 关联记忆】` 段落，最多 6 条（手动条目计入预算）、每条正文截 600 字，并与手动注入去重。普通聚合无命中不硬塞，Agent 工作台无命中回退最近记忆。它依赖网页会话自身保留上下文；不是每轮重新检索。 首轮会在步骤轨显示“注入记忆 N 条：标题…”；localStorage 配额失败时提示未保存并保留草稿。
3. **S1 已修复：OpenAI 兼容大脑（Ollama / Qwen4）走 Harness 时现在能拿到记忆。** `round.hxMem` 在首轮捕获，`hxAISystem()` 只在会话初始化时注入一次；后续步骤只回灌 `tool` 观察。Agent 工作台的大脑下拉仍只列网页站点，本地大脑的 Agent 入口是聚合台 Harness AI 模式。
4. **网页端不能直接获得本地文件/命令权限。** 浏览器沙箱给不了“任意本地数据”的能力；B/S 只能通过用户选择文件、受限文件系统 API、或本机网关/扩展中转。PolyChat 现在能读写本机，是因为它是 Electron C/S：`preload` 暴露窄 IPC，主进程持有 `fs` / `safeStorage` / 沙箱。
5. **现有 MCP 端点不是给浏览器页面用的。** 它只监听 `127.0.0.1`、要求 Bearer 令牌，但没有处理 `OPTIONS` / CORS；浏览器跨源调用会在预检阶段失败。若要让网页 UI 访问本地数据，应新增一个有来源校验、能力范围、用户批准与审计的本机 Agent 网关，而不是直接放宽 MCP。
6. **当前是单机游客账户，不做本地多账号。** 每个安装一份数据，固定 `accounts/local/`；OAuth 只把身份绑定到这份游客档案，不切目录、不换 MCP 令牌。记忆/向量保留 `tenantId/accountId/ownerId/visibility/sharedWith` 字段，当前固定 local；`visibility` 默认 `private`，共享 UI 不开放。未来服务端化/多租户再启用真正的分区与共享。Electron 45.6.1 / Node 24.23.0 / LanceDB 0.42.1 已接入，JSON 保留回退；Milvus 只在未来转 B/S + C/S 时评估。

## 开发约束

- 记忆与本地数据都属于本机敏感资产：不要把真实令牌、账号邮箱、绝对用户目录写进公开文档或截图。
- 写入/执行类能力必须保留批准闸门；只读工具可自动执行，但要有路径与输出上限。
- 新增浏览器入口时，不关闭 `contextIsolation`、不开启 `nodeIntegration`、不使用 `webSecurity:false` 或 `--disable-web-security`。
- 模型文件、运行日志、测试临时文件不进入 git；`models/` 已在本机 `.git/info/exclude` 忽略。