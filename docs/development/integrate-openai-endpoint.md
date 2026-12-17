# 把 PolyChat 当 OpenAI 兼容模型挂载（供给端点 /v1）

[开发指南](README.md) · [用户操作](../usage/01-polychat.md) · [版本范围](../../CHANGELOG.md)

PolyChat 的「账号与同步 → 本机服务」开启 **OpenAI 兼容供给端点（/v1）** 后，
本机任意进程可用标准 OpenAI 协议调用免费网页模型池（非流式与 `stream:true` 真流式均支持；
普通文本未命中缓存时按站点增量下发，工具轮会等解析完成）。

- 基地址：`http://127.0.0.1:<端口>/v1`（端口在面板显示，候选 17322–17326）
- 鉴权：`Authorization: Bearer <令牌>`（面板可显示/复制/轮换；令牌存本机加密档案）
- 模型：`polychat-web`（默认主站，其余参与聚合站点做失败兜底；跨站可并发，见下）

## curl 冒烟

以下聊天示例会向参与的站点真实发送。仅测试连通性可先请求 `GET /v1/models`；演练问答时只勾选 `demo`，使用当前实例显示的端口。

```bash
curl http://127.0.0.1:17322/v1/chat/completions \
  -H "Authorization: Bearer <令牌>" \
  -H "Content-Type: application/json" \
  -d '{"model":"polychat-web","messages":[{"role":"user","content":"你好"}]}'
```

`GET /v1/models` 返回单元素列表（含 `context_length`、`max_output_tokens` 与能力元数据）；
以下为聊天请求的响应头（视结果与流式时机而定），不是 `/models` 的响应头：`X-Polychat-Cache: HIT|MISS|BYPASS`、`X-Polychat-Site`、`X-Polychat-Trace-Id`、`X-Polychat-Session`；
`X-Polychat-Session-Source: header|header_new|genesis|genesis_diverged|new|cache` 标明会话身份来源；
`X-Polychat-Context: reuse|fresh|cache` 表示本轮是复用站点会话（只发增量）还是重开了站点会话；
非流式且实际调用站点时还带 `X-Polychat-Web-Session` / `X-Polychat-Web-Session-Source: url|synthetic`，
回传本轮站点侧会话 ID（缓存命中不重复带；流式在首 token 前尚不知道 cid，请以 trace / 治理面板为准）；
流式另有 `X-Polychat-First-Token-Ms`；提示词/正文截断分别有 `X-Polychat-Prompt-Truncated` /
`X-Polychat-Truncated`；带 `tools` 的请求返回 `X-Polychat-Tools: emulated|off`，并附
`X-Polychat-Tool-Calls` / `X-Polychat-Tool-Repair` / `X-Polychat-Tool-Parse`；工具请求不命中文本缓存
（`X-Polychat-Cache: BYPASS`）。

**建议客户端回传会话 ID**：首次请求不带也可以；从响应头取出 `X-Polychat-Session`，后续同一逻辑会话的请求
带回 `X-Polychat-Session: <值>`。这样无需靠消息指纹猜测，复用/隔断最稳定。OpenAI SDK 可通过
`default_headers={"X-Polychat-Session": sid}` 或 HTTP 客户端统一加头。

## 工具调用（tools，Agent 大脑）

`/v1` 支持 OpenAI `tools` / `tool_choice`。PolyChat 不执行工具，只做「网页文本决策 ↔ OpenAI tool_calls」
翻译；工具由客户端（OpenCode/Cline/Hermes）执行，再把 `role:"tool"` 结果回传。

请求：

```json
{
  "model": "polychat-web",
  "messages": [{ "role": "user", "content": "读取 package.json 并回答项目名" }],
  "tools": [{
    "type": "function",
    "function": {
      "name": "read",
      "description": "读取工作区文件",
      "parameters": { "type": "object", "properties": { "filePath": { "type": "string" } }, "required": ["filePath"] }
    }
  }],
  "tool_choice": "auto"
}
```

工具调用响应：

```json
{
  "choices": [{
    "index": 0,
    "message": { "role": "assistant", "content": null, "tool_calls": [{
      "id": "call_...", "type": "function",
      "function": { "name": "read", "arguments": "{\"filePath\":\"package.json\"}" }
    }] },
    "finish_reason": "tool_calls"
  }]
}
```

### Prompt Profile（外部兼容层）

工具模式不是模型人格；可以按客户端/请求切换档位：

```http
X-Polychat-Prompt-Profile: auto | chat | tools-auto | tools-strict
```

或 body：

```json
{ "polychat": { "prompt_profile": "auto" } }
```

- `chat`：强制纯文本，不进入工具协议；适合普通对话。
- `tools-auto`：有工具目录；**需要工具才输出 JSON，不需要就自然语言终答**。
- `tools-strict`：只允许 JSON 决策（`tool_choice:"required"`）。
- `auto`：无 tools → `chat`；有 tools → `tools-auto`；`required` → `tools-strict`。

`tools-auto` 下，网页模型给普通散文会直接作为 `content` 返回，`tool_parse:"ok"`，不会触发修复；
只有明显在说“我要读取/搜索/执行”却没有工具调用、或 JSON 格式错误时，才发一次内部修复。
内部标记（`[[POLYCHAT-TOOLS]]`、`[[TOOL-REPAIR]]` 等）不会出现在返回给客户端的 `content` 或 SSE delta。

客户端执行工具后，把 `assistant.tool_calls` 与 `role:"tool"`（含 `tool_call_id`）一起回传，PolyChat 会把工具结果
翻译成【工具结果】上下文，网页模型再给出 `content` 终答。

语义与边界：

- `tool_choice:"none"` 按纯文本处理；`"required"` 首次未给工具调用会提醒修复一次；仍失败则降级为文本，
  `X-Polychat-Tool-Parse: failed`，不会返回 5xx。
- 工具调用默认一次最多 8 个；`arguments` 必须是 JSON 对象；工具名必须在本次 `tools` 里。
- 工具轮按消息指纹复用同一网页会话，只追加新增的 assistant/tool 消息；首步、cid 变化、手动切换
  或修复轮次会新建。不会把工具请求写入普通文本会话。
- 工具轮上下文预算默认 12000 字：**最后一条用户请求始终保留**，最后一条工具结果只保留头尾
  （约 2400 字，中段标注省略），其余历史按预算装入。列 `node_modules` 这类超长输出不会再把
  用户问题挤掉；模型会把工具结果当成执行反馈，而不是新的用户请求。
- 工具请求不走文本缓存；流式请求会等网页回复完整并解析后，再下发 `delta.tool_calls` 与
  `finish_reason:"tool_calls"`，不做半截 JSON 流式。
- 网页模型不是原生 function calling；复杂 schema、长系统提示和站点 JSON 稳定性会影响成功率。
  失败会按上述规则降级，Agent 可能因此中断。编码类任务仍建议本地工具模型兜底。
- 外部工具面只有 `/v1` 的 OpenAI 契约与 MCP 的 5 个工具；内部 Harness 的 `fs_*`/`shell_*`
  与 `[[POLYCHAT-AGENT]]` 不会通过 `/v1` 或 MCP 暴露。

## OpenAI SDK（Python 同理适用 Node/LangChain 等）

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:17322/v1", api_key="<令牌>")
r = client.chat.completions.create(model="polychat-web", messages=[{"role": "user", "content": "你好"}])
print(r.choices[0].message.content)
```

## OpenCode（opencode.json，已实盘验证）

以下配置在 **opencode 1.19.6（npm 全局安装）+ PolyChat 供给端点** 上真实跑通
（`opencode run -m polychat/polychat-web "你好，用一句话回答：1+1等于几？"` → 网页端真实回答）：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "polychat": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "PolyChat 网页池",
      "options": {
        "baseURL": "http://127.0.0.1:17322/v1",
        "apiKey": "<面板令牌>"
      },
      "models": {
        "polychat-web": { "name": "polychat-web（免费网页模型池）", "tool_call": true }
      }
    }
  }
}
```

写入 `%USERPROFILE%\.config\opencode\opencode.json`（Linux/macOS 为 `~/.config/opencode/`）。
令牌可用环境变量引用（`"apiKey": "{env:POLYCHAT_TOKEN}"`，已实盘验证）：轮换后不必改 JSON，
但必须在**启动 OpenCode 的同一个终端**更新 `POLYCHAT_TOKEN` 并重启进程；新开终端或已运行的进程
不会继承。也可直写明文（轮换后手动替换）。若同时配置了 MCP（`mcp.polychat.headers.Authorization`），
header 仍需单独同步，`/v1` 与 MCP 是两处独立校验，只更新一处会单边 401。
实盘注意：① `opencode run` 会先发一个 title 小请求再发主请求；title 由 PolyChat 本地即时生成短标题，
不访问网页站、不占站点轮次，只有主请求消耗网页池；② 端到端时延主要花在网页池排队/回答
（实测约 40–90s），不是错误；③ 要让 OpenCode 的 agent
循环调用 `Read/Bash`，模型项必须加 `"tool_call": true`，并确认 `/v1/models` 返回
`capabilities.tools:true`；PolyChat 会以文本决策模拟 tool_calls。网页模型稳定性因站点而异，
复杂编码任务建议让基座路由回退到本地/付费真模型。

## Hermes（Nous Research hermes-agent，已实盘验证）

Windows 原生安装（需 Python 3.11–3.13，用 uv 最省事）：

```bash
uv tool install --python 3.12 hermes-agent
hermes config set model.provider custom
hermes config set model.base_url http://127.0.0.1:17322/v1
hermes config set model.default polychat-web
hermes config set model.api_key <面板令牌>
hermes -z "你好，用一句话回答：2+2等于几？不要使用任何工具。"
```

以上在 **hermes-agent 0.19.0** 实盘跑通（回答来自真实网页站点）。注意：官方文档的
`key_env` + `.env` 方式在 0.19.0（config version 0→33 待迁移）实测未生效、仍报 401，
`model.api_key` 直写 config.yaml 可用；**面板轮换令牌后需重新执行**
`hermes config set model.api_key <新令牌>`。Hermes 的 proxy（8645，需 OAuth）/dashboard（9119）属完整 agent 形态，
把 PolyChat 当低成本上游时建议在其路由层配 fallback，网页池失败即回退本地/付费模型。

## 执行语义（v2 执行层）

`main.js` 的 `mcpSupplyHttp()` 在进入渲染层前只保留最近 60 条有效消息，最后一条用户文本不得超过 20,000 字符，最多取 24 个有效函数定义。`/models` 的 `context_length: 12000` 是兼容元数据，不是所有请求都可原样发送的保证。

- **messages 保真**：system、历史与当前 user 一起按字符预算合并（默认 8000 字，`pc.supplyMaxChars` 可调），
  以【系统指令】【用户】【助手】结构送入网页；只有单条 user 时原样发送、不加包装。
- **文本缓存**：按账号、模型和上述过滤后的 messages 哈希，默认 TTL 24h，命中直接返回、不消耗站点额度。会话头不在缓存键中；工具模式或包含工具调用/结果的历史绕过缓存。
- **真流式与取消**：普通文本 `stream:true` 未命中缓存时按增量下发，缓存命中走回放，工具轮见上节；客户端 abort 会取消该轮并尝试点停站点，下一请求不受影响。
- **并发**：跨站并行、同站严格串行（网页端单账号单对话是硬约束）。并发上限 `pc.supplyConcurrency`（默认 2）；
  实测两站并行 4.6s，同站两路串行 8.9s。把并发上限调高不会让单站变快。
- **工具边界**：`/v1` 用「网页文本决策」模拟 OpenAI tool_calls，工具由客户端执行；PolyChat 不执行
  `fs.*` / `shell.*`。网页站点本身仍不是原生 function calling，复杂 schema/长提示会降低成功率；
  失败按 `tool_parse:failed` 降级为文本。需要稳定编码能力时让基座路由到真模型。

## 治理语义（务必了解）

- **这不是正常 API**：网页端供给有禁言/风控/排队，PolyChat 如实反馈而非伪装：
  入队等待超上限（默认 120s，`pc.queueCapMs` 可配）→ `504`；站点全部禁言冷却 → `429 + Retry-After`；
  无可聚合站点 → `503`；候选全部失败 → `502`（附各站错误摘要）。请让基座的路由层据此回退。
- 日配额默认**不封顶**（2026-12-04 决议：先期以数据换认知）；如需限制，在开发者工具设
  `localStorage.setItem('pc.supplyCap','50')`。命中禁言时自动生成前 24h 调用画像
  （位置见[治理看板](governance-panel.md)），作为后续定闸依据。
- **会话身份**：客户端可回传 `X-Polychat-Session`；不回传时按「账号 + UA + system + 首条 user」指纹
  与用户话术前缀兜底。身份只依赖用户自己说的话，客户端改写 assistant 内容不会误判为新会话。
- **上下文一致性**：同一用户会话只新增 1 个 user 轮且站点 cid 未变 → 复用站点会话、只发新 user；
  新会话 / 用户话术分叉 / cid 变化 / 缓存或换站造成 Web 侧落后多轮 / 人工或 Harness 插队 / 超过阈值
  → 重开站点会话并重发完整上下文。无需客户端或用户手动清理站点会话。
- **隔断阈值**：站点侧累计提示+回复超过 `pc.supplySessionChars`（默认 8000 字）、轮数超过
  `pc.supplySessionTurns`（默认 20）、或空闲超过 `pc.supplySessionTtlMs`（默认 30 分钟）→ 下一次调用
  自动新建会话。首轮与新会话需要重置站点页，单次会多 1–2s；连续同会话调用没有这个成本。
- **截断与证据**：提示词预算截断会带 `X-Polychat-Prompt-Truncated: 1`；超时只收到部分正文时
  `finish_reason=length` 且带 `X-Polychat-Truncated: 1`。每轮明细写入内部 trace 账本
  `docs/supply-traces/`（安装版在 userData），记录 traceId、会话来源、决策原因、cid、acked 轮数、
  长度/哈希/截断标记；异常快照可能含回复最后 200 个字符，不可随文档分发。治理看板显示复用率、无会话头比例、截断/cid/gap 统计与最近 trace
  （含 `ps...` 会话与站点 cid）。看板的「本地会话」行只覆盖 Electron 左侧会话，与 `/v1` 是两套身份域；
  两者共用登录与站点资源但运行时会话隔离（外部走隐藏 Agent webview），跨端复盘用 traceId / cid 对照。
- **交互优先**：你在 PolyChat 界面手动发送时，外部请求不再扩大占用（供给准入让行）；
  已被供给占用的站点，人工发送最多等 30s，之后提示占用而非无限等待。
- 时延预期：网页池单轮 10–90s（排队+网页生成+可能的建会话），客户端超时请放宽；live 站保留 6–12s 节奏抖动降风控。
- `/v1` 与 MCP 使用后台隐藏会话，可见站点窗口不会停留/导航到供给对话，也不需要手动清理；
  外部调用不写聚合台回复卡、`pc.history`、会话列表。首次调用会自动后台加载站点（多几秒）。
- 仅监听 127.0.0.1；令牌泄露请在面板立即「轮换」。
