# 02 · Ollama 本地部署与启动（聚言本地大脑 / 平台本地模型）

> 前置：Windows 10/11 x64 · 独立显卡（实测 NVIDIA RTX 5060 8GB；无 GPU 也可 CPU 跑小模型，速度较慢）· 约 10GB 磁盘空间（两套基座）。
> 本篇无界面截图（命令行操作），所有命令均在本机实测通过；输出示例为实测值。
> 实测版本：Ollama **0.33.3** · 基座 **qwen3:8b**（主力对话）+ **qwen2.5-coder:7b**（写代码）。

## 为什么需要本地模型

聚言的免费网页端站点有额度与风控；Ollama 在本机跑开源小模型，提供**零成本、零风控、可离线**的推理后端，三个用途：

1. 聚言「模型后端」的 OpenAI 兼容模式（Agent 循环原生 tool-calling，不消耗网页额度）。
2. Hermes / OpenCode 的本地默认模型（演练、测试不真实发送网页端）。
3. 任意 OpenAI 兼容客户端的本地供给（`http://127.0.0.1:11434/v1`）。

## 步骤 1 · 安装

1. 下载安装包：官方 <https://ollama.com/download>（Windows 版 `OllamaSetup.exe`）。国内网络受限时可用镜像源分发（本机实测经 cnb.cool 镜像取得 0.33.3 安装包，与官方同版本）。
2. 运行安装程序，默认安装到 `%LOCALAPPDATA%\Programs\Ollama`（即 `C:\Users\<用户>\AppData\Local\Programs\Ollama`）。
3. 安装完成后托盘出现 Ollama 图标；CLI 随安装加入 PATH。

验证：

```bash
ollama --version
# ollama version is 0.33.3
```

## 步骤 2 · 启动服务

两种方式任选：

- **托盘常驻**：安装后登录自启，服务已在 `11434` 监听（托盘图标右键可 Quit）。
- **命令行前台**（调试推荐，日志可见）：

```bash
ollama serve
```

服务默认监听 `http://127.0.0.1:11434`。验证：

```bash
curl -s http://127.0.0.1:11434/api/tags
# {"models":[...]}   ← 已拉取模型列表；空列表也说明服务活着
```

连接被拒绝 = 服务没起：先 `ollama serve` 或检查托盘。

> **本仓库的模型库位置**：实测把 Ollama 模型迁到了项目内 `polychat\models\ollama`，并通过用户环境变量 `OLLAMA_MODELS` 指向它；`启动本地服务.ps1` 启动 Ollama 前也会自动设置。`models/` 已写入本机 `.git/info/exclude`，只在本机忽略，不会提交模型文件。若在别处启动 Ollama，需先设置同一个 `OLLAMA_MODELS` 再重启服务，否则会回到默认的 `C:\Users\<用户>\.ollama\models`。

## 步骤 3 · 拉取并试跑基座模型

本机采用两套基座，按任务分工；8GB 显存**一次只驻留一个**（同时加载会换载，不要当双模型常驻用）：

| 角色 | 模型 | 本机实测显存 | 说明 |
| --- | --- | --- | --- |
| 主力对话 | `qwen3:8b` | 5.6GB · 100% GPU | 日常问答、写作、翻译、资料整理；支持思考模式 |
| 写代码 | `qwen2.5-coder:7b` | 4.7GB · 100% GPU | 代码生成、审查与重构 |

```bash
ollama pull qwen3:8b             # 下载约 5.2GB
ollama pull qwen2.5-coder:7b     # 下载约 4.7GB
ollama run qwen3:8b              # 交互试跑；输入 /bye 退出
```

> 显存 ≤4GB 的机器可退回 `qwen2.5:3b`（1.93GB）作为轻量备用，聚言侧配置方式完全相同。

> 如果还要跑 Qwen4-35B（Strata，8080），先停掉 Ollama 的 8B/Coder：Qwen4 启动后约占 7.6GB 显存，两者不能同时驻留。Qwen4 的安装、启动与对接见 [05](05-qwen4-strata.md)。

GPU 验证（另开一个终端，在模型加载后执行）：

```bash
ollama ps
# NAME        ID              SIZE      PROCESSOR    CONTEXT    UNTIL
# qwen3:8b    500a1f067a9f    5.6 GB    100% GPU     4096       4 minutes from now
```

`PROCESSOR` 列 `100% GPU` 即全量进显存（本机实测值）；若显示 CPU/混合，说明显存不足或驱动过旧。切换基座后旧模型会在空闲期自动卸载，新模型按需装载：Qwen3 首次换载 + 思考会让首答明显变慢（本机冷启动短问约 40 秒），模型温热后同问约 4 秒；Harness 一轮工具循环实测约 13 秒；Coder 基座代码短答约 7 秒。追求短问速度可切到 Coder 基座或直接使用 `qwen2.5:3b`。

OpenAI 兼容接口自检（聚言 / Hermes / OpenCode 走的都是这条路）：

```bash
curl -s http://127.0.0.1:11434/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"qwen3:8b","messages":[{"role":"user","content":"用一句话回答：2+2等于几？"}]}'
```

期望：标准 OpenAI 形状 JSON，`choices[0].message.content` 含回答；无需任何 Key。写代码基座把 `model` 换成 `qwen2.5-coder:7b` 即可。

## 步骤 4 · 接入聚言本地大脑

1. 聚言顶栏 `账号与同步` → 「本地生态」卡片：上半是服务列表，先启动 Ollama；下半「模型后端」选模式与预设（顶部「运行状态」同时显示 MCP、OpenAI 供给、本地模型与当前大脑）。
2. 模式选 `OpenAI 兼容`；点预设卡 `Qwen3 8B` 可自动填 `qwen3:8b` 与本机地址；也可展开「高级」手动填基地址 `http://127.0.0.1:11434/v1`、模型名，Key 留空。右键 `本地大脑` 标签也可直接切换。
3. 点「测试连接」：应返回 `qwen3:8b` 等模型列表与耗时；顶部「本地模型」状态变绿（界面见 [01 · 本地大脑](01-polychat.md#本地大脑独立窗口--harness-后端) 截图）。
4. Agent 工作台选该大脑运行一个巡检目标演练。

验证（本机实测）：Harness 循环出现 `sys.info` 工具步骤并收敛为终答（如 `[tool, final]`）——原生 tool-calling 生效，零协议重试；后端不可达时本轮自动回退网页协议模式。

## 步骤 5 · 接入 Hermes / OpenCode（可选）

把 Ollama 当作两个平台的本地模型 provider（配置示例；与聚言供给可并存，按需切换默认模型）：

Hermes `%LOCALAPPDATA%\hermes\config.yaml`：

```yaml
model:
  provider: custom
  base_url: http://127.0.0.1:11434/v1
  default: qwen3:8b
  api_key: ollama            # Ollama 不校验 Key，占位即可
```

OpenCode `~/.config/opencode/opencode.json` 的 `provider` 段追加（两个基座都列进去）：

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

改完**重启对应服务**（两者不热加载配置）。在模型选择器里选 `qwen3:8b` 做日常问答、选 `qwen2.5-coder:7b` 写代码，对话即走本机 GPU，不触碰任何网页端站点——演练 / 回归测试的安全默认。

> 想要图形化界面而不只用命令行：仓库根目录 `启动本地服务.bat` 会启动 Open WebUI，打开 <http://127.0.0.1:3000> 即可直接和两个基座聊天（首次访问创建本地管理员）；同一页面也能通过 OpenAI 连接选中聚言的 `polychat-web`（下拉缺失时见 [04 · §7.3](04-local-models.md#73-模型来源与-polychat-web-缺失排查)）。安装、环境变量与地址表见 [04 · 本地模型配置](04-local-models.md#7--open-webuiollama-图形界面)。

> 诚实标注：聚言 brain=openai/11434 链路已本机实测；Hermes / OpenCode 挂 Ollama 为标准 OpenAI 兼容配置示例，未在本机逐一对练。

## 常见坑

| 症状 | 原因与处置 |
| --- | --- |
| 聚言「本地模型」未连接 / curl 连接拒绝 | `ollama serve` 没起或托盘已 Quit；先起服务，再在账号弹层点「刷新」或模型后端「测试连接」 |
| `model not found` | 模型名必须**带 tag 全名**（`qwen3:8b`，不是 `qwen3`；`qwen2.5-coder:7b` 同理）；`ollama list` 核对 |
| 拉取超时 / 断流 | 网络受限换镜像源安装包与模型分发；或 `ollama pull` 重试（断点续传） |
| `ollama ps` 显示 CPU | 显存不足（换更小量化或 `qwen2.5:3b`）或 NVIDIA 驱动过旧；8B/7B q4 在 8GB 卡上应 100% GPU |
| 切换基座后首条很慢 | 正常：旧模型卸载 + 新模型加载，Qwen3 还要先思考（实测冷启动短问约 40 秒）；`ollama ps` 可看当前驻留模型 |
| 双模型同时用卡顿 | 8GB 显存装不下两套 8B 级模型；由 Ollama 换载，或一次只配一个基座 |
| `cudaMalloc failed: out of memory` | 桌面/浏览器/壁纸引擎先占了显存。`nvidia-smi` 看空闲：Qwen3 8B 约需 4.6GiB、Coder 7B 约 4.1GiB；关闭占用程序或改用 `qwen2.5:3b` |
| 端口 11434 被占 | 旧 serve 进程残留：任务管理器结束 `ollama.exe` 后重起 |
| 回答慢 | 首 token 含加载耗时；常驻托盘保持模型温热（`ollama ps` 的 UNTIL 列） |

## 下一步

- 聚言侧配置细节：[01 · 本地大脑](01-polychat.md#本地大脑独立窗口--harness-后端)
- 平台侧操作与对接：[03 · Hermes 与 OpenCode](03-hermes-opencode.md)
- 全平台字段、Open WebUI 环境变量与令牌同步：[04 · 本地模型配置](04-local-models.md)
- 8GB 显存跑 35B MoE：[05 · Qwen4 / Strata](05-qwen4-strata.md)