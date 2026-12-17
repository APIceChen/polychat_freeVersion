# 03 · Hermes 与 OpenCode：基础操作 + 对接聚言 / Ollama / Qwen4

> 前置：聚言已启动且 MCP 服务已开启（[01 · 步骤 1](01-polychat.md#步骤-1--开启服务并取令牌)）· 已复制真实令牌 · 可选：Ollama 已起（[02](02-ollama.md)）。
> 实测版本：Hermes **0.19.0** · OpenCode **1.19.6** · 以下为历史环境样例，先核对版本、端口和已安装模型。
> 截图：`img/hermes-chat.png`、`img/hermes-models.png`、`img/hermes-mcp.png`、`img/opencode-session.png`、`img/opencode-models.png`。

## 0 · 先读安全约定

- 在 Hermes / OpenCode 里选 **`polychat-web`** 模型对话 = **真实发送**到聚言已接入的免费网页端站点（豆包 / 千问等），消耗额度、可能触发风控。演练请选 `demo` 相关工具或 Ollama 本地模型。
- MCP 工具中 `site_status` / `memory_search` / `memory_write` 不发送站点请求；`aggregate_ask` / `site_image_gen` 会真实发送。
- 两平台**都不热加载配置**：改 config / 轮换令牌后必须重启进程。

## 1 · Hermes（Nous Research）

### 1.1 安装与启动

```bash
npm install -g hermes-agent     # npm 包名实测存在；本机运行版本 0.19.0
hermes --version
hermes dashboard --no-open      # 启动 Dashboard，监听 127.0.0.1:9119
```

浏览器打开 `http://127.0.0.1:9119`：

![Hermes Dashboard · Chat](img/hermes-chat.png)

界面要点（对照截图）：左侧导航 `CHAT / SESSIONS / FILES / MODELS / LOGS / CRON / SKILLS / PLUGINS / MCP / … / CONFIG / KEYS`；Chat 页右上 **MODEL 选择器**（截图为 `polychat-web`，绿标 `live` 表示 provider 可达）；右栏 SESSIONS 列表可回看历史会话；主区为终端式对话流。

![Hermes Dashboard · Models](img/hermes-models.png)

Models 页列出当前 provider 与可用模型；`polychat-web` 出现在列表即供给挂载成功。

### 1.2 配置文件

路径：`%LOCALAPPDATA%\hermes\config.yaml`（即 `C:\Users\<用户>\AppData\Local\hermes\config.yaml`）。本机实测生效配置（令牌掩码）：

```yaml
model:
  provider: custom
  base_url: http://127.0.0.1:17322/v1     # 聚言 OpenAI 兼容供给
  default: polychat-web
  key_env: POLYCHAT_TOKEN
  api_key: <你的令牌>                      # 字面量优先于 key_env（见常见坑）
mcp_servers:
  polychat:
    url: http://127.0.0.1:17322/mcp
    headers:
      Authorization: Bearer <你的令牌>
    timeout: 300
    connect_timeout: 30
    skip_preflight: true
```

等价的 CLI 挂载方式（二选一）：

```bash
hermes mcp add polychat --url http://127.0.0.1:17322/mcp --auth header
```

### 1.3 Hermes ↔ MCP 挂载与验证

```bash
hermes mcp test polychat
# ✓ Connected (187ms) · 5 tools   ← 本机实测输出形状
```

Dashboard 的 MCP 页可见连接状态与工具清单：

![Hermes Dashboard · MCP](img/hermes-mcp.png)

验证清单：`hermes mcp test polychat` Connected 且 5 tools；MCP 页 polychat 在线；Chat 页 MODEL 选 `polychat-web` 时绿标 `live`。

### 1.4 Hermes ↔ proxy（8645，OpenAI 兼容网关）

Hermes 自带一个 OpenAI 兼容代理，可反过来当**聚言的大脑后端**。它依赖 OAuth 上游，先确认已登录再启动：

```bash
hermes proxy status       # 查看 nous / xai 是否 logged in
hermes auth add nous      # 未登录时先完成 Nous OAuth（或 hermes auth add xai）
hermes proxy start        # 前台常驻，监听 127.0.0.1:8645
curl -s http://127.0.0.1:8645/v1/models   # 代理自身可用性
```

聚言侧：`账号与同步 → 本地生态`，在下半「模型后端」展开「高级」，基地址填 `http://127.0.0.1:8645/v1`，再点「测试连接」应返回模型列表。聚言不再单独探测 8645——Hermes 不是必需依赖，只有把它当网关时才需要这一步；未登录或代理未启动时测试会失败，但不影响 Ollama 或其他后端。

> 端口实证：**9119 是 Dashboard 网关，不是 OpenAI API**；OpenAI 兼容口是 **8645**（`hermes proxy`）。旧资料里的 8642 在本版本不成立。`hermes proxy start` 未登录时的实际报错为 `Not logged into Nous Portal. Run 'hermes auth add nous' first.`

### 1.5 Hermes ↔ Ollama

`config.yaml` 的 `model.base_url` 改 `http://127.0.0.1:11434/v1`、`default: qwen3:8b`、`api_key: ollama`，重启 dashboard 即走本地 GPU（配置示例见 [02 · 步骤 5](02-ollama.md#步骤-5--接入-hermes--opencode可选)）。需要写代码时把 `default` 换成 `qwen2.5-coder:7b` 再重启。MCP 挂载不受影响，可同时保留。

Qwen4-35B（Strata 8080）在本示例中排在 Hermes 的 `fallback_providers` 首位，主模型失败时先试 Qwen4，再试 `qwen3:8b`；完整配置、启动和显存冲突说明见 [05 · Qwen4](05-qwen4-strata.md#5--hermes-对接)。改完 `config.yaml` 必须重启 dashboard，`hermes fallback list` 可验证顺序。

> 暂停 Qwen4（`strata launch --stop`）后，这个 fallback 会先等 8080 超时再落到 `qwen3:8b`。只是日常切回 Ollama 时，可临时把 Qwen4 从首位移除，避免每次多等一轮。

## 2 · OpenCode

### 2.1 安装与启动

```bash
npm install -g opencode-ai      # 实测 1.19.6
opencode web --port 41730 --hostname 127.0.0.1
```

浏览器打开 `http://127.0.0.1:41730`，进入项目会话页：

![OpenCode Web · 会话页](img/opencode-session.png)

界面要点：顶部项目 / 会话切换；中部对话流；输入框上方为**模型选择按钮**（渲染较晚，自动化操作需等待其出现）。

> **1.19.6 新版 Web 界面先选项目。** 首次打开左侧「项目」为空，此时左上角 `+`（新建会话）是空操作；必须先点「添加项目」选中一个文件夹，主区才会出现「新建会话」，再选模型开始对话。
>
> 目录选择器从用户主目录（`C:\Users\<用户>`）开始且只向下浏览，**不能切换盘符**。项目在 D 盘时，先在 PowerShell 建一个 junction，再在「添加项目」里选它：
>
> ```powershell
> cmd /c mklink /J "%USERPROFILE%\polychat" "D:\Projects\polychat"
> ```
>
> 不需要时用 `cmd /c rmdir "%USERPROFILE%\polychat"` 删除 junction。也可以直接在项目目录运行 `opencode`（TUI）或 `opencode run`，不受这个选择器限制。

### 2.2 配置文件

路径：`~/.config/opencode/opencode.json`（Windows：`C:\Users\<用户>\.config\opencode\opencode.json`）。完整的本机生效配置（`<你的令牌>` 换成聚言「账号与同步 → 生态接入」里复制的 48 位令牌）：

```json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "polychat": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "PolyChat 网页池",
      "options": {
        "baseURL": "http://127.0.0.1:17322/v1",
        "apiKey": "<你的令牌>"
      },
      "models": {
        "polychat-web": { "name": "polychat-web（免费网页模型池）", "tool_call": true }
      }
    }
  },
  "mcp": {
    "polychat": {
      "type": "remote",
      "url": "http://127.0.0.1:17322/mcp",
      "headers": { "Authorization": "Bearer <你的令牌>" }
    }
  }
}
```

要点：

- **两处令牌必须同一个当前令牌**：`provider.polychat.options.apiKey` 的裸令牌，与 `mcp.polychat.headers.Authorization` 的 `Bearer ` + 令牌。
- 本机单用户可直接把令牌写成字面量，避免环境变量漏设；不想明文时再改用 `"apiKey": "{env:POLYCHAT_TOKEN}"`，并在**启动服务的同一个终端**先 `export POLYCHAT_TOKEN=<令牌>`（Git Bash）或 `$env:POLYCHAT_TOKEN='<令牌>'`（PowerShell），**再**起 `opencode web`。新开终端、管理员窗口或已运行的进程都不会自动继承。
- 配置**只在进程启动时读取**：改完必须结束旧 `opencode web` 进程再重起，浏览器刷新不够。不确定是否已重起时，用 [§4.2](#42-改了配置仍-401先看进程是不是旧的) 的进程启动时间对比文件保存时间。
- MCP 用扁平 `mcp.polychat`；不要写 `mcp.servers` 或 `codemode`，1.19.6 的兼容层会把它们归并/丢弃。
- 界面的「管理模型」开关会把关闭项写进同一文件的 `disabled_providers` 数组。若下拉里整个「PolyChat 网页池」消失，先查有没有 `"disabled_providers": ["polychat"]`；删掉该项（或把开关打开）再重启。`opencode debug config` 能看到合并后的最终配置。
- `"tool_call": true` 必须加在模型项里，OpenCode 才会把 `Read/Bash/MCP` 等工具定义发给 `polychat-web`。PolyChat 会把网页模型输出翻译成 OpenAI `tool_calls`，工具仍由 OpenCode 执行；`/v1/models` 的 `capabilities.tools` 应为 `true`。
- 普通对话不希望进入工具协议时，可在请求头加 `X-Polychat-Prompt-Profile: chat`（或 body `polychat.prompt_profile:"chat"`）；`tools-auto` 允许网页模型直接给自然语言终答，不会强制 JSON 包装。
- 工具轮会按消息指纹复用同一网页会话（隐藏 Agent 会话，不占用你正在看的站点窗口），只追加新增的 assistant/tool 消息；首步、站点会话 ID 变化或修复轮次仍会新建。网页模型 JSON 不稳定时会修复一次，仍失败则降级为文本（`X-Polychat-Tool-Parse: failed`），Agent 可能中断。编码任务仍建议用 `qwen3-16k` 等本地工具模型兜底。
- OpenCode 的会话标题请求（`Generate a title for this conversation:`）由 PolyChat 本地即时生成短标题，不再发往网页模型，不会占用站点轮次，也不会把推理长句写成标题。

### 2.3 选模型与验证

点输入框上方模型按钮 → 下拉搜索框（placeholder `搜索模型`）输入 `polychat` → 命中「PolyChat 网页池」组：

![OpenCode Web · 模型下拉搜索 polychat](img/opencode-models.png)

验证清单：下拉能搜到 `polychat-web`；MCP 工具列表出现聚言 5 工具；用 `site_status` 类只读工具试调用成功。**不要**在验证阶段用 `polychat-web` 发聊天消息（真实发送）。

若选中 `polychat-web` 后对话直接显示「缺少或错误的 Bearer 令牌（PolyChat「生态接入」面板可复制/轮换）」，说明 OpenCode 进程里的 `provider.polychat.options.apiKey` 为空或已过期（常见于只用 `{env:POLYCHAT_TOKEN}` 但启动终端没设变量）。按 §2.2 填入当前令牌并重启 `opencode web`；聚言侧令牌可用 `curl -s http://127.0.0.1:17322/v1/models -H "Authorization: Bearer <令牌>"` 验证，返回模型列表即令牌正确。若两处都已更新仍 401，按 [§4.2](#42-改了配置仍-401先看进程是不是旧的) 核对旧进程是否真的结束。

验证网页池的 Agent 工具链（**仅在只连接 `demo` 演示站的实例上做**，避免真实站点发送）：

```bash
opencode run -m polychat/polychat-web --auto "Use the read tool to read package.json, then answer with the package name."
```

预期步骤：`read` 工具真实执行 → 工具结果回传 → 网页模型给出终答。若只是闲聊或网页模型反复不输出 JSON，会在 `X-Polychat-Tool-Parse` 看到 `failed`，换站点或改用 `qwen3-16k`。

命令行只读验证（不发送站点问答）：

```bash
opencode run -m ollama/qwen3-16k --auto "调用 polychat_site_status（空参数），用中文回答已连接站点数"
```

> 该历史环境的 Ollama 上下文是 **4096**，不是固定默认值；也可在[聚言中调整上下文](02-ollama.md#上下文大小ollama)。OpenCode 的系统提示加上 15 个工具定义会超出这个长度，模型会误报「没有 polychat_site_status 工具」。先派生一个 16K 上下文的模型再选它：

```text
# Modelfile
FROM qwen3:8b
PARAMETER num_ctx 16384
```

```bash
ollama create qwen3-16k -f Modelfile
```

并在 `opencode.json` 的 `provider.ollama.models` 里注册 `"qwen3-16k": { "name": "Qwen3 8B（16K 上下文）" }`。`qwen2.5-coder:7b` 同理也需要更大 `num_ctx` 才能稳定调用工具。

### 2.4 OpenCode ↔ Ollama

`provider` 段追加 `ollama` 组，三个基座（含 16K 上下文变体）都列进去，重启后在模型下拉搜 `qwen` 切换：

```json
"ollama": {
  "npm": "@ai-sdk/openai-compatible",
  "name": "Ollama 本地",
  "options": { "baseURL": "http://127.0.0.1:11434/v1", "apiKey": "ollama" },
  "models": {
    "qwen3:8b": { "name": "Qwen3 8B（主力对话）" },
    "qwen2.5-coder:7b": { "name": "Qwen2.5-Coder 7B（写代码）" },
    "qwen3-16k": { "name": "Qwen3 8B（16K 上下文，MCP 工具推荐）" }
  }
}
```

写代码会话选 `qwen2.5-coder:7b`；日常解释、方案讨论选 `qwen3:8b`。两者在 8GB 显存上不常驻并存，切换时 Ollama 自动换载。详细内存与切换说明见 [02 · 步骤 3](02-ollama.md#步骤-3--拉取并试跑基座模型)。

Qwen4-35B 作为第三个 provider `strata` 接入 8080，不覆盖 `polychat` / `ollama`；配置片段与验证见 [05 · OpenCode](05-qwen4-strata.md#6--opencode-对接)。`opencode models` 应同时列出：

```text
strata/qwen4-35b-a3b-custom-qwen4-compact
ollama/qwen3:8b
ollama/qwen2.5-coder:7b
polychat/polychat-web
```

暂停 Qwen4 后 `strata/...` 仍会留在列表里，但选中它会连接失败；改用 `ollama/*` 或 `polychat-web` 即可。

## 3 · 对接矩阵（谁供给谁）

| 供给方 → 消费方 | 通道 | 配置落点 | 实测 |
| --- | --- | --- | --- |
| 聚言 → Hermes | MCP 工具 | `config.yaml · mcp_servers.polychat` | ✓ `hermes mcp test` Connected 5 tools |
| 聚言 → Hermes | 模型池 `polychat-web` | `config.yaml · model.base_url=/v1` | ✓ Models 页可见、Chat live |
| 聚言 → OpenCode | MCP 工具 | `opencode.json · mcp.polychat` | ✓ 工具列表可见 |
| 聚言 → OpenCode | 模型池 `polychat-web` | `opencode.json · provider.polychat` | ✓ 下拉搜索命中 |
| Ollama → 聚言 | 大脑后端 openai 模式 | 账号与同步 · 基地址 `11434/v1` | ✓ Harness `[tool, final]`（qwen3:8b） |
| Hermes proxy → 聚言 | 大脑后端 openai 模式 | 高级 · 基地址 `8645/v1` | 可选；需 OAuth + proxy 常驻，用「测试连接」验证 |
| Ollama → OpenCode | 本地基座 `qwen3:8b` / `qwen2.5-coder:7b` | `opencode.json · provider.ollama` | ✓ 网页端重启后下拉可选 |
| Ollama → Hermes | 本地基座（失败回退） | `config.yaml · fallback_providers` | ✓ `hermes fallback list` 显示 qwen3:8b |
| Qwen4/Strata → 聚言 | 大脑后端 openai 模式 | 账号与同步 · Qwen4 35B 预设 | ✓ 基地址 `8080/v1`，中文短答通过 |
| Qwen4/Strata → Hermes | fallback 首位 | `config.yaml · fallback_providers` | ✓ `hermes fallback list` 显示 Qwen4 → qwen3:8b |
| Qwen4/Strata → OpenCode | provider `strata` | `opencode.json · provider.strata` | ✓ `opencode models` 命中 |

<a id="4-令牌轮换与客户端重启"></a>

## 4 · 令牌轮换与客户端重启

聚言 `账号与同步 → 本机服务 → 令牌 → 轮换` 之后，旧令牌立即失效，弹层提示「令牌已轮换：客户端配置需同步更新」，各客户端下一次请求会得到 401。令牌只保存在本机加密档案里，事后回到这一层 `显示` / `复制` 即可，**不要**从日志、旧配置或截图里猜：

![账号与同步 · 本机服务：令牌显示、复制与轮换](img/polychat-acct-mcp.png)

### 4.1 按序恢复

1. 聚言弹层 `显示` → `复制` 新令牌（48 位）。PolyChat 本体不需要重启，轮换即时生效。
2. Hermes：更新 `config.yaml` 的 `model.api_key` 与 `mcp_servers.polychat.headers.Authorization` 两处。
3. OpenCode：同时更新 `opencode.json` 的 `provider.polychat.options.apiKey`（裸令牌）与 `mcp.polychat.headers.Authorization`（`Bearer ` + 令牌）；若用 `{env:POLYCHAT_TOKEN}`，还要在启动终端更新该环境变量。模型项里的 `"tool_call": true` 不要丢。
4. Open WebUI：配置**持久化**在 `%LOCALAPPDATA%\open-webui-data\webui.db`，仅改启动环境 `OPENAI_API_KEYS` 不会覆盖已有 DB。到 Open WebUI「管理员设置 → Connections → OpenAI API」把 Key 换成新令牌；或停服后把 `config` 表 `openai.api_keys` 写成新令牌再启动。
5. **结束旧进程再启动**（不热加载）：关掉旧 `hermes dashboard` / `opencode web` / `open-webui serve` 后，分别按 §1.1、§2.1 与 [04 · Open WebUI](04-local-models.md) 的启动命令重起。OpenCode 只在进程启动时读配置，密钥保存在进程内存里；只保存文件、刷新浏览器或重开标签页都不会换 Key，页面仍会 401。
6. 验证：
   - `hermes mcp test polychat` → Connected、5 tools。
   - `/v1/models` 用新令牌返回 200 与 `polychat-web`；MCP `tools/list` 返回 5 工具；旧令牌两者都是 401。
   - Open WebUI 刷新后模型下拉重新出现 `polychat-web`。

```bash
# /v1 与 MCP 各验一次；<新令牌> 替换为刚复制的值
curl -s -o /dev/null -w '/v1/models %{http_code}\n' \
  http://127.0.0.1:17322/v1/models \
  -H "Authorization: Bearer <新令牌>"

curl -s http://127.0.0.1:17322/mcp \
  -H "Authorization: Bearer <新令牌>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

### 4.2 改了配置仍 401：先看进程是不是旧的

OpenCode 的 401 来自 `/v1` 请求，与 MCP 是否 `connected` 是两条独立链路：

- **对话 401、MCP 工具正常** → 只改了 `mcp.polychat.headers.Authorization`，漏了 `provider.polychat.options.apiKey`。
- **对话正常、MCP 连不上** → 只改了 `apiKey`，漏了 MCP header。
- **两处都改了仍 401** → 基本是旧进程还在用启动时读到的旧 Key。

对比进程启动时间与配置文件保存时间，启动时间更早就是没重启：

```powershell
Get-NetTCPConnection -LocalPort 41730 -State Listen |
  ForEach-Object { (Get-Process -Id $_.OwningProcess).StartTime }
(Get-Item "$env:USERPROFILE\.config\opencode\opencode.json").LastWriteTime
```

确认后回到启动 `opencode web` 的终端按 `Ctrl+C`，重新执行 §2.1 的启动命令。若端口被多个残留进程占用，逐个结束后再启动；仅重启浏览器无效。

> 实测（2026-12-12）：轮换后 OpenCode 对话 401，旧令牌请求 `/v1/models` 与 `/mcp` 也都是 401；把同一枚新令牌写入 `apiKey` 与 MCP header 并重启进程后，两者恢复 200。仅更新文件不重启时 401 持续存在，且 OpenCode 进程启动时间早于配置保存时间，可按上面的时间对比直接判定。

## 5 · 常见坑

| 症状 | 原因与处置 |
| --- | --- |
| Hermes 401 / 模型不可达 | `api_key` 字面量**优先于** `key_env`：只改环境变量不改字面量无效；两处令牌都要更新 |
| 改配置不生效 | 两平台均不热加载；重启进程 |
| 把 9119 当 OpenAI API | 9119 是 Dashboard；OpenAI 兼容口是 `hermes proxy` 的 8645 |
| Hermes proxy 8645 连接失败 | 8645 没监听：`hermes proxy status` 未登录时先 `hermes auth add nous`（或 `xai`），再 `hermes proxy start` 前台常驻；Dashboard 9119 正常不代表 8645 在跑。聚言不再自动探测 8645，需在模型后端「测试连接」手动验证 |
| OpenCode 下拉无 polychat / 整个「PolyChat 网页池」消失 | 常见是「管理模型」把该 provider 关掉，`opencode.json` 里被写入 `"disabled_providers": ["polychat"]`；删掉该项（或重新打开开关）并重启。其次查 `provider.polychat` 是否写入 |
| 对话报「缺少或错误的 Bearer 令牌」 | `provider.polychat.options.apiKey` 为空、旧令牌，或 `{env:POLYCHAT_TOKEN}` 在启动终端没设。填当前令牌后用 `curl http://127.0.0.1:17322/v1/models -H "Authorization: Bearer <令牌>"` 验证，再重启 `opencode web` |
| 轮换后 MCP 工具正常，但一对话就 401 | 只同步了 MCP header，没改 `/v1` 的 `provider.polychat.options.apiKey`；两处是独立校验，必须同时换成同一枚新令牌 |
| 轮换后两处都改了还是 401 | 旧 `opencode web` 进程未结束，仍在用启动时的旧 Key。按 §4.2 对比进程启动时间与文件保存时间，停掉旧进程再启动；刷新浏览器无效 |
| OpenCode 显示 MCP `connected`，模型却说没有 `polychat_site_status` | Ollama 默认 `num_ctx=4096`，系统提示 + 工具定义被截断。用 `ollama create qwen3-16k`（`PARAMETER num_ctx 16384`）并在 OpenCode 注册该模型后重试；`ollama ps` 可确认驻留模型的 `context_length` |
| MCP 只读工具报「渲染进程应答超时（15s）」 | 聚言渲染层还没注册任务监听（常见于改了前端脚本但只热启了服务端）。重载聚言窗口或重启应用后再调；`site_status` 正常应秒回 |
| Open WebUI 下拉无 `polychat-web` | OpenAI 连接 401：DB 里的 `openai.api_keys` 还是旧令牌。到管理员设置 → Connections 更新 Key，或停服改 `openai.api_keys` 后重启；只改启动环境变量不会覆盖已有 DB |
| 自动化点不开 OpenCode 模型下拉 | 按钮渲染晚需等待；合成 `.click()` 无效，需真实鼠标事件（CDP `Input.dispatchMouseEvent`） |
| 一对话就消耗网页额度 | 默认模型是 `polychat-web`（真实发送）；演练切 Ollama 模型或只用只读 MCP 工具 |
| 站点被禁言后调用失败 | 聚言硬拦截受限站（治理看板有取证画像）；等到期自动解除，勿绕过 |

## 6 · 本机多平台联动（一键启动）

仓库根目录提供两个等价入口，按需任选：

```bat
启动本地服务.bat
```

```powershell
powershell -ExecutionPolicy Bypass -File 启动本地服务.ps1
```

脚本会检测端口并补齐未启动的服务（Ollama / Open WebUI / Hermes / OpenCode）；脚本优先读取 OpenCode 已有 MCP 配置中的聚言令牌，缺省时取环境变量 `POLYCHAT_TOKEN`，不会从聚言实时获取轮换后的令牌。Open WebUI 的 Key 持久化在 `webui.db`，脚本只在首次初始化时注入，已有数据库需在管理员设置里更新。

启动后的访问地址：

| 平台 | 地址 | 说明 |
| --- | --- | --- |
| 聚言 PolyChat | 桌面窗口（`启动源码开发版.bat` / `启动已安装版.bat`） | 本体；MCP / `/v1` 端口随本体启动 |
| Ollama Chat UI（Open WebUI） | <http://127.0.0.1:3000> | 图形化聊天；脚本设置 `WEBUI_AUTH=false`，仅限可信本机 |
| Hermes Dashboard | <http://127.0.0.1:9119> | 主模型走聚言 `polychat-web`，失败先回退 Qwen4，再回退 `qwen3:8b` |
| OpenCode Web | <http://127.0.0.1:41730> | 模型下拉同时有 `polychat/polychat-web`、多个 `ollama/*` 与 `strata/Qwen4` |
| Ollama API | <http://127.0.0.1:11434> | 原生 API；`ollama ps` 可看驻留模型 |
| Qwen4 Strata | <http://127.0.0.1:8080/v1> | 模型名 `qwen4-35b-a3b-custom-qwen4-compact`；与 Ollama 8B 不同时驻留 |
| 聚言 MCP | <http://127.0.0.1:17322/mcp> | 5 个工具；Hermes / OpenCode 已挂载 |
| 聚言 OpenAI 供给 | <http://127.0.0.1:17322/v1> | 模型名 `polychat-web`；Open WebUI 已作为 OpenAI 连接接入 |

联动关系：聚言是中枢（MCP 工具 + 网页模型池供给）；Hermes 主用聚言，失败先 Qwen4、再 Ollama；OpenCode 同时挂了聚言、Ollama 与 Qwen4；Open WebUI 里既能直接聊 Ollama 的 `qwen3:8b` / `qwen2.5-coder:7b`，也能选 `polychat-web`。Qwen4 的 8080 是独立 Strata 服务，不随本脚本启动，也不与 Ollama 8B 同时驻留。各平台的完整字段、Open WebUI 环境变量与验证命令见 [04 · 本地模型配置](04-local-models.md)，Qwen4 见 [05](05-qwen4-strata.md)。聚言令牌轮换后，按 §4 同步 Hermes、OpenCode，并在 Open WebUI 管理设置（或 `webui.db` 的 `openai.api_keys`）更新 Key，再重启对应服务。

Open WebUI 打开后的模型下拉实测同时列出聚言供给与两个本地基座：

![Open WebUI 模型下拉：聚言 polychat-web 与本地基座同列](img/openwebui-models.png)

## 返回

- [README · 文档地图](README.md) · [01 · 聚言本体与 MCP](01-polychat.md) · [02 · Ollama](02-ollama.md) · [04 · 本地模型总览](04-local-models.md) · [05 · Qwen4 / Strata](05-qwen4-strata.md)