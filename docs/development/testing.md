# 测试分级与验证记录

[开发指南](README.md) · [维护规范](../maintenance.md) · [版本边界](../releases/unreleased.md)

## 选哪些测试

本项目没有统一的 `npm test`。先读 `package.json` 和具体脚本，区分三种对象：临时文件、独立 Electron 实例、真实客户端。名称带 `test` 不代表离线或无副作用。

| 改动 | 入口 | 前置与检查点 |
| --- | --- | --- |
| 文件与服务配置 | `npm run test:file`、`node test/client-token-sync-test.mjs`、`node test/local-services-config-test.mjs` | 临时工作区与虚拟用户目录。核对文件登记/读取、客户端配置的备份/更新、Ollama 启动环境中的 `OLLAMA_CONTEXT_LENGTH`。配置测试可能探测本机端口。 |
| 服务进程 | `node test/local-services-test.mjs` | 会起停本机假进程；先确定 18999–19003 全部空闲。不要指向已用端口。 |
| 渲染与工具对话 | `test/cdp-test58-reply-render-adapter.mjs`、`npm run test:harness` 对应 23、26、28 | 仅在隔离实例用 `demo`。核对回复结构、阶段与修复、上下文和滚动、批准写入与撤销。Harness 工作区也必须独立。 |
| 统一规则单测 | `node test/hx-classify-test.mjs` | 纯 Node：`hxClassifyReply` 统一判定 final（标记/JSON/半截抢救/普通 Markdown）/tool/invalid，聚合 Harness 与 Agent 工作台共用。 |
| 真实 WebLLM 实测 | `POLYCHAT_LIVE_WEBLLM=1 node test/cdp-test74-harness-webllm-live.mjs` | 显式 opt-in，不进默认回归；需带 `--remote-debugging-port` 且已登录目标站点的开发实例（`CDP_PORT`、`LIVE_SITES`、`LIVE_CASES` 可调）。先快照 `pc.*`，每个用例在站点开新对话；覆盖直答管道表、工具引导（fs.list/fs.read）、DeepSeek 搜索表格与 Agent 工作台真实 WebLLM 驱动。结束后还原 `pc.*` 并 reload 校验；站点侧新建对话记录需人工清理。 |
| MultiAgent 接力 | `node test/run-cdp.mjs cdp-test75-multiagent.mjs` | 离线隔离实例，stub `runProvider`：验证 P0 结构化交接/黑板/产物引用与停止、P1 每轮 Harness 只读自动执行与 `fs.write` 时间线批准→撤销、P2 `[[NEXT]]` 路由与 `[[DONE]]` 提前整合；M1 状态内核断言 Run/Task/Artifact/Event、结构化信封、产物版本与生产任务、普通文本降级，不触达真实站点。 |
| MultiAgent 状态内核 | `node test/multiagent-state-test.mjs` | 纯 Node，无实例：Run/Task/Artifact/Event 创建、任务结算、同一产物版本递增、事件序号只追加、Run 只收尾一次、序列化与失败事件。 |
| Harness 编排器 | `node test/hx-orchestrator-test.mjs` | 纯 Node：`HxOrchestrator` Task 生命周期、`runFlow` 停止原因、`judgeStop` 与 modelDone/maxTasks/noProgress 守卫、hooks/全局守卫注册。 |
| MultiAgent 角色编排 | `node test/run-cdp.mjs cdp-test77-multiagent-roles.mjs` | 离线隔离实例，stub `runProvider`：新 UI 流程图标按钮 + Tooltip、Orchestrator/并行控件、清空/停止/运行图标按钮、成员打开站点图标；勾选未就绪站点自动打开站点窗口；手动编排规划→Specialist→整合、角色标签；Specialist 串行最大并发 1、并行最大并发 2；推举 3 提案 + 3 匿名投票（P1/P2/P3）→ P2 当选 → 分工/整合与事件链。 |
| 顶层外壳与页面历史 | `node test/run-cdp.mjs cdp-test79-page-history.mjs` | 离线隔离实例，stub `runProvider`：验证 `#featureTabs` / `#siteTabs` 分组、聚合页自有 sidebar 与 bind dock 且切页隐藏、MultiAgent 三分栏、运行历史写入 `pc.maHistory`、清空当前不删历史、只读回放、回放配置复跑、单条删除与清空历史（不影响当前时间线）；不触达真实站点。 |
| MultiAgent 执行路径与截断监测 | `node test/run-cdp.mjs cdp-test80-execution-path.mjs` | 离线隔离实例，stub `runProvider`：合成 DOM 验证思考子树过滤/叶子正文优先/千问“已完成分析，参考了N篇资料”进度行过滤；推举 3 提案 3 投票 → 规划 → 2 Specialist → 整合，覆盖长 Specialist 输出不进提示词截断、DOM 不完整任务写 `task.incomplete` 事件、执行路径阶段链/采集统计/告警徽标/详情事件日志、磨砂玻璃表面、滚动吸顶磨砂玻璃与整块收起/展开、任务行定位高亮/站点对话跳转/事件跳转，以及 HxRunner 不完整输出自动续写拼接与 `task.repaired` 标记。 |
| MultiAgent 配置轨与引导 | `node test/run-cdp.mjs cdp-test81-multiagent-rail-guide.mjs` | 离线隔离实例：验证配置轨满高贴合视窗、`overflow:hidden` 无外部滚动、仅成员列表内部细滚动、长提示段落已移除；四区块悬停/聚焦时当前区块轻微高亮、其余区块渐隐置灰、`?` 入口默认隐藏且仅当前区块显现；二级引导页按分区高亮/关闭按钮/Esc/遮罩关闭/填入示例目标、手动编排隐藏最大轮次与未开工具隐藏工具步数、1180×680 最小视窗适配；不触达真实站点。 |
| MultiAgent 实盘 | `POLYCHAT_LIVE_WEBLLM=1 node test/cdp-test76-multiagent-live.mjs` | 显式 opt-in，同 74 前置与还原约束；默认豆包+DeepSeek、2 轮串行接力，验证真实 WebLLM 按结构化小节与角色完成提议和整合交付。站点侧新建对话需人工清理。 |
| MultiAgent 示例 1-6 实盘 | `POLYCHAT_LIVE_WEBLLM=1 node test/cdp-test78-multiagent-examples-live.mjs` | 显式 opt-in，同 74 前置与还原约束；默认 `LIVE_SITES=yuanbao`，成员不足时补 `demo` 以验证三成员流程（`LIVE_FILL_DEMO=0` 可关闭；`LIVE_CASES`、`LIVE_RETRIES`、`LIVE_TURN_TIMEOUT` 可调）。覆盖串行接力、手动编排串行/并行、推举编排、推举并行、只读工具（自动拒绝写/执行批准）。断言停止原因、任务链、事件、并行时间重叠、只读工具、无登录/次数上限提示；快速失败时自动重试。真实站点游客次数用尽会要求登录，站点侧新建对话需人工清理。 |
| Harness 上下文 | `node test/cdp-test72-harness-context.mjs` | 独立 profile 与端口 9350，仅 `demo`：自动采纳上一轮终答、元信息与采纳来源、网页侧新会话补发、关联记忆注入、截断上限、纯 Markdown 直接终答（协议 v2）、半截长文补全提醒与 `[[FINAL]]` 重答、共享上下文优先脱思考正文、P0 统一回复契约（source/finishSignal/complete/cutKind/answerText）及历史持久化。 |
| SSE 旁路解析 | `node test/net-capture-test.mjs` | 纯 Node，无实例：豆包/DeepSeek SSE 事件流解析、CP1252 乱码还原、完成状态标记。 |
| 清空聚合与关联 | `node test/cdp-test73-clear-bindings.mjs` | 仅 `demo` + 合成 Kimi 绑定：清空并重置站点时解除被重置站点旧关联、保留未重置站点关联、撤销恢复关联、不重置时保留旧关联、切换会话不再被旧绑定导航回旧会话。 |
| 记忆与向量 | 34、52、53；`npm run test:vector` 对应 43、36、37、39、41、44、45、40、42 | 先分开验证关键词、权限、UI 生命周期、查询与写入时机。模拟嵌入可检查混合检索链路，不能证明真实模型质量。完整清单另见[向量历史记录](../agent_addon/07-vector-testing.md)。 |
| 供给与本机接口 | `test/cdp-test67-supply-executor.mjs` 至 `test/cdp-test71-local-services.mjs` | 67：消息、缓存、SSE、并发、取消、cid 和 trace；68：OpenAI 工具决策与回传；69：无状态 MCP 和旧握手；70：隐藏会话与可见聊天隔离；71：服务面板与 Ollama 配置。不能一概按纯前端测试处理。 |

## 隔离要求

1. 先复制所需源码、用例及夹具到一次性目录。用户目录、`userData`、浏览器分区、工作区、日志与快照全部隔离。不要运行 `start:raw`，不带入登录态、密钥、真实客户端配置或 `.pc-run/`。禁用开发热刷新和真实服务探测。
2. 只连接本轮启动并核对 PID 的本机调试端口。`test/run-cdp.mjs` 会清理固定 profile、根据端口结束进程，还可通过 `CDP_SEED_PARTITION` 引入真实分区。23、26、28 使用固定 9222，不能只改 runner 端口。共享机器上不能直接照搬整套命令。
3. 每套用新档案，限定到演示页、临时 MCP 和测试自建的回环模拟服务。启动前阻断外网，检查脚本是否另起 Electron、访问现有服务、替换配置或读真实档案。只关闭本轮进程；截图、`test/.pre-*` 备份、日志和归档不得入库或外传。

## 本地验证：2026-12-17（北京时间）

Windows x64，Node 24.24.0，项目 Electron 45.6.1，基线 `0b9ad1b` 加工作区。用临时启动器复制并执行原用例，设置独立 `--user-data-dir`、`POLYCHAT_TEST_NO_VAULT=1`、`POLYCHAT_DEV_WATCH=0`，限制网络请求，单独放行用例自建的模拟嵌入服务。未改产品或原测试。下表按每套最终有效运行计一次。

| 用例 | 通过 / 断言 |
| --- | --- |
| Node：FileStore、客户端令牌同步、服务配置、服务进程 | 14/14、14/14、30/30、22/22 |
| Electron：58 回复渲染、23 演示对话与阶段、26 上下文与监控、28 协议韧性 | 9/9、56/56、35/35、40/40 |
| Electron：34 关键词、52 记忆生命周期、53 策略与向量目录 | 13/13、13/13、10/10 |
| Electron：37 混合召回、43 向量生命周期、44 查询时机、45 自动关联 | 11/11、19/19、14/14、16/16 |
| Electron：69 MCP 兼容 | 15/15 |

**4 套 Node 80/80，12 套 Electron 251/251，共 331 项**。另有 141 个项目 JS/MJS 文件通过 `node --check`，语法检查不计入功能断言。

- **不稳定项**：26 首轮 34/35，“上滚阅读时新步骤不打断（原位恢复）”失败，独立复跑 35/35。断言在 `.mon-body` 回到顶部后等新步骤或空闲，检查 `scrollTop < 4`；`src/harness/agent.js` 的 `renderMonRail()` 按刷新前是否贴底决定跟随或还原。未确定失败原因，不能视为已修复。
- **隔离影响**：初始网络限制连测试自身的模拟嵌入服务也阻断，37 出现 `fetch failed`，43、44 中止。仅放行本轮模拟端口后，三套都使用 LanceDB 通过。配置测试模拟 11434 关闭，未连接已在运行的 Ollama；真实模型推理、显存和吞吐不在结果内。
- **未运行**：没有直接运行两个批量 runner，完整向量套件包含自行重启、档案切换和故障注入，需另行验证子进程隔离。未跑其他依赖现有调试实例、按端口结束进程或操作真实服务的脚本。`test/real-doubao-smoke.mjs`、`test/local-clients-e2e.mjs`、`test-external/`、`test/embed-bench.mjs` 涉及真实站点、客户端、配置或模型，不属于本次离线验证；未验证 OAuth、云备份、在线升级和正式安装。

## FileStore 打包核对

1.0.2 的 `build.files` 已列入根目录 `file-store.js`。下面三条是纳入之前的核对：当时规则漏选，没有改配置，也没有因此生成安装包。

1. 当前 `main.js` 顶层加载 `./file-store.js`。`package.json` 的 `build.files` 明列根脚本、`package.json`、`src/**/*` 和 `node_modules/**/*` 等；后两项不匹配根目录文件。Windows 未声明补充文件、额外资源或构建钩子。`asarUnpack` 只处理已收集的 LanceDB 和 Arrow 文件，不会补收根模块。
2. 对当前 Windows 配置调用已安装的 `app-builder-lib` 26.18.0 `getMainFileMatchers()` 与 `createFilter()`：`main.js`、`preload.js`、`local-services.js`、`client-token-sync.js`、`package.json`、`src/index.html` 均匹配，`file-store.js` 不匹配。配置含正向模式，不触发空列表或纯排除模式下的默认全收集。入口中的 `require()` 不会自动扩展此列表。
3. 只读检查现有 `dist-check/win-unpacked/resources/app.asar`：标称 1.0.1，未含 FileStore，包内旧 `main.js` 也没有该依赖。它不能证明当前工作区打出的包会启动或会失败。发版前应核对实际归档及隔离冷启动，再下运行时结论。
