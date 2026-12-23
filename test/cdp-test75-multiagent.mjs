// 套件 75：MultiAgent 多站点串行接力（离线，stub runProvider 验证编排/黑板/交接/工具/路由，不触达真实站点）
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = Number(process.env.CDP_PORT || 9222);
const NOTE = path.resolve('test/multiagent-tool-note.md');
try { if (fs.existsSync(NOTE)) fs.unlinkSync(NOTE); } catch (_) {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 25 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {}
    if (!page) await sleep(700);
  }
  if (!page) throw new Error('找不到 PolyChat 页面 target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onclose = () => { const ps = [...pending.values()]; pending.clear(); ps.forEach((fn) => fn({ error: { message: 'WS_CLOSED' } })); };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
  await send('Runtime.enable'); await send('Page.enable');
}
const shot = async (n) => { try { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); } catch (_) {} };
const waitFor = async (expr, ms = 30000, step = 300) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + (typeof x === 'string' ? x : JSON.stringify(x)) : '')); };

await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMultiState === 'function'`, 25000);
await sleep(1000);

check('MultiAgent 标签存在', await ev(`!!document.querySelector('.tab[data-tab="multi"]')`));
await ev(`document.querySelector('.tab[data-tab="multi"]').click(); true`);
await sleep(400);
check('MultiAgent 视图可切换并显示', await ev(`document.querySelector('#multiView').classList.contains('active') && document.querySelectorAll('#maAgents input[data-ma]').length >= 2`), await ev(`document.querySelectorAll('#maAgents input[data-ma]').length`));
check('默认勾选加入的站点（隔离环境为演示站点）', await ev(`(()=>{const c=document.querySelector('#maAgents input[data-ma="demo"]');return !!c&&c.checked})()`));

// ---------- P0：结构化交接 + 共享黑板（直连 stub，2 个站点，4 轮） ----------
const stubReady = await ev(`(()=>{
  window.__maCalls = [];
  window.__maOrigRunProvider = runProvider;
  window.__maStub = async function(p, round, payload, timeoutMs) {
    const rec = { pid: p.id, name: p.name, text: (payload && payload.text) || '', ts: Date.now() };
    window.__maCalls.push(rec);
    const r = round.replies[p.id];
    r.status = 'streaming'; r.source = 'sse'; r.finishSignal = 'sse_finished'; r.complete = true; r.cutKind = ''; r.text = '';
    const delay = window.__maDelay || 30;
    for (let i = 0; i < delay; i += 30) {
      if (round.aborted) { r.status = 'failed'; r.error = '请求已取消'; return; }
      await new Promise((res) => setTimeout(res, 30));
    }
    if (round.aborted) { r.status = 'failed'; r.error = '请求已取消'; return; }
    const n = window.__maCalls.filter((c) => c.text.startsWith('[[POLYCHAT-MULTIAGENT]]')).length;
    const marker = p.id === 'demo' ? 'DEMO' : 'DEEP';
    r.status = 'done';
    r.text = '## 结论\\n第' + n + '轮 ' + p.name + ' 结论：' + marker + '-TURN-' + n + '。\\n\\n' +
      '## 产出 / 文件\\n- polychat/src/multi-demo-' + n + '.js\\n\\n' +
      '## 交接给下一位\\n- ' + marker + '-HANDOFF-' + n + '：继续实现第 ' + (n + 1) + ' 步\\n\\n' +
      '## 阻塞 / 待确认\\n- 无';
    r.answerText = r.text; r.html = '';
  };
  runProvider = window.__maStub;
  window.connect = () => null;
  window.switchTab = () => {};
  const ds = document.querySelector('#maAgents input[data-ma="deepseek"]');
  if (ds && !ds.checked) { ds.checked = true; ds.dispatchEvent(new Event('change', { bubbles: true })); }
  const dm = document.querySelector('#maAgents input[data-ma="demo"]');
  if (dm && !dm.checked) { dm.checked = true; dm.dispatchEvent(new Event('change', { bubbles: true })); }
  const ns = document.querySelector('#maNewSession'); if (ns && ns.checked) ns.click();
  const goal = document.querySelector('#maGoal'); goal.value = '联合开发演练：两位协作实现一个待办 CLI（ma-test-75）';
  const mt = document.querySelector('#maMaxTurns'); mt.value = '4'; mt.dispatchEvent(new Event('change', { bubbles: true }));
  return runProvider === window.__maStub;
})()`);
check('测试桩接管 runProvider 并选中两个站点', stubReady === true, String(stubReady));

await ev(`document.querySelector('#maRunBtn').click(); true`);
check('MultiAgent 四轮串行完成', await waitFor(`(()=>{const s=window.PolyChatDebug.getMultiState();return !s.running && s.status==='done' && s.turns.length===4 && window.__maCalls.length===4})()`, 20000));
const R = JSON.parse(await ev(`(()=>{const s=window.PolyChatDebug.getMultiState();return JSON.stringify({status:s.status,agents:s.agents,turns:s.turns.map(t=>({pid:t.pid,name:t.name,role:t.role,final:!!t.final,status:t.status,source:t.source,complete:t.complete,text:t.text,handoff:t.handoff||'',artifacts:t.artifacts||[],taskId:t.taskId||'',artifactRefs:t.artifactRefs||[],envelope:t.envelope||null})),calls:window.__maCalls.map(c=>({pid:c.pid,text:c.text})),domSteps:document.querySelectorAll('#maTimeline .ag-step').length,domFinal:!!document.querySelector('#maTimeline .ag-final.rich'),domHandoff:document.querySelectorAll('#maTimeline .ma-handoff').length,domArtifacts:document.querySelectorAll('#maTimeline .ma-artifact').length,stateText:document.querySelector('#maStateText').textContent,goalMeta:(document.querySelector('#maTimeline .ag-goal-card .ag-ms')||{}).textContent||'',runDisabled:document.querySelector('#maRunBtn').disabled,stopDisabled:document.querySelector('#maStop').disabled,run:s.run?{id:s.run.id,status:s.run.status,tasks:s.run.tasks.length,artifacts:s.run.artifacts.map(a=>({ref:a.ref,version:a.version,producer:a.producerTaskId,status:a.status})),events:s.run.events.map(e=>e.type),seq:s.run.events.map(e=>e.seq)}:null})})()`));
const expectedPids = R.turns.map((t) => t.pid);
const alternates = expectedPids.length === 4 && expectedPids[0] !== expectedPids[1] && expectedPids[0] === expectedPids[2] && expectedPids[1] === expectedPids[3];
check('两位成员按顺序交替发言（各得两轮）', alternates && new Set(expectedPids.slice(0, 2)).size === 2, expectedPids.join(','));
check('每轮调用分别路由到对应站点 PID', R.calls.length === 4 && R.calls.every((c, i) => c.pid === expectedPids[i]), R.calls.map((c) => c.pid).join(','));
check('提示词统一带 MultiAgent 协议与任务目标', R.calls.every((c) => c.text.startsWith('[[POLYCHAT-MULTIAGENT]] v1') && c.text.includes('联合开发演练：两位协作实现一个待办 CLI（ma-test-75）')));
check('P0：每轮解析出交接块与产物引用', R.turns.every((t, i) => t.handoff.includes('HANDOFF-' + (i + 1)) && t.artifacts.includes('polychat/src/multi-demo-' + (i + 1) + '.js')), R.turns.map((t) => ({ h: t.handoff.slice(0, 30), a: t.artifacts })));
check('P0：下一轮黑板带上一轮交接块与产物引用', R.calls[1].text.includes('【已共享的接力黑板】') && R.calls[1].text.includes('【上一轮交接给下一位】') && R.calls[1].text.includes('HANDOFF-1') && R.calls[1].text.includes('【涉及文件 / 产物引用】') && R.calls[1].text.includes('polychat/src/multi-demo-1.js'));
check('P0：更早轮次进入滚动摘要而非整段重复', R.calls[2].text.includes('【滚动摘要】') && R.calls[2].text.includes('第 1 轮') && R.calls[2].text.includes('HANDOFF-1') && R.calls[2].text.includes('【上一轮交接给下一位】'));
check('角色分工：首轮提议、末轮整合交付', R.turns[0].role === '提议与拆解' && R.turns[3].role === '整合交付' && R.calls[3].text.includes('整合以上全部接力结果'), R.turns.map((t) => t.role).join(','));
check('回合记录完整（source/complete/文本）', R.turns.every((t) => t.status === 'done' && t.source === 'sse' && t.complete === true && t.text.includes('TURN-')) && R.status === 'done');
check('时间线渲染 4 张成员卡 + 交接/产物可见', R.domSteps === 4 && R.domFinal && R.domHandoff >= 3 && R.domArtifacts === 4 && R.stateText === '已完成' && R.runDisabled === false && R.stopDisabled === true, JSON.stringify({ steps: R.domSteps, final: R.domFinal, handoff: R.domHandoff, arts: R.domArtifacts, text: R.stateText }));
check('M1：Run/Task/Artifact/Event 状态完整', !!R.run && R.run.id.startsWith('ma-run-') && R.run.status === 'done' && R.run.tasks === 4 && R.turns.every((t) => /^task-\d+$/.test(t.taskId)), JSON.stringify(R.run && { id: R.run.id, status: R.run.status, tasks: R.run.tasks }));
check('M1：事件日志包含关键阶段且序号连续', !!R.run && ['run.start', 'task.start', 'task.done', 'artifact.referenced', 'run.done'].every((x) => R.run.events.indexOf(x) >= 0) && R.run.seq.every((n, i) => n === i + 1), R.run && R.run.events.join(','));
check('M1：结构化结果信封保留摘要/交接/产物', R.turns.every((t) => t.envelope && t.envelope.version === 1 && t.envelope.structured === true && t.envelope.summary.indexOf('TURN-') >= 0 && t.envelope.handoff.indexOf('HANDOFF') >= 0 && t.envelope.artifacts.length === 1), R.turns.map((t) => t.envelope && { s: t.envelope.structured, a: t.envelope.artifacts }));
check('M1：产物版本与生产任务可追溯', !!R.run && R.run.artifacts.length === 4 && R.run.artifacts.every((a, i) => a.version === 1 && a.producer === R.turns[i].taskId && a.status === 'draft') && R.turns.every((t) => t.artifactRefs.length === 1 && t.artifactRefs[0].version === 1), R.run && R.run.artifacts);
check('M1：时间线显示任务/产物/事件摘要', /任务 4/.test(R.goalMeta) && /产物 4/.test(R.goalMeta) && /事件/.test(R.goalMeta), R.goalMeta);
check('M1：PolyChatDebug 暴露 run', await ev(`(()=>{const r=window.PolyChatDebug.getMultiRun();return !!r&&r.status==='done'&&r.tasks.length===4})()`));
await shot('126-multiagent-done');

// 停止路径：当前成员生成中点击停止 → 已停止且按钮恢复
await ev(`(()=>{window.__maCalls = []; window.__maDelay = 3000; document.querySelector('#maGoal').value='停止演练 stop-75'; const c=document.querySelector('#maClear'); if(c) c.click(); return true})()`);
await ev(`document.querySelector('#maRunBtn').click(); true`);
check('停止演练已开始并进入生成中', await waitFor(`(()=>{const s=window.PolyChatDebug.getMultiState();return s.running && s.turns.length===1 && s.turns[0].status==='streaming' && window.__maCalls.length===1})()`, 10000));
await ev(`document.querySelector('#maStop').click(); true`);
check('停止后收敛为 stopped 且按钮恢复', await waitFor(`(()=>{const s=window.PolyChatDebug.getMultiState();return !s.running && s.status==='stopped' && s.turns[s.turns.length-1].status==='stopped'})()`, 10000));
const S = JSON.parse(await ev(`(()=>{const s=window.PolyChatDebug.getMultiState();return JSON.stringify({status:s.status,turns:s.turns.map(t=>t.status),runDisabled:document.querySelector('#maRunBtn').disabled,stopDisabled:document.querySelector('#maStop').disabled})})()`));
check('停止状态与控件一致', S.status === 'stopped' && S.turns.join(',') === 'stopped' && S.runDisabled === false && S.stopDisabled === true, JSON.stringify(S));

// ---------- P1：开启每轮 Harness 工具（只读 fs.list 自动执行） ----------
const toolSetup = await ev(`(()=>{
  window.__maCalls = [];
  window.__maToolCalls = [];
  window.__maToolStub = async function(p, round, payload, timeoutMs) {
    const text = (payload && payload.text) || '';
    window.__maToolCalls.push({ pid: p.id, text });
    const r = round.replies[p.id];
    r.source = 'sse'; r.finishSignal = 'sse_finished'; r.complete = true; r.cutKind = '';
    await new Promise((res) => setTimeout(res, 30));
    r.status = 'done';
    if (text.startsWith('[[OBSERVATION]]')) {
      r.text = '## 结论\\n工具观察完成。\\n\\n## 产出 / 文件\\n- polychat/test/multi-tool-demo.js\\n\\n## 交接给下一位\\n- TOOL-HANDOFF-' + p.id + '：继续推进。';
    } else {
      r.text = '{"thought":"先查看工作区顶层","tool":"fs.list","args":{"path":"."}}';
    }
    r.answerText = r.text; r.html = '';
  };
  runProvider = window.__maToolStub;
  const t = document.querySelector('#maTools'); if (t && !t.checked) t.click();
  const mt = document.querySelector('#maMaxTurns'); mt.value = '2'; mt.dispatchEvent(new Event('change', { bubbles: true }));
  const c = document.querySelector('#maClear'); if (c) c.click();
  document.querySelector('#maGoal').value = '工具演练：先列目录再交接 tool-75';
  return document.querySelector('#maTools').checked;
})()`);
check('P1：工具开关已开启', toolSetup === true);
await ev(`document.querySelector('#maRunBtn').click(); true`);
check('P1：开启工具后两轮 Harness 完成', await waitFor(`(()=>{const s=window.PolyChatDebug.getMultiState();return !s.running && s.status==='done' && s.turns.length===2})()`, 20000));
const T = JSON.parse(await ev(`(()=>{const s=window.PolyChatDebug.getMultiState();return JSON.stringify({turns:s.turns.map(t=>({pid:t.pid,handoff:t.handoff||'',steps:(t.steps||[]).map(x=>({k:x.k,tool:x.tool,perm:x.perm,ok:x.obs?!!x.obs.ok:undefined}))})),toolCalls:window.__maToolCalls.map(c=>({pid:c.pid,head:c.text.slice(0,60),hasAgent:c.text.startsWith('[[POLYCHAT-AGENT]]'),hasHandoff:c.text.includes('TOOL-HANDOFF'),hasToolsNote:c.text.includes('【本机工具】')})),toolDom:document.querySelectorAll('#maTimeline .ma-tool').length,state:document.querySelector('#maStateText').textContent})})()`));
check('P1：每轮 fs.list 只读自动批准且观察成功', T.turns.every((t) => t.steps.some((x) => x.tool === 'fs.list' && x.perm === 'auto' && x.ok === true) && t.steps.some((x) => x.k === 'final')), JSON.stringify(T.turns.map((t) => t.steps)));
check('P1：轮内工具协议包装 + 终答交接解析', T.turns.every((t) => t.handoff.includes('TOOL-HANDOFF')) && T.toolCalls.some((c) => c.hasAgent && c.hasToolsNote), T.turns.map((t) => t.handoff.slice(0, 30)));
check('P1：下一轮黑板带入上一轮工具交接', T.toolCalls.some((c) => c.hasAgent && c.hasHandoff), JSON.stringify(T.toolCalls.map((c) => ({ a: c.hasAgent, h: c.hasHandoff }))));
check('P1：时间线渲染工具步骤摘要', T.toolDom >= 2 && T.state === '已完成', 'dom=' + T.toolDom);

// ---------- P1：写入需批准 → 批准执行 → 撤销清理 ----------
await ev(`(()=>{
  window.__maApprovalCalls = []; window.__maWriteSent = false;
  window.__maApproveStub = async function(p, round, payload, timeoutMs) {
    const text = (payload && payload.text) || '';
    window.__maApprovalCalls.push({ pid: p.id, text });
    const r = round.replies[p.id];
    r.source = 'sse'; r.finishSignal = 'sse_finished'; r.complete = true; r.cutKind = '';
    await new Promise((res) => setTimeout(res, 30));
    if (text.startsWith('[[OBSERVATION]]')) {
      r.status = 'done';
      r.text = '## 结论\\n写入演练完成。\\n\\n## 产出 / 文件\\n- polychat/test/multiagent-tool-note.md\\n\\n## 交接给下一位\\n- APPROVAL-HANDOFF：检查文件。';
    } else if (window.__maWriteSent) {
      r.status = 'done';
      r.text = '## 结论\\n最终整合：写入演练完成。\\n\\n## 产出 / 文件\\n- polychat/test/multiagent-tool-note.md';
    } else {
      window.__maWriteSent = true;
      r.status = 'done';
      r.text = '{"thought":"写一份演练笔记，需要用户批准。","tool":"fs.write","args":{"path":"polychat/test/multiagent-tool-note.md","content":"# MultiAgent 演练\\\\n\\\\n联合开发写入测试。\\\\n"}}';
    }
    r.answerText = r.text; r.html = '';
  };
  runProvider = window.__maApproveStub;
  const c = document.querySelector('#maClear'); if (c) c.click();
  document.querySelector('#maGoal').value = '写入演练：创建一份联合开发笔记 approve-75';
  return true;
})()`);
await ev(`document.querySelector('#maRunBtn').click(); true`);
check('P1：fs.write 弹出时间线批准按钮', await waitFor(`(()=>{const b=document.querySelector('#maTimeline [data-maperm="yes"]');return !!b && /fs\\.write/.test(document.querySelector('#maTimeline .ma-tool')&&document.querySelector('#maTimeline .ma-tool').textContent||'')})()`, 15000));
await ev(`document.querySelector('#maTimeline [data-maperm="yes"]').click(); true`);
check('P1：批准后循环收敛', await waitFor(`(()=>{const s=window.PolyChatDebug.getMultiState();return !s.running && s.status==='done' && s.turns.length===2})()`, 20000));
const A = JSON.parse(await ev(`(()=>{const s=window.PolyChatDebug.getMultiState();const w=(s.turns[0].steps||[]).find(x=>x.tool==='fs.write')||{};return JSON.stringify({perm:w.perm,ok:w.obs?!!w.obs.ok:false,undoId:(w.obs&&w.obs.undoId)||'',text:s.turns[1].text||''})})()`));
check('P1：写入获批、执行成功且留下 undoId', A.perm === 'approved' && A.ok === true && !!A.undoId, JSON.stringify({ perm: A.perm, ok: A.ok, undo: !!A.undoId }));
check('P1：演练文件已落盘', fs.existsSync(NOTE));
const undoRes = await ev(`window.polychat.harness.undo(${JSON.stringify(A.undoId)})`);
await sleep(300);
check('P1：撤销写入清理演练文件', undoRes && undoRes.ok && !fs.existsSync(NOTE), JSON.stringify(undoRes));

// ---------- P2：[[NEXT:siteId]] 路由 + [[DONE]] 提前整合 ----------
await ev(`(()=>{
  window.__maHintCalls = [];
  window.__maHintStub = async function(p, round, payload, timeoutMs) {
    const text = (payload && payload.text) || '';
    window.__maHintCalls.push({ pid: p.id, text });
    const n = window.__maHintCalls.length;
    const r = round.replies[p.id];
    r.source = 'sse'; r.finishSignal = 'sse_finished'; r.complete = true; r.cutKind = '';
    await new Promise((res) => setTimeout(res, 20));
    r.status = 'done';
    if (n === 1) r.text = '## 结论\\n首轮完成。\\n\\n## 交接给下一位\\n- HINT-1：转给演示站。\\n\\n[[NEXT:demo]]';
    else if (n === 2) r.text = '## 结论\\n提前完成整合。\\n\\n[[DONE]]';
    else r.text = '## 结论\\n不应执行。';
    r.answerText = r.text; r.html = '';
  };
  runProvider = window.__maHintStub;
  const t = document.querySelector('#maTools'); if (t && t.checked) t.click();
  const mt = document.querySelector('#maMaxTurns'); mt.value = '4'; mt.dispatchEvent(new Event('change', { bubbles: true }));
  ['deepseek', 'kimi', 'demo'].forEach((id) => {
    const el = document.querySelector('#maAgents input[data-ma="' + id + '"]');
    if (el && !el.checked) { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); }
  });
  const c = document.querySelector('#maClear'); if (c) c.click();
  document.querySelector('#maGoal').value = '路由演练：提示下一站与提前收尾 hint-75';
  return true;
})()`);
await ev(`document.querySelector('#maRunBtn').click(); true`);
check('P2：NEXT 路由 + DONE 提前收尾收敛', await waitFor(`(()=>{const s=window.PolyChatDebug.getMultiState();return !s.running && s.status==='done' && s.turns.length===2})()`, 20000));
const H = JSON.parse(await ev(`(()=>{const s=window.PolyChatDebug.getMultiState();return JSON.stringify({pids:s.turns.map(t=>t.pid),role2:s.turns[1].role,final2:!!s.turns[1].final,texts:s.turns.map(t=>t.text),hints:s.turns.map(t=>t.hints||{}),calls:window.__maHintCalls.map(c=>c.text),domFinal:document.querySelectorAll('#maTimeline .ag-step.final').length})})()`));
check('P2：有效 [[NEXT]] 覆盖默认轮转（第 2 轮选 demo 而非 kimi）', H.pids.join(',') === 'deepseek,demo', H.pids.join(','));
check('P2：[[DONE]] 在完成一轮交接后提前整合并剥离标记', H.final2 && H.role2 === '提前整合交付' && H.texts.every((t) => !/\[\[NEXT|\[\[DONE/.test(t)), JSON.stringify({ role: H.role2, final: H.final2 }));
check('P2：提示词含可选路由说明且仅执行 2 轮（未到上限）', H.calls.length === 2 && H.calls[0].includes('【可选路由】') && H.calls[0].includes('[[NEXT:站点ID]]'), 'calls=' + H.calls.length);
check('P2：时间线标记提前整合卡片', H.domFinal >= 1, 'finalCards=' + H.domFinal);

// ---------- M1：无结构化小节的降级路径 ----------
await ev(`(()=>{
  window.__maPlainStub = async function(p, round) {
    const r = round.replies[p.id];
    r.status = 'done'; r.source = 'sse'; r.finishSignal = 'sse_finished'; r.complete = true; r.cutKind = '';
    r.text = '普通回答：' + p.name + ' 没有结构化小节，但正文必须保留。';
    r.answerText = r.text; r.html = '';
  };
  runProvider = window.__maPlainStub;
  const t = document.querySelector('#maTools'); if (t && t.checked) t.click();
  const mt = document.querySelector('#maMaxTurns'); mt.value = '2'; mt.dispatchEvent(new Event('change', { bubbles: true }));
  const c = document.querySelector('#maClear'); if (c) c.click();
  document.querySelector('#maGoal').value = '降级演练 plain-75';
  return true;
})()`);
await ev(`document.querySelector('#maRunBtn').click(); true`);
check('M1：普通文本答案两轮完成', await waitFor(`(()=>{const s=window.PolyChatDebug.getMultiState();return !s.running && s.status==='done' && s.turns.length===2})()`, 20000));
const F = JSON.parse(await ev(`(()=>{const s=window.PolyChatDebug.getMultiState();return JSON.stringify({texts:s.turns.map(t=>t.text),structured:s.turns.map(t=>!!(t.envelope&&t.envelope.structured)),raws:s.turns.map(t=>t.envelope&&t.envelope.raw||''),artifacts:s.run?s.run.artifacts.length:0,events:s.run?s.run.events.map(e=>e.type):[]})})()`));
check('M1：无结构化小节时保留正文并标记降级', F.structured.every((v) => v === false) && F.texts.every((t) => t.indexOf('普通回答') >= 0) && F.raws.every((t) => t.indexOf('普通回答') >= 0) && F.artifacts === 0, JSON.stringify(F));
check('M1：降级流程事件完整', ['run.start', 'task.start', 'task.done', 'run.done'].every((x) => F.events.indexOf(x) >= 0), F.events.join(','));

await ev(`runProvider = window.__maOrigRunProvider; true`).catch(() => {});
try { if (fs.existsSync(NOTE)) fs.unlinkSync(NOTE); } catch (_) {}
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws && ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);
