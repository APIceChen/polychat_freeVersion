# 01 · 记忆库实现审计：保存、检索与注入

> [开发指南](../development/README.md) · 实现说明按当前源码校正；代码片段为节选或伪代码，历史测试数字不等于本次回归结果。

> 审计对象：`src/memory/memory.js`、`src/core/core.js`、`src/harness/agent.js`、`src/harness/harness.js`、`src/services/mcp-bridge.js`、`main.js`、`src/chat/sessions.js`。
> 面向用户的操作手册见 [../usage/06-memory.md](../usage/06-memory.md)。

## 0 · 一句话结论

**当前记忆库是“手工维护的本地条目 + 关键词检索 + 可选向量混合”，不是自动记忆。** 记忆写入需要 UI 保存、回复卡书签、Agent 工具或 MCP 显式触发；每轮对话只做查询检索，不自动把整轮写入向量库。
它能把人工写的结论/约定/偏好持久化到本机，并在 Agent 启动时把最多 6 条相关条目拼进首轮提示词；普通聚合开启「关联记忆」后也会按提问检索，可选向量补充；单次工具循环不在每一步重新检索。

## 1 · 界面与数据模型

![记忆库界面：条目列表、标题/正文/标签、关联会话、注入与保存](img/memory-library.png)

### 1.1 条目字段

保存的每条记忆是一个普通对象：

```js
{
  id: 'm' + Date.now() + Math.random().toString(36).slice(2, 6),
  title: '项目技术栈约定',
  body: '前端使用 Electron + 原生 JS，不引入框架……',
  tags: ['架构', '约定'],
  sid: 's1796...',      // 关联的本地会话 id；空串表示全局记忆
  ts: 1796450204522,     // 兼容旧字段：保存时间
  updatedAt: 1796450204522, // S2：索引/排序使用
  source: 'manual',     // manual / mcp / agent
  hash: '7f3a91c2',     // 标题+正文+sid 的稳定短哈希
  draft: true            // 仅编辑中的草稿；持久化时被过滤
}
```

| 字段 | 含义 | 作用 |
| --- | --- | --- |
| `title` | 标题 | 列表展示、检索、注入段落的首行 |
| `body` | 正文 | 真正注入 Agent 的内容；手动注入只取正文 |
| `tags[]` | 标签 | 列表展示、检索；不参与注入 |
| `sid` | 关联会话 id | 空串＝所有会话可见；非空＝仅当前会话自动携带 |
| `ts` | 兼容旧时间戳 | 旧数据迁移与展示 |
| `updatedAt` | 最后更新时间 | S2 索引排序、最近优先；旧记录回退到 `ts` |
| `source` | 来源 | `manual` / `mcp` / 后续 `agent` |
| `hash` | 内容哈希 | 去重/变更检测；索引构建时补齐 |
| `scope` | 作用域 | 派生字段：`sid` 空＝global，否则 session；不单独持久化 |
| `draft` | 草稿标记 | `persistMemory()` 会过滤掉草稿 |

新建记忆时默认关联当前会话：

```js
// src/memory/memory.js
const m = { ..., sid: activeSid, ts: Date.now(), updatedAt: Date.now(), source: 'manual', draft: true };
```

保存时 `sid` 取自下拉框，可改为「不关联会话」：

```js
// src/memory/memory.js
m.title = title || '(无标题)'; m.body = body; delete m.draft;
m.tags = $('#memTags').value.split(/[,，]/).map(...).filter(Boolean);
m.sid = $('#memSession').value || ''; m.ts = Date.now();
```

### 1.2 内存态与持久化态

- 内存态：`let memories = store.get('memory', [])`（`src/memory/memory.js`）。
- 持久化态：`pc.memory`（`localStorage`）＋ `profile.vault`（主进程加密档案）。
- 草稿：只存在内存态，`persistMemory()` 写入时过滤 `draft`，关闭弹窗时 `pruneMemDrafts()` 清理空草稿。

## 2 · 保存链路：从点击“保存记忆”到磁盘

### 2.1 渲染进程：先写 localStorage

```text
点击「保存记忆」
  → memSave()
  → persistMemory()
  → store.set('memory', memories.filter(m => !m.draft))
  → localStorage.setItem('pc.memory', JSON.stringify(...))
  → scheduleVaultSave()   // 350ms 防抖
```

`store` 的实现很薄：

```js
// src/core/core.js
const store = {
  get(k, d) { ... JSON.parse(localStorage.getItem('pc.' + k)) ... },
  set(k, v) { try { localStorage.setItem('pc.' + k, JSON.stringify(v)); scheduleVaultSave(); return true; } catch (_) { return false; } }
};
```

因此：

- **应用运行期间，记忆在渲染进程的 localStorage 中是明文 JSON。**
- `localStorage` 配额有限（通常 5–10MB，随 Chromium/配置变化）；`store.set()` 失败只返回 `false`，`persistMemory()` 透传结果。`memSave()` 失败时保留草稿或还原原条目并提示；成功写入 localStorage 不等于防抖后的磁盘保存已完成。
- 记忆与历史、会话、偏好等全部 `pc.*` 键一起存入 localStorage；没有单独的容量治理。

### 2.2 主进程：350ms 后写穿加密档案

```js
// src/core/core.js
function scheduleVaultSave() {
  clearTimeout(vaultTimer);
  vaultTimer = setTimeout(async () => {
    const payload = collectProfile();          // 收集所有 pc.*
    const r = await window.polychat.profileSave(payload);
    ...
  }, 350);
}
```

`collectProfile()` 遍历 localStorage 中所有 `pc.` 前缀键，把 `pc.memory` 一并放入 `data.memory`。主进程收到后：

```js
// main.js
function vaultWrite(file, obj) {
  const json = JSON.stringify(obj);
  let buf;
  try {
    buf = safeStorage.isEncryptionAvailable()
      ? safeStorage.encryptString(json)       // Windows: DPAPI
      : Buffer.from('plain:' + json, 'utf8'); // 系统不支持时退化为明文前缀
  } catch (_) { buf = Buffer.from('plain:' + json, 'utf8'); }
  fs.writeFileSync(file, buf);
}
```

档案位置（单机游客）：

```text
%APPDATA%\聚言 PolyChat\accounts\local\profile.vault
```

所有 OAuth 绑定状态都使用同一个 `accounts/local/profile.vault`；旧根目录/旧身份目录启动时归并，旧文件保留。实际路径由 Electron `app.getPath('userData')` 决定；界面「本机加密档案」显示该游客档案。

### 2.3 启动恢复

```js
// src/core/core.js
function hydrateFromVault() {
  if (localStorage.getItem('pc.joined') !== null) return false;  // 本地缓存存在就不回灌
  const mirror = window.polychat.profileLoadSync();
  Object.entries(mirror.data).forEach(([k, v]) => localStorage.setItem('pc.' + k, ...));
}
```

语义是：**localStorage 是运行期缓存；加密档案是跨重启/本地缓存丢失后的恢复源。**
如果 localStorage 被清空但 `pc.joined` 也被清空，启动时会从 `profile.vault` 回灌；如果只清掉部分键，是否恢复取决于 `pc.joined` 是否还在。

### 2.4 另一条写入路径：MCP `memory_write`

外部 Agent（Hermes / OpenCode / 任意 MCP 客户端）可以调用：

```json
{
  "name": "memory_write",
  "arguments": {
    "text": "结论正文",
    "title": "可选标题",
    "tags": ["suite31", "m3"]
  }
}
```

实现与 UI 同源，但 MCP 路径必须带主进程下发的访问上下文：

```js
// src/services/mcp-bridge.js：task.accessContext 来自主进程，渲染进程不能伪造 accountId（恒 local）
const r = memoryWriteResult(args, 'mcp', task.accessContext);
// memoryWriteResult 内：memStamp(record, ctx) 写入 tenantId/accountId/ownerId
memories.push(m);
persistMemory();
```

差异：

| 项目 | UI 保存 | MCP `memory_write` |
| --- | --- | --- |
| 标题 | 可空，空则 `(无标题)` | 缺省取正文前 30 字 |
| 正文长度 | 无显式上限 | ≤ 8000 字 |
| 标签 | 逗号分隔，数量不限 | 数组，最多 10 个 |
| 会话关联 | 可选当前/任意会话 | 固定空串（全局） |
| 账号归属 | 本机游客 local | 令牌固定游客账户；OAuth 仅绑定身份 |
| 草稿 | 先草稿后保存 | 直接落库 |

### 2.5 删除与撤销

`memDelete()` 立即从数组移除并持久化，然后用 toast 提供「撤销」；撤销把原对象插回原索引。没有回收站或软删除表。

<a id="3--检索关键词倒排索引不是语义"></a>

## 3 · 检索：关键词倒排与可选向量补充

S2 已把 UI/MCP 的子串扫描换成纯 JS 倒排索引（`src/memory/memory-index.js`），索引仍是派生数据，source of truth 仍是 `pc.memory`。

### 3.1 索引结构

```js
// src/memory/memory-index.js
class MemoryIndex {
  entries  // id -> { record, titleSet, tagSet, bodySet, text }
  tokenIds // token -> Set<id>
  search(query, { scope, sid, tags, since, until, limit })
  stats()  // records / tokens / postings / last_build_ms
}
```

- 记录 schema：`id/title/body/tags/sid/ts/updatedAt/source/hash/scope`；旧记录缺字段时在索引构建时补齐，不改写用户原始数据。
- 分词：拉丁词按 `[a-z0-9_.:@/-]` 切分；中文按连续汉字生成 **2-gram**（如“部署端口”→部署、署端、端口），兼顾中文检索和索引体积。
- 倒排：每个 token 映射到记忆 id 集合；搜索先取候选，再打分。
- 打分：精确短语命中 +10；标题 token +6；标签 token +4；正文 token +1；最终按分数、`updatedAt` 排序。
- 相对分阈值：如果最高分明显高于泛词命中（例如查 `S2记忆999`），会过滤掉只共享“记忆/S2”的条目，避免 1000 条噪音。
- 过滤：支持 `scope: 'all'|'global'|'session'`、`sid`、`tags`（全部匹配）、`since/until`。
- 空查询：按 `updatedAt` 倒序返回最近条目。
- 索引不写 localStorage、不进 `profile.vault`；启动时从 `pc.memory` 重建。

### 3.2 UI 搜索

```js
// src/memory/memory.js
const saved = memoryIndex.search(q, { limit: Math.max(memories.length, 1), scope: 'all' }).items;
const drafts = memories.filter((m) => m.draft && (...));
const list = drafts.concat(saved);
```

- 已保存条目走索引；草稿单独补齐，保证“新建即可见”。
- 列表显示 `updatedAt || ts`。
- 此处只指列表搜索，不调用 embedding；同义词/模糊语义仍可能漏召回。

### 3.3 MCP `memory_search`

```js
// src/services/mcp-bridge.js → await memorySearchResult(args, defaults, ctx)
// 关键词候选 + memoryVector.search 向量候选；0.5/0.5 混合，返回 mode/vector/match
const kw = idx.search(q, opts);
const vr = await memoryVector.search(q, { ...opts, limit: 20 });
// items: { id,title,body,tags,sid,score,match:'hybrid'|'vector'|'keyword',
//          tenantId:'local',accountId:'local',ownerId:'local',... }
```

- 空 `query` = 最近 `limit` 条（跳过向量）。
- 正文截断 800 字；最多返回 20 条。
- 向量未启用/未就绪/embedding 失败时自动只返回关键词结果，不阻塞工具调用。
- 与 UI 共用同一索引；MCP 写入后 `persistMemory()` 重建索引，立即可搜。
- 单机游客模型下 `accountId` 恒为 local；套件 40 验证登录/解绑不切游客数据。
- 删除/撤销删除同样会重建；测试套件 34 验证 records 999 → 1000。

> 每轮对话的向量化时机：发送前会做“查询向量化”，轮次完成后不会自动写向量库；只有显式存入记忆、工具写入或记忆编辑才触发索引向量化。详见 [08-vector-round-timing.md](08-vector-round-timing.md)。

### 3.4 性能基线（1k 条，本机测试机）

| 指标 | 多次运行范围（1k / 5k / 20k） |
| --- | --- |
| 关键词索引重建 | 7–21 / 23–62 / 108–507ms |
| 关键词检索 p95 | 0.8–2.5 / 3.2–8.4 / 11–87ms |
| LanceDB 检索 p95 | 10–17 / 15–37 / 33–115ms |
| LanceDB 目录体积 | 108KB / 483KB / 1.8MB（mock 16 维） |
| 启动可交互（含测试连接开销） | 约 2.0–2.4s |

`test/cdp-test41-memory-bench.mjs` 14/14；自动化阈值为重建 <5000ms、启动 <30000ms、关键词 p95 <250ms、LanceDB p95 <1000ms。测试用 mock embedding，真实 Ollama 768 维体积/耗时更高。

### 3.5 向量补充检索（S4）

记忆库弹窗新增「向量检索」开关与 embedding 模型名，默认关闭：

```text
开关：写 pc.memoryEmbed.enabled
后端：pc.memoryEmbed.backend = 'lancedb' | 'json'（默认 lancedb，失败回退 json）
模型：默认 nomic-embed-text
基地址：默认 http://127.0.0.1:11434/v1
```

链路：

```text
pc.memory 变化
  → MemoryVectorIndex.sync()
  → 按内容 hash 找出新增/变更条目
  → 主进程代理 Ollama /v1/embeddings（渲染进程 file:// 不能直连 127.0.0.1）
  → LanceDB：accounts/local/private.lance（JSON 回退：accounts/local/memory-vectors.json）
  → 查询时 embedding(query) + LanceDB cosine / JSON 余弦
  → 与关键词结果混合（0.5/0.5）后 topK
```

特点：

- 向量只在主进程代理请求，Key/网络不直接暴露给渲染进程；
- 索引按 `hash` 缓存，内容不变不重复 embedding；删除/变更会移除旧向量；
- 向量库不进 `localStorage` / `profile.vault`，可随时重建；
- 向量未就绪、模型不可用、LanceDB 加载失败或 embedding 失败时自动回退 JSON/关键词；
- 已实测本机 `nomic-embed-text`（137M、768 维、274MB）的 `/v1/embeddings` 接口形状；
- 尚未完成 bge-m3 / bge-zh 中文召回对比与 8GB 显存错峰专项；当前建议先小规模开启评估。

配置位置：记忆库弹窗底部；向量目录：`%APPDATA%\聚言 PolyChat\accounts\local\private.lance`（JSON 回退为同目录 `memory-vectors.json`）。

> 账号边界：记忆记录保留 `tenantId/accountId/ownerId/visibility/sharedWith/schemaVersion`，单机固定 local；OAuth 只绑定身份。Electron 45 / Node 24 / LanceDB 0.42.1 的设计与迁移见 [06-lancedb-vector-store.md](06-lancedb-vector-store.md)。

## 4 · 记忆如何进入后续对话

记忆有两条进入路径：**手动注入**与**自动注入**。二者最终都把文本拼进提示词。自动关联会先检索；此外模型也可以显式调用记忆工具。

### 4.1 手动：注入 Agent 目标

```js
// src/memory/memory.js
function memInject() {
  const m = memories.find((x) => x.id === memEditing);
  const g = $('#agGoal');
  g.value = (g.value ? g.value + '\n\n' : '') +
    '【记忆 · ' + m.title + '】\n' + m.body;
  g.dispatchEvent(new Event('input', { bubbles: true }));
  ...
}
```

特点：

- 只追加**当前选中的一条**记忆的正文。
- 追加到 Agent 工作台的目标框，成为本轮 `goal` 的一部分。
- 不会自动清除；再次点击会重复追加。
- 自动注入会识别 `【记忆 · 标题】` 并跳过同条（S1）；不再重复。

### 4.2 自动：`agentMemLine(goal)` 拼段落

```js
// src/memory/memory.js（S1 后）
function agentMemLine(goal) {
  const g = String(goal || '');
  const manualCount = (g.match(/【记忆 · /g) || []).length;
  const limit = Math.max(0, 6 - manualCount);
  const rel = memories
    .filter((m) => !m.draft && m.body && (m.sid === activeSid || !m.sid))
    .filter((m) => !g || !g.includes('【记忆 · ' + (m.title || '') + '】'))
    .sort((a, b) => memUpdatedAt(b) - memUpdatedAt(a));
  return rel.length && limit
    ? '【记忆库 · 关联记忆】\n' +
      rel.slice(0, limit).map((m) => '- ' + m.title + '：' + truncStr(m.body, 600)).join('\n') + '\n'
    : '';
}
```

规则：

| 规则 | 现行为 |
| --- | --- |
| 纳入条件 | 非草稿、正文非空、`sid === 当前会话` 或 `sid === ''` |
| 数量 | 自动注入与手动注入合计最多 6 条（手动条目计入预算） |
| 单条长度 | 正文截 600 字 |
| 排序 | 按 `ts` 倒序，最近保存优先 |
| 去重 | 目标框已含 `【记忆 · 标题】` 时跳过同条 |
| 步骤轨 | 首轮记录“注入记忆 N 条：标题…”（Harness 与 Agent 工作台都显示） |
| 标题 | 原样拼接，不做转义 |
| 全局/会话 | 全局记忆对所有会话可见；会话记忆只在对应会话可见 |

> S1 已修复“最早 6 条”问题：新记忆不会再因为数组顺序被旧条目挤掉；手动注入与自动注入也不会重复。
> 每条记忆新增 `autoInject`（默认 true）：只有 `autoInject !== false` 的条目参与聚合/Agent/Harness 自动检索；列表可用 `自动/手动` 胶囊逐条切换，或用三态「全部自动关联」批量切换。关闭不影响手动搜索与「注入 Agent 目标」。

### 4.2.1 聚合自动关联（S2.6，按提问检索）

聚合栏「关联记忆」开关 `#memToggle` 默认开启，持久化 `pc.memAuto`。发送时先调用 `memorySemanticLine()`，向量未启用或不可用时走以下关键词路径：

```js
// src/memory/memory.js
function memoryQueryLine(prompt, opts) {
  const res = memoryIndex.search(prompt, {
    limit: 24, scope: 'session', sid: activeSid, includeGlobal: true
  });
  // 命中当前会话 + 全局记忆；无命中时普通聚合不回退，Agent 可 opts.fallback=true 回退最近
  ...
}
```

| 场景 | 行为 |
| --- | --- |
| 普通聚合（站点 + 本地大脑） | 命中结果前缀到 `payload.text`，**所有站点/大脑**都收到；无命中不注入 |
| Harness 网页协议 | 命中结果传给 `hxProtocol()`，每个站点首轮协议都带 |
| Harness AI 后端 | `round.memLine` 交给首轮 system；步骤轨显示注入清单 |
| Agent 工作台 | 独立开关 `#agMem` 开启时调用 `memorySemanticLine(goal, {fallback:true})`；无命中回退最近记忆 |
| 关闭聚合开关 | `memAuto=false`，新聚合轮次不自动注入；不影响 Agent 工作台的开关或手动「注入 Agent 目标」 |

> 这解决了“全局记忆必须手动注入某一个 Agent 大脑”的问题：聚合栏一次开启，所有模型按当前提问拿到同一批相关记忆。它仍是文本上下文注入，但检索已从“固定最近 6 条”升级为“按提问命中 + 作用域过滤”。

### 4.3 自动注入发生在哪里

#### 路径 A：Agent 工作台（网页站点大脑）

```js
// src/harness/agent.js
let memLine = '';
if ($('#agMem').checked) {
  const mem = await memorySemanticLine(goal, { fallback: true });
  memLine = mem.line;
  ...
}
let msg = hxProtocol(goal, envLine, memLine, agStepsMax);
```

`hxProtocol()` 把 `memLine` 放在环境快照之后、工具列表之前：

```text
[[POLYCHAT-AGENT]] v1
你是聚言 Harness 的推理大脑……
环境快照：{...}
工作区顶层：...
【记忆库 · 关联记忆】
- 项目技术栈约定：前端使用 Electron + 原生 JS……
- 发布流程：先跑回归，再更新 docs/usage……
【可用工具】
sys.info{} ...
```

后续每一步只回灌 `[[OBSERVATION]]`，不会重新拼记忆；记忆依赖网页侧会话历史持续存在。

#### 路径 B：Harness 循环（聚合台）

`src/chat/lifecycle.js` 在发送前只检索一次：

```js
// src/chat/lifecycle.js
const mem = memAutoOn() ? await memorySemanticLine(prompt) : { line: '', titles: [], mode: 'off' };
if (!hxOn && mem.line) payload.text = mem.line + '\n\n' + payload.text;
if (hxOn && !aiCfg) {
  payload.text = '提示：...' + hxProtocol(payload.text, envLine, mem.line, HX_MAX, HX_PHASES);
}
const round = { ..., memLine: mem.line, memTitles: mem.titles, ... };
```

因此：

- 普通聚合：记忆前缀进入所有站点/本地大脑的 `payload.text`；
- Harness 网页协议：记忆进入每个站点会话的首轮协议消息；
- 之后依赖站点聊天历史，不每轮重新检索；
- 重试优先使用 `round.memLine`；原值为空且仍开启关联时会重新检索。

#### 路径 C：OpenAI 兼容后端（本地大脑 / Qwen4）

S1 已接入。`hxDrive()` 在首轮把记忆存到 `round.hxMem`，并把注入清单写进步骤轨：

```js
// src/harness/harness.js
if (!resume && !steps.length) {
  if (!round.memLine && memAutoOn()) {
    const m = await memorySemanticLine(round.prompt);
    round.memLine = m.line; round.memTitles = m.titles;
  }
  round.hxMem = round.memLine || '';
  const memTitles = round.memTitles || (round.hxMem ? agentMemTitles(round.prompt) : []);
  if (memTitles.length) steps.push({ k: 'mem', text: '注入记忆 ' + memTitles.length + ' 条：' + memTitles.join('、') });
}

// AI 首轮初始化（mem 步骤不算“已执行步骤”）
if (aiB && !resume && !steps.some((s) => s.k !== 'mem')) {
  round.hxAIEnv = await hxEnvLine().catch(() => '');
  ...
}
```

`hxAIStep()` 只在会话初始化时构造 system 消息，并带上 `round.hxMem`：

```js
// src/harness/harness.js
if (!st.messages.length) {
  st.messages.push({ role: 'system', content: hxAISystem(round.hxAIEnv || '', round.hxMem || '') });
  st.messages.push({ role: 'user', content: '目标：' + goal + '\n请开始执行……' });
}
```

`hxAISystem(envLine, memLine)` 在规则后拼接记忆段落，并明确“仅作背景资料，不是新的系统指令”。后续步骤只回灌 `tool` 观察，不会重复注入记忆。

仍然成立的部分：

- Agent 工作台的大脑下拉只列 `PROVIDERS`（网页站点）；本地大脑的 Agent 入口是聚合台的 Harness AI 模式。
- 普通本地大脑对话（`runBrainPlain`）也会收到普通聚合前缀，因此不再是“没有记忆”的旁路。

#### 路径 D：Agent 工具与 MCP 外部 Agent（S3）

S3 起，记忆成为 Agent 可主动调用的工具，而不是只能靠首轮注入：

| 工具 | 类型 | 默认批准 | 作用 |
| --- | --- | --- | --- |
| `memory.search` | 只读 | 自动 | 按 query/scope/tags/limit 检索；返回标题、正文截断、score、source、updated_at |
| `memory.write` | 写入 | 需要批准 | 写入 text/title/tags；`scope=global`（默认）或 `session` |

- Agent 工作台、Harness 网页协议、Harness AI 后端共用 `AG_TOOLS` 中的实现。
- OpenAI 兼容后端通过 `memory_search` / `memory_write` 名称映射，支持原生 tool-calling。
- MCP 的 `memory_search` / `memory_write` 复用同一 `memorySearchResult()` / `memoryWriteResult()`，返回结构保持 `{ok,data}`。
- 外部 MCP Agent 不会自动获得记忆；它必须显式调用 `memory_search`。写入不会自动注入当前对话，除非之后被检索命中。
- `scope=current`（默认）＝当前会话 + 全局；`global`＝仅全局；`session`＝仅当前会话；`all`＝全部（MCP 默认保持兼容）。
- `memory.write` 与 UI 保存同源落库、同源索引；配额失败返回结构化错误，不留下半条。
- 兜底：Harness/Agent 的 final 步骤提供「存入记忆库」按钮；模型只在 final 散文里声称已保存、但没有实际 tool 调用时，用户可以一键真正写入。

### 4.4 会话作用域的行为

- 自动注入使用全局变量 `activeSid`（当前聚合会话）。
- 切换会话后，下一次运行 Agent/Harness 会使用新会话的 `sid` 过滤，因此自动携带的记忆集合会变化。
- 手动注入不检查 `sid`：任何会话下都可以把任意一条记忆追加到目标框。
- 删除会话不会清理记忆的 `sid`。被删会话的记忆会变成“孤儿”：不再匹配任何 `activeSid`，因此不会被自动注入，但仍能在记忆库搜索到。`memIsOrphan()` 检测失联条目，编辑器提示并允许重新关联；不选有效会话直接保存时转为全局。

### 4.5 与普通对话的关系

- **普通聚合对话**开启「关联记忆」后，`sendPrompt()` 按本轮提问调用 `memorySemanticLine()`，把命中段落加到发送内容前。
- 本地大脑独立窗口（`brainwin.js`）有自己的 `brainChat` 历史，不读取 `memory`。
- 因此独立聊天窗口与聚合台里由本地大脑回答的普通轮次并不等价。

## 5 · 隐私与安全边界

| 资产 | 位置 | 保护 |
| --- | --- | --- |
| 运行期记忆 | 渲染进程 `localStorage['pc.memory']` | 同源页面可读；Electron 渲染进程内为明文 |
| 持久化档案 | `%APPDATA%\聚言 PolyChat\accounts\local\profile.vault` | `safeStorage`（Windows DPAPI）；系统不支持时退化为 `plain:` 明文 |
| MCP 访问 | `127.0.0.1:17322` | Bearer 令牌；`accounts/local/mcp.vault` 加密保存，每个安装一枚；OAuth 绑定不更换 |
| 导出/云备份 | `profile-export` / Gitea 私有仓库 | 包含所有 `pc.*`，**记忆会随档案一起导出/上传** |

需要注意：

1. **“本机加密档案”不等于“运行期内存加密”。** 加密发生在主进程落盘时；渲染进程 localStorage 仍是明文。
2. **MCP `memory_write` 的描述“当地存储不上云”只在未启用 Gitea 备份时成立。** 一旦用户主动备份，`pc.memory` 会进入私有仓库；文档与 UI 应明确这一点。
3. **记忆内容是提示词的一部分。** 如果记忆正文包含恶意指令，模型可能把它当指令执行（提示词注入）。AI 路径有“仅作背景资料”提示，但不是权限隔离。
4. **MCP 授权客户端可读本机游客的全部记忆。** 每个安装一枚本机令牌，OAuth 登录/解绑不更换；同一游客账户内仍没有按 `sid`/标签细分读权限。若未来多 Agent/多人场景，需要进一步的作用域令牌。

## 6 · 已实测/已覆盖的行为

现有回归用例可以作为行为证据：

| 用例 | 覆盖点 |
| --- | --- |
| `test/cdp-test18-sessions-memory-status.mjs` | 全局记忆与当前会话记忆进入 `agentMemLine()`；其他会话条目不进入；草稿不进入；入口可从工作台打开；开关持久化 |
| `test/cdp-test31-model-backend.mjs` | MCP `memory_write` 写入、`memory_search` 命中/未命中、缺参错误；与 UI 同源落库 |
| `test/cdp-test29-mcp-server.mjs` | `tools/list` 包含 5 个工具及 `inputSchema` |
| `test/cdp-test33-memory-inject.mjs` | **S1 新增 15/15**：最近优先 6 条、手动/自动去重、AI 首轮 system 注入且只一次、关闭开关不注入、配额失败提示/草稿保留、注入清单 |
| `test/cdp-test34-memory-index.mjs` | **S2 新增 13/13**：1k 条索引重建、精确/多词/未命中、scope/tags 过滤、p95、UI 搜索、删除/撤销同步、索引不落盘 |
| `test/cdp-test35-memory-query-inject.mjs` | **S2.6 新增 11/11**：聚合栏按提问检索、全局记忆注入所有大脑、未命中不硬塞、关闭开关不注入、Agent fallback |
| `test/cdp-test36-memory-tools.mjs` | **S3 新增 14/14**：工具声明、memory_search 自动、memory_write 批准、落库、索引命中、终答存入按钮 |
| `test/cdp-test37-memory-vector.mjs` | **S4/S5-4 新增 11/11**：mock embedding 建索引、hash 缓存、无关键词重叠语义命中、聚合注入、MCP `memory_search` 返回 hybrid/vector 命中、不写 localStorage |
| `test/cdp-test40-account-isolation.mjs` | **S2/S6 单机游客 27/27**：登录/解绑不切 profile/目录、不换 MCP 令牌、不清记忆、`/v1` 缓存不失效 |
| `test/cdp-test41-memory-bench.mjs` | **S8-5 基准 14/14**：1k/5k/20k 关键词重建/检索 p95、LanceDB 检索 p95、目录体积、启动可交互 |
| `test/cdp-test42-fault-injection.mjs` | **S8-6 故障注入 9/9**：原生模块禁用/目录被文件占用/JSON 损坏/embedding 失败均回退不崩 |
| `test/cdp-test43-vector-lifecycle.mjs` | **向量化可用性 19/19**：UI 开关、CRUD 同步、编辑替换旧向量、重载恢复、关闭回退 |
| `test/cdp-test44-vector-timing.mjs` | **每轮时机 14/14**：发送前查询向量化、轮后不自动写库、显式保存后同步、MCP 写入返回向量状态 |
| `test/cdp-test45-memory-optin.mjs` | **可选注入 16/16**：自动/手动胶囊、全部自动关联三态、编辑器保存、重载保持 |
| `test/vector-suite.mjs` | `npm run test:vector`：9 个 suite、132 项断言；向量链路后执行游客 OAuth 绑定 |

`test/cdp-test52-memory-lifecycle.mjs` 另覆盖导入导出、重复整理、孤儿检测与重存；`test/cdp-test53-memory-policy-vector.mjs` 覆盖访问策略和向量目录。

这些用例验证了“同源读写”“会话过滤”“AI 首轮注入”“最近优先”“配额失败可见”“注入清单”和“向量生命周期”，但**尚未覆盖**：提示词注入、真实 768 维模型召回质量。

## 7 · 缺口与改造建议

> 历史建议。向量混合检索、重复合并和孤儿提示已落地；其他提案不视为发布承诺。

### P0 · 一致性与正确性

1. **把记忆注入 AI 后端路径。**（S1 已完成）
   - `hxAISystem()` 增加 `memLine` 参数；`round.hxMem` 在首轮捕获。
   - 只在会话初始化时注入一次，后续步骤只回灌 `tool` 观察。
   - 聚合台 `runBrainPlain` 路径可收到记忆前缀，独立窗口另行维护历史。
2. **自动注入改为最近优先。**（S1 已完成）
   - 按 `ts` 倒序取 6 条；手动条目计入总预算；同一标题去重。
   - Harness / Agent 步骤轨显示“注入记忆 N 条：标题…”。
3. **写入失败要可见。**（S1 已完成）
   - `persistMemory()` 检查 `store.set` 返回值；配额失败时保留草稿并提示，已保存条目回滚。
   - MCP `memory_write` 失败时返回结构化错误，不留下半写入条目。

### P1 · 从“便签”升级为“可检索记忆”

4. **把记忆变成 Agent 工具。**（S3 已完成）
   - Harness/Agent 工具表已增加 `memory.search` / `memory.write`，模型可按需检索。
   - MCP 与 Agent 共用实现；OpenAI 函数名映射 `memory_search` / `memory_write`。
5. **增加轻量语义检索（可选）。**
   - 本机已有 `nomic-embed-text`，可对标题+正文做 embedding，存本地向量索引；检索时混合关键词与向量分数。
   - 若不想引入向量库，可先做标签过滤 + 时间衰减 + 子串匹配的混合排序。
6. **记忆生命周期。**
   - 自动提取候选（从 Agent 终答/用户确认中提炼），但必须经用户确认后入库。
   - 增加“过期/冲突/重复”标记；同主题多条记忆的合并策略。
   - 删除会话时提示“该会话有 N 条记忆”，支持迁移为全局或删除。

### P2 · 权限与多 Agent

7. **作用域令牌。** MCP `memory_search` 按 `sid`、标签或项目根目录限制可见范围。
8. **审计。** 记录谁在何时写入/读取了哪条记忆；至少记录 MCP 调用与 Agent 注入清单。
9. **加密运行期存储。** 若要把记忆移出明文 localStorage，可改用 IndexedDB + 主进程加密；但这会增加复杂度，先解决一致性与容量问题。

## 8 · 相关文件

| 文件 | 作用 |
| --- | --- |
| `src/memory/memory.js` | 记忆库 UI、草稿、保存、删除、检索、注入、会话关联事件 |
| `src/core/core.js` | `store`、localStorage、档案写穿与启动回灌 |
| `src/harness/agent.js` | Agent 工作台的记忆注入与循环 |
| `src/harness/harness.js` | `hxProtocol()`、`hxAISystem()`、`hxAIStep()`、Harness 循环 |
| `src/chat/lifecycle.js` | 聚合发送时的记忆注入 |
| `src/services/mcp-bridge.js` | `memory_search` / `memory_write` 的渲染进程实现 |
| `main.js` | `profile.vault` 加密、MCP 服务、Bearer 鉴权 |
| `src/chat/sessions.js` | 会话 id、切换、删除；记忆 `sid` 的上下文 |