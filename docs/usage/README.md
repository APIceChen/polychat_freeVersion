# 聚言 PolyChat 使用文档

[文档导航](../README.md) · [开发指南](../development/README.md) · [版本差异](../../CHANGELOG.md)

本文面向使用者。网页聚合不要求自备模型 API Key；接入外部客户端要用本机令牌，自选远程后端可能收费。以下操作按 `1.0.2` 说明。公开安装包已发布；已安装的 1.0.1 要等更新或手动安装后才有这些变化，见 [1.0.2](../releases/1.0.2.md)。

> 历史示例环境（不是最低要求，也不代表本次逐项复测）：Windows 11 (x64) · Electron 45.6.1（Node 24.23.0）· Hermes 0.19.0 · OpenCode 1.19.6 · Ollama 0.33.3 · Open WebUI 0.13.5 · Strata 0.2.28（q4-lite 0.1.75.1）

## 聚言是什么

聚言 PolyChat 把多个**免费网页端大模型**（豆包、通义千问等）接入同一个桌面窗口：一次提问、多站并发回答、统一聚合展示；并在此之上提供会话接力、本地记忆库、Agent 工作台（Harness）、治理看板。

它同时对外提供两种**本机服务接口**，让其它 AI 工具把聚言当作"模型供给层"：

| 接口 | 地址 | 协议 | 用途 |
| --- | --- | --- | --- |
| MCP Server | `http://127.0.0.1:17322/mcp` | Streamable HTTP（2026-07-28 无状态 + 旧 `initialize` 兼容） | 让 Hermes / OpenCode / 任意 MCP 客户端调用聚言的问答、生图、记忆工具 |
| OpenAI 兼容端点 | `http://127.0.0.1:17322/v1` | OpenAI Chat Completions（含 SSE 流式） | 让任意 OpenAI 兼容客户端把"免费网页模型池"当成一个模型（`polychat-web`）使用 |

两个接口独立开关，**共用一个端口与一枚 Bearer 令牌**。下文的 `17322` 是示例；被占用时会顺延到 `17326`，请复制当前实例显示的地址，并同步修改客户端配置。只把令牌交给可信客户端。

> 另外，Qwen4-35B 由独立的 Strata 服务提供，地址是 `http://127.0.0.1:8080/v1`，模型名 `qwen4-35b-a3b-custom-qwen4-compact`；它不是聚言 `/v1` 的一部分，也不占聚言令牌。安装与启动见 [05](05-qwen4-strata.md)。

## 文档地图

| 文档 | 内容 | 适合谁 |
| --- | --- | --- |
| [01-polychat.md](01-polychat.md) | 聚言本体操作：聚合对话、流式过程条与 Harness 时间线（分段说明 → 工具步 → 末尾终答、步骤折叠/待确认）、在网页里自己新开/切换会话与上下文补发、本地大脑独立窗口（零站点对话 / 自动接管）、右键快捷菜单、顶栏收起/更多菜单、游客/登录身份、账号视图（用户版 / 开发版）与开发热刷新、关于与在线更新、外观与主题（系统深浅 / 背景 / 自定义图片 / 阅读密度与字号）、站点品牌 Logo 与站点能力图标（文本 / 识图 / 生图 / 视频 / 联网 / 思考，需登录标注）、会话接力、记忆库、Agent 工作台、治理看板；**重点：如何把聚言作为 MCP Server / OpenAI 兼容供给接入其它工具** | 所有用户 |
| [02-ollama.md](02-ollama.md) | Ollama 本地部署：安装、启动、拉取两套基座（Qwen3 8B 主力 / Qwen2.5-Coder 7B 写代码）、GPU 验证；接入聚言"本地大脑"与 Hermes / OpenCode | 想零成本离线推理的用户 |
| [03-hermes-opencode.md](03-hermes-opencode.md) | Hermes 与 OpenCode 基础操作；两者与聚言 MCP / 模型池、Ollama 本地模型、Qwen4 fallback / provider 的对接配置与验证 | 想把聚言挂进 Agent 平台的用户 |
| [04-local-models.md](04-local-models.md) | **本地模型配置总览**：Ollama ↔ 聚言 / Hermes / OpenCode 的字段与配置片段；Open WebUI 图形界面的安装、启动、环境变量与 Windows 坑；令牌轮换、验证清单与地址表 | 要把本地模型接入所有平台的用户 |
| [05-qwen4-strata.md](05-qwen4-strata.md) | **Qwen4-35B 本地部署**：Strata / q4-lite 安装、Compact + PLE + MTP 模型文件、项目内路径与 ASCII 联接、8K 启动与测速、暂停释放显存、聚言 / Hermes / OpenCode / Open WebUI 对接、24GB 内存下的降级与常见坑 | 想在 8GB 显存上跑 35B MoE 的用户 |
| [06-memory.md](06-memory.md) | **记忆库使用指南**：新建/编辑/搜索、会话关联、自动关联逐条/批量选择、导入导出/重复整理/孤儿修复、三种注入方式、回复卡存入记忆库、向量检索与 8GB 模型选择、MCP 记忆工具、数据与隐私 | 所有使用记忆库的用户 |

截图索引（位于 `img/`，界面以实际构建为准）：

| 文件 | 内容 |
| --- | --- |
| `img/polychat-main.png` | 聚言主界面（聚合对话 + 标签条 + 会话侧栏） |
| `img/polychat-topbar-more.png` | 顶栏收起后的「更多功能」菜单（账号 / 记忆库 / 治理 / 接力 / 导出 / 清空） |
| `img/polychat-account-guest.png` | 账号与同步 · 游客身份卡（登录 Gitea / 云备份限制） |
| `img/polychat-about.png` | 关于聚言（版本、AppID、运行环境、身份、在线更新） |
| `img/polychat-main-light.png` | 浅色主题下的聚言主界面（极光背景、单会话示例） |
| `img/polychat-appearance-card-light.png` | 外观卡特写（浅色，主题/背景/阅读/字号与说明） |
| `img/polychat-appearance-card-dark.png` | 外观卡特写（深色，主题/背景/阅读/字号与说明） |
| `img/polychat-provider-logos.png` | 链接窗口 · 站点品牌 Logo + 能力图标条（文本 / 识图 / 生图 / 视频 / 联网 / 思考 / 本地） |
| `img/polychat-site-caps-tip.png` | 站点能力图标特写：豆包「图片生成 · 需登录」悬停 Tooltip 与锁标 |
| `img/polychat-brain-window.png` | 本地大脑独立窗口（配置摘要 / 本机对话 / 发送区） |
| `img/polychat-ctx-menu.png` | 回复卡右键快捷菜单 |
| `img/polychat-acct-mcp.png` | 账号与同步 · 运行状态 + 本机服务卡片（MCP/供给开关、端点、令牌、示例） |
| `img/polychat-memory.png` | 记忆库弹窗（列表/编辑、标签、关联会话、自动关联胶囊/三态总开关、向量检索状态） |
| `img/polychat-acct-brain.png` | 账号与同步 · 本地生态卡片（服务列表 + 模型后端预设/引擎状态/测试连接/高级折叠） |
| `img/polychat-acct-qwen4.png` | 本地生态内 Qwen4 35B 预设（Strata 8080、引擎状态、当前大脑摘要） |
| `img/polychat-gov.png` | 治理看板（三桶账本、供给统计、站点健康、封禁复盘） |
| `img/polychat-harness.png` | Agent 工作台（Harness 循环 timeline） |
| `img/polychat-stream-live.png` | 生成中的回复卡：卡底流式过程条（已接收字数 / 用时） |
| `img/polychat-hx-timeline.png` | Harness 时间线：分段说明 → 工具步 → 末尾终答块（工具步折叠为一行） |
| `img/polychat-hx-fold.png` | 待确认步骤默认展开并高亮（批准 / 拒绝） |
| `img/polychat-hx-fold-all.png` | 同一张时间线点「展开全部」后（参数与观察摊开） |
| `img/polychat-hx-filelink.png` | Harness 终答里的本机文件路径可点击定位 + 工具步「定位」按钮 |
| `img/polychat-web-newconv.png` | 网页侧新开会话后发送第二轮：提示「本轮已补发上一轮问答」 |
| `img/polychat-web-reseed-site.png` | 站点窗口里实际注入的补发内容（上一轮问答 + 本轮问题） |
| `img/polychat-acct-view-dev.png` | 账号与同步 · 开发版视图（视图切换器 + 开发工具卡） |
| `img/polychat-acct-view-user.png` | 账号与同步 · 用户版视图（开发工具与开发字段全部隐藏） |
| `img/hermes-chat.png` | Hermes Dashboard · Chat 页 |
| `img/hermes-models.png` | Hermes Dashboard · Models 页 |
| `img/hermes-mcp.png` | Hermes Dashboard · MCP 页（polychat 已连接） |
| `img/opencode-session.png` | OpenCode Web · 会话页 |
| `img/opencode-models.png` | OpenCode Web · 模型下拉（搜索 polychat 命中供给组） |
| `img/openwebui-models.png` | Open WebUI 模型下拉（本地双基座 + 聚言 `polychat-web` 同列） |
| `img/openwebui-chat.png` | Open WebUI 选择 `qwen3:8b` 的本地对话（真实本机推理） |

## 十分钟上手路径

1. 启动聚言，在「链接窗口」里只选 `demo` 演示站点，无需登录；确认可以发送后再按需接入获准使用的站点 → [01 · 基本使用](01-polychat.md#基本使用)。
2. 在聚合对话里发一句话，确认所选站点的回复卡出现 → [01 · 基本使用](01-polychat.md#基本使用).
3. 把结论/偏好写入记忆库，按需开启向量检索；回复卡书签可把本轮问答存入记忆库 → [06](06-memory.md).
4. 打开「账号与同步 → 本机服务」，复制端点与令牌 → [01 · 作为 MCP 使用](01-polychat.md#作为-mcp-server-使用重点).
5. 想完全离线 / 不消耗网页额度：装 Ollama 并拉取两套基座（Qwen3 8B 主力对话、Qwen2.5-Coder 7B 写代码）→ [02](02-ollama.md)；配好后可直接用「本地大脑」标签对话，零站点发送也会自动交给它 → [01 · 本地大脑](01-polychat.md#本地大脑独立窗口--harness-后端)。
6. 把聚言挂进 Hermes 或 OpenCode → [03](03-hermes-opencode.md).
7. 可选：在 8GB 显存上跑 Qwen4-35B MoE → [05](05-qwen4-strata.md)；先停 Ollama 8B，再启动 Strata，模型名 `qwen4-35b-a3b-custom-qwen4-compact`。
8. 源码用户可选 `启动本地服务.bat`（另需启动聚言；脚本包含 Open WebUI，而界面「全部启动」不含），然后打开 Ollama 图形界面 <http://127.0.0.1:3000>、Hermes <http://127.0.0.1:9119>、OpenCode <http://127.0.0.1:41730>；Open WebUI 的模型下拉默认有 `polychat-web` 与本地 Ollama 模型，Qwen4 启动后还会多出 `qwen4-35b-a3b-custom-qwen4-compact`。缺失时按 [04 · §7.3](04-local-models.md#73-模型来源与-polychat-web-缺失排查) 排查。

## 全局安全约定（所有文档通用）

- **真实发送警告**：聚言的 `polychat-web` 模型与 `aggregate_ask` / `site_image_gen` 工具会**真实发送**到已接入的免费网页端站点，消耗该站点当日额度并可能触发风控。演练供给时请只接入 `demo`（演示站点）；选择 Ollama 作大脑不会把 `polychat-web` 改成本地模型。`site_status` 不发起问答；`memory_search` 可读本机记忆，`memory_write` 会持久写入，开启向量时还可能调用配置的嵌入服务。
- **本地显存冲突**：在示例的 8GB 显卡上，Qwen4-35B（Strata 8080）与 Ollama 8B / Coder 7B 不能同时驻留。启动 Qwen4 前先 `ollama stop`（或让 `ollama ps` 为空）；切回 Ollama 前先 `strata launch --stop`。详见 [05](05-qwen4-strata.md)。
- **令牌即钥匙**：MCP / `/v1` 的 Bearer 令牌等同于本机模型池的使用权。配置示例中一律写作 `<你的令牌>`；复制真实令牌后勿粘贴到公开仓库、聊天群或截图。
- **轮换即重启**：在聚言里轮换令牌后，更新各客户端的令牌并重启仍缓存旧配置的常驻服务；一次性命令下次调用时使用新值。OpenCode 的 `/v1` `apiKey` 与 MCP header 是两处独立校验，只改一处会单边 401；改完两处仍 401，通常就是旧进程没结束。Open WebUI 的 Key 还存在 `webui.db` 里，需在管理设置或数据库中更新，光改启动环境变量不够。流程与进程核对见 [03 · 令牌轮换](03-hermes-opencode.md#4--令牌轮换与客户端重启).
- **禁言遵守**：站点横幅出现禁言 / 限制提示时，聚言会硬拦截该站发送并记录取证画像；请勿绕过。
- 按代码块注明的 shell 运行；路径中的 `<用户>` 请替换为本机用户名。

## 相关开发文档

实现、测试和旧资料分别见[开发指南](../development/README.md)与[资料清单](../README.md#历史与本地资料清单)。
