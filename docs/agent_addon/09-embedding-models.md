# 09 · 记忆 Embedding 模型对比与 8GB 显存策略

> **硬件实测快照**。显存和时延不可直接类推；基准脚本需要模型服务，不属于纯离线单测。

> 状态：nomic-embed-text 已实测；bge-m3 / bge-zh 未安装，对比脚本已提供，质量评测待补。日期：2026-12-09。
> 关联：[06-lancedb-vector-store.md](06-lancedb-vector-store.md) · [07-vector-testing.md](07-vector-testing.md) · [usage/06-memory.md](../usage/06-memory.md)

## 1 · 结论

- 默认继续用 **`nomic-embed-text`**：768 维、体积小，8GB 显存下可与 `qwen3:8b` 同时驻留；冷启动首次约 8.1s，模型已加载后 5 条中文短文本约 60ms（本机实测）。
- `bge-m3` / `bge-zh` 更适合中文语义，但需要额外下载且占用更多显存/内存；当前机器未安装，**不宣称质量更好**。装好后用 `npm run test:embed` 对比延迟与维度，再用真实记忆样本评估召回。
- 向量检索始终是可选增强：embedding 不可达、模型缺失、维度不匹配时自动回退 JSON 向量或关键词，不阻塞发送与记忆保存。

## 2 · 实测记录（2026-12-09，RTX 5060 8GB / 24GB RAM）

| 模型 | 维度 | 冷启动 5 条 | 已加载 5 条 | 状态 |
| --- | --- | --- | --- | --- |
| nomic-embed-text | 768 | 8146ms | 60ms | 已安装，可用 |
| bge-m3 | — | — | — | 未安装（`model "bge-m3" not found`） |
| bge-zh | — | — | — | 未安装（`model "bge-zh" not found`） |

命令：

```bash
npm run test:embed
# 或指定模型/端点
node test/embed-bench.mjs --base http://127.0.0.1:11434/v1 --models nomic-embed-text,bge-m3
```

脚本只调用本机 `/v1/embeddings`，不向网页站点发送内容，不下载模型。

## 3 · 8GB 显存策略

1. **默认 nomic**：0.6GB 级别，和 `qwen3:8b` 可共存；优先保证对话，不因向量把主模型挤爆。
2. **bge-m3 前后错峰**：
   - 先 `ollama stop qwen3:8b`（或 `ollama ps` 确认无大模型驻留）；
   - 再同步/查询向量；
   - 完事后 `ollama stop bge-m3` 或等待 Ollama 自动卸载，再启动大模型。
3. **Qwen4-35B（Strata 8080）运行期间不要加载 bge-m3**：22GB 模型与额外 embedding 争内存/显存；需要时先停 Strata，或只用 nomic。
4. **批量同步限制**：聚言按批（默认 8 条）调用 embedding；首次建库/大批导入后，先小批量验证，避免长时间占卡。
5. **失败回退**：模型不存在/超时/维度不一致时，记忆库仍可关键词检索；不会把 `pc.memory` 写坏。

## 4 · 切换模型

- 记忆库「向量检索」右侧输入框可填任意 Ollama embedding 模型名（带建议列表）。
- 换模型后向量维度会变化；聚言检测到模型变化会清空 LanceDB 表并重建（`lanceSync` 的 `meta.model` 比较），JSON 后端按模型名校验缓存。
- 重建期间检索回退关键词；状态栏会显示「同步中 / 回退」。

## 5 · 待补

- 下载 bge-m3 / bge-zh 后补延迟、显存占用、同一批中文记忆的 topK 命中对比。
- 真实 768 维 nomic 召回评估（当前自动化多为 mock 语义向量）。
- 8GB 下 qwen3:8b + nomic 同时驻留的峰值显存观测。