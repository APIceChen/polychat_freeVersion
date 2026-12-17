# 06 · LanceDB 本地向量存储与多租户预留（设计与实现）

> **设计快照**。历史打包和升级验证见 [10](10-packaging.md)、[11](11-github-releases.md)。策略与目录用例见套件 53，跨账号共享界面未开放。

> 状态：设计与实现已落地；Electron 45 / Node 24 / LanceDB 0.42.1 已接入；单机游客账户数据固定 `accounts/local/`，OAuth 只绑定身份；S9 打包/升级与 S7 共享策略待完成。
> 日期：2026-12-07。
> 关联：[04-rag-stack-review.md](04-rag-stack-review.md) · [05-multi-account-isolation.md](05-multi-account-isolation.md) · [07-vector-testing.md](07-vector-testing.md) · [08-vector-round-timing.md](08-vector-round-timing.md) · 本地任务 `docs/todo/011-lancedb-multitenant-vector.md`

## 0 · 结论先行

**可行，但不是零成本。**

- PolyChat 仍是独立 Electron 应用；本地模型只依赖 Ollama / Strata，不引入 RAGFlow、Chroma、Milvus 等外部服务。
- LanceDB 是**嵌入式库**，不启动独立进程、不联网、不需要 Docker；但它是原生 npm 依赖，会带来安装包体积、Windows 原生模块、asar 解包和升级兼容成本。
- 已完成运行时升级：**Electron 45.6.1（内置 Node 24.23.0）+ LanceDB 0.42.1 + apache-arrow 21.2.0**。最新 LanceDB 不再受 Electron 33 的 Node 20 限制。
- Windows x64 的 LanceDB 原生 `.node` 约 388 MB；体积成本比旧版 0.30.0（约 164 MB）明显增加。
- 不把 LanceDB 直接写死在记忆 UI 里；先保留 JSON 后端和自动回退。LanceDB 不可用、目录被锁、原生模块加载失败时，记忆检索仍可走关键词 + JSON 向量。
- 多租户字段保留，但当前是单机游客账户：数据固定 `accounts/local/`，OAuth 只绑定身份；真正的账号隔离等未来服务端化再做。
- 跨账号/跨租户数据访问先只预留 `tenantId`、`accountId`、`visibility`、`sharedWith` 和访问策略接口；当前 UI 不开放共享，避免提前做出不可控的权限模型。

## 1 · 可行性实测

在本机 Windows x64、Electron 45.6.1、Node 24.23.0 下做了 POC，并已接入应用：

| 项目 | 结果 |
| --- | --- |
| 安装 | `@lancedb/lancedb@0.42.1` + `apache-arrow@21.2.0` 安装成功 |
| 原生模块 | N-API 预编译 `.node`，Electron 45 下可加载 |
| 中文路径 | 在包含中文的临时目录下 `connect` / `createTable` 成功 |
| 写入/检索 | 3 条记录，向量 top2 返回预期结果 |
| 元数据过滤 | `where("account = 'a'")` 过滤后只返回 A 账号记录 |
| 应用回归 | 套件 37（LanceDB 记忆向量）11/11；套件 38（账号字段）5/5；套件 39（JSON 回退）8/8；套件 40（单机游客绑定）27/27；套件 18（会话/记忆/状态栏）78/78 |
| 未验证 | asar 打包、代码签名、安装包升级、双实例并发写 |

实测结论：**运行时可行；当前主要不确定性在打包体积与升级路径，不在 API。**

## 2 · 为什么选 LanceDB，但不立刻替换 JSON

LanceDB 适合 PolyChat 的点：

- 嵌入式、无服务、单机离线可用；
- 向量 + 元数据过滤 + SQL 风格条件；
- 列式存储、版本化数据集，适合后续增量更新；
- AnythingLLM 等桌面应用已有实践；
- 未来换成 Milvus 时，业务层仍可复用同一套记录 schema 和访问上下文。

当前不立刻替换的原因：

- 1k–5k 条原子记忆用现有 JSON + 暴力余弦已经够快；
- LanceDB 0.42.1 的 Windows 原生文件约 388 MB，安装包会明显变大；
- 需要主进程加载，渲染进程不能直接 `require`；
- 需要处理 asar 解包、Windows 路径、目录锁、升级迁移；
- 已用适配器和开关验证，JSON 仍保留为回退。

## 3 · 架构

```text
┌──────────────────────────────┐
│ 渲染进程                      │
│ 记忆 UI / Agent / 聚合注入     │
│ 只调用 preload 暴露的窄 IPC    │
└──────────────┬───────────────┘
               │ vector.* / memory.*
┌──────────────▼───────────────┐
│ 主进程                        │
│ AccessContext（tenant/account）│
│ VectorStore 适配器             │
│  ├─ JsonVectorStore（回退）    │
│  └─ LanceVectorStore（原型）   │
└──────────────┬───────────────┘
               │ 本地文件
┌──────────────▼───────────────┐
│ accounts/local/private.lance │
│ tenants/local/shared.lance   │   # 预留
└──────────────────────────────┘
```

原则：

- LanceDB 只在主进程加载；渲染进程保持 `contextIsolation:true`、`nodeIntegration:false`。
- 所有查询由主进程注入 `tenantId` / `accountId`，渲染进程不能提交任意 SQL 过滤条件。
- 每次写入、检索、删除都带 `AccessContext`；缺上下文直接拒绝，不默认“当前账号”。
- 记忆正文仍以 `pc.memory` 为事实来源；向量库只存派生向量和检索所需元数据，可重建。

## 4 · 记录 schema

### 4.1 记忆记录（`pc.memory`）

在现有字段上增量补齐，旧记录读取时给默认值：

```text
schemaVersion: 2
id, title, body, tags, sid, ts, updatedAt, source, hash   // 现有
tenantId: 'local'                 // 当前安装的本地空间；未来团队/组织 id
accountId: 'local'                // 单机游客；OAuth 身份不进入数据分区
ownerId: 'local'                  // 原始创建者；未来导入/共享再变
visibility: 'private' | 'tenant' | 'shared'   // 当前只用 private
sharedWith: []                    // 预留：可读 accountId 列表
autoInject: true                  // 是否参与自动关联；false 仅手动
createdBy: 'ui' | 'agent' | 'mcp' | 'import'
schemaVersion: 2
```

### 4.2 向量行（LanceDB）

只存检索需要的字段，不复制完整正文：

```text
id, hash, tenantId, accountId, ownerId,
scope ('global' | 'session'), sid,
visibility, sharedWith,
tags (list<string>),
title (可选，便于调试/结果展示),
model, dim, updatedAt,
vector (fixed_size_list<float>)
```

结果返回 `id/hash/score`，渲染进程用 `pc.memory` 回填正文；这样正文只有一份事实来源，删除/编辑不会出现两份不一致。

### 4.3 访问上下文

```text
AccessContext = {
  tenantId,
  accountId,
  tokenId?,          // MCP / 本地网关令牌
  scopes: ['memory:read', 'memory:write'],
  source: 'ui' | 'mcp' | 'agent' | 'import'
}
```

- UI：由主进程根据当前登录态生成，渲染进程不能自行指定 `accountId`。
- MCP：每个安装一枚本机令牌，`tenantId/accountId` 固定 `local`；OAuth 绑定不更换令牌。主进程把上下文随 `mcp-task` 下发，渲染层记忆工具只接受 `local`。
- 匿名/登录/解绑：同一份游客数据；`profile.account` 只做身份署名。
- `/v1` 供给：与 MCP 同令牌同上下文，缓存 key 仍为 `sha256(accountId + model + prompt)`，当前 `accountId` 恒为 `local`。
- 未来共享：只允许 `visibility='tenant'` 或 `sharedWith` 包含调用者；跨租户默认拒绝。

## 5 · 存储布局与账号命名空间

```text
%APPDATA%\聚言 PolyChat\
  accounts\
    local\
      profile.vault           # 单机游客配置/历史/记忆
      private.lance/          # LanceDB 数据集目录
      memory-vectors.json     # JSON 回退（按需）
      mcp.vault               # 本机 MCP/供给令牌（accountId=local）
    a_<hash>/                 # 旧版本迁移来源；新版不再读写
  tenants\
    local\
      shared.lance/           # 预留：未来服务端共享记忆
  profile.vault.migrated      # 旧根 profile 迁移后改名
  mcp.vault.migrated          # 旧全局令牌迁移后改名，不再读取
```

- 数据路径只取决于本机游客，固定 `local`；与 OAuth 用户名/ID 无关。
- OAuth 身份 hash 只用于 `profile.account` 展示、云备份署名与旧目录迁移。
- 登录/解绑不切目录、不换 MCP 令牌、不清 `pc.*`；旧身份目录/根文件启动时归并到 `local`，旧文件保留。
- 单写入者；LanceDB 目录被锁时返回明确错误并回退 JSON/关键词，不并发写同一目录。
- 旧根目录 `memory-vectors.json` / `mcp.vault` 归并到 `local`；LanceDB 从 `pc.memory` 重建，旧文件保留作为回滚点。
- 当前已落地单机游客目录、账号字段预留与本地令牌；共享库/真正多租户仍是后续阶段。

## 6 · 接口设计

### 6.1 VectorStore

```text
init(ctx)                       // 打开当前账号/租户的库
upsert(records)                 // 按 hash 幂等写入
remove(ids | hashes)
search({ vector, scope, sid, tags, limit })
stats()
close()
```

- `JsonVectorStore`：包装现有 `memory-vectors.json`，行为不变。
- `LanceVectorStore`：懒加载原生模块；首次使用时 `connect`；失败抛错由上层回退。
- 业务层不感知 LanceDB 的表名、SQL、Arrow 类型。

### 6.2 IPC

建议在 preload 暴露窄方法，而不是通用 `vector.query`：

```text
vector.status()
vector.sync({ records })        // 主进程负责缺失 embedding + upsert
vector.search({ query, scope, sid, tags, limit })
vector.remove({ ids })
vector.rebuild({ records })
```

- embedding 仍走主进程代理到 Ollama，避免渲染进程直连 127.0.0.1 被 PNA 拦截。
- `vector.sync` 由渲染进程在 `persistMemory()` 成功后调用；主进程按 hash 只补缺失向量。
- 查询过滤条件由主进程根据 `AccessContext` 拼装，忽略渲染进程提交的 `accountId/tenantId`。
- 错误统一返回 `{ok:false, reason:'lancedb-unavailable'|'locked'|'embedding-failed'}`，由记忆层降级关键词。

### 6.3 为什么不让渲染进程直接读 LanceDB

- `nodeIntegration:false`，不能 `require` 原生模块；
- 不能让页面构造 SQL 过滤条件，否则容易绕过账号隔离；
- 未来 MCP / 本地网关也需要同一套访问控制，放在主进程才能共用；
- 原生模块崩溃不应带崩渲染 UI。

## 7 · 迁移与降级

### 7.1 迁移顺序

1. 已加 `accountId/tenantId/ownerId/visibility/schemaVersion` 字段，旧记录读取时补默认值。
2. 已将 `memory-vectors.json` 路径迁到 `accounts/local/`；旧根目录/旧身份目录文件归并，保留回滚。
3. 已保留 `JsonVectorStore` 行为，渲染层用 `MemoryVectorIndex` 双后端。
4. 已加 `LanceVectorStore`；`pc.memoryEmbed.backend` 支持 `json | lancedb`，默认 `lancedb`。
5. 当前 `pc.memory` → `memory-vector-sync` 增量重建 LanceDB；JSON 文件仍可由 `rebuild` 回退。
6. 待办：打包/隔离测试通过后，再确认默认策略与旧用户迁移提示；当前失败会自动回退 JSON。

### 7.2 降级

- LanceDB 原生模块缺失/加载失败 → 记一次诊断日志，切 `json`；
- 目录被锁/权限失败 → 切 `json`，提示“向量库暂不可用，已回退关键词检索”；
- embedding 不可用 → 仍可用关键词；不阻塞发送；
- 数据损坏 → 保留 `pc.memory`，删除并重建派生向量库。

### 7.3 版本策略

| 版本 | Node 要求 | Windows x64 原生文件 | 结论 |
| --- | --- | --- | --- |
| `0.30.0` | >= 18 | 约 164 MB | 旧方案，仅作回滚参考 |
| `0.37.1` | >= 18 | 约 297 MB | 旧方案，已不默认 |
| `0.42.1` | >= 22 | 约 388 MB | **当前安装**，Electron 45 + Node 24.23 已实测 |

Electron 45.6.1 自带 Node 24.23.0，满足最新 LanceDB 的 Node >= 22 要求。后续跟随 Electron 稳定版升级时，再验证 LanceDB 新版本；不要单独升级其一。

## 8 · 打包注意事项

- 原生 `.node` 必须 `asarUnpack`，不能留在 asar 内；
- 安装包会增大约 388 MB（0.42.1），需要更新体积说明；
- Windows 代码签名/杀毒软件可能对原生模块误报，需要真机安装测试；
- `apache-arrow` 作为 peer dependency 需要固定版本（当前 21.2.0）；
- 项目 `.npmrc` 设置 `omit=optional`，避免 LanceDB 的 optionalDependencies 带入 `openai` / `@huggingface/transformers` / `onnxruntime-node`；Windows 原生包已在 `package.json` 显式声明，不会被省略；
- 首次加载可能较慢，应懒加载，不阻塞应用启动；
- 安装失败时保留 JSON 后端，不让应用无法启动。

## 9 · 多租户与 Milvus 的未来边界

- 当前只做“单机、单活动账号、私有记忆”；`visibility` 先固定 `private`。
- 未来同一租户共享：使用 `tenants/<tenantId>/shared.lance`，按 `sharedWith`/`visibility` 过滤；共享写入必须经过明确 UI/批准。
- 跨租户访问：默认拒绝；需要服务端签发 `AccessContext`，不能靠客户端传 `tenantId`。
- 如果转为 B/S + C/S 双端、多人并发，LanceDB 的单机嵌入式模型不够；再实现 `MilvusVectorStore`：
  - 同一 schema，`tenantId` 作为 partition key / collection 前缀；
  - 服务端鉴权 + 审计；
  - 客户端不再持有数据库路径。
- 现在只保留接口和字段，不实现 Milvus，不引入 Milvus 依赖。

## 10 · 验收与测试矩阵

| 类别 | 用例 | 通过标准 |
| --- | --- | --- |
| 运行时 | Electron 45 + LanceDB 0.42.1 | 加载、建表、写入、检索成功 |
| 中文路径 | `%TEMP%\中文目录\...` | connect/读写不报错 |
| 游客绑定 | 登录/解绑 OAuth | 数据目录仍 accounts/local，令牌不变 |
| 缓存 | 登录前后同 prompt | 仍 HIT；不因身份绑定失效 |
| 会话隔离 | 同账号 A/B 会话 | 只返回当前会话 + 全局 |
| 过滤 | `accountId`/`scope`/`tags` | 结果集严格符合条件 |
| 迁移 | JSON → Lance | 条数/hash/topK 一致；可回滚 |
| 降级 | 原生模块禁用、目录被文件占用、JSON 损坏、embedding 失败 | 自动回 JSON/关键词，不崩（套件 42） |
| 删除 | 删除/编辑记忆 | 向量同步删除/更新（套件 43） |
| 生命周期 | UI 开关/重载/关闭 | 状态栏条数正确；重载恢复；关闭回退 keyword（套件 43） |
| 每轮时机 | 发送前查询向量化、轮后不自动写库 | 轮次元数据/活动栏/书签按钮/MCP 返回可见（套件 44） |
| 可选注入 | 每条记忆自动/手动 | 手动态不进入自动关联；手动搜索仍可见（套件 45） |
| 流水线 | `npm run test:vector` | 9 个 suite、132 项断言；独立 profile；游客绑定在向量链路后执行 |
| 并发 | 连续保存、重建 | 无损坏；单写者 |
| 性能 | 1k/5k/20k 条 | 20k 关键词重建 108–507ms、p95 11–87ms；LanceDB p95 33–115ms；目录 1.8MB |
| 打包 | 安装包 asarUnpack | 安装后可加载；卸载/升级不丢数据 |
| 安全 | 伪造 accountId/tenantId | 主进程忽略并拒绝越权 |

## 11 · 明确不做

- 不引入 RAGFlow、Chroma、Qdrant、Milvus 服务；
- 不把 LanceDB 作为唯一存储；保留 JSON/关键词回退；
- 不让渲染进程直接加载原生模块或拼接过滤 SQL；
- 不在当前 UI 开放跨账号共享；
- 不为多租户提前做并发 daemon；
- 不升级 Electron 只为追 LanceDB 最新版。