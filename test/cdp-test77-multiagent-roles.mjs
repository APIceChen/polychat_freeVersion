// 套件 77：MultiAgent 手动角色、推举 Orchestrator、Specialist 并行（离线 stub）
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = Number(process.env.CDP_PORT || 9222);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => {
  for (let i = 0; ; i++) {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (!r.exceptionDetails) return r.result.value;
    if (i >= tries - 1) throw new Error(expr.slice(0, 80) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
    await sleep(500);
  }
};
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
const waitFor = async (expr, ms = 30000, step = 250) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const shot = async (n) => { try { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); } catch (_) {} };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + (typeof x === 'string' ? x : JSON.stringify(x)) : '')); };
const kinds = (tasks) => tasks.map((t) => t.kind);
const countBy = (arr, key) => arr.reduce((m, x) => { m[x[key]] = (m[x[key]] || 0) + 1; return m; }, {});
const maxConcurrent = (log, kind) => {
  let cur = 0, max = 0;
  log.filter((x) => x.kind === kind).forEach((x) => {
    if (x.phase === 'start') { cur++; if (cur > max) max = cur; }
    else cur = Math.max(0, cur - 1);
  });
  return max;
};

await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMultiRun === 'function'`, 25000);
await sleep(800);
await ev(`document.querySelector('.tab[data-tab="multi"]').click(); true`);
await sleep(300);

check('新 UI：流程/Orchestrator/并行控件存在', await ev(`!!document.querySelector('#maFlow') && !!document.querySelector('#maOrchestrator') && !!document.querySelector('#maParallel') && !!document.querySelector('#maCount') && !!document.querySelector('.ma-composer #maStop')`));
check('框架：HxRunner / HxOrchestrator 已加载并提供任务与编排入口', await ev(`typeof HxRunner==='function' && typeof HxOrchestrator==='function' && typeof HxRunner.prototype.run==='function' && typeof HxOrchestrator.prototype.runTask==='function' && typeof HxOrchestrator.prototype.driveTask==='function' && typeof HxOrchestrator.prototype.run==='function'`));
check('新 UI：流程为图标按钮 + Tooltip，清空/停止/运行为图标按钮', await ev(`(()=>{const bs=[...document.querySelectorAll('#maFlow [data-maflow]')];const ok=bs.length===3&&bs.every(b=>b.querySelector('svg')&&b.dataset.tip);const cl=document.querySelector('#maClear'),st=document.querySelector('#maStop'),rn=document.querySelector('#maRunBtn');return ok&&!!cl.querySelector('svg')&&!!cl.dataset.tip&&cl.classList.contains('ibtn')&&!!st.querySelector('svg')&&!!st.dataset.tip&&st.classList.contains('ibtn')&&!!rn.querySelector('svg')&&!!rn.dataset.tip&&rn.classList.contains('ibtn')})()`));
check('新 UI：流程包含串行/手动/推举', await ev(`(()=>{const bs=[...document.querySelectorAll('#maFlow [data-maflow]')];return bs.map(x=>x.dataset.maflow).join(',')==='relay,manual,election'})()`));
check('DOM 层级：MultiAgent、本地大脑与站点 webview 栈同属 .stage', await ev(`(()=>{const st=document.querySelector('.stage');return document.querySelector('#multiView').parentElement===st&&document.querySelector('#brainView').parentElement===st&&document.querySelector('#webviewStack').parentElement===st&&document.querySelector('#opencodeView').parentElement===st})()`));

const prep = await ev(`(()=>{
  window.__maOrigRunProvider = runProvider;
  window.__maRoleLog = [];
  window.__maRoleDelay = 100;
  window.__maRoleStub = async function(p, round, payload, timeoutMs) {
    const text = (payload && payload.text) || '';
    const kind = text.includes('推举阶段的候选 Orchestrator') ? 'proposal'
      : text.includes('推举阶段的投票成员') ? 'vote'
      : text.includes('请把目标拆成每位 Specialist') ? 'plan'
      : text.includes('你是 PolyChat MultiAgent 的 Specialist') ? 'specialist'
      : text.includes('请整合全部 Specialist 结果') ? 'integrate' : 'other';
    window.__maRoleLog.push({ pid: p.id, name: p.name, kind, phase: 'start', ts: Date.now(), text });
    const r = round.replies[p.id];
    r.source = 'sse'; r.finishSignal = 'sse_finished'; r.complete = true; r.cutKind = '';
    const delay = window.__maRoleDelay || 80;
    for (let i = 0; i < delay; i += 20) {
      if (round.aborted) { r.status = 'failed'; r.error = '请求已取消'; return; }
      await new Promise((res) => setTimeout(res, 20));
    }
    let out = '';
    if (kind === 'proposal') {
      out = '## 结论\\n' + p.name + ' 的候选方案：先拆解再实现。\\n\\n## 方案\\n采用分阶段路线，先明确接口再验证。\\n\\n## 建议分工\\n- 两位 Specialist 分别实现与检查。\\n\\n## 风险\\n控制范围。';
      if (p.id === 'demo') out += '\\n补充：演示站方案更详细，覆盖接口、实现、验证与风险。';
    } else if (kind === 'vote') {
      out = '## 结论\\n比较后选择方案 P2，因为分工清晰且可执行。\\n\\n[[VOTE:P2]]';
    } else if (kind === 'plan') {
      out = '## 总计划\\n先分发子任务，再统一整合。\\n\\n## 分工\\n- [demo] 实现演示模块并列出文件\\n- [kimi] 检查边界条件并给出验证建议\\n\\n## 整合要求\\n合并两份结果，给出最终交付。';
    } else if (kind === 'specialist') {
      const asg = (text.match(/你的分工：\\n([^\\n]+)/) || [])[1] || '子任务';
      out = '## 结论\\n' + p.name + ' 完成分工：' + asg + '。\\n\\n## 产出 / 文件\\n- polychat/src/role-' + p.id + '.js\\n\\n## 交接给 Orchestrator\\n- ' + p.id + ' 的结果待整合。\\n\\n## 阻塞 / 待确认\\n- 无';
    } else if (kind === 'integrate') {
      out = '## 结论\\n整合完成：所有 Specialist 结果已合并。\\n\\n## 产出 / 文件\\n- polychat/src/role-final.js\\n\\n## 验证方式\\n- node --check\\n\\n## 遗留风险\\n- 无';
    } else out = '## 结论\\n未知阶段。';
    r.status = 'done'; r.text = out; r.answerText = out; r.html = '';
    window.__maRoleLog.push({ pid: p.id, kind, phase: 'end', ts: Date.now() });
  };
  runProvider = window.__maRoleStub;
  window.__maOrigConnect = window.connect;
  window.__maOrigSwitchTab = window.switchTab;
  window.__maOpenLog = [];
  window.connect = (p) => { window.__maOpenLog.push({ pid: p.id, step: 'connect' }); return null; };
  window.switchTab = (id) => { window.__maOpenLog.push({ pid: id, step: 'switch' }); };
  ['deepseek', 'demo', 'kimi'].forEach((id) => {
    const el = document.querySelector('#maAgents input[data-ma="' + id + '"]');
    if (el && !el.checked) { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); }
  });
  const ns = document.querySelector('#maNewSession'); if (ns && ns.checked) ns.click();
  const tl = document.querySelector('#maTools'); if (tl && tl.checked) tl.click();
  const mt = document.querySelector('#maMaxTurns'); mt.value = '4'; mt.dispatchEvent(new Event('change', { bubbles: true }));
  return runProvider === window.__maRoleStub && window.PolyChatDebug.getMultiState().agents.length === 3;
})()`);
check('测试桩接管并选中 3 个站点', prep === true, String(prep));
check('勾选未就绪站点自动打开站点窗口（登录/确认可用）', await ev(`(()=>{const L=window.__maOpenLog||[];const sw=L.filter(x=>x.step==='switch').map(x=>x.pid);return L.some(x=>x.pid==='deepseek'&&x.step==='connect')&&sw.includes('deepseek')&&sw.includes('kimi')})()`), await ev(`JSON.stringify(window.__maOpenLog)`));

// ---------- 手动编排：界面 + 串行 Specialist ----------
const manualUi = JSON.parse(await ev(`(()=>{
  document.querySelector('#maFlow [data-maflow="manual"]').click();
  const o = document.querySelector('#maOrchestrator'); o.value = 'deepseek'; o.dispatchEvent(new Event('change', { bubbles: true }));
  document.querySelector('#maClear').click();
  document.querySelector('#maGoal').value = '手动编排演练 manual-77';
  window.__maRoleLog = []; window.__maRoleDelay = 100;
  const chips = [...document.querySelectorAll('#maAgents .ma-role-chip')].map((x) => x.textContent);
  return JSON.stringify({ flow: (document.querySelector('#maFlow .ma-flow-btn.on')||{dataset:{}}).dataset.maflow, orch: document.querySelector('#maOrchestrator').value, orchHidden: document.querySelector('#maOrchWrap').hidden, parallelHidden: document.querySelector('#maParallelWrap').hidden, parallelChecked: document.querySelector('#maParallel').checked, chips, count: document.querySelector('#maCount').textContent, openBtns: document.querySelectorAll('#maAgents .ma-open-site').length, openTip: (document.querySelector('#maAgents .ma-open-site')||{dataset:{}}).dataset.tip||'' });
})()`));
check('手动编排 UI：Orchestrator 可选、角色标签与站点打开图标显示', manualUi.flow === 'manual' && manualUi.orch === 'deepseek' && manualUi.orchHidden === false && manualUi.chips.indexOf('主持') >= 0 && manualUi.chips.filter((x) => x === '执行').length === 2 && manualUi.count === '3' && manualUi.openBtns >= 5 && manualUi.openTip.indexOf('打开站点') === 0, JSON.stringify(manualUi));
const startUi = JSON.parse(await ev(`(()=>{document.querySelector('#maRunBtn').click();const s=window.PolyChatDebug.getMultiState();return JSON.stringify({goal:document.querySelector('#maGoal').value,running:!!s.running,waitingHidden:document.querySelector('#maWaiting').hidden,collapsed:document.querySelector('.ma-composer').classList.contains('ma-running'),waitGoal:document.querySelector('#maWaitGoal').textContent})})()`));
check('发送后清空输入并折叠等待', startUi.running === true && startUi.goal === '' && startUi.waitingHidden === false && startUi.collapsed === true && startUi.waitGoal.indexOf('manual-77') >= 0, JSON.stringify(startUi));
check('手动编排串行完成', await waitFor(`(()=>{const s=window.PolyChatDebug.getMultiState();return !s.running && s.status==='done' && s.turns.length===4})()`, 30000));
const M = JSON.parse(await ev(`(()=>{const s=window.PolyChatDebug.getMultiState();return JSON.stringify({flow:s.flow,orch:s.orchestrator,parallel:s.parallel,stopReason:s.stopReason,tasks:s.turns.map(t=>({pid:t.pid,kind:t.kind,role:t.role,status:t.status,final:!!t.final,text:t.text,handoff:t.handoff||'',artifacts:t.artifacts||[]})),events:s.run.events.map(e=>({type:e.type,data:e.data})),log:window.__maRoleLog.map(x=>({pid:x.pid,kind:x.kind,phase:x.phase,ts:x.ts,text:(x.text||'').slice(0,400)})),chips:[...document.querySelectorAll('#maAgents .ma-role-chip')].map(x=>x.textContent),domSteps:document.querySelectorAll('#maTimeline .ag-step').length,goalMeta:(document.querySelector('#maTimeline .ag-goal-card .ag-ms')||{}).textContent||'',waitingHidden:document.querySelector('#maWaiting').hidden,collapsed:document.querySelector('.ma-composer').classList.contains('ma-running')})})()`));
const mSpec = M.log.filter((x) => x.kind === 'specialist');
const mSpecPids = [...new Set(M.tasks.filter((t) => t.kind === 'specialist').map((t) => t.pid))].sort();
check('手动编排任务链：规划→2 Specialist→整合', kinds(M.tasks).join(',') === 'plan,specialist,specialist,integrate' && M.tasks[0].pid === 'deepseek' && M.tasks[3].pid === 'deepseek' && M.tasks[3].final === true && mSpecPids.join(',') === 'demo,kimi', JSON.stringify({ kinds: kinds(M.tasks), pids: M.tasks.map((t) => t.pid) }));
check('手动编排：规划/整合由 Orchestrator 承担，分工传入 Specialist', M.log.filter((x) => x.kind === 'plan' || x.kind === 'integrate').every((x) => x.pid === 'deepseek') && mSpec.some((x) => x.pid === 'demo' && x.text.indexOf('实现演示模块') >= 0) && mSpec.some((x) => x.pid === 'kimi' && x.text.indexOf('检查边界条件') >= 0), JSON.stringify(M.log.filter((x) => x.kind === 'specialist').map((x) => ({ p: x.pid, has: (x.text || '').slice(0, 80) }))));
check('手动编排串行：Specialist 最大并发=1，整合在两者结束后', maxConcurrent(M.log, 'specialist') === 1 && (() => { const starts = M.log.filter((x) => x.kind === 'specialist' && x.phase === 'start').map((x) => x.ts); const ends = M.log.filter((x) => x.kind === 'specialist' && x.phase === 'end').map((x) => x.ts); const int = M.log.find((x) => x.kind === 'integrate' && x.phase === 'start'); return int && Math.max(...ends) <= int.ts + 5; })(), JSON.stringify(M.log.map((x) => x.kind + ':' + x.pid + ':' + x.phase)));
check('手动编排状态/事件/UI 完整', M.events.some((e) => e.type === 'plan.ready') && M.events.some((e) => e.type === 'run.done' && e.data.stopReason === 'integrated') && M.stopReason === 'integrated' && M.tasks.filter((t) => t.status === 'done').length === 4 && M.domSteps === 4 && M.chips.indexOf('主持') >= 0 && M.chips.filter((x) => x === '执行').length === 2 && /任务 4/.test(M.goalMeta) && M.waitingHidden === true && M.collapsed === false, JSON.stringify({ ev: M.events.map((e) => e.type).filter((x) => x === 'plan.ready' || x === 'run.done'), stopReason: M.stopReason, chips: M.chips, meta: M.goalMeta }));

// ---------- 手动编排：Specialist 并行 ----------
await ev(`(()=>{ document.querySelector('#maClear').click(); document.querySelector('#maGoal').value='并行编排演练 parallel-77'; window.__maRoleLog=[]; window.__maRoleDelay=300; const p=document.querySelector('#maParallel'); if(!p.checked) p.click(); return p.checked })()`);
await ev(`document.querySelector('#maRunBtn').click(); true`);
check('并行编排：两位 Specialist 同时生成中', await waitFor(`(()=>{const s=window.PolyChatDebug.getMultiState();return s.running && s.turns.filter(t=>t.kind==='specialist'&&t.status==='streaming').length===2})()`, 15000));
check('并行编排完成', await waitFor(`(()=>{const s=window.PolyChatDebug.getMultiState();return !s.running && s.status==='done' && s.turns.length===4})()`, 30000));
const P = JSON.parse(await ev(`(()=>{const s=window.PolyChatDebug.getMultiState();return JSON.stringify({tasks:s.turns.map(t=>({pid:t.pid,kind:t.kind,status:t.status})),events:s.run.events.map(e=>e.type),log:window.__maRoleLog.map(x=>({pid:x.pid,kind:x.kind,phase:x.phase,ts:x.ts})),domSteps:document.querySelectorAll('#maTimeline .ag-step').length})})()`));
check('并行编排：Specialist 最大并发=2，整合等待两者结束', maxConcurrent(P.log, 'specialist') === 2 && (() => { const ends = P.log.filter((x) => x.kind === 'specialist' && x.phase === 'end').map((x) => x.ts); const int = P.log.find((x) => x.kind === 'integrate' && x.phase === 'start'); return int && Math.max(...ends) <= int.ts + 5; })(), JSON.stringify(P.log.map((x) => x.kind + ':' + x.pid + ':' + x.phase)));
check('并行编排：任务与时间线完整', kinds(P.tasks).join(',') === 'plan,specialist,specialist,integrate' && P.tasks.every((t) => t.status === 'done') && P.domSteps === 4 && P.events.indexOf('plan.ready') >= 0 && P.events.indexOf('run.done') >= 0, JSON.stringify({ kinds: kinds(P.tasks), ev: P.events.filter((x) => x === 'plan.ready' || x === 'run.done') }));

// ---------- 推举模式：全员提案 → 匿名投票 P2 → 产生 Orchestrator → 规划/执行/整合 ----------
await ev(`(()=>{ document.querySelector('#maFlow [data-maflow="election"]').click(); document.querySelector('#maClear').click(); document.querySelector('#maGoal').value='推举演练 election-77'; window.__maRoleLog=[]; window.__maRoleDelay=60; return true })()`);
check('推举模式 UI：Orchestrator 由推举产生', await ev(`document.querySelector('#maOrchWrap').hidden===false && document.querySelector('#maOrchestrator').disabled===true && document.querySelector('#maOrchestrator').textContent.includes('推举产生') && (document.querySelector('#maFlow .ma-flow-btn.on')||{dataset:{}}).dataset.maflow==='election'`));
await ev(`document.querySelector('#maRunBtn').click(); true`);
check('推举编排完成', await waitFor(`(()=>{const s=window.PolyChatDebug.getMultiState();return !s.running && s.status==='done' && s.turns.length===10})()`, 35000));
const E = JSON.parse(await ev(`(()=>{const s=window.PolyChatDebug.getMultiState();return JSON.stringify({agents:s.agents,elected:s.elected,orch:s.orchestrator,tasks:s.turns.map(t=>({pid:t.pid,kind:t.kind,role:t.role,status:t.status,final:!!t.final,text:t.text})),events:s.run.events.map(e=>({type:e.type,data:e.data})),log:window.__maRoleLog.map(x=>({pid:x.pid,kind:x.kind,phase:x.phase,text:(x.text||'').slice(0,600)})),chips:[...document.querySelectorAll('#maAgents .ma-role-chip')].map(x=>x.textContent),orchText:document.querySelector('#maOrchestrator').textContent,goalMeta:(document.querySelector('#maTimeline .ag-goal-card .ag-ms')||{}).textContent||''})})()`));
const eCounts = countBy(E.tasks, 'kind');
check('推举阶段任务：3 提案 + 3 投票 + 规划 + 2 Specialist + 整合', eCounts.proposal === 3 && eCounts.vote === 3 && eCounts.plan === 1 && eCounts.specialist === 2 && eCounts.integrate === 1 && E.tasks.length === 10, JSON.stringify(eCounts));
check('推举结果：P2 获胜并成为 Orchestrator', E.elected === E.agents[1] && E.orch === E.agents[1] && E.tasks.find((t) => t.kind === 'plan').pid === E.agents[1] && E.tasks.find((t) => t.kind === 'integrate').pid === E.agents[1] && E.tasks.find((t) => t.kind === 'integrate').final === true, JSON.stringify({ agents: E.agents, elected: E.elected }));
check('推举事件：提案/投票/当选/分工/完成', E.events.filter((e) => e.type === 'election.proposal').length === 3 && E.events.filter((e) => e.type === 'election.vote').length === 3 && E.events.some((e) => e.type === 'orchestrator.elected' && e.data.winner === E.agents[1] && e.data.counts[E.agents[1]] === 3) && E.events.some((e) => e.type === 'plan.ready') && E.events.some((e) => e.type === 'run.done'), E.events.map((e) => e.type).filter((x) => x.indexOf('election') === 0 || x === 'orchestrator.elected' || x === 'plan.ready' || x === 'run.done'));
check('推举：方案匿名编号与投票提示正确', E.log.filter((x) => x.kind === 'vote').length === 6 && E.log.filter((x) => x.kind === 'vote' && x.phase === 'start').every((x) => x.text.indexOf('【方案 P1】') >= 0 && x.text.indexOf('【方案 P2】') >= 0 && x.text.indexOf('【方案 P3】') >= 0 && x.text.indexOf('[[VOTE:P1]]') >= 0), E.log.filter((x) => x.kind === 'vote' && x.phase === 'start').length);
check('推举：分工与角色标签同步', E.log.some((x) => x.kind === 'plan' && x.text.indexOf('【候选方案摘要】') >= 0 && x.pid === E.agents[1]) && E.chips.filter((x) => x === '主持·推举').length === 1 && E.chips.filter((x) => x === '执行').length === 2 && E.orchText.includes('推举产生') === false, JSON.stringify({ chips: E.chips, orch: E.orchText }));
await shot('128-multiagent-election');
console.log('[' + '推举胜者] ' + E.elected + ' · tasks=' + E.tasks.length + ' · events=' + E.events.length);

await ev(`runProvider = window.__maOrigRunProvider; if (window.__maOrigConnect) window.connect = window.__maOrigConnect; if (window.__maOrigSwitchTab) window.switchTab = window.__maOrigSwitchTab; true`).catch(() => {});
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws && ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);