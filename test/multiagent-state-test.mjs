import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const MAState = require('../src/chat/multiagent-state.js');

let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log('PASS | ' + name); }
  catch (e) { fail++; console.log('FAIL | ' + name + ' | ' + (e && e.message || e)); }
};
const eq = (a, b, msg) => { if (a !== b) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' actual=' + JSON.stringify(a)); };
const ok = (v, msg) => { if (!v) throw new Error(msg || 'expected truthy'); };

const run = MAState.createRun({ goal: '状态内核测试', agents: ['demo', 'deepseek'], maxTurns: 2, timeoutMs: 1000, options: { tools: false } });
check('Run 创建并记录起始事件', () => {
  ok(run.id.startsWith('ma-run-'), run.id);
  eq(run.status, 'running');
  eq(run.tasks.length, 0);
  eq(run.events.length, 1);
  eq(run.events[0].type, 'run.start');
  eq(run.events[0].seq, 1);
});

const t1 = MAState.startTask(run, { i: 0, pid: 'demo', name: '演示站', hue: '#123456', role: '提议与拆解', final: false });
check('Task 创建并进入 streaming', () => {
  eq(t1.taskId, 'task-1');
  eq(t1.status, 'streaming');
  eq(run.tasks.length, 1);
  eq(run.events[run.events.length - 1].type, 'task.start');
});

MAState.settleTask(run, t1, {
  text: '正文一', ms: 12, source: 'sse', complete: true, finishSignal: 'sse_finished', cutKind: '',
  handoff: 'HANDOFF-1', artifacts: ['polychat/a.md', 'polychat/b.md'],
  hints: { next: 'deepseek', done: false }, envelope: { version: 1, structured: true }, steps: []
});
check('Task 完成提交产物与结构化信封', () => {
  eq(t1.status, 'done');
  eq(t1.artifacts.length, 2);
  eq(t1.artifactRefs.length, 2);
  eq(t1.artifactRefs[0].version, 1);
  eq(run.artifacts.length, 2);
  eq(t1.envelope.structured, true);
  eq(run.events.filter((e) => e.type === 'artifact.referenced').length, 2);
  eq(run.events[run.events.length - 1].type, 'task.done');
});

const t2 = MAState.startTask(run, { i: 1, pid: 'deepseek', name: 'DeepSeek', hue: '#654321', role: '整合交付', final: true });
MAState.settleTask(run, t2, {
  text: '正文二', ms: 8, source: 'sse', complete: true, finishSignal: 'sse_finished', cutKind: '',
  handoff: '', artifacts: ['polychat/a.md'], hints: { done: true }, envelope: { version: 1, structured: true }, steps: []
});
check('同一产物再次提交版本递增', () => {
  eq(run.artifacts.length, 3);
  const latest = run.artifacts[run.artifacts.length - 1];
  eq(latest.ref, 'polychat/a.md');
  eq(latest.version, 2);
  eq(t2.artifactRefs[0].version, 2);
  eq(run.artifactIndex['polychat/a.md'], 2);
});

check('事件日志只追加且序号连续', () => {
  const seqs = run.events.map((e) => e.seq);
  eq(seqs.join(','), seqs.map((_, i) => i + 1).join(','));
  const types = run.events.map((e) => e.type);
  ok(types.indexOf('artifact.referenced') >= 0);
  ok(types.indexOf('task.done') >= 0);
});

MAState.finishRun(run, 'done', '', 'max_turns');
const before = run.events.length;
MAState.finishRun(run, 'failed', 'ignored');
check('Run 完成后只收尾一次', () => {
  eq(run.status, 'done');
  eq(run.stopReason, 'max_turns');
  eq(run.events[run.events.length - 1].data.stopReason, 'max_turns');
  ok(run.endedAt > 0);
  eq(run.events.length, before);
  eq(run.events[run.events.length - 1].type, 'run.done');
});

check('状态可序列化且摘要计数正确', () => {
  const snap = MAState.serialize(run);
  eq(snap.tasks.length, 2);
  eq(snap.artifacts.length, 3);
  eq(snap.events.length, run.events.length);
  const sum = MAState.summary(run);
  eq(sum.done, 2);
  eq(sum.artifacts, 3);
});

const failed = MAState.createRun({ goal: '失败测试', agents: ['demo', 'deepseek'] });
const f1 = MAState.startTask(failed, { i: 0, pid: 'demo', name: '演示站', role: '提议与拆解' });
MAState.failTask(failed, f1, 'failed', '模拟失败');
MAState.finishRun(failed, 'failed', '模拟失败');
check('失败 Task 与 Run 事件完整', () => {
  eq(f1.status, 'failed');
  eq(failed.status, 'failed');
  eq(failed.events.filter((e) => e.type === 'task.failed').length, 1);
  eq(failed.events.filter((e) => e.type === 'run.failed').length, 1);
});

console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
process.exit(fail ? 1 : 0);