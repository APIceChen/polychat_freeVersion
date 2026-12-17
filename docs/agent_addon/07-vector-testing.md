# 07 · 向量化可用性自动化测试

> **历史测试记录**。下列环境、数字与命令对应原验证；当前可运行范围及隔离前提见[测试分级](../development/testing.md)。

> 状态：已落地并通过。2026-12-08 完整流水线 9/9 suites、132 项断言全部通过。
> 关联：[01-memory.md](01-memory.md) · [05-multi-account-isolation.md](05-multi-account-isolation.md) · [06-lancedb-vector-store.md](06-lancedb-vector-store.md) · [08-vector-round-timing.md](08-vector-round-timing.md) · 本地任务 `docs/todo/011-lancedb-multitenant-vector.md`

## 0 · 目标

用一套可重复、自动清理、不触碰主实例数据的流程，验证“向量化真的可用”，而不只验证某一条 API：

- UI 能开启/关闭向量检索，状态栏显示正确的后端、条数、模型；
- 记忆新增/编辑/删除后，向量同步新增、替换、删除；
- LanceDB 与 JSON 两个后端都能建索引、检索、回退；
- MCP `memory_search` 能返回向量命中；
- 重载后索引可以恢复；
- 1k/5k/20k 的启动、同步、检索、体积有基准与上限；
- 原生模块缺失、目录异常、文件损坏、embedding 失败时系统不崩；
- 向量链路通过后，再验证本机游客账户与 OAuth 身份绑定不切数据、不换令牌。

## 1 · 一键运行

```bash
cd polychat
npm run test:vector
```

等价命令：

```bash
node test/vector-suite.mjs
```

可选端口：

```bash
VECTOR_CDP_PORT=9380 npm run test:vector
```

流水线会：

1. 为每个需要现成 Electron 的套件启动**独立 userData profile**；
2. 按 `43 → 36 → 37 → 39 → 41 → 44 → 45 → 40` 顺序执行；
3. 停止共享实例并清理 profile；
4. 执行 `42`，该套件自行 spawn 故障注入实例；
5. 汇总每个 suite 的 PASS/FAIL，返回非零退出码供 CI 判断。

最近一次结果：

```text
PASS | cdp-test43-vector-lifecycle.mjs
PASS | cdp-test36-memory-tools.mjs
PASS | cdp-test37-memory-vector.mjs
PASS | cdp-test39-json-vector-fallback.mjs
PASS | cdp-test41-memory-bench.mjs
PASS | cdp-test44-vector-timing.mjs
PASS | cdp-test45-memory-optin.mjs
PASS | cdp-test40-account-isolation.mjs
PASS | cdp-test42-fault-injection.mjs
==== vector-suite: 9/9 suites passed ====
```

## 2 · 套件矩阵

| 套件 | 断言 | 覆盖 | 主要判定 |
| --- | --- | --- | --- |
| `test/cdp-test43-vector-lifecycle.mjs` | 19/19 | UI 开关、状态栏、CRUD 同步、编辑替换旧向量、重载恢复、关闭回退 | LanceDB 条数 2→3→2；新内容命中、旧内容不命中；关闭后 `mode=keyword` |
| `test/cdp-test36-memory-tools.mjs` | 14/14 | Agent/Harness `memory.search` / `memory.write` 异步路径 | 检索自动、写入批准；异步向量同步后落库可搜 |
| `test/cdp-test37-memory-vector.mjs` | 11/11 | LanceDB 建索引、聚合语义注入、MCP 混合检索 | `vector.used=true`；命中目标、不夹带无关记忆 |
| `test/cdp-test39-json-vector-fallback.mjs` | 8/8 | JSON 后端与语义检索 | `backend=json`；维度/模型正确；不写 localStorage 向量键 |
| `test/cdp-test41-memory-bench.mjs` | 14/14 | 1k/5k/20k 关键词与 LanceDB 基准 | 启动、重建、p95、目录体积在阈值内；无控制台异常 |
| `test/cdp-test44-vector-timing.mjs` | 14/14 | 每轮查询向量化、轮后不自动写入、显式保存后同步、MCP 写入状态 | 轮次显示向量混合；轮后条数不变；按钮/活动栏/MCP 均可见同步结果 |
| `test/cdp-test45-memory-optin.mjs` | 16/16 | 每条记忆 `自动/手动`、列表胶囊、全部自动关联三态、编辑器保存、重载保持 | 手动态不进入自动注入；手动搜索仍可见 |
| `test/cdp-test40-account-isolation.mjs` | 27/27 | 向量链路后的本机游客 OAuth 绑定/解绑 | 数据固定 `accounts/local`；令牌/记忆/缓存不变；不创建身份数据目录 |
| `test/cdp-test42-fault-injection.mjs` | 9/9 | 原生模块禁用、目录被文件占用、JSON 损坏、embedding 不可达 | 自动回退 JSON/关键词，不崩；MCP 仍可检索 |

合计：9 个 suite、132 项断言。

## 3 · 基准阈值

`test/cdp-test41-memory-bench.mjs` 使用 16 维 mock embedding，只验证工程链路，不代表真实模型质量。

| 指标 | 自动化上限 | 多次运行观察（20k） |
| --- | --- | --- |
| 关键词索引重建 | <5000ms | 108–507ms |
| 启动可交互（含 CDP 重连开销） | <30000ms | 约 2.0–2.4s |
| 关键词检索 p95 | <250ms | 11–87ms |
| LanceDB 检索 p95 | <1000ms | 33–115ms |
| LanceDB 目录体积 | 必须 >0 | 约 1.8MB（mock 16 维） |

真实 Ollama `nomic-embed-text` 为 768 维，体积与 embedding 耗时会更高；真实模型质量不由此套件替代。

## 4 · 故障注入

| 故障 | 注入方式 | 预期 |
| --- | --- | --- |
| 原生模块不可用 | `POLYCHAT_DISABLE_LANCEDB=1` | 主进程 `lancedb-unavailable`；渲染层回退 JSON 并重建 |
| `private.lance` 被同名文件占用 | 预先创建文件而非目录 | 打开失败；回退 JSON，不崩 |
| JSON 向量文件损坏 | 写入 `{broken-json` | 忽略坏文件，按 `pc.memory` 重建并修复文件 |
| embedding 服务不可达 | baseURL 指向 `127.0.0.1:1` | `vector.error`；MCP `memory_search` 回退 keyword 仍命中 |

`42` 自建 Electron 实例和 profile；CDP 端口先向系统申请空闲端口，冲突时重试，避免本机其他软件（例如 QQ）占用随机端口造成误报。

## 5 · 本轮发现并修复的问题

1. **初始同步未等待完成**：UI 状态栏可能显示“0 条”，且新记忆恰好在同步期间保存时会被漏掉。
   - 修复：`MemoryVectorIndex.init()` 等待首次同步；初始化/重置完成后重新绘制状态。
2. **并发同步请求被直接丢弃**：`sync()` 执行中再次调用会复用旧 Promise，新变更可能不进入向量库。
   - 修复：加入 `syncAgain` 尾随同步；同步刚结束与 `finally` 之间的窄窗口也会补跑一次。
3. **不同套件共用 profile 污染维度**：4 维与 3 维 mock 表在同一 LanceDB 目录中冲突。
   - 修复：`vector-suite.mjs` 为每个套件启动独立 profile。
4. **随机 CDP 端口冲突**：本机 `9410` 被其他程序占用，Electron 无法暴露页面。
   - 修复：申请空闲端口，连接失败自动重试。
5. **编辑测试被旧标题语义带偏**：标题仍命中旧语义桶，新正文向量没有成为唯一信号。
   - 修复：测试同时更新标题与正文，并用无关键词重叠的向量查询验证旧向量已删除。

## 6 · 隔离与安全

- 每个套件使用 `test/.tmp-vector-suite/<suite>/` 或 `test/.tmp-fault/<mode>/` 独立 profile。
- 不使用真实 Gitea、Ollama 或站点；OAuth 与 embedding 均为本机 mock。
- 向量/聚合测试不向真实网页端发送消息；需要站点时仅使用 demo。
- 套件结束后清理 profile；测试只监听 `127.0.0.1`。
- 不修改主实例 `profile.vault`、`oauth.vault`、`accounts/local/private.lance`。

## 7 · 单独运行

已有 Electron/CDP 实例时：

```bash
CDP_PORT=9340 node test/cdp-test43-vector-lifecycle.mjs
CDP_PORT=9340 node test/cdp-test36-memory-tools.mjs
CDP_PORT=9340 node test/cdp-test37-memory-vector.mjs
CDP_PORT=9340 node test/cdp-test39-json-vector-fallback.mjs
CDP_PORT=9340 node test/cdp-test41-memory-bench.mjs
CDP_PORT=9340 node test/cdp-test44-vector-timing.mjs
CDP_PORT=9340 node test/cdp-test45-memory-optin.mjs
CDP_PORT=9340 node test/cdp-test40-account-isolation.mjs
node test/cdp-test42-fault-injection.mjs
```

推荐优先使用 `npm run test:vector`，因为它负责实例、端口、顺序和清理。

## 8 · 每轮时机

“每轮对话何时向量化、UI 如何体现”的单独分析见 [08-vector-round-timing.md](08-vector-round-timing.md)。结论：每轮发送前会做查询向量化；轮次完成后不会自动写向量库，只有显式存入记忆/工具写入/记忆编辑才触发索引向量化。

## 9 · 尚未覆盖

- 真实 Ollama 768 维模型的 1k/5k/20k embedding 与召回质量；
- 中文同义/跨语言查询的准确性评测；
- asar 打包、签名、安装/升级后的原生模块加载；
- 多机器/多用户数据同步与真正的服务端多租户。

这些属于 S9 打包和未来服务端化范围，不应被当前自动化通过误读为“已完成”。
