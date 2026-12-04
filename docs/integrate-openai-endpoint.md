# 把 PolyChat 当 OpenAI 兼容模型挂载（供给端点 /v1）

PolyChat 的「账号与同步 → 生态接入（MCP 服务）」开启 **OpenAI 兼容供给端点（/v1）** 后，
本机任意进程可用标准 OpenAI 协议调用免费网页模型池（P0 非流式）。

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

## OpenCode（opencode.jsonc）

```jsonc
{
  "provider": {
    "polychat": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "PolyChat 免费网页池",
      "options": {
        "baseURL": "http://127.0.0.1:17322/v1",
        "headers": { "Authorization": "Bearer <令牌>" }
      },
      "models": { "polychat-web": { "name": "polychat-web（多站对照聚合）" } }
    }
  },
  "model": "polychat/polychat-web"
}
```

> 注：OpenCode 配置字段随版本演进（`provider/npm` 与 `providers/package/settings` 两代写法都出现过），
> 请以你安装版本的官方文档为准；本节示例未经真实挂载验证（真实验证需授权）。

## Hermes（Nous Research）

Hermes 网关（本机 8642 端口的 OpenAI 兼容服务）支持自定义 provider：把 PolyChat 端点作为一个
上游模型源登记（base_url 指到 `http://127.0.0.1:<端口>/v1`，api_key 填面板令牌），
配合其智能路由把 `polychat-web` 排到低成本档、失败自动回退本地/付费模型。同样以 Hermes 当前版本文档为准。

## 治理语义（务必了解）

- **这不是正常 API**：网页端供给有禁言/风控/排队，PolyChat 如实反馈而非伪装：
  排队超上限（默认 120s，`pc.queueCapMs` 可配）→ `504`；站点全部禁言冷却 → `429 + Retry-After`；
  无可聚合站点 → `503`；候选全部失败 → `502`（附各站错误摘要）。请让基座的路由层据此回退。
- 日配额默认**不封顶**（2026-12-04 决议：先期以数据换认知）；如需限制，在开发者工具设
  `localStorage.setItem('pc.supplyCap','50')`。命中禁言时自动生成前 24h 调用画像
  （`docs/ban-forensics/`），作为后续定闸依据。
- 缓存：相同问题 24h 内命中缓存直接返回（`X-Polychat-Cache: HIT`），不消耗额度。
- 交互优先：你在 PolyChat 界面手动发送时，外部请求会自动排队。
- 仅监听 127.0.0.1；令牌泄露请在面板立即「轮换」。
