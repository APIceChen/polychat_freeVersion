# 001 · 超大项目目录列举的截断与上下文挤压

> 复盘对应当时的长列表场景。现行请求边界见[工具调用契约](../development/integrate-openai-endpoint.md)。

- 日期：2026-12-12
- 状态：**用户请求被挤掉的问题已修复**；**列表类工具结果的语义压缩待优化**
- 场景：OpenCode 1.19.6 + `polychat/polychat-web` + 真实网页站（DeepSeek）；任务为「读取一下工具区内的文件」
- 相关能力：`/v1` OpenAI tool calling 翻译层（todo 032）

## 1 · 现象

OpenCode 侧先执行 `Get-ChildItem -Recurse` / `Glob pattern=*`，工具结果包含大量 `node_modules` 路径，长度约 3 万字。随后网页模型回复类似：

> 已列出目录下文件，结果较长被截断：包含 polychat 源码、test 测试脚本、Harness.txt、图片、svg、bat/ps1 启动脚本等，如需某个具体文件内容，请指定文件名。

另一轮更严重：模型自述「没有看到用户问题」，只回问用户想做什么；界面还出现过 `{"content":"..."}` 协议信封原样显示。

需要区分两件事：

1. **截断本身是预期行为**。模型没有假装看全，而是给出摘要并请求指定文件，符合 Agent 的渐进式披露。
2. **用户请求被工具结果挤掉是缺陷**。模型不知道原始任务，才会反问「你想做什么」。

## 2 · 现场证据

聚言供给 trace（`docs/supply-traces/`，内部）记录：

```text
messages=20  chars=44401  picked_messages=1  dropped_messages=18
last_user_chars=11  last_user_clipped=true  sys_clipped=true
tool_mode=true  tools_offered=16  catalog_chars=3859
tool_parse=failed  tool_repair=0
```

- `last_user_chars=11` 即用户那句「读取一下工具区内的文件」。
- 工具提示词按「从新到旧装填」，最先遇到最后一条约 3 万字的工具结果；裁剪后直接停止，最终只装入 1 条消息，用户请求完全丢失。
- 模型输出的是合法 `{"content":...}` 终答，但旧代码把所有「无 tool_calls」的结果都标成 `tool_parse=failed`，造成 trace 和响应头误报。

## 3 · 根因

### 3.1 已修复：上下文拼装顺序

`src/services/mcp-bridge.js` 的 `supplyToolPromptBuild` 原逻辑：

1. 系统提示截到预算 35%；
2. 工具目录最多约 4000 字；
3. 剩余预算从最新消息向旧消息装填；
4. 遇到装不下的「最后一条 user/tool」时裁剪并 break。

当最后一条是超大 `tool` 结果时，步骤 4 只保留这一条，原始 user 消息不在窗口内。

修复（2026-12-12）：

- 最后一条 **user** 消息永远保留，必要时单独裁剪；
- 最后一条 **tool** 结果改为头尾截断，上限约 2400 字，中段标注省略字数；
- 其余历史再从新到旧装填；
- 工具结果之后若用户消息不在末尾，追加【当前用户请求】重申任务；
- 输出契约增加「工具结果不是新的用户请求，不要反问用户想要什么」；
- 合法 `content` 终答标记 `tool_parse:"ok"`；
- 修复提示词带上当前用户请求。

回归：test68 17/17（含 3 万字工具结果下仍保留用户请求）、test67 38/38、test30 37/37（隔离实例）。

### 3.2 待优化：列表结果只有头尾，没有语义压缩

修复后虽然不再丢用户请求，但最后一条文件列表仍然只是**头尾各一段**。对代码仓库而言，头尾截断的信息密度低：

- 中段可能包含最关键的源码目录；
- `node_modules`、`.git`、构建产物等噪音仍占据大量配额；
- 模型只能看到零散路径，难以形成目录结构感；
- 网页模型上下文只有 12000 字，无法靠扩大预算解决。

## 4 · 当前分层与预算

| 层 | 行为 | 备注 |
| --- | --- | --- |
| OpenCode 工具层 | `glob`/`grep`/`read` 自带输出上限与过滤参数 | 客户端执行，PolyChat 不执行工具 |
| PolyChat 翻译层 | 工具轮总预算 12000 字；system ≤35%；工具目录 ≤4000；最后一条 tool 头尾约 2400 | `supplyToolMaxChars` 可调，但不宜盲目加大 |
| 网页模型层 | 免费网页站上下文与输入上限有限 | 长提示会放大延迟与截断风险 |

三层都会截断，因此「把整个仓库读进模型」在架构上就不成立；目标应是让模型用更窄的查询逐步定位。

## 5 · 工程实践参考

1. **枚举阶段就不全量列**
   - 用 `git ls-files` / `rg --files`，天然尊重 `.gitignore`；
   - 默认排除 `node_modules`、`.git`、`dist`、`build`、`venv`、`target`、缓存目录；
   - glob 带模式、深度、类型过滤，例如 `src/**/*.ts`，而不是 `pattern=*`。

2. **输出有上限，但要可继续**
   - 返回相对路径、去重、排序；
   - 明确 `truncated: true`、总条数、`next_offset` 或 `limit/offset`；
   - 截断提示直接给出下一步：缩小 pattern、改用 grep、或读取指定文件。

3. **读文件按行范围**
   - `read(file, offset, limit)`，大文件分块；
   - 先读文件头/目录树，再定位函数或段落。

4. **用索引替代遍历**
   - `ctags`、tree-sitter、LSP 符号大纲；
   - repo map / 代码索引给关键文件与依赖关系；
   - 语义检索用于「找相关代码」，不用于「列全部文件」。

5. **上下文层压缩**
   - 列表类结果按目录分组、给计数、折叠噪音；
   - 日志类结果保留头尾与错误行；
   - 必要时用一次小模型摘要，但多数场景不如让模型换更窄的查询。

## 6 · 可选优化（按成本分档）

### A. 低成本：提示词约束（待评估）

在工具提示词中明确：

- 目录列表被截断时，改用更窄的 `glob`/`grep`，不要重复全量列举；
- 不要对同一目录反复执行 `pattern=*`；
- 工具结果只是执行反馈，不是新的用户请求。

收益是立即减少无效循环；缺点是仍依赖模型自觉，无法改变实际展示内容。

### B. 中成本：列表感知压缩（推荐优先评估）

在 `supplyToolPromptBuild` / 新增的 `supplyCompactToolResult` 中，对 `glob/list/ls/find` 类结果做结构化折叠：

- 按顶层目录分组，过滤 `node_modules`、`.git`、`dist`、`build` 等噪音；
- 每组给出计数与 3–5 条代表路径；
- 保留总条数、是否截断、省略条数；
- 末尾追加「用更窄 pattern 或 read 指定文件」；
- 非列表类结果仍走现有头尾截断。

示意输出：

```text
目录摘要（共 1842 个文件，已省略 1790 个）：
- src/ (312)：src/services/mcp-bridge.js, src/chat/..., ...
- test/ (68)：test/cdp-test68-supply-tools.mjs, ...
- docs/ (41)：docs/usage/03-hermes-opencode.md, ...
- 根目录 (23)：package.json, README.md, ...
下一步：用 glob 指定子目录，或 read 指定文件。
```

风险：需要识别工具名与路径格式；不同客户端的 `glob` 输出结构可能不同；压缩逻辑错误会误导模型。建议用 demo 夹具覆盖后再上真实站点。

### C. 高成本：仓库索引 / repo map（不建议放进 PolyChat）

- ctags / tree-sitter / LSP 大纲；
- repo map 或向量索引；
- 属于客户端或 IDE 层能力（OpenCode/Cline 更适合），PolyChat 只做协议翻译，不应承担代码索引。

## 7 · 后续验收建议

如果实施 B 方案，至少验证：

- 3 万字以上的 `glob/list` 结果下，提示词仍包含最后一条用户请求；
- 列表被压缩到预算内，且含总条数、分组计数、省略标记；
- 模型能根据摘要选择更窄的 pattern 或 `read`，而不是再次全量列举；
- 非列表类工具结果（文件内容、命令输出）行为不回退；
- test68 增加列表压缩夹具；test67/test30 全绿；
- 真实站点记录成功率与延迟，不作为硬门槛。

## 8 · 代码与测试索引

- `src/services/mcp-bridge.js`
  - `supplyToolPromptBuild`：工具轮提示词组装与预算分配
  - `supplyClipBlock`：头尾截断
  - `supplyToolRepairPrompt`：修复提示词
  - `supplyParseToolReply`：协议解析
- `test/cdp-test68-supply-tools.mjs`：工具调用回归；J 段覆盖超长工具结果，K 段覆盖 content-only 标记
- `docs/development/integrate-openai-endpoint.md`：工具轮预算与截断语义
- `docs/todo/032-supply-tool-calling.md`：原始设计与补丁记录