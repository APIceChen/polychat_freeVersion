# Harness 统一推理引擎与协作编排框架

[开发指南](README.md) · [测试说明](testing.md) · [大脑与本机工具](harness-brain-backend.md) · [多 Agent 架构方案](../multi-agent-architecture.docx)

本文定义 PolyChat 的统一推理循环与多 Agent 协作编排分层。目标是把聚合对话 Harness、Agent 工作台、MultiAgent 三类运行都收敛到“单任务运行器 + 外层编排器”的结构，避免每新增一个功能就复制一套循环、批准、停止与回复判定逻辑。

## 1. 设计目标与边界

- **单 Agent 循环统一**：所有“给一个成员一个目标 → 输出决策/工具调用/终答”的过程走同一套 Runner；工具开关只是能力配置，不是两套实现。
- **外层协作显式化**：谁下一个执行、如何分工、何时整个 Run 停止，由 Orchestrator 管理；Runner 不感知其他 Agent 与共享黑板。
- **模型提议，程序校验与提交**：模型只能输出路由、分工、收尾等提议；轮次/步骤/上下文/批准配额与最终状态由程序确定性裁决。
- **安全上限不取消**：非硬编码循环不等于无限循环。最大轮次、工具步数、上下文预算、批准配额仍作为次级安全阀保留。
- **浅继承 + 组合优先**：沿用 `SiteAdapter` 的类继承习惯，但循环骨架最多两层；流程模式、视图、回复来源、工具集通过策略/回调组合。
- **经典脚本兼容**：项目无构建步骤，`src/index.html` 按顺序加载 classic scripts；新增框架文件仍挂在共享全局作用域并保持依赖顺序。

## 2. 分层结构

```text
┌──────────────────────────────────────────────────────────┐
│ 视图 / 场景入口                                          │
│  聚合对话发送 · Agent 工作台 · MultiAgent 时间线          │
└───────────────────────┬──────────────────────────────────┘
                        │ 组装策略与视图回调
┌───────────────────────▼──────────────────────────────────┐
│ 外层：HxOrchestrator（协作循环，多 Agent 场景）           │
│  规划/派发 Task → 校验结果 → 路由/停止/收尾              │
│  - MaOrchestrator / Relay / Manual / Election / 后续评审 │
│  - 使用 MAState 记录 Run/Task/Artifact/Event             │
└───────────────────────┬──────────────────────────────────┘
                        │ 每个 Task 调用一次 Runner
┌───────────────────────▼──────────────────────────────────┐
│ 内层：HxRunner（单 Agent 任务循环）                       │
│  提示词 → runProvider → 回复沉降 → 决策循环 → 终答       │
│  - 复用 hxDrive / hxClassifyReply / 工具与批准 / 守卫     │
│  - 聚合回复卡、Agent 工作台、MultiAgent 成员任务共用      │
└───────────────────────┬──────────────────────────────────┘
                        │
┌───────────────────────▼──────────────────────────────────┐
│ 内核：Harness Kernel                                      │
│  HX_POLICY、hxPolicyOf、hxProtocol、AG_TOOLS、            │
│  hxDrive、HX_GUARDS、Stage/Tool/Obs 中间件、沉降/截断判定 │
└──────────────────────────────────────────────────────────┘
```

### 2.1 内核层（已有）

负责与模型决策直接相关的确定性规则：

- 协议与策略：`HX_POLICY`、`hxPolicyOf`、`hxProtocol`。
- 判断与终答：`hxClassifyReply`、`hxCutKind`、`hxStillWorking`、`hxCleanFinal`、`hxSettle`。
- 工具与批准：`AG_TOOLS`、`registerHarnessTool`、`hxToolNeedsApproval`、`hxPermResolve`、`hxStopped`。
- 循环扩展点：`HX_GUARDS`、`HX_STAGE_MIDDLEWARE`、`HX_TOOL_MIDDLEWARE`、`HX_OBS_MIDDLEWARE`。

内核不负责“下一位成员是谁”“这个阶段结束后是否还要再规划”等协作语义。

### 2.2 单任务运行器：`HxRunner`

文件：`src/harness/hx-runner.js`。

`HxRunner` 封装一次成员任务执行，屏蔽“直连回复”和“Harness 工具循环”的差异：

| 能力 | 说明 |
| --- | --- |
| 输入 | `{ prompt, timeoutMs, useTools, toolSteps }` |
| 输出 | `{ ok, status, text, ms, source, finishSignal, complete, cutKind, steps, stopped, error }` |
| 直连模式 | 创建临时 round → `runProvider` → 检查停止/失败 → 真实站点沉降复抓 → 文本清理与展示适配 |
| 工具模式 | 生成 `hxProtocol` 包装 → `runProvider` → `hxDrive` → 取终态（final/cap/stop/error）并归一化结果 |
| 既有 round 循环 | `HxRunner.driveRound(round, pid, resume)` / `HxRunner.wait(round)`：聚合回复卡与 Agent 共用，保留原 round 的 `hxView/hxPolicy`，返回统一 `{ok, loopStatus, steps, finalStep, error}` |
| 既有 round 首轮 + 循环 | `runner.runRound(round, { initialText, timeoutMs })`：Agent 工作台入口，统一首轮发送、停止登记与 Harness 循环 |
| 停止 | 通过 `control.isStopped()` 与 `round.aborted` 感知上层停止；轮内 `hxStopped` / `hxPermResolve` 继续由内核维护 |
| 活动登记 | 通过 `control.onActive(round)` / `onInactive(roundId)` 让编排器把活动轮次映射到 Task，支持统一停止与批准 |
| 视图钩子 | `hooks.onSteps(steps)`、`hooks.present(text)` 由场景决定是否刷新时间线或补站点引用 |
| 聚合首轮发送 | `HxRunner.sendRound(round, p, payload, timeoutMs, { quiet, after })` 统一静默标记、发送后处理与失败重绘 |
| 视图适配器 | `hxViewOf(round, pid)` + `round.hxView` 覆盖 `render/card/persist/present/scroll/activity/stopText`，循环内核不再按场景名分支 |

统一输出取代了原先 `maRunDirectTurn` / `maRunToolTurn` 两套实现。以后聚合回复卡、Agent 工作台也改用 `HxRunner` 时，只替换视图钩子与策略，不再各自处理停止/沉降。

### 2.3 外层协作编排器：`HxOrchestrator`

文件：`src/harness/hx-orchestrator.js`。

基类负责与具体流程无关的骨架：

- `startTask(pid, meta)`：通过状态模型创建 Task（含 `taskId`、角色、类型、final 标记）并触发绘制。
- `driveTask(pid, p, prompt, task, timeoutMs, useTools)`：调用 `taskRunner`；失败/停止统一写 `failTask`；成功通过 `parse` / `envelope` 钩子解析，再由 `settleTask` 统一提交正文、交接、产物与事件。
- `runTask(pid, prompt, timeoutMs, meta)`：组合 `startTask + driveTask`；工具是否启用由 `meta.useTools` 显式指定，缺省取 `hooks.toolsEnabled()`。
- `checkStop()` / `stopped()`：检查用户停止信号并抛出统一停止错误。
- `run()`：调用子类的 `runFlow()`，把返回的停止原因写入 `stopReason` 并返回 `{ status: 'done', reason }`。
- `registerGuard(fn)` / `judgeStop(info)`：统一停止裁决入口，依次执行 hooks.judgeStop、实例守卫与 `registerHxOrchestratorGuard` 全局守卫，返回 `{ stop, reason }` 并写入 `stopReason`。
- 内置守卫工厂 `HxOrchestrator.guards`：`modelDone()`（模型 `[[DONE]]` 收尾）、`maxTasks(limit)`（任务预算）、`noProgress(limit)`（重复产出无进展）；`MaOrchestrator` 默认注册 `modelDone`，并可按 `policy` 启用预算/无进展守卫。

子类/流程策略负责：

- `runFlow()`：按协作模板派发任务并返回停止原因。
- 当前实现 `MaOrchestrator` 覆盖 `relay` / `manual` / `election`；后续“评审—修订”“规划—重规划”应新增流程策略或 Orchestrator 子类，不复制 Runner。

### 2.4 共享状态

- `MAState`（`src/chat/multiagent-state.js`）继续作为 Run / Task / Artifact / Event 单一写者。
- Orchestrator 不直接拼事件；统一经 `startTask` / `settleTask` / `failTask` / `finishRun` / `appendEvent` 写入。
- Run 结束原因写入 `run.stopReason` 与 `run.done` / `run.failed` / `run.stopped` 事件：
  - `max_turns`：串行接力达到轮次上限
  - `route_done`：模型 `[[DONE]]` 提议被采纳
  - `integrated`：编排流程完成整合
  - `stopped`：用户停止
  - `error`：失败

## 3. 非硬编码循环的约定

1. **模型可提议**：成员结果可带 `next`、`done`、产物、交接、分工建议；模型不直接改状态。
2. **编排器校验**：检查成员是否合法、是否超过轮次/任务/上下文预算、是否至少完成一次交接、是否无进展。
3. **停止是返回值**：流程方法返回停止原因，不靠隐式全局变量猜测；失败/停止用异常沿统一 catch 收口。
4. **策略可注册**：后续新增停止规则优先挂 `judgeStop` 或 Orchestrator 守卫，不往循环体内堆条件分支。
5. **预算集中**：循环策略参数集中在 policy 对象（`hxPolicyOf` 与编排器 `policy`），避免散落魔法数。

## 4. 与现有实现的映射

| 现有位置 | 框架角色 | 处理方式 |
| --- | --- | --- |
| `src/harness/harness.js` | Kernel | 保留；继续提供 `hxDrive`、守卫、中间件、工具与策略 |
| `src/chat/lifecycle.js` `runProvider` | 回复获取适配 | 保留；由 `HxRunner` 调用，未来可进一步抽成 ReplyAdapter |
| `src/harness/agent.js` 合成 round | 单任务调用方 | 当前直接调 `hxDrive`；后续迁移到 `HxRunner` 共用沉降/输出契约 |
| `src/chat/multiagent.js` 流式函数 | 协作编排 | 迁移到 `MaOrchestrator extends HxOrchestrator`；单轮执行迁移到 `HxRunner` |
| `src/chat/multiagent-state.js` | 共享状态 | 保留；Orchestrator 通过状态 API 提交 |
| `hxView` 回调 | 视图适配 | 保持组合方式，不引入视图继承 |

## 5. 落地阶段

### 阶段 1（本次完成）

- 新增 `HxRunner`：统一直连/工具两种单任务执行、回复沉降、停止与结果契约。
- 新增 `HxOrchestrator`：统一 Task 生命周期、解析提交、停止检查、Run 停止原因。
- `multiagent.js` 改为 `MaOrchestrator extends HxOrchestrator`，流程模式方法化；移除 `maRunDirectTurn` / `maRunToolTurn` / `maCleanReply` 等重复实现。
- 保持现有 UI、协议、事件与测试行为不变。

### 阶段 2（已完成，2026-12-23）

- [x] 将 Agent 工作台与聚合回复卡接入 `HxRunner`：Agent 改走 `runner.runRound()`，聚合发送/重试/续跑改走 `HxRunner.driveRound()` / `HxRunner.wait()`；保留原 round、视图回调、批准与续跑行为。
- [x] 统一 Harness 循环结果契约：`driveRound` 返回 `loopStatus / ok / stopped / steps / finalStep / error`，Agent 状态映射不再自己判读最后一步。
- [x] 把 `hxView` 明确成视图适配器接口（`render/card/persist/present/scroll/activity/stopText`）：新增 `hxViewOf`，活动指示与停止文案改由视图适配器声明，Agent / MultiAgent 不再依赖 `isAgent` 分支。
- [x] 为 `HxOrchestrator` 增加可注册守卫与统一 `judgeStop` 返回值（模型收尾 / 任务预算 / 无进展），`MaOrchestrator` 的 `[[DONE]]` 提前收尾已改走 `judgeStop`。
- [x] 聚合首轮发送统一走 `HxRunner.sendRound`（静默、发送后处理、失败重绘）；多站并发派发属于外层编排，继续保留在 `lifecycle.js`。

### 阶段 3（后续）

- 引入声明式任务模板或 Planner 输出 DAG，当前三流程退化为模板策略。
- 支持可选“规划—执行—评审—修订”循环与协商；仍由程序校验与封顶。
- 评估 Run 快照持久化、重启恢复与审计。

## 6. 开发约定

- 新增跨场景能力优先问：属于 Kernel（决策/工具/守卫）、Runner（单任务）、Orchestrator（多 Agent）还是 View（展示）？不要直接塞进 `multiagent.js`。
- 继承层级保持：`HxOrchestrator → MaOrchestrator`（以及必要流程子类）；工具、视图、回复来源使用组合注入。
- 修改循环必须同时更新测试：
  - 纯 Node：`test/multiagent-state-test.mjs`、`test/hx-orchestrator-test.mjs`
  - 离线 CDP：`test/run-cdp.mjs cdp-test75-multiagent.mjs`、`cdp-test77-multiagent-roles.mjs`
  - 回归：`cdp-test18-sessions-memory-status.mjs`、`node test/hx-classify-test.mjs`
- 新脚本必须加入 `src/index.html` 且顺序正确（内核 → Runner → Orchestrator → 场景脚本）。
