# 聚言 PolyChat 文档

按任务选入口。这里描述 **2026-12-17（北京时间）的 `1.0.2`**。安装包和下载说明在 [polychat_releaseVersion](https://github.com/APIceChen/polychat_releaseVersion)。已安装的 1.0.1 可在关于页更新到本版。

| 要做什么 | 从哪里开始 |
| --- | --- |
| 第一次使用、连接模型、管理记忆 | [使用手册](usage/README.md) → [聚合对话](usage/01-polychat.md#基本使用) · [本地模型](usage/04-local-models.md) · [记忆库](usage/06-memory.md) |
| 理解实现、排错、跑回归 | [开发指南](development/README.md) → [UI 规范](development/ui-guidelines.md) · [接口契约](development/integrate-openai-endpoint.md) · [大脑与工具](development/harness-brain-backend.md) · [治理](development/governance-panel.md) · [测试分级](development/testing.md) |
| 新增或修改界面 | [Electron UI 开发规范](development/ui-guidelines.md) → [开发指南](development/README.md) · [测试分级](development/testing.md) |
| 判断某项功能是否已发布 | [全版本 Changelog](../CHANGELOG.md) → [Unreleased](releases/unreleased.md) · [1.0.2](releases/1.0.2.md) · [1.0.1](releases/1.0.1.md) · [1.0.0](releases/1.0.0.md) |
| 新增页面、查旧资料 | [维护规范与模板](maintenance.md) · [历史与本地资料清单](#历史与本地资料清单) |

只想试用时，先只选「演示站点」，不要接入真实站点或外部客户端。真实网页会收到提问及附加上下文；使用自己配置的模型服务时，请先确认目标地址。

## 历史与本地资料清单

不另建同文副本。旧资料原位标明用途，旧网址保留入口；本地笔记按文件名追溯，不作为发布证据。

| 范围 | 用途与读法 |
| --- | --- |
| [Agent 专题 01–11](agent_addon/README.md) | 按主题保留实现审计、方案、历史基准、构建与更新记录。旧行号和测试数字只对应原快照。当前入口见开发指南。 |
| [问题经验库 001–003](issues/README.md) | 复盘、待评估和部分实现分列。002/003 是工作区材料；文件注册不等于已实现完整产物框架或操作系统隔离。 |
| [平台条款调研](platform-terms.md) · [Qoder 本地部署底稿](qoder_rag/README.md) | 历史参考，非实时条款、账号状态或当前安装步骤。具体部署以使用手册为准。 |
| [原供给文档](integrate-openai-endpoint.md) · [原大脑文档](harness-brain-backend.md) · [原治理文档](governance-panel.md) | 旧路径和章节锚点保留，正文统一在 `development/`。 |
| `docs/prd-bridge.md` · `docs/strategy/{README,goal}.md` | 本机忽略的原始需求与内部战略，保留原件，不随文档分发。文档版本号不是产品版本。 |
| `docs/todo/` | 本机忽略的 36 篇任务笔记：001–007 桥接与本地模型；008–013、015 记忆、权限与界面；017 更新；018–028 渲染、会话、开发模式与目录调整；029–035 形态、供给和协议；036–038 服务与文件路线。014、016 不在本地清单，未补号。 |
| 仓库根与运行目录 | 根 `README.md` 是启动入口；`LICENSE` 是许可，`AGENTS.md` 和 `.qoder/` 是工作指引。测试生成的 `test/agent-sandbox-note.md`、`docs/supply-traces/`、`docs/ban-forensics/`、测试快照及构建目录不是手册，不收录、不外传。 |

文档分发应从本页沿链接收集所需页面与静态插图，不能整目录复制 `docs/`。旧任务编号、截图与第三方版本仅用于定位，不据此推断当前行为。
