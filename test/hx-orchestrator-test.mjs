import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const MAState = require('../src/chat/multiagent-state.js');
const { HxOrchestrator, registerHxOrchestratorGuard } = require('../src/harness/hx-orchestrator.js');

let pass = 0, fail = 0;
const test = async (name, fn) => {
  try { await fn(); pass++; console.log('PASS | ' + name); }
  catch (e) { fail++; console.log('FAIL | ' + name + ' | ' + (e && e.message || e)); }
};
const eq = (a, b, msg) => { if (a !== b) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' actual=' + JSON.stringify(a)); };
const ok = (v, msg) => { if (!v) throw new Error(msg || 'expected truthy'); };

const baseOpts = (run, extra) => Object.assign({
  model: MAState, run,
  hooks: {
    agentOf: (pid) => ({ name: pid === 'demo' ? '演示站' : pid, hue: '#123456' }),
    parse: (out) => ({ body: out.text, handoff: out.handoff || '', artifacts: out.artifacts || [], hints: out.hints || {} }),
    envelope: (parsed) => ({ structured: !!parsed.handoff })
  },
  taskRunner: async (pid, p, prompt, task, timeoutMs, useTools) => ({
    ok: true, text: '正文-' + task.taskId, handoff: 'handoff-' + task.taskId,
    artifacts: ['out/' + task.taskId + '.md'], hints: {}, source: 'sse', complete: true
  })
}, extra || {});

await test('runTask 统一创建、提交 Task 并返回解析结果', async () => {
  const run = MAState.createRun({ goal: '编排任务', agents: ['demo'], maxTurns: 2, timeoutMs: 1000, options: {} });
  const orch = new HxOrchestrator(baseOpts(run));
  const out = await orch.runTask('demo', '执行', 1000, { role: '规划', kind: 'plan' });
  eq(out.task.status, 'done');
  eq(out.task.kind, 'plan');
  eq(out.task.text, '正文-task-1');
  eq(out.parsed.handoff, 'handoff-task-1');
  eq(run.tasks.length, 1);
  eq(run.artifacts.length, 1);
});

await test('runTask 记录不完整输出并追加 task.incomplete 事件', async () => {
  const run = MAState.createRun({ goal: '截断监测', agents: ['demo'], maxTurns: 2, timeoutMs: 1000, options: {} });
  const orch = new HxOrchestrator(baseOpts(run, {
    taskRunner: async () => ({
      ok: true, text: '半截正文', handoff: '', artifacts: [], hints: {},
      source: 'dom', finishSignal: 'dom_stable', complete: false, cutKind: 'prose'
    })
  }));
  const out = await orch.runTask('demo', '执行', 1000, {});
  eq(out.task.complete, false);
  eq(out.task.cutKind, 'prose');
  ok(run.events.some((e) => e.type === 'task.incomplete' && e.data && e.data.taskId === out.task.taskId && e.data.cutKind === 'prose'), 'expected task.incomplete event');
});

await test('runTask 记录续写补全并追加 task.repaired 事件', async () => {
  const run = MAState.createRun({ goal: '截断续写', agents: ['demo'], maxTurns: 2, timeoutMs: 1000, options: {} });
  const orch = new HxOrchestrator(baseOpts(run, {
    taskRunner: async () => ({
      ok: true, text: '完整正文含续写', handoff: '交接', artifacts: [], hints: {},
      source: 'dom', finishSignal: 'dom_stable', complete: true, cutKind: '', repairKind: 'prose', repairAdded: 12
    })
  }));
  const out = await orch.runTask('demo', '执行', 1000, {});
  eq(out.task.complete, true);
  eq(out.task.repairKind, 'prose');
  eq(out.task.repairAdded, 12);
  ok(run.events.some((e) => e.type === 'task.repaired' && e.data && e.data.taskId === out.task.taskId && e.data.repairKind === 'prose' && e.data.repairAdded === 12), 'expected task.repaired event');
  ok(!run.events.some((e) => e.type === 'task.incomplete'), 'repaired task should not emit task.incomplete');
});

await test('run() 写入 runFlow 返回的 stopReason', async () => {
  class FlowOrch extends HxOrchestrator {
    async runFlow() { return 'integrated'; }
  }
  const run = MAState.createRun({ goal: '收口', agents: ['demo'], maxTurns: 2, timeoutMs: 1000, options: {} });
  const orch = new FlowOrch(baseOpts(run));
  const res = await orch.run();
  eq(res.status, 'done');
  eq(res.reason, 'integrated');
  eq(orch.stopReason, 'integrated');
});

await test('modelDone 守卫仅在 allowModelDone 时裁决 route_done', async () => {
  const run = MAState.createRun({ goal: '收尾', agents: ['demo'], maxTurns: 2, timeoutMs: 1000, options: {} });
  const orch = new HxOrchestrator(baseOpts(run));
  orch.registerGuard(HxOrchestrator.guards.modelDone());
  const parsed = { body: 'done', handoff: '', hints: { done: true } };
  eq(orch.judgeStop({ parsed, allowModelDone: false }), null);
  const d = orch.judgeStop({ parsed, allowModelDone: true });
  ok(d && d.stop, 'expected stop');
  eq(d.reason, 'route_done');
  eq(orch.stopReason, 'route_done');
});

await test('maxTasks 守卫按任务计数停止', async () => {
  const run = MAState.createRun({ goal: '预算', agents: ['demo'], maxTurns: 2, timeoutMs: 1000, options: {} });
  const orch = new HxOrchestrator(baseOpts(run));
  orch.registerGuard(HxOrchestrator.guards.maxTasks(2));
  eq(orch.judgeStop({ taskCount: 1 }), null);
  const d = orch.judgeStop({ taskCount: 2 });
  ok(d && d.stop, 'expected stop');
  eq(d.reason, 'max_tasks');
});

await test('noProgress 守卫在重复产出时停止', async () => {
  const run = MAState.createRun({ goal: '无进展', agents: ['demo'], maxTurns: 2, timeoutMs: 1000, options: {} });
  const orch = new HxOrchestrator(baseOpts(run));
  orch.registerGuard(HxOrchestrator.guards.noProgress(2));
  eq(orch.judgeStop({ parsed: { body: '同一回复', handoff: '' } }), null);
  const d = orch.judgeStop({ parsed: { body: '同一回复', handoff: '' } });
  ok(d && d.stop, 'expected stop');
  eq(d.reason, 'no_progress');
});

await test('全局注册守卫与 hooks.judgeStop 均参与裁决', async () => {
  const run = MAState.createRun({ goal: '注册守卫', agents: ['demo'], maxTurns: 2, timeoutMs: 1000, options: {} });
  const hookOrch = new HxOrchestrator(baseOpts(run, { hooks: { judgeStop: () => ({ stop: true, reason: 'hook_stop' }) } }));
  const hd = hookOrch.judgeStop({});
  ok(hd && hd.stop, 'expected hook stop');
  eq(hd.reason, 'hook_stop');
  registerHxOrchestratorGuard((ctx) => (ctx.flag ? { stop: true, reason: 'global_stop' } : null));
  const orch = new HxOrchestrator(baseOpts(run));
  eq(orch.judgeStop({ flag: false }), null);
  const d = orch.judgeStop({ flag: true });
  ok(d && d.stop, 'expected global stop');
  eq(d.reason, 'global_stop');
});

console.log('\nHxOrchestrator 测试：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
