# 把 PolyChat 当 OpenAI 兼容模型挂载（供给端点 /v1）

PolyChat 的「账号与同步 → 生态接入（MCP 服务）」开启 **OpenAI 兼容供给端点（/v1）** 后，
本机任意进程可用标准 OpenAI 协议调用免费网页模型池（非流式与 `stream:true` 真流式均支持；
流式首 token 随站点增量实时下发，不再等整段结果）。

- 基地址：`http://127.0.0.1:<端口>/v1`（端口在面板显示，候选 17322–17326）
- 鉴权：`Authorization: Bearer <令牌>`（面板可显示/复制/轮换；令牌存本机加密档案）
- 模型：`polychat-web`（默认主站，其余参与聚合站点做失败兜底；跨站可并发，见下）

## curl 冒烟

```bash
curl http://127.0.0.1:17322/v1/chat/completions \
  -H "Authorization: Bearer <令牌>" \
  -H "Content-Type: application/json" \
  -d '{"model":"polychat-web","messages":[{"role":"user","content":"你好"}]}'
```

`GET /v1/models` 返回单元素列表（含 `context_length`、`max_output_tokens` 与能力元数据）；
响应带 `X-Polychat-Cache: HIT|MISS`、`X-Polychat-Site`、`X-Polychat-Trace-Id`、`X-Polychat-Session`；
`X-Polychat-Session-Source: header|header_new|genesis|genesis_diverged|new|cache` 标明会话身份来源；
`X-Polychat-Context: reuse|fresh|cache` 表示本轮是复用站点会话（只发增量）还是重开了站点会话；
非流式且实际调用站点时还带 `X-Polychat-Web-Session` / `X-Polychat-Web-Session-Source: url|synthetic`，
回传本轮站点侧会话 ID（缓存命中不重复带；流式在首 token 前尚不知道 cid，请以 trace / 治理面板为准）；
流式另有 `X-Polychat-First-Token-Ms`；提示词/正文截断分别有 `X-Polychat-Prompt-Truncated` /
`X-Polychat-Truncated`；带 `tools` 的请求返回 `X-Polychat-Tools: unsupported`（正文仍按纯文本回答）。

**建议客户端回传会话 ID**：首次请求不带也可以；从响应头取出 `X-Polychat-Session`，后续同一逻辑会话的请求
带回 `X-Polychat-Session: <值>`。这样无需靠消息指纹猜测，复用/隔断最稳定。OpenAI SDK 可通过
`default_headers={"X-Polychat-Session": sid}` 或 HTTP 客户端统一加头。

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
      "models": { "polychat-web": { "name": "polychat-web（免费网页模型池）" } }
    }
  }
}
```

写入 `%USERPROFILE%\.config\opencode\opencode.json`（Linux/macOS 为 `~/.config/opencode/`）。
令牌推荐用环境变量引用（`"apiKey": "{env:POLYCHAT_TOKEN}"`，已实盘验证），轮换令牌后无需改配置，
只需重启终端/进程让新 `POLYCHAT_TOKEN` 生效；也可直写明文（轮换后要手动同步）。
实盘注意：① 每次 `opencode run` 会先发一个 title 小请求再发主请求（=2 次网页轮，记账 2 条）；
② 端到端时延主要花在网页池排队/回答（实测约 40–90s），不是错误；③ 网页模型不做原生
tool-calling，OpenCode 的 agent 循环会退化为纯文本回答，编码类任务请让基座路由回退到真模型。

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

- **messages 保真**：system、历史与当前 user 一起按字符预算合并（默认 8000 字，`pc.supplyMaxChars` 可调），
  以【系统指令】【用户】【助手】结构送入网页；只有单条 user 时原样发送、不加包装。
- **缓存按完整 messages 哈希**：同一段完整上下文 24h 内命中直接返回，不消耗额度；改了 system 或历史即 MISS。
- **真流式与取消**：`stream:true` 首 token 实时下发；客户端 abort 会取消该轮并尝试点停站点，下一请求不受影响。
- **并发**：跨站并行、同站严格串行（网页端单账号单对话是硬约束）。并发上限 `pc.supplyConcurrency`（默认 2）；
  实测两站并行 4.6s，同站两路串行 8.9s。把并发上限调高不会让单站变快。
- **工具边界**：网页站点不支持原生 function calling，带 `tools` 只回 `X-Polychat-Tools: unsupported`。
  OpenCode 等 agent 循环会退化为纯文本回答；需要工具请让基座路由到真模型，或用 PolyChat 的 MCP 工具。

## 治理语义（务必了解）

- **这不是正常 API**：网页端供给有禁言/风控/排队，PolyChat 如实反馈而非伪装：
  入队等待超上限（默认 120s，`pc.queueCapMs` 可配）→ `504`；站点全部禁言冷却 → `429 + Retry-After`；
  无可聚合站点 → `503`；候选全部失败 → `502`（附各站错误摘要）。请让基座的路由层据此回退。
- 日配额默认**不封顶**（2026-12-04 决议：先期以数据换认知）；如需限制，在开发者工具设
  `localStorage.setItem('pc.supplyCap','50')`。命中禁言时自动生成前 24h 调用画像
  （`docs/ban-forensics/`），作为后续定闸依据。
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
  长度/哈希/截断标记；默认不存令牌与正文。治理看板显示复用率、无会话头比例、截断/cid/gap 统计与最近 trace
  （含 `ps...` 会话与站点 cid）。看板的「本地会话」行只覆盖 Electron 左侧会话，与 `/v1` 是两套身份域；
  两者共用站点资源但会话隔离，跨端复盘用 traceId / cid 对照。
- **交互优先**：你在 PolyChat 界面手动发送时，外部请求不再扩大占用（供给准入让行）；
  已被供给占用的站点，人工发送最多等 30s，之后提示占用而非无限等待。
- 时延预期：网页池单轮 10–90s（排队+网页生成+可能的建会话），客户端超时请放宽；live 站保留 6–12s 节奏抖动降风控。
- 站点窗口在供给后会停留在供给会话上；聚合台手动发送会自动导航回关联会话，无需手动清理。
- 仅监听 127.0.0.1；令牌泄露请在面板立即「轮换」。
