/* PolyChat MultiAgent state core: explicit run/task/artifact/event model. */
(function (root) {
  'use strict';
  let seq = 0;
  const now = () => Date.now();
  const uid = (prefix) => prefix + '-' + now().toString(36) + '-' + (++seq).toString(36);

  function appendEvent(run, type, data) {
    if (!run || !type) return null;
    run.eventSeq = (run.eventSeq || 0) + 1;
    const ev = {
      id: uid('ev'), seq: run.eventSeq, ts: now(), runId: run.id,
      taskId: (data && data.taskId) || '', type, data: data || {}
    };
    run.events.push(ev);
    return ev;
  }

  function createRun(input) {
    const o = input || {};
    const run = {
      id: uid('ma-run'), goal: String(o.goal || ''), agents: (o.agents || []).slice(),
      maxTurns: o.maxTurns || 4, timeoutMs: o.timeoutMs || 0, options: o.options || {},
      status: 'running', createdAt: now(), startedAt: now(), endedAt: 0, error: '', stopReason: '',
      tasks: [], artifacts: [], events: [], artifactIndex: {},
      taskSeq: 0, artifactSeq: 0, eventSeq: 0
    };
    appendEvent(run, 'run.start', {
      goal: run.goal, agents: run.agents, maxTurns: run.maxTurns,
      timeoutMs: run.timeoutMs, options: run.options
    });
    return run;
  }

  function startTask(run, input) {
    if (!run) throw new Error('MA_RUN_REQUIRED');
    const o = input || {};
    run.taskSeq = (run.taskSeq || 0) + 1;
    const task = {
      taskId: 'task-' + run.taskSeq, i: o.i || 0, pid: o.pid || '', name: o.name || '',
      hue: o.hue || '', role: o.role || '', kind: o.kind || 'turn', final: !!o.final, status: 'streaming',
      text: '', ts: now(), ms: 0, source: '', finishSignal: '', complete: true, cutKind: '',
      repairKind: '', repairAdded: 0, handoff: '', artifacts: [], artifactRefs: [], steps: [], hints: {}, envelope: null
    };
    run.tasks.push(task);
    appendEvent(run, 'task.start', {
      taskId: task.taskId, pid: task.pid, name: task.name, role: task.role, kind: task.kind, final: task.final
    });
    return task;
  }

  function commitArtifact(run, task, ref) {
    if (!run || !task || !ref) return null;
    const key = String(ref).trim();
    if (!key) return null;
    const version = (run.artifactIndex[key] || 0) + 1;
    run.artifactSeq = (run.artifactSeq || 0) + 1;
    const art = {
      id: 'art-' + run.artifactSeq, ref: key, version,
      producerTaskId: task.taskId, producer: task.name || task.pid || '',
      status: 'draft', basis: 'reply-reference', createdAt: now()
    };
    run.artifacts.push(art);
    run.artifactIndex[key] = version;
    appendEvent(run, 'artifact.referenced', {
      taskId: task.taskId, artifactId: art.id, ref: key, version
    });
    return art;
  }

  function settleTask(run, task, result) {
    if (!run || !task) return null;
    const r = result || {};
    task.status = 'done';
    task.text = r.text == null ? (task.text || '') : String(r.text);
    task.ms = Number(r.ms) || 0;
    task.source = r.source || 'dom';
    task.finishSignal = r.finishSignal || '';
    task.complete = r.complete !== false;
    task.cutKind = r.cutKind || '';
    task.repairKind = r.repairKind || '';
    task.repairAdded = Number(r.repairAdded) || 0;
    task.handoff = r.handoff || '';
    task.hints = r.hints || {};
    task.steps = Array.isArray(r.steps) ? r.steps.slice() : (task.steps || []);
    task.envelope = r.envelope || null;
    const refs = Array.isArray(r.artifacts) ? r.artifacts : ((r.parsed && r.parsed.artifacts) || []);
    task.artifacts = [];
    task.artifactRefs = [];
    refs.forEach((ref) => {
      if (task.artifacts.indexOf(ref) >= 0) return;
      task.artifacts.push(ref);
      const art = commitArtifact(run, task, ref);
      if (art) task.artifactRefs.push({ id: art.id, ref: art.ref, version: art.version, status: art.status });
    });
    appendEvent(run, 'task.done', {
      taskId: task.taskId, pid: task.pid, ms: task.ms, source: task.source,
      complete: task.complete, refs: task.artifacts.slice(),
      structured: !!(task.envelope && task.envelope.structured)
    });
    return task;
  }

  function failTask(run, task, status, message) {
    if (!run || !task || task.status !== 'streaming') return task;
    task.status = status === 'stopped' ? 'stopped' : 'failed';
    task.text = message || (task.status === 'stopped' ? '已停止' : '失败');
    appendEvent(run, 'task.' + task.status, {
      taskId: task.taskId, pid: task.pid, message: task.text
    });
    return task;
  }

  function finishRun(run, status, error, reason) {
    if (!run || run.endedAt) return run;
    run.status = status || 'done';
    run.endedAt = now();
    run.error = error || '';
    run.stopReason = reason || '';
    appendEvent(run, 'run.' + run.status, {
      error: run.error, stopReason: run.stopReason, tasks: run.tasks.length, artifacts: run.artifacts.length
    });
    return run;
  }

  function serialize(run) {
    return run ? JSON.parse(JSON.stringify(run)) : null;
  }

  function summary(run) {
    if (!run) return null;
    return {
      id: run.id, status: run.status, tasks: run.tasks.length,
      done: run.tasks.filter((t) => t.status === 'done').length,
      artifacts: run.artifacts.length, events: run.events.length
    };
  }

  const api = {
    createRun, startTask, settleTask, failTask, finishRun,
    commitArtifact, appendEvent, serialize, summary
  };
  root.MAState = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);