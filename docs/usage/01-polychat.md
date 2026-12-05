# 01 · 聚言 PolyChat 本体使用（含 MCP 接入重点）

> 前置：Windows 10/11 · 已安装并启动聚言（Electron 桌面应用）· 至少一个免费站点账号（豆包 / 通义千问等，可选；仅用演示站点或本地大脑则不需要）。
> 本篇截图：`img/polychat-main.png`、`img/polychat-acct-mcp.png`、`img/polychat-acct-brain.png`、`img/polychat-gov.png`、`img/polychat-harness.png`。

## 界面总览

![聚言主界面](img/polychat-main.png)

对照截图，五个区域：

1. **顶栏**（右起按钮组）：`账号与同步`（MCP / 本地大脑 / 同步配置入口）、`记忆库`、`治理`（治理看板）、`会话接力`、`导出对话`、`清空`。左侧状态胶囊显示 `N 就绪 / N 待登录 / N 未连接`。
2. **标签条**：`聚合对话`（多站对照主视图）、`Agent 工作台`（Harness）、以及每个已接入站点的独立网页标签（豆包 / 通义千问 / 演示站点…）。
3. **左侧会话栏**：会话列表（含轮数）、`新建会话`、`会话历史`、`会话关联`（把聚合会话与站点网页侧会话绑定）、`链接窗口`（接入 / 管理站点 webview）。
4. **中部主区**：聚合对话线（每轮 = 一次提问 + 各站回复卡片）或 Agent 工作台 timeline。
5. **底部状态栏**：实时活动 chip（聚合发送 / Agent 循环 / 大脑压缩 / 代码执行），点击可跳转到对应位置。

## 基本使用

### 步骤

1. **接入站点**：左下 `链接窗口` → 选择站点 → 在弹出的站点 webview 中完成登录 → 回到主界面，该站标签亮起、顶栏就绪数 +1。勾选「参与聚合」后该站进入聚合池。
2. **提问**：在聚合对话输入框写问题 → 发送。默认并发向所有参与站点发送；每站回复独立成卡，流式入列。
3. **对照与聚焦**：点某站回复卡可聚焦该站继续追问；标签条切到站点标签可直接操作原网页。
4. **会话接力**：顶栏 `会话接力` → 选择源（聚合记录 / 站点网页）→ 本地提取或免费 Web 大脑压缩成纪要 → 勾选目标站点 → `开新会话并接力`，把上下文注入目标站新会话，重置网页侧轮次。
5. **记忆库**：顶栏 `记忆库` → 写入结论 / 约定 / 偏好（仅存本机）；可关联会话、一键注入 Agent 目标；也可经 MCP `memory_search` / `memory_write` 对外调用。
6. **Agent 工作台**：切到 `Agent 工作台` 标签 → 选推理大脑（免费 Web 端 / 演示 / 本地模型）→ 写目标 → `运行`。Harness 循环每步输出一个 JSON 决策（工具调用或终答），沙箱工具在本机执行，批准闸门可配。

![Agent 工作台 Harness 循环](img/polychat-harness.png)

上图：一次巡检目标的完整 timeline——`fs.list` 工具步（含观察回灌）→ `final` 终答步；底部状态栏 chip 与右侧执行监控同源。

### 验证

- 顶栏就绪数 = 已登录站点数；聚合发送后每站卡片状态从 `生成中` 变为 `完成`。
- 接力注入后目标站新会话首条消息含 `【会话接力` 纪要胶囊。
- Agent 演练（演示大脑）应零协议重试完成：timeline 首步即工具步、末步 `final`。

### 常见坑

- **上一轮仍在生成中**：聚合发送与 MCP 调用互斥（交互优先）。上一轮流式未结束再发送会被拒绝；等卡片 `完成` 再发。
- **站点禁言 / 限制**：横幅命中后聚言硬拦截该站发送（人工与自动同闸），并在治理看板留取证画像；到期自动解除。勿绕过。
- **窗口最小化时截图 / 自动化点击失效**：做 UI 自动化或截图前先把窗口还原到前台（最小化状态下 CDP 截图会报 `Unable to capture screenshot`）。

## 作为 MCP Server 使用（重点）

聚言内置 MCP Server，把站点池能力开放给本机任意 MCP 客户端（Hermes、OpenCode、IDE 插件、自写脚本）。

### 前置

- 聚言已启动；至少接入演示站点（`demo`，无需登录）即可完整演练工具链路。
- 客户端与聚言同机（服务**仅监听 127.0.0.1**，不对外网开放）。

### 步骤 1 · 开启服务并取令牌

打开顶栏 `账号与同步` → 「生态接入（MCP 服务）」小节：

![账号与同步 · MCP 服务](img/polychat-acct-mcp.png)

对照截图自上而下：

1. `启动 MCP 服务` 开关 → 打开后端口 `17322` 开始监听，`端点` 行显示 `http://127.0.0.1:17322/mcp`（旁有 `复制`）。
2. `令牌` 行：默认掩码 `••••••••••••`；`显示` / `复制` / `轮换` 三按钮。**轮换会立即作废旧令牌**，所有客户端需同步更新并重启（见 [03 · 令牌轮换](03-hermes-opencode.md#4-令牌轮换与客户端重启)）。
3. `OpenAI 兼容供给端点（/v1）` 开关：与 MCP 共用端口与令牌，把模型池包装成 OpenAI provider（下节）。
4. 两个可展开示例：`curl 调用示例（chat.completions）` 与 `客户端配置示例（mcpServers JSON）`，均带一键复制（复制内容含真实令牌，勿外传）。
5. 底部统计行：本次运行调用次数 / 错误数 / 最近调用时间 / 逐工具计数。

### 步骤 2 · 客户端配置

通用 `mcpServers` JSON（与弹层内示例同构；令牌替换为真实值）：

```json
{
  "mcpServers": {
    "polychat": {
      "type": "streamable_http",
      "url": "http://127.0.0.1:17322/mcp",
      "headers": { "Authorization": "Bearer <你的令牌>" }
    }
  }
}
```

Hermes 与 OpenCode 的具体落点（config.yaml / opencode.json）见 [03](03-hermes-opencode.md)。

### 步骤 3 · 命令行验证

```bash
curl -s http://127.0.0.1:17322/mcp \
  -H "Authorization: Bearer <你的令牌>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

期望：返回 5 个工具（下表）。旧令牌 / 无令牌 → HTTP 401。

### 工具清单

| 工具 | 作用 | 关键参数 | 是否真实发送站点 |
| --- | --- | --- | --- |
| `site_status` | 各站接入状态：参与聚合 / webview 就绪 / 禁言限制 / 今日剩余额度（只记账不封顶）。**调用问答/生图前先查一次** | 无 | 否 |
| `aggregate_ask` | 向一个或多个站点并发/串行提问并回收全部回复（多模型对照）；返回 primary 主回复、逐站文本、图片外链、治理信息 | `question`（≤4000 字，必填）、`sites`（缺省=全部参与站）、`timeout_ms`（15000–600000，默认 180000） | **是** |
| `site_image_gen` | 指定站点生图，返回可下载外链 `image_urls` 与内联图计数；prompt 需明确「生成图片」意图 | `site`、`prompt`（必填）、`timeout_ms`（默认 240000） | **是** |
| `memory_search` | 检索本机记忆库（标题/正文/标签子串匹配，最多 20 条、正文截 800 字） | `query`（空串=最近记忆）、`limit`（1–20，默认 10） | 否 |
| `memory_write` | 写入一条本机记忆（与记忆库 UI 同源，不上云） | `text`（≤8000 字，必填）、`title`、`tags` | 否 |

调用约定：MCP 调用与人工交互发送**互斥**（交互优先），繁忙时最多排队 120s，超时报错而非插队。

### 验证

- `tools/list` 返回 5 工具；`site_status` 返回各站状态 JSON。
- 弹层统计行计数随调用增长；错误令牌稳定 401。
- Hermes 侧 `hermes mcp test polychat` 显示 Connected 与 5 tools（见 [03](03-hermes-opencode.md#13-hermes--mcp-挂载与验证)）。

### 常见坑

- **401**：令牌轮换后客户端仍持旧令牌；或 `Authorization` 头漏写 `Bearer ` 前缀。
- **排队超时**：人工正在聚合发送时 MCP 问答排队上限 120s；避开交互高峰或改用 `/v1` 缓存命中路径。
- **生图未命中**：prompt 未含明确生图意图时返回 note 提示；改写 prompt 重试。
- **把 MCP 当聊天模型**：MCP 是工具协议；要把模型池当"一个模型"聊天，用下节 `/v1`。

## 作为 OpenAI 兼容供给（/v1）

同一开关组里的 `OpenAI 兼容供给端点（/v1）` 打开后，模型池成为一个 OpenAI provider：

- 基地址：`http://127.0.0.1:17322/v1`
- 模型名：`polychat-web`（免费网页模型池）
- 鉴权：与 MCP 同一枚 Bearer 令牌
- 流式：SSE 伪流式（回收站点回复后按块推送），`stream:true` 可用

```bash
curl http://127.0.0.1:17322/v1/chat/completions \
  -H "Authorization: Bearer <你的令牌>" \
  -H "Content-Type: application/json" \
  -d '{"model":"polychat-web","messages":[{"role":"user","content":"你好"}]}'
```

治理链路同闸门：参数错误 400、鉴权失败 401、节奏/额度治理 429、上游不可达 502/503/504；**缓存命中不计数**。Hermes / OpenCode 把该基地址填进 provider 配置即可以 `polychat-web` 为默认模型对话——**注意这会真实发送到网页端站点**（见 [README · 安全约定](README.md#全局安全约定所有文档通用)）。

## 本地大脑（Harness 后端）

`账号与同步` → 「Harness 大脑后端（模型后端）」小节：

![账号与同步 · 本地大脑](img/polychat-acct-brain.png)

表单五行（对照截图）：

| 行 | 控件 | 说明 |
| --- | --- | --- |
| 模式 | 下拉 | `网页协议`（默认，免费 Web 端当大脑）/ `openai`（原生 tool-calling 后端） |
| 基地址 | 输入 | 如 `http://127.0.0.1:11434/v1`（Ollama）或 `http://127.0.0.1:8645/v1`（Hermes proxy） |
| 模型 | 输入 | 如 `qwen2.5:3b` |
| Key | 密码输入 + 保存/清除 | 存本机加密保险箱，**不进 localStorage**；Ollama 无需 Key |
| 探测 | 双灯 + 重新探测 | `Ollama·11434` 与 `Hermes·8645` 可达性绿/红灯 |

行为约定：openai 后端不可达时**本轮自动回退网页协议**（Harness 开关不变）；探测灯只读不写。Ollama 部署见 [02](02-ollama.md)，Hermes proxy 见 [03](03-hermes-opencode.md#14-hermes--proxy8645openai-兼容网关)。

## 治理看板

顶栏 `治理` 打开：

![治理看板](img/polychat-gov.png)

四块内容：**三桶账本**（自动轮 / 人工轮 / MCP 轮，只记账不封顶；每日上限 `pc.paceDailyCap` 可配、默认 null 不封死）、**供给统计**（缓存命中率、排队时长）、**站点健康**（连续失败 ≥3 次降权 10 分钟）、**封禁复盘**（禁言命中取证画像列表）。节奏闸间隔 6–12s 随机抖动，跨日账目自动作废。

## 下一步

- 零成本离线大脑：[02 · Ollama 本地部署](02-ollama.md)
- 挂进 Agent 平台：[03 · Hermes 与 OpenCode 对接](03-hermes-opencode.md)