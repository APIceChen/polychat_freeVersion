# 05 · 单机游客账户、数据目录与本地服务边界

> 状态：**单机游客账户模型**（2026-12-08 简化）。每个安装只有一份 `accounts/local/` 数据；OAuth 只绑定身份，不切换 profile、不轮换 MCP 令牌、不创建身份数据目录。多租户字段继续保留，等未来服务端化再用。
> 关联：[01-memory.md](01-memory.md) · [04-rag-stack-review.md](04-rag-stack-review.md) · [06-lancedb-vector-store.md](06-lancedb-vector-store.md) · [011 todo](../todo/011-lancedb-multitenant-vector.md)

## 0 · 已确认的四条边界

1. **PolyChat 是独立应用。** 它自己提供 MCP 服务，聚合 Web 网页模型；不把 PolyChat 改造成 RAGFlow/Hermes/OpenCode 的插件或前端。
2. **当前不引入外部依赖，也不要求与外部平台完全兼容。** 本地模型基础设施（Ollama、Strata）除外；不引入 RAGFlow、Chroma、Milvus 服务，不深度适配 Hermes/OpenCode 的记忆格式。
3. **当前定位为本地单机服务。** 每个安装只有一个本地游客账户；记忆、Agent、MCP、聚合对话共用这一份数据。OAuth 只是把身份绑定到这个游客账户，不产生第二份数据。
4. **必须预留多租户、多账号字段。** 本地仍用 `tenantId/accountId/ownerId/visibility/sharedWith`，但现在固定 `local`；未来服务端化或多端同步时再启用真正的分区与共享。**字段预留不等于现在就做本地多账号权限系统。**

## 1 · 三种“账号”不要混在一起

1. **本机游客账户**：每个安装一份；所有配置、历史、记忆、MCP 令牌都属于它，固定 `accountId='local'`。
2. **OAuth 身份**（Gitea 等）：只用于显示、云备份署名与未来服务端鉴权；绑定/解绑不改变本机数据目录。
3. **网页端站点账号**（豆包/千问等）：只影响 webview 登录态，和本机数据无关。
4. **团队/租户**：当前没有，未来服务端化才引入。

本轮只处理第 1/2 类的绑定关系；第 4 类只保留字段，不实现本地多租户权限界面。

## 2 · 当前隔离现状

- 所有本机数据固定在 `accounts/local/`：`profile.vault`、`private.lance`/`memory-vectors.json`、`mcp.vault`。
- `accountIdSync()` 始终返回 `local`；记忆/向量行的 `tenantId/accountId/ownerId` 固定 `local`。
- OAuth 绑定后 `profile.account`、`oauth-status.accountId` 显示身份 hash；它只用于署名/展示/云备份，不参与数据路径。
- 登录/解绑不 reload、不清 `pc.*`、不切 MCP 令牌；同一个游客档案继续使用。
- 旧版本留下的 `accounts/a_<hash>/`、根 `profile.vault`、`mcp.vault` 在启动时归并到 `local`（profile/MCP/JSON 向量）；旧 LanceDB 目录不复制，按 `pc.memory` 重建。旧文件保留作回滚。

| 资产 | 位置 | 说明 |
| --- | --- | --- |
| 配置/历史/记忆 | `accounts/local/profile.vault` | safeStorage 加密；OAuth 身份仅写入 `account` 字段 |
| 向量 | `accounts/local/private.lance` / `memory-vectors.json` | 派生数据，可重建 |
| MCP/`/v1` 令牌 | `accounts/local/mcp.vault` | 每个安装一枚；OAuth 绑定不更换 |
| 旧身份目录 | `accounts/a_<hash>/` | 迁移来源，不再读写 |

结论：**这是单机游客账户，不是本地多账号系统。** 多租户字段和 `tenantId` 仅作为未来服务端化的预留。

## 3 · 账号命名空间

### 3.1 目录

```text
%APPDATA%\聚言 PolyChat\
  accounts\
    local\
      profile.vault
      private.lance/          # LanceDB；JSON 回退为 memory-vectors.json
      mcp.vault
    a_<hash>/                 # 旧版本迁移来源；新版不再读写
  tenants\
    local\
      shared.lance/           # 预留：未来服务端共享记忆
```

- 数据路径只取决于“本机游客”，固定 `local`；与 OAuth 用户名/ID 无关。
- OAuth 身份 hash 只出现在 `profile.account.accountId`、`oauth-status.accountId` 与旧迁移目录名中。
- 旧根目录 `profile.vault`、`mcp.vault`、旧 `accounts/a_<hash>/` 在启动时归并到 `local`；旧文件改名/保留，不删除。
- 单写入者：同一安装单窗口；LanceDB 目录被锁时回退 JSON/关键词。

### 3.2 绑定 OAuth

- 未登录：`local` 游客档案，`profile.account=null`。
- 登录：主进程写入 `oauth.vault`，同时把 `profile.account` 更新为当前身份；**不复制、不切换、不重建数据**。
- 解绑：删除 `oauth.vault`，`profile.account` 清空；游客数据保持不变。
- 重新登录另一个身份：仍绑定同一个游客档案；这是单机程序的预期行为，不做本地 A/B 档案切换。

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

单机游客模型下只有**一枚本机令牌**：`accounts/local/mcp.vault`，记录 `tenantId/accountId='local'/tokenId/scopes`。MCP 与 `/v1` 共用它；未知令牌 401。OAuth 登录/解绑不轮换令牌、不重启服务，客户端无需改配置。

旧版本按身份目录或根目录保存的令牌，启动时复制到 `local`；令牌值保持，避免已有 OpenCode/Hermes 客户端失效。缓存 key 仍含 `accountId`（当前恒为 `local`），为未来服务端多租户保留分区能力。

> 2026-12-08 决议：撤销“按 OAuth 身份切换 MCP 令牌/返回 409”的本地多账号设计；本机只有一个游客账户。

## 6 · 向量存储边界

- 向量存储选型：LanceDB Embedded，当前 `@lancedb/lancedb@0.42.1`（Electron 45 / Node 24）；JSON 保留为回退。
- 私有向量库：`accounts/local/private.lance`；共享向量库：`tenants/<tenantId>/shared.lance`（预留，不启用）。
- 每行必须带 `tenantId/accountId/ownerId/visibility`；查询由主进程拼装过滤条件，不接受渲染进程传入的原始 SQL。
- 向量库是派生数据，可由 `pc.memory` 重建；不进 `profile.vault`，不默认上传 Gitea。
- 迁移与打包细节见 [06-lancedb-vector-store.md](06-lancedb-vector-store.md)。

## 7 · 不引入的外部方案

### RAGFlow

RAGFlow 适合团队文档知识库，但它是外部服务，需要 Docker/Python、独立资源与运维，不符合“当前不引入外部依赖”的边界。当前不接入、不做兼容；未来如果做团队文档 RAG，再作为独立项目评估。

### Hermes / OpenCode

- Hermes 有内置 `MEMORY.md/USER.md`、外部 memory provider 和 profile 隔离；但它是独立的 Agent 运行时，和 PolyChat 记忆是两套数据。
- OpenCode 当前 1.19.6 没有内置长期记忆；`opencode-agent-memory` 需要 OpenCode 2.0.12+，当前不兼容。
- 当前不把 PolyChat 记忆接到 Hermes/OpenCode，也不要求格式兼容；只保留导出/接口边界，未来按需再做。

### Milvus

Milvus 是服务端向量库，适合未来 B/S + C/S 双端、多人并发、服务端鉴权。当前只保留 `VectorStore` 接口和 `tenantId` 字段，不引入 Milvus 依赖。

## 8 · 验证顺序

1. **字段保留**：`tenantId/accountId/ownerId/visibility/sharedWith` 固定 `local`，旧记录归一到 local。
2. **固定游客目录**：profile、向量、MCP 令牌都在 `accounts/local/`；旧根/旧身份目录启动时归并。
3. **身份绑定测试**：登录/解绑不切目录、不换令牌、不清记忆、不 invalidate 缓存。套件 40 27/27 已覆盖。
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