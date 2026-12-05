# 把 PolyChat 当 OpenAI 兼容模型挂载（供给端点 /v1）

PolyChat 的「账号与同步 → 生态接入（MCP 服务）」开启 **OpenAI 兼容供给端点（/v1）** 后，
本机任意进程可用标准 OpenAI 协议调用免费网页模型池（非流式与 `stream:true` SSE 伪流式均支持；
SSE 为拿全结果后分片下发，兼容 ai-sdk 等强制流式的客户端，总时长封顶约 2.5s）。

- 基地址：`http://127.0.0.1:<端口>/v1`（端口在面板显示，候选 17322–17326）
- 鉴权：`Authorization: Bearer <令牌>`（面板可显示/复制/轮换；令牌存本机加密档案）
- 模型：`polychat-web`（路由到默认采用站点，其余参与聚合站点串行兜底）

## curl 冒烟

```bash
curl http://127.0.0.1:17322/v1/chat/completions \
  -H "Authorization: Bearer <令牌>" \
  -H "Content-Type: application/json" \
  -d '{"model":"polychat-web","messages":[{"role":"user","content":"你好"}]}'
```

`GET /v1/models` 返回单元素列表；响应带 `X-Polychat-Cache: HIT|MISS` 与 `X-Polychat-Site`。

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

## 治理语义（务必了解）

- **这不是正常 API**：网页端供给有禁言/风控/排队，PolyChat 如实反馈而非伪装：
  排队超上限（默认 120s，`pc.queueCapMs` 可配）→ `504`；站点全部禁言冷却 → `429 + Retry-After`；
  无可聚合站点 → `503`；候选全部失败 → `502`（附各站错误摘要）。请让基座的路由层据此回退。
- 日配额默认**不封顶**（2026-12-04 决议：先期以数据换认知）；如需限制，在开发者工具设
  `localStorage.setItem('pc.supplyCap','50')`。命中禁言时自动生成前 24h 调用画像
  （`docs/ban-forensics/`），作为后续定闸依据。
- 缓存：相同问题 24h 内命中缓存直接返回（`X-Polychat-Cache: HIT`），不消耗额度。
- 交互优先：你在 PolyChat 界面手动发送时，外部请求会自动排队。
- 时延预期：网页池单轮 10–90s（排队+网页生成），客户端超时请放宽；live 站保留 6–12s 节奏抖动降风控。
- 仅监听 127.0.0.1；令牌泄露请在面板立即「轮换」。
