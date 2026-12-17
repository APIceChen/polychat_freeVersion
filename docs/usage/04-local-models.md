# 04 · 本地模型配置总览（Ollama / Qwen4 · Open WebUI · 聚言 / Hermes / OpenCode）

> 前置：已按 [02 · Ollama](02-ollama.md) 安装 Ollama，并拉取 `qwen3:8b`、`qwen2.5-coder:7b`。
> 本篇讲 **Ollama 系**的配置与联动：谁连谁、字段填什么、怎么验证、令牌轮换后改哪里。安装与显存验证见 [02](02-ollama.md)；Qwen4-35B（Strata 8080）是另一条独立链路，安装、启动与对接见 [05](05-qwen4-strata.md)。
> 实测环境：Ollama 0.33.3 · Open WebUI 0.13.5 · 聚言 brain=openai/11434 · Hermes 0.19.0 · OpenCode 1.19.6 · Strata 0.2.28 · RTX 5060 8GB。

## 1 · 链路总览

```text
                    ┌──────────────── 聚言 PolyChat ────────────────┐
                    │ 本地大脑 / Harness：qwen3:8b（或 Coder 7B）   │
   Ollama 11434 ◄───┤ MCP 17322（5 工具）                          │
      ▲   ▲         │ /v1 17322（模型名 polychat-web）              │
      │   │         └───────────────┬──────────────────────────────┘
      │   │                         │ OpenAI 兼容连接
      │   └──── Open WebUI 3000 ────┘
      │              │
      │              └── 直接聊 qwen3:8b / qwen2.5-coder:7b
      ├──── Hermes 9119：主模型 polychat-web，失败回退 qwen3:8b
      └──── OpenCode 41730：provider = polychat + ollama
```

另一条独立链路（可选，需先停 Ollama 8B）：

```text
Qwen4-35B / Strata 8080 ──► 聚言（Qwen4 预设）· Hermes（fallback 首位）· OpenCode（strata）· Open WebUI（第二个 OpenAI 连接）
```

一句话：**Ollama 提供本地 GPU 推理；聚言是中枢（本地大脑 + MCP / OpenAI 供给）；Hermes、OpenCode、Open WebUI 都是消费方。** Qwen4-35B 不在 Ollama 池里，而是由 Strata 在 8080 单独供给。

## 2 · 两套本地基座

| 角色 | 模型 | 实测显存 | 适用 |
| --- | --- | --- | --- |
| 主力对话 | `qwen3:8b` | 5.6GB · 100% GPU | 问答、写作、翻译、资料整理；默认带思考 |
| 写代码 | `qwen2.5-coder:7b` | 4.7GB · 100% GPU | 代码生成、审查、重构 |
| 轻量备用 | `qwen2.5:3b` | 2.4GB · 100% GPU | 低显存机器；速度最快 |

8GB 显存**一次只驻留一个 8B 级模型**：切换基座后 Ollama 会卸载旧模型、加载新模型。冷启动 Qwen3 短问实测约 40 秒（加载 + 思考），温热后约 4 秒；Harness 一轮工具循环约 13 秒；Coder 代码短答约 7 秒。用 `ollama ps` 看当前驻留模型与剩余驻留时间。

> 8GB 是总显存，桌面合成器、浏览器、壁纸引擎等会先占用。若 `nvidia-smi` 只剩约 4GB，Qwen3 8B 需要一次分配约 4.6GiB，会直接 OOM（`cudaMalloc failed: out of memory`）；Coder 7B 约需 4.1GiB，也可能差一点。关闭占显存程序后重试，或临时改用 `qwen2.5:3b`。

> Qwen4-35B 不在这张表里：它由 Strata 独立服务提供（`8080/v1`），启动后约占 7.6GB 显存，不能再同时驻留 Ollama 8B/Coder。切换方法见 [05](05-qwen4-strata.md)。

## 3 · 启动顺序与访问地址

推荐在聚言「账号与同步 → 本地生态」逐项启动。界面「全部启动」只含 Ollama、OpenCode、Hermes。源码用户也可单独运行根目录脚本（还会启动 Open WebUI，不启动 Strata 或聚言本身）：

```bat
启动本地服务.bat
```

等价 PowerShell：

```powershell
powershell -ExecutionPolicy Bypass -File 启动本地服务.ps1
```

脚本会检测端口，缺哪个补哪个；脚本先从 OpenCode 已有 MCP 配置取令牌，缺省时用 `POLYCHAT_TOKEN`，不是从聚言实时获取。Open WebUI 的 Key 持久化在 `webui.db`，脚本只在首次初始化时注入，已有数据库需在管理设置里更新；已有服务不会重复启动。

| 平台 | 地址 | 说明 |
| --- | --- | --- |
| Ollama API | <http://127.0.0.1:11434> | 原生 API；OpenAI 兼容面为 `/v1` |
| Open WebUI（Ollama 图形界面） | <http://127.0.0.1:3000> | 按实际认证设置进入，不要对外开放 |
| Hermes Dashboard | <http://127.0.0.1:9119> | Chat / Models / MCP 页 |
| OpenCode Web | <http://127.0.0.1:41730> | 模型下拉含聚言、Ollama 与 Qwen4 |
| Qwen4 Strata（可选） | <http://127.0.0.1:8080/v1> | 独立进程，不随一键脚本启动；见 [05](05-qwen4-strata.md) |
| 聚言 MCP | <http://127.0.0.1:17322/mcp> | Bearer 令牌鉴权；5 工具 |
| 聚言 OpenAI 供给 | <http://127.0.0.1:17322/v1> | 模型名 `polychat-web` |

确认所有服务只监听 `127.0.0.1`，不要改成 `0.0.0.0` 暴露到局域网。

## 4 · 聚言：本地大脑配置

入口：顶栏 `账号与同步` → 顶部「运行状态」+「本地生态」卡片（服务列表在上，模型后端在下）。

![聚言本地生态：服务与模型后端](img/polychat-acct-brain.png)

| 区域 | 填写 / 操作 |
| --- | --- |
| 运行状态 | 四块：MCP 服务、OpenAI 供给、本地模型、当前大脑；点块展开对应卡片 |
| 本地服务 | 先启动 Ollama（Qwen3 / Coder）或 Strata（Qwen4）；预设卡显示对应引擎状态 |
| 模式 | `OpenAI 兼容（本地 / 网关 / 自备 Key）` |
| 预设 | 点 `Qwen3 8B`（主力）、`Coder 7B`（写代码）或 `Qwen4 35B`（Strata）自动填模型与本机地址 |
| 测试连接 | 请求当前 `baseURL/models`，显示模型列表与耗时；Ollama 正常约几毫秒 |
| 高级 | Ollama 基地址 `http://127.0.0.1:11434/v1`；Qwen4 为 `http://127.0.0.1:8080/v1`；Key 本地可留空 |
| 上下文 | Ollama 行齿轮选 `上下文`，启动时注入 `OLLAMA_CONTEXT_LENGTH`；已运行需停止再启动；模型自带 `num_ctx` 优先 |

快捷操作：

- 预设卡当前生效项高亮；右键 `本地大脑` 标签也可直接切换模型（当前项带 ✓）。
- 未勾选任何站点且已配置可达后端时，聚合发送会自动交给本地大脑：Harness 关 = 普通回答卡；Harness 开 = 原生 tool-calling 步骤轨。
- Harness 不新增组合工具：环境快照会带 `Python：<版本>`。读 PDF/二进制、数据处理、网络等任务，模型用现有 `fs.write` 写 `.py` + `shell.exec python` 自己实现（`fs.read` 拒读二进制）；缺库 `pip install` 需批准；常用脚本留在工作区复用。
- [工作区原型](../releases/unreleased.md)：Harness 开启时会尝试将二进制附件（PDF/图片等）登记到 FileStore（工作区 `.pc-files/<id>/<文件名>`），本轮目标注入 `pcfile://<id> (相对路径, mime, 大小)`；引用本身不会提取正文；能否解析取决于工具、文件和授权。文本附件仍直接内联。
- 执行分级：网页站点大脑优先用站点自带容器/在线执行产出文件，由 Harness 协助下载，但仍可能请求本机工具；本地模型大脑在本机执行，当前为 **L0+批准闸门+工作区约定**（非 OS 强制隔离），目标 L1（OS 原生沙箱）列路线图。Windows 无 seccomp/Landlock，真 L1 需 AppContainer/受限令牌 native 或容器，未内置。
- 想让它和已勾选站点并列回答：左下 `链接窗口` → 本地大脑卡 → 勾选 **参与聚合**；底部摘要会显示 `大脑 xxx · 参与`。
- 配置存于本机 `pc.brain`；Key 另存于主进程管理的档案，不进 localStorage；系统加密不可用或失败时会回退明文。
- 不再单独探测 Hermes 8645：它不是必需依赖；只有把 Hermes proxy 当网关时才在「高级」里填地址并用「测试连接」验证。

验证：在 `本地大脑` 标签发一句短问能收到回复；Harness 开时问"用 sys.info 查看本机信息并总结"，步骤轨应出现 `sys.info` 工具步骤并收敛终答（实测 `[tool, final]`）。

本地大脑独立窗口不依赖「链接窗口」里的任何站点，模型选 `qwen3:8b` 时状态行显示「就绪」与 `http://127.0.0.1:11434/v1`：

![本地大脑独立窗口：qwen3:8b 本机回复，无需选择站点](img/polychat-brain-window.png)

## 5 · Hermes：主用聚言 + Ollama 回退

配置：`%LOCALAPPDATA%\hermes\config.yaml`。

![Hermes Models 页](img/hermes-models.png)

```yaml
model:
  provider: custom
  base_url: http://127.0.0.1:17322/v1
  default: polychat-web
  key_env: POLYCHAT_TOKEN
  api_key: <聚言令牌>          # 字面量优先于 key_env；两处都要同步

fallback_providers:
  - provider: custom
    model: qwen3:8b
    base_url: http://127.0.0.1:11434/v1
    api_key: ollama

mcp_servers:
  polychat:
    url: http://127.0.0.1:17322/mcp
    headers:
      Authorization: Bearer <聚言令牌>
    timeout: 300
    connect_timeout: 30
    skip_preflight: true
```

> 已装 Qwen4 时，可把下面这条放在 `fallback_providers` **首位**，形成「Qwen4 → qwen3:8b」两级回退；未启动 8080 时该项会先超时，不想等就放第二位或暂时删掉：
>
> ```yaml
> - provider: custom
>   model: qwen4-35b-a3b-custom-qwen4-compact
>   base_url: http://127.0.0.1:8080/v1
>   api_key: local
> ```
>
> 完整示例与显存冲突见 [05 · Hermes 对接](05-qwen4-strata.md#5--hermes-对接)。

MCP 页应显示 `polychat` 已连接、工具数为 5：

![Hermes MCP 页：polychat 已连接 5 tools](img/hermes-mcp.png)

改完**重启 dashboard**（不热加载）。启动：

```bash
hermes dashboard --no-open
# 打开 http://127.0.0.1:9119
```

验证：

```bash
hermes mcp test polychat     # Connected，5 tools
hermes fallback list         # 主 polychat-web；回退 qwen3:8b @ 11434/v1
```

如果想让 Hermes **完全本地**（不走网页模型池），把 `model.base_url` 改成 `http://127.0.0.1:11434/v1`、`default` 改成 `qwen3:8b`、`api_key` 改成 `ollama`，再重启；MCP 挂载不受影响。

## 6 · OpenCode：聚言 + Ollama（+ 可选 Qwen4）

配置：`~/.config/opencode/opencode.json`（Windows 为 `C:\Users\<用户>\.config\opencode\opencode.json`）。

![OpenCode 模型下拉](img/opencode-models.png)

```json
{
  "provider": {
    "polychat": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "PolyChat 网页池",
      "options": {
        "baseURL": "http://127.0.0.1:17322/v1",
        "apiKey": "{env:POLYCHAT_TOKEN}"
      },
      "models": { "polychat-web": { "name": "polychat-web（免费网页模型池）", "tool_call": true } }
    },
    "ollama": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Ollama 本地",
      "options": { "baseURL": "http://127.0.0.1:11434/v1", "apiKey": "ollama" },
      "models": {
        "qwen3:8b": { "name": "Qwen3 8B（主力对话）" },
        "qwen2.5-coder:7b": { "name": "Qwen2.5-Coder 7B（写代码）" }
      }
    }
  }
}
```

启动前必须在**同一个终端**设置环境变量，否则 `polychat` provider 的 `{env:POLYCHAT_TOKEN}` 为空，对话会报「缺少或错误的 Bearer 令牌」：

```powershell
$env:POLYCHAT_TOKEN = '<聚言令牌>'
opencode web --port 41730 --hostname 127.0.0.1
```

本机单用户也可以直接把令牌写成字面量（`"apiKey": "<聚言令牌>"`），省掉环境变量漏设这一类问题。模型项的 `"tool_call": true` 不要删，OpenCode 靠它把工具定义发给 `polychat-web`。

OpenCode 同时挂聚言 MCP 时，还要加 `mcp.polychat` 的 `Authorization: Bearer <聚言令牌>`（完整配置见 [03 · 2.2](03-hermes-opencode.md#22-配置文件)）。注意 `/v1` 与 MCP 是两处独立校验：轮换令牌后只改一处，会出现「对话正常但 MCP 连不上」或反过来的单边 401；改完必须重启 `opencode web`。

如果同时接了 Qwen4，在 `provider` 下再追加一份（与上面两个并列，不要覆盖）：

```json
"strata": {
  "npm": "@ai-sdk/openai-compatible",
  "name": "Qwen4-35B (Strata)",
  "options": { "baseURL": "http://127.0.0.1:8080/v1", "apiKey": "local" },
  "models": {
    "qwen4-35b-a3b-custom-qwen4-compact": { "name": "Qwen4-35B Compact（本地）" }
  }
}
```

验证：

```bash
opencode models              # 应包含 ollama/qwen3:8b、ollama/qwen2.5-coder:7b、polychat/polychat-web；装了 Qwen4 还会出现 strata/qwen4-...
curl -s http://127.0.0.1:41730/global/config
```

打开 <http://127.0.0.1:41730>，在输入框上方模型按钮搜索 `qwen` 或 `polychat` 选择。写代码会话选 Coder，日常讨论选 Qwen3。配置不热加载，改完需重启 OpenCode。Qwen4 的完整 `strata` 片段与显存冲突见 [05 · OpenCode 对接](05-qwen4-strata.md#6--opencode-对接)。

## 7 · Open WebUI：Ollama / Qwen4 图形界面

Open WebUI 提供一个浏览器界面，避免只用命令行和 Ollama 对话；本机同时把它接到 Ollama（原生）、聚言 `/v1`（OpenAI 连接）与可选的 Qwen4 Strata `8080/v1`，因此模型列表里既有 `qwen3:8b` / `qwen2.5-coder:7b`，也有 `polychat-web`；Qwen4 启动后还会多出对应模型。

![Open WebUI 模型下拉：本地双基座与聚言 polychat-web 同列（Qwen4 未启动时）](img/openwebui-models.png)

### 7.1 安装（本机实测路径）

```powershell
# Python 3.11 venv（uv 可创建 venv；若 uv 受企业证书影响，用它的 Python + pip 安装）
uv venv --python 3.11 "$env:LOCALAPPDATA\open-webui-venv"
& "$env:LOCALAPPDATA\open-webui-venv\Scripts\python.exe" -m ensurepip --upgrade
& "$env:LOCALAPPDATA\open-webui-venv\Scripts\python.exe" -m pip install --index-url https://pypi.org/simple open-webui
```

装完后可执行文件在 `%LOCALAPPDATA%\open-webui-venv\Scripts\open-webui.exe`。整套依赖约 1.8GB，首次安装需几分钟。

> **Windows 0.13.5 已知坑 1（启动即报 `/tmp` 不存在）**：上游把临时目录硬编码为 `/tmp`。编辑
> `%LOCALAPPDATA%\open-webui-venv\Lib\site-packages\open_webui\utils\machines\managed.py` 第 48 行，
> 把 `dir='/tmp'` 改成 `dir=tempfile.gettempdir()`。
>
> **已知坑 2（启动卡在 HuggingFace 下载/SSL 报错）**：默认会下载 `sentence-transformers/all-MiniLM-L6-v2` 做向量检索。
> 本机改为 Ollama 向量模型：`ollama pull nomic-embed-text`，并设置 `RAG_EMBEDDING_ENGINE=ollama`、
> `RAG_EMBEDDING_MODEL=nomic-embed-text`。离线环境再加 `OFFLINE_MODE=true`、`HF_HUB_OFFLINE=1`。

### 7.2 启动环境

```powershell
$env:TMP  = "$env:LOCALAPPDATA\Temp"
$env:TEMP = $env:TMP
$env:OLLAMA_BASE_URL          = 'http://127.0.0.1:11434'
$env:RAG_EMBEDDING_ENGINE     = 'ollama'
$env:RAG_EMBEDDING_MODEL      = 'nomic-embed-text'
$env:RAG_OLLAMA_BASE_URL      = 'http://127.0.0.1:11434'
$env:ENABLE_RAG_WEB_SEARCH    = 'false'
$env:OFFLINE_MODE             = 'true'
$env:HF_HUB_OFFLINE           = '1'
$env:ENABLE_OPENAI_API        = 'true'
$env:OPENAI_API_BASE_URLS     = 'http://127.0.0.1:17322/v1;http://127.0.0.1:8080/v1'
$env:OPENAI_API_KEYS          = '<聚言令牌>;local'
$env:WEBUI_AUTH               = 'false'
$env:WEBUI_URL                = 'http://127.0.0.1:3000'
$env:DATA_DIR                 = "$env:LOCALAPPDATA\open-webui-data"

& "$env:LOCALAPPDATA\open-webui-venv\Scripts\open-webui.exe" serve --host 127.0.0.1 --port 3000
```

打开 <http://127.0.0.1:3000>；上述配置关闭了 WebUI 身份验证，只适用于可信本机。若采用要求认证的配置，请按页面提示完成首次设置。之后：

- 模型选择器里直接聊 `qwen3:8b` / `qwen2.5-coder:7b`；
- `polychat-web` 来自 OpenAI 连接（聚言 `/v1`），会真实发送网页端站点；
- `qwen4-35b-a3b-custom-qwen4-compact` 来自第二个 OpenAI 连接（Strata `8080/v1`），需先启动 Qwen4；见 [05](05-qwen4-strata.md#61-open-webui可选)；
- 日常离线问答优先选本地模型，避免消耗网页额度。

实测本地对话：模型选 `qwen3:8b` 后发送中文问题，页面显示「思考用时」并返回本机推理结果（未经过任何网页站点）：

![Open WebUI 选择 qwen3:8b 完成一次本地对话](img/openwebui-chat.png)

> 模型列表里没有 `polychat-web` 时，先确认聚言「账号与同步 → 本机服务」里的「OpenAI 供给 /v1」已开启，再检查 Key。注意 Open WebUI 会把配置持久化到 `webui.db`：轮换聚言令牌后，仅改启动环境 `OPENAI_API_KEYS` 并重启不会覆盖旧 Key，需要在「管理员设置 → Connections → OpenAI API」更新，或停服后更新 `config` 表 `openai.api_keys` 再启动。

### 7.3 模型来源与 `polychat-web` 缺失排查

Open WebUI 的下拉同时聚合两类来源，不要把它们混在一起：

| 下拉项 | 来源 | 特性 |
| --- | --- | --- |
| `qwen3:8b` / `qwen2.5-coder:7b` / `qwen2.5:3b` | Open WebUI → Ollama `11434` | 本地 GPU，零发送、零额度 |
| `nomic-embed-text` | Ollama 向量模型 | 只用于 RAG 嵌入，不要拿来聊天 |
| `polychat-web` | Open WebUI → 聚言 `/v1`（OpenAI 连接） | 免费网页模型池，真实发送、消耗额度 |
| `qwen4-35b-a3b-custom-qwen4-compact` | Open WebUI → Strata `8080/v1`（第二个 OpenAI 连接） | 本地 35B MoE；需单独启动，占满显存 |

下拉里只剩 Ollama 模型、没有 `polychat-web` 时，按顺序查：

1. 聚言 `账号与同步 → 本机服务`：`OpenAI 供给 /v1` 是否开启；
2. `curl -H "Authorization: Bearer <令牌>" http://127.0.0.1:17322/v1/models`：应返回 `data[0].id = polychat-web`；
3. Open WebUI `管理员设置 → Connections → OpenAI API`：Base URL 为 `http://127.0.0.1:17322/v1`，Key 为聚言**当前**令牌；
4. 保存后刷新页面（`Ctrl+R`）。若仍缺失，停掉 Open WebUI，更新 `webui.db` 的 `config` 表 `openai.api_keys` 后再启动。

最常见原因是聚言令牌轮换过，而 Open WebUI 的 DB 里仍是旧 Key：旧 Key 请求 `/v1` 得到 401，Open WebUI 就把这个外部 provider 的模型隐藏了。

也可以直接双击仓库根目录 `启动本地服务.bat`，它会带好以上环境并启动。

## 8 · 配置文件与令牌总表

令牌与两个端点（MCP `/mcp`、OpenAI `/v1`）都在聚言「账号与同步 → 本机服务」里查看/复制，下表的各消费方都从这里取材：

![账号与同步 · 本机服务：端点、令牌与配置示例](img/polychat-acct-mcp.png)

| 消费方 | 配置文件 / 位置 | 关键字段 | 轮换令牌后 |
| --- | --- | --- | --- |
| 聚言本地大脑 | 账号与同步（`pc.brain`） | `mode/baseURL/model` | 不涉及 |
| Hermes | `%LOCALAPPDATA%\hermes\config.yaml` | `model.api_key`、`mcp_servers.polychat.headers.Authorization` | 两处都改 + 重启 |
| OpenCode | `~/.config/opencode/opencode.json` | `provider.polychat.options.apiKey`（`/v1`）、`mcp.polychat.headers.Authorization`（MCP）、启动环境 `POLYCHAT_TOKEN`（若用 env） | 涉及处统一换成同一枚令牌 + 重启进程；只改一处会单边 401 |
| Open WebUI | `DATA_DIR/webui.db` + 启动环境 | `openai.api_keys`（持久） / `OPENAI_API_KEYS`（首次） | 管理设置改 Key，或更新 DB 后重启 |
| 一键启动脚本 | 仓库根目录 `启动本地服务.ps1` | 从 OpenCode 配置读取令牌 | 先同步 OpenCode 配置 |

令牌只在聚言「账号与同步 → 本机服务」里复制；不要写进仓库、文档或截图。轮换流程、单边 401 的判断与进程启动时间核对见 [03 · 令牌轮换](03-hermes-opencode.md#4--令牌轮换与客户端重启)。

## 9 · 验证清单

```bash
# 1) Ollama 活着且有模型
curl -s http://127.0.0.1:11434/api/tags
ollama ps

# 2) 本地基座可推理（无需 Key）
curl -s http://127.0.0.1:11434/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"qwen3:8b","messages":[{"role":"user","content":"只回复：ok"}]}'

# 3) 聚言 OpenAI 供给（需要当前令牌）
curl -s http://127.0.0.1:17322/v1/models \
  -H "Authorization: Bearer <聚言令牌>"
# 期望：data[0].id = polychat-web

# 4) OpenCode 已加载 provider（polychat / ollama；装了 Qwen4 还有 strata）
opencode models | grep -E 'polychat|ollama|strata'

# 5) Hermes MCP 与回退链（若加了 Qwen4：Qwen4 -> qwen3:8b）
hermes mcp test polychat
hermes fallback list

# 6) Qwen4 Strata（可选；启动后才能访问）
curl -s http://127.0.0.1:8080/v1/models
# 期望：qwen4-35b-a3b-custom-qwen4-compact

# 7) Open WebUI 首页（浏览器打开后看模型下拉）
curl -s -o NUL -w "%{http_code}" http://127.0.0.1:3000/
# 期望：下拉同时含 polychat-web 与 qwen3:8b / qwen2.5-coder:7b
# 只有 Ollama 模型 → 见 §7.3
```

## 10 · 常见坑

| 症状 | 原因与处置 |
| --- | --- |
| 聚言「本地模型」未连接 | Ollama 未启动；先 `ollama serve` 或托盘启动，再点状态卡「刷新」或模型后端「测试连接」 |
| `model not found` | 模型名要带 tag：`qwen3:8b` 不是 `qwen3`；`ollama list` 核对 |
| 切模型后首答很慢 | 正常换载 + Qwen3 思考；温热后变快，`ollama ps` 看驻留模型 |
| 8GB 显存同时跑两个基座卡顿 | 不要双常驻；Ollama 会自动换载 |
| `cudaMalloc failed: out of memory` | 显存被桌面/浏览器/壁纸引擎占用，模型权重分配失败。先 `nvidia-smi` 看 `memory.free`：Qwen3 8B 需约 4.6GiB、Coder 7B 约 4.1GiB；关闭占用程序重试，或改用 `qwen2.5:3b` |
| 部分卸载报 `CUDA_Host buffer` 分配失败 | 系统内存也不足（CPU 侧需要 pinned buffer）；关闭虚拟机/浏览器等占内存程序，或直接用 3B |
| OpenCode 下拉没有本地模型 | 配置后未重启，或启动终端没设 `POLYCHAT_TOKEN` |
| Open WebUI 下拉没有 `polychat-web` | 聚言 `/v1` 供给未开，或 Open WebUI 的 OpenAI Key 还是旧令牌（持久化在 `webui.db`）。按 §7.3 更新 Key 后刷新页面 |
| Open WebUI 选了 `nomic-embed-text` 不能聊天 | 它是 137M 向量模型，只用于 RAG 嵌入；聊天选 `qwen2.5:3b` 或 `polychat-web` |
| Hermes 401 | `api_key` 字面量优先于 `key_env`；两处令牌都要更新并重启 |
| Open WebUI 启动报 `/tmp` 不存在 | Windows 0.13.5 硬编码 `/tmp`，按 §7.1 打补丁 |
| Open WebUI 卡在 HuggingFace | 用 Ollama 向量模型 + `OFFLINE_MODE=true`，按 §7.1 设置 |
| Open WebUI 3000 被占 | 改 `--port`；启动脚本也会检测端口并跳过 |
| 不想消耗网页额度 | 模型选择器选 `ollama/*`；聚言 Harness 的模型检查默认值也应为本地 |
| 切到 Qwen4 后 Ollama 模型加载失败 | Qwen4 已占用约 7.6GB 显存；先 `strata launch --stop`，再启动 Ollama 8B |
| Qwen4 8080 不可达 | 它不随一键脚本启动；按 [05](05-qwen4-strata.md) 单独启动，先确认 `strata launch --status` |

## 返回

- [README · 文档地图](README.md) · [01 · 聚言本体](01-polychat.md) · [02 · Ollama 安装](02-ollama.md) · [03 · Hermes 与 OpenCode](03-hermes-opencode.md) · [05 · Qwen4 / Strata](05-qwen4-strata.md)