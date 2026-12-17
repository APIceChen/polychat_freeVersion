# 04 · 向量化与 RAG 技术路线评审（开源项目参考）

> **选型快照**。保留当时决策；后续打包验证见 [10](10-packaging.md)，不以此处的待办判断交付范围。

> 状态：评审完成；LanceDB 已由 011 落地为本地向量存储（默认 + JSON 回退）；打包/共享策略仍待完成。日期：2026-12-08。
> 目的：在继续扩写 PolyChat 记忆/RAG 前，先确认哪些轮子应该复用，避免把 JSON 向量文件、手写混合排序和文档切块长期做成自研基础设施。
> 决策：PolyChat 保持独立本地应用；不引入外部 RAG 服务；LanceDB 作为嵌入式向量库默认实现，JSON 保留为回退。详见 [06-lancedb-vector-store.md](06-lancedb-vector-store.md)。
> 关联：[01-memory.md](01-memory.md) · [03-roadmap.md](03-roadmap.md) · [07-vector-testing.md](07-vector-testing.md) · 本地任务 `docs/todo/008-agent-memory-rag.md` · 本地任务 `docs/todo/011-lancedb-multitenant-vector.md`

## 1 · 当前 PolyChat 实现的位置

S2–S4 已经有：

- 关键词倒排索引（中文 2-gram + 拉丁词）；
- Ollama `nomic-embed-text` embedding；
- `memory-vectors.json` 独立文件、内容 hash 缓存、暴力余弦；
- 关键词 + 向量 0.5/0.5 混合；
- 向量不可用回退关键词；
- 记忆库 UI 开关/模型配置；
- Agent/MCP `memory.search` / `memory.write`。

这适合 **1k–5k 条原子记忆** 的本地桌面场景，但还不是 RAG 基础设施：

| 问题 | 当前状态 |
| --- | --- |
| 向量存储 | JSON 全量文件；无 ANN、无事务、无并发写保护 |
| 混合排序 | 关键词排名分与余弦分直接 0.5/0.5，未归一化/未 RRF |
| 文档 RAG | 没有文档导入、解析、切块、引用 |
| 重排 | 没有 reranker |
| 多语言/中文 | 只验证 nomic 接口，没有 bge 对比 |
| 规模 | 全量重建/全量文件写；过万条会开始难受 |
| 工具 | `memory.search` 仍走关键词，自动注入才走混合 |

## 2 · 开源项目怎么处理

### 2.1 Open WebUI：完整 RAG 参考实现

本机安装的 Open WebUI 0.13.5 源码已经包含一套成熟组合：

- **向量库抽象 + 多后端**：默认 `chroma`，slim 镜像用 `pgvector`，还支持 Qdrant/Milvus/Weaviate/Elasticsearch/MariaDB/OpenSearch 等；
- **文档切块**：默认 `CHUNK_SIZE=1024`、`CHUNK_OVERLAP=100`；Markdown 先用 `MarkdownHeaderTextSplitter`，再走 `RecursiveCharacterTextSplitter`（也支持 token splitter）；
- **混合检索**：BM25 + 向量，`RAG_HYBRID_BM25_WEIGHT=0.5`，用 `EnsembleRetriever` 合并；
- **重排**：`RAG_TOP_K_RERANKER=10`，支持 CrossEncoder 或外部 `/v1/rerank`；
- **完整链路**：文件上传 → 解析 → 切块 → embedding → 向量库 → 检索 → rerank → 注入提示词。

结论：**Open WebUI 已经把“文档 RAG 的轮子”造好了**。PolyChat 如果要做通用文档知识库，优先参考它的切块/混合/重排参数，而不是从头设计。

### 2.2 AnythingLLM：桌面本地 RAG 的架构参考

- 前端 Vite/React，后端 Node/Express，另有 collector 进程处理文档；
- **默认向量库 LanceDB**，无需单独服务；
- 支持 PDF/TXT/DOCX 等文档、workspace 隔离、来源引用、Agent 与 MCP；
- 桌面版就是“本地优先”的完整应用。

结论：对 PolyChat 这种 Electron 桌面应用，AnythingLLM 的 **Node + 嵌入式 LanceDB + collector** 比 Chroma/pgvector 服务更贴近。

### 2.3 Mem0：记忆层，不是文档 RAG

- 提供 ADD-only 提取、实体链接、多信号检索（semantic + BM25 + entity）、时间推理；
- 支持 Python/Node SDK，也有自托管/云；
- 它解决的是“长期记忆的写入/合并/检索”，不是 PDF 切块。

结论：PolyChat 的 L2 显式记忆可以借鉴 Mem0 的 **多信号 + 实体 + 时间** 思路；但不建议直接引入完整 Mem0 服务，尤其是它会引入额外的 LLM 提取与云/服务依赖。

### 2.4 Letta（MemGPT）：状态化 Agent 记忆

- 核心/归档记忆、自编辑记忆、状态化 Agent；
- 更像“Agent 运行时 + 记忆操作系统”，不是纯 RAG 库。

结论：PolyChat 当前不需要整套 Letta；它的 memory hierarchy 思想可用于后续 L1/L2 分层，但不要为此重构执行器。

### 2.5 嵌入式向量存储：sqlite-vec / LanceDB

| 方案 | 形态 | 优点 | 风险 |
| --- | --- | --- | --- |
| **sqlite-vec** | SQLite 扩展，Node npm 可用 | 单文件、SQL/事务/元数据、Windows/WASM 都可跑；适合已有 SQLite | 官方仍标注 pre-v1；与现有 JSON/纯 JS 索引相比是另一套存储，暂不选 |
| **LanceDB** | 嵌入式列式向量库，Node/TS SDK | 向量 + 全文 + SQL + 元数据 + 版本；AnythingLLM 已用于桌面；无需服务 | 0.42.1 原生文件约 388 MB；已实测运行，打包待验证 |
| Chroma | Python 嵌入式/服务 | 原型快、LangChain/LlamaIndex 集成好 | PolyChat 是 Node/Electron；引入 Python sidecar 或服务不划算 |
| Qdrant/Milvus/pgvector | 独立服务/数据库 | 大规模、成熟过滤/混合 | 对单机桌面是额外运维与安装成本 |

结论：**不要再扩写 JSON 向量文件作为长期方案**。LanceDB 已选定为本地原型；JSON 保留为回退。sqlite-vec 作为后续备选，不在本轮实现。

### 2.6 LanceDB 的本机可行性实测（2026-12-07）

已用临时目录、不写入 PolyChat 工程完成最小 POC：

| 项目 | 结果 |
| --- | --- |
| 环境 | Windows x64 · Electron 45.6.1 · Node 24.23.0 |
| 包 | `@lancedb/lancedb@0.42.1` + `apache-arrow@21.2.0` |
| 原生模块 | N-API 预编译 `.node`，在 Electron 45 下可加载 |
| 中文路径 | 含中文的临时目录下建库/建表/检索成功 |
| 向量检索 | 3 条记录 top2 返回符合预期 |
| 元数据过滤 | `where("account = 'a'")` 只返回 A 账号记录 |
| 应用回归 | 套件 37（记忆向量）11/11；套件 18（会话/记忆/状态栏）78/78；套件 38（账号字段）5/5；套件 40（单机游客绑定）27/27 |
| 体积 | `0.42.1` 的 win32-x64 `.node` 约 388 MB |
| 未验证 | asar/安装包、代码签名、杀毒误报、双实例并发写 |

结论：**运行时可行；Electron 45 已满足最新 LanceDB 的 Node >= 22 要求，打包与升级是主要风险，不是查询 API。** 详细设计见 [06-lancedb-vector-store.md](06-lancedb-vector-store.md)。

## 3 · 对 PolyChat 的建议

### 3.1 先分清两类数据

| 层 | 内容 | 检索方式 | 不应混入 |
| --- | --- | --- | --- |
| L2 显式记忆 | 偏好、约定、人物设定、项目结论 | 关键词 + 向量混合；小 topK；作用域过滤 | 长文档 chunk |
| L3 文档知识库 | PDF/Markdown/网页/会议纪要 | 切块 + 向量 + BM25 + rerank + 引用 | 自动改写用户偏好 |

记忆是“高信任、可编辑、可遗忘”的原子条目；文档是“可引用、可版本化”的证据块。两者可以共用 embedding/存储，但不要共用一个 UI 列表。

### 3.2 不要重造的部分

- 文档解析/切块：参考 Open WebUI 的切块参数与 Markdown/Recursive 方案；当前不接它的知识库 API；
- 向量索引：用 LanceDB（当前原型），不自写 HNSW/IVF；
- embedding：继续用 Ollama；中文候选 `nomic-embed-text` vs `bge-m3` 做小样本评测；
- 重排：需要时优先本地 `bge-reranker-v2-m3`（本地 ONNX/Ollama 能力），不默认接外部 `/v1/rerank`；不要手写 cross-encoder；
- 混合排序：优先 RRF（倒数排名融合）或归一化分数，不再用裸 0.5/0.5。

### 3.3 建议的演进顺序

1. **保持当前 S4 可用**：1k–5k 条记忆继续 JSON + 暴力余弦，先收集真实查询集。
2. **抽出 `MemoryStore`/`VectorStore` 接口**：把 JSON 文件换成 LanceDB 时不动 UI/Agent。
3. **LanceDB 接入**：Electron 45.6.1 + `@lancedb/lancedb@0.42.1`，只有主进程加载；默认 LanceDB、JSON 自动回退。
4. **单机游客目录**：向量库固定 `accounts/local/private.lance`，记录保留 `tenantId/accountId/ownerId/visibility`（local）；OAuth 仅绑定身份。
5. **中文 embedding 评测**：nomic / bge-m3 / bge-zh，固定 50 条查询，记录 Recall@5、MRR、延迟。
6. **混合检索升级**：BM25/FTS + 向量 + RRF；候选 20–30，rerank 后 5 条注入。
7. **文档知识库单独做**：Markdown/PDF 导入、1024/100 切块、引用、版本；不要把文档 chunk 塞进记忆库。
8. **记忆生命周期**：自动候选、用户确认、合并/冲突/过期；借鉴 Mem0 的 ADD-only/实体/时间，但不自动静默写入。
9. **Milvus 只在架构转型时评估**：B/S + C/S 双端、多人并发、服务端鉴权出现后再做 `MilvusVectorStore`；当前不引入。

### 3.4 推荐技术栈（候选）

- **Embedding**：Ollama（`nomic-embed-text` 当前，`bge-m3` 中文候选）；
- **向量存储**：LanceDB Embedded（`0.42.1`，主进程加载，固定游客目录）；JSON 保留为回退；
- **全文/关键词**：继续用现有 `MemoryIndex`；需要时再评估 LanceDB FTS 或 SQLite FTS5；
- **检索**：关键词 + 向量 + RRF；可选 reranker；
- **文档**：如未来做文档知识库，参考 Open WebUI/AnythingLLM 的解析/切块思路；当前不接入其外部 API；
- **不引入**：RAGFlow/Chroma/Qdrant/Milvus 服务；完整 LangChain/LlamaIndex；先把检索层和账号边界做稳。

## 4 · 需要先做的验证

- [x] LanceDB Node SDK 在 Windows + Electron 45 下的安装/运行/中文路径 POC；
- [x] LanceDB 向量检索 + 元数据过滤 POC；
- [x] 应用接入：默认 LanceDB + JSON 回退；套件 37 / 38 / 39 / 18 回归；
- [ ] LanceDB 安装包 `asarUnpack` / 代码签名 / 升级 POC；
- [x] 单机游客目录 + JSON → LanceDB 迁移；OAuth 只绑定身份、不切数据/令牌（套件 40）；
- [ ] nomic vs bge-m3 的 50 条中文记忆评测；
- [x] 1k/5k/20k 基准（关键词 + LanceDB）：套件 41；多次运行 20k 关键词 p95 11–87ms、LanceDB p95 33–115ms，目录 1.8MB；
- [x] 产品边界：记忆库与文档知识库分开；不引入外部 RAG 服务。

## 5 · 参考

- [Open WebUI](https://github.com/open-webui/open-webui)
- [AnythingLLM](https://github.com/Mintplex-Labs/anything-llm)
- [LanceDB](https://github.com/lancedb/lancedb)
- [sqlite-vec](https://github.com/asg017/sqlite-vec)
- [Mem0](https://github.com/mem0ai/mem0)
- [Letta](https://github.com/letta-ai/letta)
- [Chroma](https://github.com/chroma-core/chroma)