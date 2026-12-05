# 02 · Ollama 本地部署与启动（聚言本地大脑 / 平台本地模型）

> 前置：Windows 10/11 x64 · 独立显卡（实测 NVIDIA RTX 5060 8GB；无 GPU 也可 CPU 跑 3B 小模型，速度较慢）· 约 3GB 磁盘空间。
> 本篇无界面截图（命令行操作），所有命令均在本机实测通过；输出示例为实测值。
> 实测版本：Ollama **0.33.3** · 模型 **qwen2.5:3b**（1.93GB，100% GPU）。

## 为什么需要本地模型

聚言的免费网页端站点有额度与风控；Ollama 在本机跑开源小模型，提供**零成本、零风控、可离线**的推理后端，三个用途：

1. 聚言「Harness 大脑后端」的 openai 模式后端（Agent 循环原生 tool-calling，不消耗网页额度）。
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

## 步骤 3 · 拉取并试跑小模型

RTX 5060 8GB 选 3B 级量化模型最稳（显存占用约 2–3GB，留余量给桌面与浏览器）：

```bash
ollama pull qwen2.5:3b      # 实测下载 1.93GB
ollama run qwen2.5:3b       # 交互试跑；输入 /bye 退出
```

GPU 验证（另开一个终端，在模型加载后执行）：

```bash
ollama ps
# NAME           ID              SIZE      PROCESSOR    UNTIL
# qwen2.5:3b     xxxxxxxxxxxx    2.4 GB    100% GPU     4 minutes from now
```

`PROCESSOR` 列 `100% GPU` 即全量进显存（本机实测值）；若显示 CPU/混合，说明显存不足或驱动过旧。

OpenAI 兼容接口自检（聚言 / Hermes / OpenCode 走的都是这条路）：

```bash
curl -s http://127.0.0.1:11434/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"qwen2.5:3b","messages":[{"role":"user","content":"用一句话回答：2+2等于几？"}]}'
```

期望：标准 OpenAI 形状 JSON，`choices[0].message.content` 含回答；无需任何 Key。

## 步骤 4 · 接入聚言本地大脑

1. 聚言顶栏 `账号与同步` → 「Harness 大脑后端（模型后端）」。
2. 模式选 `openai`；基地址填 `http://127.0.0.1:11434/v1`；模型填 `qwen2.5:3b`；Key 留空。
3. 点 `重新探测`：`Ollama·11434` 灯变绿（界面见 [01 · 本地大脑](01-polychat.md#本地大脑harness-后端) 截图）。
4. Agent 工作台选该大脑运行一个巡检目标演练。

验证（本机实测）：Harness 循环步骤序列为 `[tool, tool, final]`——原生 tool-calling 生效，零协议重试；后端不可达时本轮自动回退网页协议模式。

## 步骤 5 · 接入 Hermes / OpenCode（可选）

把 Ollama 当作两个平台的本地模型 provider（配置示例；与聚言供给可并存，按需切换默认模型）：

Hermes `%LOCALAPPDATA%\hermes\config.yaml`：

```yaml
model:
  provider: custom
  base_url: http://127.0.0.1:11434/v1
  default: qwen2.5:3b
  api_key: ollama            # Ollama 不校验 Key，占位即可
```

OpenCode `~/.config/opencode/opencode.json` 的 `provider` 段追加：

```json
"ollama": {
  "npm": "@ai-sdk/openai-compatible",
  "name": "Ollama 本地",
  "options": { "baseURL": "http://127.0.0.1:11434/v1", "apiKey": "ollama" },
  "models": { "qwen2.5:3b": { "name": "qwen2.5:3b（本地 GPU）" } }
}
```

改完**重启对应服务**（两者不热加载配置）。在模型选择器里选 `qwen2.5:3b` 后对话即走本机 GPU，不触碰任何网页端站点——演练 / 回归测试的安全默认。

> 诚实标注：聚言 brain=openai/11434 链路已本机实测；Hermes / OpenCode 挂 Ollama 为标准 OpenAI 兼容配置示例，未在本机逐一对练。

## 常见坑

| 症状 | 原因与处置 |
| --- | --- |
| 聚言探测灯红 / curl 连接拒绝 | `ollama serve` 没起或托盘已 Quit；先起服务再点 `重新探测` |
| `model not found` | 模型名必须**带 tag 全名**（`qwen2.5:3b`，不是 `qwen2.5`）；`ollama list` 核对 |
| 拉取超时 / 断流 | 网络受限换镜像源安装包与模型分发；或 `ollama pull` 重试（断点续传） |
| `ollama ps` 显示 CPU | 显存不足（换更小量化）或 NVIDIA 驱动过旧；3B-q4 在 8GB 卡上应 100% GPU |
| 端口 11434 被占 | 旧 serve 进程残留：任务管理器结束 `ollama.exe` 后重起 |
| 回答慢 | 首 token 含加载耗时；常驻托盘保持模型温热（`ollama ps` 的 UNTIL 列） |

## 下一步

- 聚言侧配置细节：[01 · 本地大脑](01-polychat.md#本地大脑harness-后端)
- 平台侧操作与对接：[03 · Hermes 与 OpenCode](03-hermes-opencode.md)