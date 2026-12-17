# 05 · 单机游客账户、数据目录与本地服务边界

> **单机模型说明**。下文“每个安装”按一份 `userData` 理解，源码和安装版的默认档案彼此独立。账号分区是这台机器上的目录，不是多人权限系统。

> 状态：**按账号分区**（2026-12-17）。游客是 `accounts/local/`。登录后的分区键是 `a_<issuer 与用户 id 的哈希>`，配置、历史、记忆、向量、MCP 令牌和沙箱路径都在 `accounts/<账号>/`。这把钥匙与以后的后端账号相同。2026-12-08 的「只绑定身份、不切目录」已撤销。共享 UI 仍不开放。
> 关联：[01-memory.md](01-memory.md) · [04-rag-stack-review.md](04-rag-stack-review.md) · [06-lancedb-vector-store.md](06-lancedb-vector-store.md) · 本地任务 `docs/todo/011-lancedb-multitenant-vector.md`

## 0 · 已确认的四条边界

1. **PolyChat 是独立应用。** 它自己提供 MCP 服务，聚合 Web 网页模型；不把 PolyChat 改造成 RAGFlow/Hermes/OpenCode 的插件或前端。
2. **当前不要求外部 RAG 服务，也不要求与外部平台完全兼容。** 本地模型基础设施（Ollama、Strata）除外；不引入 RAGFlow、Chroma、Milvus 服务，不深度适配 Hermes/OpenCode 的记忆格式。
3. **当前仍是本地应用。** 数据按账号分目录。没有登录时用游客目录；登录后进入该账号的目录。以后上后端时，用同一把账号钥匙取同一份工作区，而不是另做一套 id。
4. **分区键现在就用。** `accountId` 决定目录。`tenantId` 仍是这台安装。`visibility` 默认 `private`，共享界面不做。以后后端沿用同一把 `accountId`，不用另起一套。

## 1 · 三种“账号”不要混在一起

1. **游客工作区**：未登录时的目录，`accountId='local'`。
2. **登录账号**：GitHub / Gitea / GitLab / 自定义 OIDC。目录由 issuer 和用户 id 决定。GitHub 与 Gitea 还能把这份工作区备份到私有仓库。
3. **网页端站点账号**（豆包/千问等）：只影响 webview 登录态，和本机数据无关。
4. **团队/租户**：当前没有，未来服务端化才引入。

本轮只处理第 1/2 类的绑定关系；第 4 类只保留字段，不实现本地多租户权限界面。

## 2 · 当前隔离现状

- 当前工作区在 `accounts/<accountId>/`：`profile.vault`、`private.lance`/`memory-vectors.json`、`mcp.vault`、`harness-root.json`。
- `accountIdSync()` 返回当前分区键。未登录是 `local`，登录后是 `a_<hash>`。
- 第一次登录某个还没有档案的账号时，若游客档案没有别的账号署名，就把游客工作区领进这个账号，再给游客留一个空目录。
- 登录和退出会清掉界面缓存并重载，避免把上一份工作区写进下一份。过期保存带的 `accountId` 与当前不一致时，主进程直接丢掉。
- 更早放在 userData 根目录的 `profile.vault` 只归并进游客目录。已经分开的 `accounts/a_<hash>/` 不再倒回去。

| 资产 | 位置 | 说明 |
| --- | --- | --- |
| 配置/历史/记忆 | `accounts/<账号>/profile.vault` | safeStorage 加密；游客目录名是 `local` |
| 向量 | `accounts/<账号>/private.lance` / `memory-vectors.json` | 派生数据，可重建 |
| MCP/`/v1` 令牌 | `accounts/<账号>/mcp.vault` | 每个工作区一枚 |
| 沙箱路径 | `accounts/<账号>/harness-root.json` | 没有记录的新账号用自己的 `workspace/` |

结论：**本地按账号分目录，共享权限以后再做。** `tenantId` 现在表示这台安装。

## 3 · 账号命名空间

### 3.1 目录

```text
%APPDATA%\聚言 PolyChat\
  accounts\
    local\
      profile.vault
      private.lance/          # LanceDB；JSON 回退为 memory-vectors.json
      mcp.vault
    a_<hash>/                 # 登录账号的工作区，与 local 同一套文件
  tenants\
    local\
      shared.lance/           # 预留：未来服务端共享记忆
```

- 数据路径只取决于当前账号。未登录是 `local`，登录后是 `a_<issuer 与用户 id 的哈希>`。
- 同一把钥匙用于目录名、`profile.account.accountId` 和 `oauth-status.accountId`。以后后端用它认账号。
- 旧的根目录 `profile.vault` 归并进游客目录后改名保留。账号目录不再并回 `local`。
- 单写入者：同一安装单窗口；LanceDB 目录被锁时回退 JSON/关键词。

### 3.2 绑定 OAuth

- 未登录：`local` 游客档案。
- 登录：写入 `oauth.vault`，当前目录改为这个账号。对方还没有档案时领走游客工作区。
- 退出：删掉 `oauth.vault`，回到 `local`。账号目录留在原地。
- 再登录另一个身份：进入另一个目录，不和上一个账号混用。

## 4 · 数据模型与访问上下文

### 4.1 记忆记录

在现有字段上增量补齐，旧记录读取时给默认值：

```text
schemaVersion: 2
id, title, body, tags, sid, ts, updatedAt, source, hash   // 现有
tenantId: 'local'                 // 当前安装的本地空间
accountId: 'local'                // 单机游客；OAuth 身份不进入数据分区
ownerId: 'local'                  // 原始创建者；未来导入/共享再变
visibility: 'private' | 'tenant' | 'shared'   // 当前只用 private
sharedWith: []                    // 预留：可读 accountId 列表
autoInject: true                  // 是否参与聚合/Agent/Harness 自动关联；false=仅手动
createdBy: 'ui' | 'agent' | 'mcp' | 'import'
```

### 4.2 访问上下文

```text
AccessContext = {
  tenantId,
  accountId,
  tokenId?,          // MCP / 本地网关令牌
  scopes: ['memory:read', 'memory:write'],
  source: 'ui' | 'mcp' | 'agent' | 'import'
}
```

- UI：主进程生成，`accountId` 固定 `local`；渲染进程不能自行指定。
- MCP：每个安装一枚本机令牌，`accountId` 固定 `local`；OAuth 绑定不更换令牌。
- 匿名/登录/解绑：同一份游客数据。
- 所有读/写/删除/向量查询仍经过 `AccessContext`；这是为未来服务端多租户预留的收口点，不是本地多账号权限系统。

### 4.3 未来跨账号/跨租户访问

- 当前 `visibility` 固定 `private`，共享 UI 不开放。
- 未来同租户共享：`visibility='tenant'`，或 `sharedWith` 包含调用者；共享数据放 `tenants/<tenantId>/shared.lance`。
- 跨租户：默认拒绝；必须由服务端签发带 `tenantId` 的上下文，不能信客户端传入的 `tenantId`。
- 共享写入必须显式批准；读取可以自动，但要在结果中标注来源账号。
- 这套字段现在只用于“防串号”，不用于“提前实现共享功能”。

## 5 · MCP / OpenAI 供给的账号作用域

每个工作区一枚令牌：`accounts/<accountId>/mcp.vault`。MCP 与 `/v1` 认当前工作区的令牌；其他令牌 401，没有 409。换账号后，外部客户端要改用新工作区里的令牌。游客目录里的旧令牌在退出后仍然有效。

根目录的旧令牌只迁进游客目录一次，不再把账号目录倒回 `local`。

## 6 · 向量存储边界

- 向量存储选型：LanceDB Embedded，当前 `@lancedb/lancedb@0.42.1`（Electron 45 / Node 24）；JSON 保留为回退。
- 私有向量库：`accounts/<accountId>/private.lance`；共享向量库仍只预留，不启用。
- 每行必须带 `tenantId/accountId/ownerId/visibility`；查询由主进程拼装过滤条件，不接受渲染进程传入的原始 SQL。
- 向量库是派生数据，可由 `pc.memory` 重建；不进 `profile.vault`，不默认上传 Gitea。
- 迁移与打包细节见 [06-lancedb-vector-store.md](06-lancedb-vector-store.md)。

## 7 · 不引入的外部方案

### RAGFlow

RAGFlow 适合团队文档知识库，但它是外部服务，需要 Docker/Python、独立资源与运维，不符合“当前不要求外部 RAG 服务”的边界。当前不接入、不做兼容；未来如果做团队文档 RAG，再作为独立项目评估。

### Hermes / OpenCode

- Hermes 有内置 `MEMORY.md/USER.md`、外部 memory provider 和 profile 隔离；但它是独立的 Agent 运行时，和 PolyChat 记忆是两套数据。
- OpenCode 当前 1.19.6 没有内置长期记忆；`opencode-agent-memory` 需要 OpenCode 2.0.12+，当前不兼容。
- 当前不把 PolyChat 记忆接到 Hermes/OpenCode，也不要求格式兼容；只保留导出/接口边界，未来按需再做。

### Milvus

Milvus 是服务端向量库，适合未来 B/S + C/S 双端、多人并发、服务端鉴权。当前只保留 `VectorStore` 接口和 `tenantId` 字段，不引入 Milvus 依赖。

## 8 · 验证顺序

1. **字段**：工作区里的记忆改记当前 `accountId`。`tenantId` 仍是 `local`（这台机器）。`visibility` 默认 `private`。
2. **目录**：游客 `accounts/local/`；登录后 `accounts/a_<hash>/`。旧的 userData 根档案只归并进游客目录。
3. **切换测试**：套件 40 覆盖登录进入 A 的目录、A 使用自己的令牌、退出后游客看不到 A 的记忆。
4. **LanceDB 双后端**：JSON 与 LanceDB 结果对比；原生模块失败自动回退。
5. **打包测试**：asarUnpack、中文路径、升级、杀毒误报。
6. **共享字段**：只做类型/过滤/测试，不开放 UI；等真实共享需求再设计权限界面。
7. **服务端多租户**：只有确认转 B/S + C/S 双端、多人并发、服务端鉴权后，才启用真正的 `accountId/tenantId` 分区与 Milvus。

## 9 · 参考

- LanceDB：<https://github.com/lancedb/lancedb>
- Open WebUI：<https://github.com/open-webui/open-webui>
- AnythingLLM：<https://github.com/Mintplex-Labs/anything-llm>
- RAGFlow：<https://github.com/infiniflow/ragflow>
- Milvus：<https://github.com/milvus-io/milvus>
- Hermes Agent：<https://hermes-agent.nousresearch.com/>
- OpenCode memory plugin：<https://opencode.im/plugin/opencode-agent-memory>