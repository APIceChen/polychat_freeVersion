# 05 · Qwen4-35B 本地部署（Strata）+ 聚言 / Hermes / OpenCode 对接（含 Open WebUI）

> 前置：Windows x64 · NVIDIA 显卡（本机 RTX 5060 8GB）· 独立运行 Strata 无需安装 Ollama。若需切换模型，可另看 [02 · Ollama](02-ollama.md)。
> 本篇记录 **Qwen4-35B-A3B Compact** 的安装、启动、测速与三平台对接；实测引擎 **Strata 0.2.28** + **q4-lite 0.1.75.1**。
> 本机实测：24GB 内存、8GB 显存、MTP 关闭时 decode 约 **19.4 tok/s**，prefill 约 35–38 tok/s（8K 基准；当前可用 128K，但提示越长预填越慢）。参考视频的 70–80 tok/s 是 32GB 内存 + 专用推理机的结果，本机不能按同速预期。

## 0 · 先读：它和 Ollama 不是一类

| 项目 | Ollama | Qwen4 / Strata |
| --- | --- | --- |
| 模型格式 | GGUF | `.strata` + PLE GGUF |
| 默认端口 | `11434` | `8080` |
| 模型名 | `qwen3:8b` 等 | `qwen4-35b-a3b-custom-qwen4-compact` |
| 显存策略 | 整个模型进显存 | 专家分片：约 2.8GB 在显存、约 5.2GB 固定在内存，其余按需读盘 |
| 适用 | 8B 级日常模型 | 35B MoE，内存/磁盘换质量 |

**不要同时运行 Qwen4 和 Ollama 的 8B/Coder**：Qwen4 启动后显存只剩约 300MB，再加载 8B 会 OOM。切换前先 `strata launch --stop`，或先 `ollama stop` 并确认 `ollama ps` 为空。

## 1 · 安装 Strata

官方安装器二选一：

```powershell
# 方式 A：终端安装脚本（本机实测，装在 %LOCALAPPDATA%\Strata）
irm -TimeoutSec 120 https://github.com/Niko1221/Strata/releases/latest/download/install.ps1 | iex
```

```text
# 方式 B：桌面安装包
https://github.com/Niko1221/Strata/releases/latest
Strata-0.2.28-windows-x64-setup.exe
```

验证：

```powershell
strata --version
# strata 0.2.28 (build 0.1.75.2; python 3.12.15 ...)
```

> 安装器会把 `%LOCALAPPDATA%\Strata\terminal\current\bin` 写进用户 PATH；**安装前已经打开的终端不会自动刷新**，提示找不到 `strata` 时重开一个 PowerShell 即可。

Qwen4 的 `.strata` 构建需要独立的 **q4_lite 引擎**。`strata launch` 选中 Qwen4 时会按需下载；也可以先检查：

```powershell
strata update --check
# Engine for q4_lite  0.1.75.1 is up to date
```

本机 q4-lite 安装位置：

```text
%LOCALAPPDATA%\Strata\components\shapes\q4_lite\engine\0.1.75.1-windows-x86_64-cuda-cuda13
```

## 2 · 模型文件放项目内

本机把模型放在：

```text
D:\Projects\polychat\models\qwen4
```

需要四个部分：

| 文件 | 大小 | 作用 |
| --- | ---: | --- |
| `Qwen4-35B-A3B-Compact.strata` | 11.49GB | Compact 主体 |
| `Qwen4-35B-A3B-PLE-Q4.gguf` | 11.52GB | PLE / n-gram 表，必需 |
| `Qwen4-35B-A3B-MTP.strata` | 375MB | MTP 草稿层；8GB 显存建议关闭 |
| `tokenizer/` | 18MB | 分词器与模板 |

合计约 **22GB**。官方 Hugging Face 仓库：

<https://huggingface.co/strata-engine/Qwen4-35B-A3B-Strata>

### 2.1 ASCII 路径联接（重要）

q4-lite 引擎在 Windows 下打不开含中文的模型路径，会报：

```text
PLE open: DirectFile: cannot open ...\Qwen4-35B-A3B-PLE-Q4.gguf (error 3)
```

文件仍放在项目内，额外建一个 ASCII 联接给引擎用：

```powershell
New-Item -ItemType Junction -Path D:\polychat-models `
  -Target "D:\Projects\polychat\models"
```

之后启动命令统一使用 `D:\polychat-models\qwen4`。如果项目目录移动，重建这个联接即可。

### 2.2 手动下载（可选）

官方下载受网络影响时，可按下例使用可信镜像逐个拉取，支持断点续传。下载后对照官方校验值验证文件：

```bash
BASE="https://hf-mirror.com/strata-engine/Qwen4-35B-A3B-Strata/resolve/main"
cd "/d/Projects/polychat/models/qwen4"
curl -L -C - -o Qwen4-35B-A3B-Compact.strata  "$BASE/Qwen4-35B-A3B-Compact.strata"
curl -L -C - -o Qwen4-35B-A3B-PLE-Q4.gguf    "$BASE/Qwen4-35B-A3B-PLE-Q4.gguf"
curl -L -C - -o Qwen4-35B-A3B-MTP.strata     "$BASE/Qwen4-35B-A3B-MTP.strata"
```

分词器目录与 `SHA256SUMS.txt` 也一并下载；本机已用官方校验和逐文件验证通过。`models/` 已写入本机 `.git/info/exclude`，不会提交模型文件。

## 3 · 启动与验证

### 3.1 启动前

- 关闭浏览器、壁纸引擎、虚拟机等占显存/内存的程序；本机启动成功时可用内存约 11GB，之前只有 7.4GB 时失败。
- 确认 Ollama 没有驻留 8B 模型：`ollama ps` 应为空。
- Qwen4 目录已存在，`D:\polychat-models\qwen4` 可访问。

### 3.2 启动

```powershell
strata launch --model-path "D:\polychat-models\qwen4" `
  --custom-label "Qwen4-Compact" --data-dir "D:\polychat-models\qwen4" `
  --context 128k --vision off --kv int8 --parallel 1 --mtp off `
  --tune skip --access local --no-api-key --port 8080 --yes --no-tui
```

参数说明：

| 参数 | 本机取值 | 原因 |
| --- | --- | --- |
| `--mtp off` | 关闭 | 8GB 显存已被 Qwen4 占满，MTP 草稿层没有余量 |
| `--context 128k` | 128K | 模型原生上限 256K；本机 24GB 内存下 128K 较稳，8K 最省内存，256K+ 需更多内存 |
| `--vision off` | 关闭 | 不下载/加载 0.9GB 图片模块，纯文本使用 |
| `--kv int8` | int8 | 降低 KV 缓存占用 |
| `--parallel 1` | 单并发 | 内存/显存只够一个请求 |

也可以不敲命令，在聚言 `账号与同步 → 本地生态` 的 **Strata** 行点齿轮，把 `模型目录` 选到 `D:\polychat-models\qwen4`，并在 `上下文窗口` 选择 8K–512K 后保存，再点启动；端口可在同一弹层修改。首次使用前需配置模型目录，否则行内会提示「需配置模型目录」。停止同理点行内停止（或 `strata launch --stop`）。

> 上下文窗口大不等于回答快：本机 prefill 约 35–38 tok/s，10 万 token 的提示单次预填就要几十分钟。日常对话/写代码建议 32K 左右；长文档检索再临时开到 128K/256K。

首次启动会校验 22GB 文件并加载专家，约几十秒到数分钟。成功后会打印：

```text
Strata is serving.
  This computer  http://127.0.0.1:8080/v1
```

### 3.3 验证

```powershell
strata launch --status
# compact-8k: ready at http://127.0.0.1:8080

curl http://127.0.0.1:8080/v1/models
# data[0].id = qwen4-35b-a3b-custom-qwen4-compact
```

请求示例（关闭思考，避免 `reasoning_content` 吃掉输出 token）：

```powershell
curl http://127.0.0.1:8080/v1/chat/completions `
  -H "Content-Type: application/json" `
  -d '{"model":"qwen4-35b-a3b-custom-qwen4-compact","messages":[{"role":"user","content":"Reply with exactly: OK"}],"max_tokens":64,"temperature":0,"reasoning_effort":"none"}'
```

本机实测：

| 指标 | 实测 |
| --- | --- |
| 短答 decode | 约 35 tok/s（2 token 样本） |
| 长答 decode | **19.4 tok/s**（120 token 样本） |
| prefill | 约 35–38 tok/s |
| 显存 | 约 7.6GB / 8GB，剩约 300MB |
| 专家 | 约 2.79GB 在显存，5.21GB 固定在主机内存 |
| PLE | 锁定 10.9GB 失败，回退按页读取/从磁盘读，速度因此下降 |

如果日志出现 `PLE table lock failed ... touching its pages instead`，不是启动失败，是内存不足时的降级路径。

### 3.4 停止与释放显存

```powershell
strata launch --stop
strata launch --status
# Nothing from `strata launch` is running.

nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader
# 本机实测：停止前 7582 MiB / 8151 MiB，停止后 2157 MiB / 8151 MiB
```

停止后 8080 会立即不可达，约 5.4GB 显存释放；剩余约 2.1GB 是桌面、浏览器等基础占用。之后才能启动 Ollama 8B，反过来也一样：先停 Ollama 再启动 Qwen4。

> 如果 PowerShell 提示 `strata` 不是可识别的命令，说明当前终端是在安装前打开的：重开一个终端，或直接用完整路径
> `& "$env:LOCALAPPDATA\Strata\terminal\current\bin\strata.cmd" launch --stop`。

暂停 Qwen4 后，聚言、Hermes、OpenCode 里的 Qwen4 配置**不用删**：聚言会连接失败并回退网页模式，Hermes 的回退链会先跳过不可达的 8080 再试 `qwen3:8b`，OpenCode 选中 Qwen4 的会话则需等 8080 恢复。想避免每次等超时，可临时把 Qwen4 从 Hermes `fallback_providers` 首位移走。

## 4 · 聚言 PolyChat 对接

模型后端已并入「本地生态」卡，**Qwen4 35B** 预设就在服务列表下方：

![聚言本地生态：Strata 服务 + Qwen4 35B 预设](img/polychat-acct-qwen4.png)

> 以下按当前源码的本地生态卡说明；安装版界面可能不同，见[版本差异](../releases/unreleased.md)。

1. 打开 `账号与同步 → 本地生态`，先在 Strata 行点启动；预设卡下方应显示「引擎运行中」。
2. 在同一张卡下方点 `Qwen4 35B`（MoE · Strata 本地 · 需 8080 服务）。
3. 自动填：模式 `OpenAI 兼容`、基地址 `http://127.0.0.1:8080/v1`、模型 `qwen4-35b-a3b-custom-qwen4-compact`。
4. 点「测试连接」，应返回模型列表；本地服务无需 Key。
5. 改用 Qwen3 / Coder 前，先在服务列表停止 Strata、启动 Ollama；两者不要同时跑。

点击 `Qwen3 8B` / `Coder 7B` 会把基地址切回 `11434`，避免在 Ollama 端口上请求 Qwen4 模型。

## 5 · Hermes 对接

Hermes 主模型仍是 `polychat-web`，把 Qwen4 放在 **fallback** 链首位；主模型失败时先试 Qwen4，再试 Ollama：

```yaml
fallback_providers:
  - provider: custom
    model: qwen4-35b-a3b-custom-qwen4-compact
    base_url: http://127.0.0.1:8080/v1
    api_key: local
  - provider: custom
    model: qwen3:8b
    base_url: http://127.0.0.1:11434/v1
    api_key: ollama
```

配置位置：`%LOCALAPPDATA%\hermes\config.yaml`。改完必须重启 `hermes dashboard`（不热加载）。验证：

```powershell
hermes fallback list
# 1. qwen4-35b-a3b-custom-qwen4-compact ... http://127.0.0.1:8080/v1
# 2. qwen3:8b ... http://127.0.0.1:11434/v1
```

## 6 · OpenCode 对接

在 `~/.config/opencode/opencode.json` 的 `provider` 下追加（不要删掉现有 `polychat` / `ollama`）：

```json
"strata": {
  "npm": "@ai-sdk/openai-compatible",
  "name": "Qwen4-35B (Strata)",
  "options": {
    "baseURL": "http://127.0.0.1:8080/v1",
    "apiKey": "local"
  },
  "models": {
    "qwen4-35b-a3b-custom-qwen4-compact": {
      "name": "Qwen4-35B Compact（本地）"
    }
  }
}
```

重启 `opencode web` 后验证：

```powershell
opencode models
# strata/qwen4-35b-a3b-custom-qwen4-compact
# ollama/qwen3:8b
# ollama/qwen2.5-coder:7b
# polychat/polychat-web
```

在 OpenCode 模型下拉里选 `Qwen4-35B Compact（本地）` 才会走 8080；默认模型不受影响。

### 6.1 Open WebUI（可选）

Open WebUI 同时支持多个 OpenAI 连接。管理员设置 → `Connections → OpenAI API` 增加：

```text
URL:  http://127.0.0.1:8080/v1
Key:  local
```

本机已把 `openai.api_base_urls` 更新为聚言 `17322/v1` + Qwen4 `8080/v1`，并在 `启动本地服务.ps1` 的 `OPENAI_API_BASE_URLS` / `OPENAI_API_KEYS` 中同步；重启 Open WebUI 后模型下拉应同时出现：

```text
polychat-web
qwen4-35b-a3b-custom-qwen4-compact
qwen3:8b / qwen2.5-coder:7b
```

Qwen4 没启动时，Open WebUI 里该连接会显示不可用；先按 §3 启动 8080，再刷新模型列表。

## 7 · 常见坑

| 症状 | 原因与处置 |
| --- | --- |
| `strata` 不是可识别的命令 | 当前终端在安装前打开；重开 PowerShell，或用 `%LOCALAPPDATA%\Strata\terminal\current\bin\strata.cmd` 完整路径 |
| `PLE open ... error 3` | 模型路径含中文；用 §2.1 的 ASCII 联接 `D:\polychat-models` |
| `could not pin RAM for the ring of the SSD tier` | 内存不足；关闭程序/重启，必要时加内存。本机 24GB 是临界值，参考机 32GB |
| `PLE table lock failed ...` | PLE 表无法整块锁定，回退按页/磁盘读；能跑但变慢 |
| 8080 无响应 | 先 `strata launch --status`；没有则按 §3.2 启动；不要和 Ollama 8B 同时加载 |
| 回答为空、`finish_reason=length` | 思考模式占满了 `max_tokens`；请求里加 `"reasoning_effort":"none"` 或提高 `max_tokens` |
| 速度只有约 19 tok/s | 24GB 内存 + 8GB 显存 + MTP 关闭；视频的 70 tok/s 是 32GB 内存专用机 |
| 想开 MTP 提速 | 当前显存只剩约 300MB，开不了；加内存/换更大显存后再试 `--mtp auto` |

## 8 · 模型与配置位置

| 内容 | 路径 |
| --- | --- |
| Qwen4 文件 | `polychat\models\qwen4`（约 22GB） |
| 引擎用的 ASCII 联接 | `D:\polychat-models` → `polychat\models` |
| Strata 终端 | `%LOCALAPPDATA%\Strata\terminal\current` |
| q4-lite 引擎 | `%LOCALAPPDATA%\Strata\components\shapes\q4_lite\engine\0.1.75.1-windows-x86_64-cuda-cuda13` |
| Qwen4 服务 | `http://127.0.0.1:8080/v1` |
| Ollama 模型 | `polychat\models\ollama`（见 [02](02-ollama.md)） |
| Hermes 配置 | `%LOCALAPPDATA%\hermes\config.yaml` |
| OpenCode 配置 | `~/.config/opencode/opencode.json` |

## 返回

- [README · 文档地图](README.md) · [02 · Ollama](02-ollama.md) · [03 · Hermes / OpenCode](03-hermes-opencode.md) · [04 · 本地模型总览](04-local-models.md)