# 003 · Harness 文件/产物流框架与路线（停止打补丁，先立框架）

> **方案，已部分试作，未发布**。下文“现状”是提案时的背景。工作区现有 `file-store.js` 使用 `.pc-files/manifest.json`，有 put/list/link/read，已初接部分附件与产物；抽取、GC、统一预览等仍是目标。此处 L1 指文件层，不等于[原生执行隔离 L1](002-local-exec-l1-sandbox.md)。见[实现说明](../development/README.md)。

状态： framework proposed（2026-12-14）。本文是技术框架与路线，**不含本轮代码改动**；既有补丁（附件落工作区、filelinks 下载、fs.write 产物）后续统一收编进本框架。

**定位（2026-12-14 修订）：Web LLM 优先，薄 Harness。** 主目标不是本机独立大而全的 Agent 运行时，而是与 Web LLM 结合：站点容器执行/生成 → Harness 下载产物 → FileStore 登记 → 抽取文本进上下文 → 引用/预览/导出。本地模型路径保留但薄（L0+批准 + code-first Python），不建完整本地沙箱/多语言/PTC。Harness 只按本框架补"文件/产物桥 + 上下文契约 + 薄工具循环"，不扩张工具面。实施路线见 `docs/todo/038`。

## 1. 问题

当前二进制内容（PDF/图片/Office/站点产物/工具输出）没有统一子系统：

- 附件：文本内联进 prompt；二进制只作 dataUrl 挂内存，无 ID/URI、无持久化、无抽取；Harness 目标曾不含路径导致模型误读工作区文件（已临时补丁）。
- 站点产物：filelinks / 回复图片下载各自为政，未登记为可复用资源。
- 工具输出：fs.write 落工作区即结束，无产物登记/预览/下载/导出统一出口。
- 上下文：二进制/大输出靠各处截断，无统一预算与引用契约。

## 2. 主流 Harness 的共识（文件/二进制）

1. **文件是资源，不是上下文字节。** 上传 → 存储 → 以 ID/URI 引用（OpenAI `file_id` + `tool_resources.file_ids`；Anthropic Files API + tool_result 内 `file_id`；MCP `resources` 的 `uri`+`mimeType`）。上下文只带引用 + 有界抽取文本。
2. **沙箱挂载工作区，二进制由沙箱内代码解析。** OpenAI code_interpreter 把上传挂到 `/mnt/data`，产物写回并以 `file_id` 返回；Anthropic code execution 容器同理；E2B/LangChain deepagents 用 `upload_files()/download_files()` 在 host↔sandbox 边界搬运，跑完取产物。
3. **已知类型在摄入时抽取文本。** file_search / document loaders 把 pdf/docx/xlsx 转文本块进索引；模型读文本，原始二进制留给代码再解析。
4. **工具结果是结构化 content block。** text / image(base64) / resource_link / embedded resource；**大二进制不内联**，用 `resource_link(uri,mimeType)` 由宿主决定注入与预览（MCP resource 控制权在应用/用户，不在模型）。
5. **流式与上限。** stdout/stderr 流式回灌；输出截断带引用；产物单独下载；上下文预算统一 enforcement。
6. **隔离分级。** 本地 CLI 用 OS 原生沙箱（Anthropic sandbox-runtime：bubblewrap/seatbelt，无容器；Claude Code bash 亦用 bubblewrap）；SaaS 用托管容器/microVM（E2B Firecracker）；本地写入/执行保留批准闸门。

来源见文末链接。

## 3. 目标框架（五层）

### L1 FileStore（资源注册表，单一事实源）

- 位置：工作区 `.pc-files/` + manifest（userData 索引）。字段：`id, name, mime, size, sha256, origin(upload|site-artifact|tool-output), session, relPath, extractedRef, ts`。
- IPC：`file.put`(bytes/dataUrl/已有路径) / `file.list` / `file.read`(文本上限) / `file.link`(uri) / `file.download` / `file.gc`。
- URI：`pcfile://<id>`，同时保留工作区相对路径供沙箱代码直接读。
- 收编：附件上传、站点产物下载、fs.write/shell 产物**全部登记**进 FileStore，替代各自为政。

### L2 Ingestion / Extraction（摄入抽取）

- put 时按 mime 分流：文本直存；pdf/docx/xlsx/图片 → 抽取有界文本（沙箱 python pypdf/python-docx/openpyxl，或 Node 解析器），存 `extractedRef`，原始二进制保留。
- 上下文只注入抽取文本（有界）+ 引用；二进制永不内联。

### L3 Execution Boundary（执行分级，接 002）

- Web 大脑：站点容器执行/生成，Harness 只把产物下载登记进 FileStore，不在本机重跑站点代码。
- 本地大脑：沙箱挂载工作区（含 FileStore），代码执行读原始二进制；写入/执行批准闸门；当前 L0+，目标 L1（OS 原生沙箱适配器：Linux bwrap / macOS seatbelt / Windows 受限令牌·AppContainer）。

### L4 Tool Result Contract（工具结果契约）

- 统一 content block：`{type:text|image|resource_link|file}`。
- 二进制 → `resource_link{uri,mimeType,name,size}`，**不 base64 内联**；宿主/UI 解析预览/下载。
- 文本有界截断带引用；trace 账本记引用不记字节；上下文预算统一 enforcement。

### L5 Artifact Egress / UI（产物出口）

- 回复卡产物 chip：预览/下载/打开/导出；会话持久化引用；重试/续跑从 FileStore 重解析。
- 导出 Markdown/relay 带引用与抽取摘要，不带二进制。

## 4. 路线（Web 优先，三期）

详细任务/验收/依赖见 `docs/todo/038-web-first-file-artifact-roadmap.md`。概要：

- **P0 Web 产物桥 + FileStore 骨架**：资源注册 + 站点产物下载收编 + resource_link 契约 + 上下文引用注入 + 产物 chip。不改执行链路。
- **P1 摄入抽取 + Web 执行语义**：pdf/docx/xlsx 有界抽取进上下文；形式化"站点容器执行、Harness 只下载"；本地薄路径对齐（code-first Python 读 FileStore）。
- **P2 生命周期 + 可选分级**：配额/GC/会话绑定/导出/流式上限统一；L1 沙箱适配器可选（接 002），默认仍 L0+批准。

## 5. 非目标

- 不引入外部 RAG/托管沙箱服务（零成本默认）。
- 不做多语言运行时（Python 主语言）。
- 不内置容器/microVM（L2+ 仅可选）。
- 不把二进制 base64 塞进模型上下文。

## 6. 验证计划

- FileStore 单测：put/list/link/gc、路径穿越拒绝、mime 分流、抽取有界。
- CDP：上传 PDF → 产物 chip + 抽取文本进上下文 + 模型引用 pcfile://；站点产物登记；重试重解析。
- 回归：既有 Harness/附件/filelinks 套件在收编后全绿。

## 来源

- [Azure OpenAI Assistants Code Interpreter](https://learn.microsoft.com/en-us/azure/ai-services/openai/how-to/code-interpreter)
- [OpenRouter shell/bash + Files API + containers](https://aihot.virxact.com/items/cmtu95yrj13zjrofpyi8l8y89)
- [Claude Platform Agent 四件套 GA（Files API / code execution 产物 file_id）](https://fanweibin.cn/posts/2026-08-25-claude-platform-agent-gongju-quanmian-ga)
- [Anthropic sandbox-runtime（OS 级沙箱，无容器）](https://aihot.virxact.com/items/nj4rndmo45sc6mzp2smlwz4s2)
- [MCP Resources 规范（text/blob、uri、mimeType）](https://mcpcn.com/specification/draft/server/resources)
- [Langdock MCP File Outputs（resource_link/blob 处理）](https://docs.langdock.com/en/using-langdock/guides/integrations/mcp/mcp-file-outputs)
- [LangChain deepagents Sandboxes（upload_files/download_files 边界）](https://docs.langchain.com/oss/python/deepagents/sandboxes)
- [阿里云 FC Agent Sandbox E2B 兼容（Filesystem/Code Interpreter/产物）](https://help.aliyun.com/en/functioncompute/e2b-compatibility-explanation)
- [Microsoft Security：Claude Code bash bubblewrap 沙箱](https://www.microsoft.com/en-us/security/blog/2026/06/05/securing-ci-cd-in-agentic-world-claude-code-github-action-case/)
