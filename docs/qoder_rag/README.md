# Qoder RAG · PolyChat 本地部署经验

> **原位归档**。只保留 2026-12-07 的部署经验与入库记录，以下状态非实时同步结果；当前操作见[使用手册](../usage/README.md)。

> 本目录是 Qoder 知识库（QMind）的本地底稿，便于离线检索、版本回溯与重新入库。
> 沉淀日期：2026-12-07 · 对应代码：当时工作区 · 详细操作手册：[docs/usage](../usage/README.md)

## 内容

| 文档 | 内容 |
| --- | --- |
| [01-本地部署经验.md](01-本地部署经验.md) | 最终形态、版本/端口、模型与磁盘、启动顺序、四平台对接、实测性能、常见坑、安全边界、经验结论 |

## 与 Qoder 知识库的对应

| 项目 | 值 |
| --- | --- |
| QMind notebook | **待绑定**：当前 host 的 Notebook scope/policy 拒绝了 `create_notebook`（`permission_denied`），需要在 Qoder 中新建/绑定知识库后用 `@` 选中，或提供 notebookId |
| source | `01-本地部署经验.md`（待入库） |
| 同步方式 | 本地 Markdown → QMind `add_source`（file 或 text） |
| 更新策略 | 先改本地文档，再更新/重建对应 source，避免两边漂移 |

> 注意：本目录内容会进入知识库检索，不要写入真实令牌、账号邮箱、绝对用户目录等敏感信息。当前文档中的路径与端口均为部署说明，不含凭据。

## 入库状态

- [x] 本地底稿完成
- [ ] Qoder 知识库 notebook 绑定（等待用户在 Qoder 中创建/选择）
- [ ] `01-本地部署经验.md` 入库并确认索引完成

## 关联文档

- [使用文档总览](../usage/README.md)
- [Ollama 部署](../usage/02-ollama.md)
- [Qwen4 / Strata](../usage/05-qwen4-strata.md)
- [Agent 扩展：记忆库审计](../agent_addon/01-memory.md)
- [Agent 扩展：网页访问本地数据](../agent_addon/02-local-data-access.md)