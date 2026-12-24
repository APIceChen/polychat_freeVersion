/* 聚言 PolyChat — Harness 协作编排基类
 * 管理 Task 生命周期、解析提交与停止裁决；具体流程由子类 runFlow 实现，单任务执行委托 HxRunner。
 * classic script：加载于 harness.js 之后，场景脚本通过继承扩展。 */
'use strict';
const HX_ORCH_GUARDS = [];
function registerHxOrchestratorGuard(fn) { if (typeof fn === 'function') HX_ORCH_GUARDS.push(fn); }
class HxOrchestrator {
  constructor(opts) {
    const o = opts || {};
    this.model = o.model || null;
    this.runState = o.run || null;
    this.policy = Object.assign({}, o.policy || {});
    this.hooks = o.hooks || {};
    this.stopCheck = o.stopCheck || (() => false);
    this.taskRunner = o.taskRunner || null;
    this.guards = Array.isArray(o.guards) ? o.guards.slice() : [];
    this.stopReason = '';
  }
  registerGuard(fn) { if (typeof fn === 'function') this.guards.push(fn); return this; }
  hook(name) {
    const f = this.hooks[name];
    if (typeof f !== 'function') return undefined;
    return f.apply(null, Array.prototype.slice.call(arguments, 1));
  }
  stopped() { return !!this.stopCheck(); }
  stopError() { const e = new Error('STOPPED'); e.stopped = true; return e; }
  checkStop() { if (this.stopped()) throw this.stopError(); }
  startTask(pid, meta) {
    const o = meta || {};
    const a = this.hook('agentOf', pid) || { name: pid, hue: '' };
    const task = this.model.startTask(this.runState, {
      i: o.i != null ? o.i : ((this.runState && this.runState.taskSeq) || 0),
      pid, name: a.name, hue: a.hue, role: o.role || '成员', kind: o.kind || 'turn', final: !!o.final
    });
    this.hook('paint');
    return task;
  }
  async driveTask(pid, p, prompt, task, timeoutMs, useTools) {
    try {
      if (typeof this.taskRunner !== 'function') throw new Error('HX_TASK_RUNNER_MISSING');
      const out = await this.taskRunner(pid, p, prompt, task, timeoutMs, useTools);
      if (!out || !out.ok) {
        if (out && out.stopped) throw this.stopError();
        throw new Error((out && out.error) || '任务失败');
      }
      const parsed = this.hook('parse', out, pid, task) || { body: out.text, handoff: '', artifacts: [], hints: {} };
      const envelope = this.hook('envelope', parsed, out);
      this.model.settleTask(this.runState, task, Object.assign({}, out, {
        text: parsed.body || out.text,
        handoff: parsed.handoff || '',
        artifacts: parsed.artifacts || [],
        hints: parsed.hints || {},
        envelope: envelope || null
      }));
      if (out.repairKind && this.model && typeof this.model.appendEvent === 'function') {
        this.model.appendEvent(this.runState, 'task.repaired', {
          taskId: task.taskId, pid, repairKind: out.repairKind, repairAdded: Number(out.repairAdded) || 0
        });
      }
      if ((out.complete === false || out.cutKind) && this.model && typeof this.model.appendEvent === 'function') {
        this.model.appendEvent(this.runState, 'task.incomplete', {
          taskId: task.taskId, pid, source: out.source || 'dom', finishSignal: out.finishSignal || '',
          complete: out.complete !== false, cutKind: out.cutKind || ''
        });
      }
      this.hook('paint');
      return { task, result: out, parsed, envelope };
    } catch (e) {
      const stopped = this.stopped() || (e && e.stopped) || String(e && e.message) === 'STOPPED' || String(e && e.message || '').includes('请求已取消');
      if (task && task.status === 'streaming') {
        this.model.failTask(this.runState, task, stopped ? 'stopped' : 'failed', stopped ? '已停止' : ((e && e.message) || String(e)));
      }
      this.hook('paint');
      throw e;
    }
  }
  async runTask(pid, prompt, timeoutMs, meta) {
    const o = meta || {};
    const task = this.startTask(pid, o);
    const toolsOn = this.hook('toolsEnabled');
    const useTools = o.useTools != null ? !!o.useTools : toolsOn === true;
    return this.driveTask(pid, o.provider || this.hook('agentOf', pid), prompt, task, timeoutMs, useTools);
  }
  judgeStop(info) {
    const ctx = Object.assign({ orchestrator: this, run: this.runState }, info || {});
    const hookDecision = this.hook('judgeStop', ctx);
    if (hookDecision && hookDecision.stop) {
      this.stopReason = hookDecision.reason || 'done';
      return hookDecision;
    }
    const list = this.guards.concat(HX_ORCH_GUARDS);
    for (let i = 0; i < list.length; i++) {
      const d = list[i](ctx);
      if (d && d.stop) {
        this.stopReason = d.reason || 'done';
        return d;
      }
    }
    return null;
  }
  /* 子类实现：执行协作模板并返回结构化停止原因（max_turns / route_done / integrated / ...） */
  async runFlow() { throw new Error('HX_ORCHESTRATOR_RUNFLOW_MISSING'); }
  async run() {
    const reason = await this.runFlow();
    this.stopReason = reason || this.policy.defaultStopReason || 'done';
    return { status: 'done', reason: this.stopReason };
  }
}
/* 内置守卫工厂：按流程组合注册，模型只提议，程序确定性裁决 */
HxOrchestrator.guards = {
  modelDone: () => (ctx) => (ctx.allowModelDone && ctx.parsed && ctx.parsed.hints && ctx.parsed.hints.done
    ? { stop: true, reason: 'route_done' } : null),
  maxTasks: (limit) => (ctx) => (Number(limit) > 0 && Number(ctx.taskCount || 0) >= Number(limit)
    ? { stop: true, reason: 'max_tasks' } : null),
  noProgress: (limit) => {
    const max = Math.max(2, Number(limit) || 2);
    let sig = '', same = 0;
    return (ctx) => {
      const src = ctx.parsed ? (ctx.parsed.handoff || ctx.parsed.body) : (ctx.result && ctx.result.text);
      const s = String(src || '').replace(/\s+/g, ' ').trim();
      if (!s) return null;
      if (s === sig) same++; else { sig = s; same = 0; }
      return same + 1 >= max ? { stop: true, reason: 'no_progress' } : null;
    };
  }
};
if (typeof window !== 'undefined') window.HxOrchestrator = HxOrchestrator;
if (typeof module !== 'undefined' && module.exports) module.exports = { HxOrchestrator, registerHxOrchestratorGuard };
