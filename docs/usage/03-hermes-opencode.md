# 03 · Hermes 与 OpenCode：基础操作 + 对接聚言 / Ollama / Qwen4

> 前置：聚言已启动且 MCP 服务已开启（[01 · 步骤 1](01-polychat.md#步骤-1--开启服务并取令牌)）· 已复制真实令牌 · 可选：Ollama 已起（[02](02-ollama.md)）。
> 实测版本：Hermes **0.19.0** · OpenCode **1.19.6** · 本篇全部配置与验证命令均在本机实测通过。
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

聚言侧：`账号与同步 → 模型后端` 展开「高级」，基地址填 `http://127.0.0.1:8645/v1`，再点「测试连接」应返回模型列表。聚言不再单独探测 8645——Hermes 不是必需依赖，只有把它当网关时才需要这一步；未登录或代理未启动时测试会失败，但不影响 Ollama 或其他后端。

> 端口实证：**9119 是 Dashboard 网关，不是 OpenAI API**；OpenAI 兼容口是 **8645**（`hermes proxy`）。旧资料里的 8642 在本版本不成立。`hermes proxy start` 未登录时的实际报错为 `Not logged into Nous Portal. Run 'hermes auth add nous' first.`

### 1.5 Hermes ↔ Ollama

`config.yaml` 的 `model.base_url` 改 `http://127.0.0.1:11434/v1`、`default: qwen3:8b`、`api_key: ollama`，重启 dashboard 即走本地 GPU（配置示例见 [02 · 步骤 5](02-ollama.md#步骤-5--接入-hermes--opencode可选)）。需要写代码时把 `default` 换成 `qwen2.5-coder:7b` 再重启。MCP 挂载不受影响，可同时保留。

Qwen4-35B（Strata 8080）已加入 Hermes 的 `fallback_providers` 首位，主模型失败时先试 Qwen4，再试 `qwen3:8b`；完整配置、启动和显存冲突说明见 [05 · Qwen4](05-qwen4-strata.md#5--hermes-对接)。改完 `config.yaml` 必须重启 dashboard，`hermes fallback list` 可验证顺序。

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

### 2.2 配置文件

路径：`~/.config/opencode/opencode.json`（Windows：`C:\Users\<用户>\.config\opencode\opencode.json`）。本机实测生效配置（令牌掩码）：

```json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "polychat": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "PolyChat 网页池",
      "options": {
        "baseURL": "http://127.0.0.1:17322/v1",
        "apiKey": "{env:POLYCHAT_TOKEN}"
      },
      "models": {
        "polychat-web": { "name": "polychat-web（免费网页模型池）" }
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

`apiKey` 走环境变量：启动服务的终端必须先 `export POLYCHAT_TOKEN=<你的令牌>`（Git Bash）或 `$env:POLYCHAT_TOKEN='<你的令牌>'`（PowerShell），**再**起 `opencode web`。

### 2.3 选模型与验证

点输入框上方模型按钮 → 下拉搜索框（placeholder `搜索模型`）输入 `polychat` → 命中「PolyChat 网页池」组：

![OpenCode Web · 模型下拉搜索 polychat](img/opencode-models.png)

验证清单：下拉能搜到 `polychat-web`；MCP 工具列表出现聚言 5 工具；用 `site_status` 类只读工具试调用成功。**不要**在验证阶段用 `polychat-web` 发聊天消息（真实发送）。

### 2.4 OpenCode ↔ Ollama

`provider` 段追加 `ollama` 组，两个基座都列进去，重启后在模型下拉搜 `qwen` 切换：

```json
"ollama": {
  "npm": "@ai-sdk/openai-compatible",
  "name": "Ollama 本地",
  "options": { "baseURL": "http://127.0.0.1:11434/v1", "apiKey": "ollama" },
  "models": {
    "qwen3:8b": { "name": "Qwen3 8B（主力对话）" },
    "qwen2.5-coder:7b": { "name": "Qwen2.5-Coder 7B（写代码）" }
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

## 4 · 令牌轮换与客户端重启

聚言 `账号与同步 → 本机服务 → 令牌 → 轮换` 之后，旧令牌立即 401。令牌的显示 / 复制 / 轮换都在这一层：

![账号与同步 · 本机服务：令牌显示、复制与轮换](img/polychat-acct-mcp.png)

按序执行：

1. 聚言弹层 `显示` → `复制` 新令牌。
2. Hermes：更新 `config.yaml` 的 `model.api_key` 与 `mcp_servers.polychat.headers.Authorization` 两处。
3. OpenCode：更新 `opencode.json · mcp.polychat.headers.Authorization`；启动终端更新 `POLYCHAT_TOKEN` 环境变量。
4. Open WebUI：配置**持久化**在 `%LOCALAPPDATA%\open-webui-data\webui.db`，仅改启动环境 `OPENAI_API_KEYS` 不会覆盖已有 DB。到 Open WebUI「管理员设置 → Connections → OpenAI API」把 Key 换成新令牌；或停服后把 `config` 表 `openai.api_keys` 写成新令牌再启动。
5. **重启相关服务**（不热加载）：结束旧 `hermes dashboard` / `opencode web` / `open-webui serve` 进程后按 §1.1 / §2.1 / §6 重起。
6. 验证：`hermes mcp test polychat` Connected；`curl -s http://127.0.0.1:17322/mcp -H "Authorization: Bearer <新令牌>" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'` 返回 5 工具；旧令牌同请求 401。Open WebUI 刷新后模型下拉应重新出现 `polychat-web`。

## 5 · 常见坑

| 症状 | 原因与处置 |
| --- | --- |
| Hermes 401 / 模型不可达 | `api_key` 字面量**优先于** `key_env`：只改环境变量不改字面量无效；两处令牌都要更新 |
| 改配置不生效 | 两平台均不热加载；重启进程 |
| 把 9119 当 OpenAI API | 9119 是 Dashboard；OpenAI 兼容口是 `hermes proxy` 的 8645 |
| Hermes proxy 8645 连接失败 | 8645 没监听：`hermes proxy status` 未登录时先 `hermes auth add nous`（或 `xai`），再 `hermes proxy start` 前台常驻；Dashboard 9119 正常不代表 8645 在跑。聚言不再自动探测 8645，需在模型后端「测试连接」手动验证 |
| OpenCode 下拉无 polychat | 服务启动终端缺 `POLYCHAT_TOKEN`；或配置后未重启；下拉搜索框输入 `polychat` 过滤 |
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

脚本会检测端口并补齐未启动的服务（Ollama / Open WebUI / Hermes / OpenCode）；OpenCode 从聚言配置读取当前令牌。Open WebUI 的 Key 持久化在 `webui.db`，脚本只在首次初始化时注入，已有数据库需在管理员设置里更新。

启动后的访问地址：

| 平台 | 地址 | 说明 |
| --- | --- | --- |
| 聚言 PolyChat | 桌面窗口（`启动源码开发版.bat` / `启动已安装版.bat`） | 本体；MCP / `/v1` 端口随本体启动 |
| Ollama Chat UI（Open WebUI） | <http://127.0.0.1:3000> | 图形化聊天；首次打开创建本地管理员 |
| Hermes Dashboard | <http://127.0.0.1:9119> | 主模型走聚言 `polychat-web`，失败先回退 Qwen4，再回退 `qwen3:8b` |
| OpenCode Web | <http://127.0.0.1:41730> | 模型下拉同时有 `polychat/polychat-web`、两个 `ollama/*` 与 `strata/Qwen4` |
| Ollama API | <http://127.0.0.1:11434> | 原生 API；`ollama ps` 可看驻留模型 |
| Qwen4 Strata | <http://127.0.0.1:8080/v1> | 模型名 `qwen4-35b-a3b-custom-qwen4-compact`；与 Ollama 8B 不同时驻留 |
| 聚言 MCP | <http://127.0.0.1:17322/mcp> | 5 个工具；Hermes / OpenCode 已挂载 |
| 聚言 OpenAI 供给 | <http://127.0.0.1:17322/v1> | 模型名 `polychat-web`；Open WebUI 已作为 OpenAI 连接接入 |

联动关系：聚言是中枢（MCP 工具 + 网页模型池供给）；Hermes 主用聚言，失败先 Qwen4、再 Ollama；OpenCode 同时挂了聚言、Ollama 与 Qwen4；Open WebUI 里既能直接聊 Ollama 的 `qwen3:8b` / `qwen2.5-coder:7b`，也能选 `polychat-web`。Qwen4 的 8080 是独立 Strata 服务，不随本脚本启动，也不与 Ollama 8B 同时驻留。各平台的完整字段、Open WebUI 环境变量与验证命令见 [04 · 本地模型配置](04-local-models.md)，Qwen4 见 [05](05-qwen4-strata.md)。聚言令牌轮换后，按 §4 同步 Hermes、OpenCode，并在 Open WebUI 管理设置（或 `webui.db` 的 `openai.api_keys`）更新 Key，再重启对应服务。

Open WebUI 打开后的模型下拉实测同时列出聚言供给与两个本地基座：

![Open WebUI 模型下拉：聚言 polychat-web 与本地基座同列](img/openwebui-models.png)

## 返回

- [README · 文档地图](README.md) · [01 · 聚言本体与 MCP](01-polychat.md) · [02 · Ollama](02-ollama.md) · [04 · 本地模型总览](04-local-models.md) · [05 · Qwen4 / Strata](05-qwen4-strata.md)