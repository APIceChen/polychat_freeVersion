// 套件 78：MultiAgent 示例 1-6 真实站点实测（显式 opt-in，不进默认离线回归）。
// 用法：POLYCHAT_LIVE_WEBLLM=1 node test/cdp-test78-multiagent-examples-live.mjs
//   前置：带 --remote-debugging-port 的 PolyChat 开发实例（默认 9222），目标站点已登录。
//   可选：CDP_PORT=9222、LIVE_SITES=yuanbao、LIVE_CASES=1,2,3,4,5,6、
//         LIVE_FILL_DEMO=0（不足 3 个成员时不补 demo）、LIVE_RETRIES=2、LIVE_WAIT_MS=600000、LIVE_TURN_TIMEOUT=180。
// 默认使用真实站点元宝；如需三成员并行可传 LIVE_SITES=yuanbao,doubao 等已登录/可用站点。
// 安全约束：先快照 pc.*，结束后原样写回并 reload 校验；每例为站点开启新对话；
//           例 6 仅允许只读工具，遇到写入/非只读执行批准时自动拒绝；站点侧新建对话需人工清理。
import fs from 'node:fs';
import path from 'node:path';

if (process.env.POLYCHAT_LIVE_WEBLLM !== '1') {
  console.log('SKIP | MultiAgent 示例实测需显式开启：POLYCHAT_LIVE_WEBLLM=1');
  process.exit(0);
}
const PORT = Number(process.env.CDP_PORT || 9222);
const REAL_SITES = (process.env.LIVE_SITES || 'yuanbao').split(',').map((s) => s.trim()).filter(Boolean);
const FILL_DEMO = process.env.LIVE_FILL_DEMO !== '0';
const SITES = REAL_SITES.length >= 3 ? REAL_SITES.slice(0, 3) : (FILL_DEMO && !REAL_SITES.includes('demo') ? REAL_SITES.concat(['demo']).slice(0, 3) : REAL_SITES.slice(0, 3));
const WANT_CASES = (process.env.LIVE_CASES || '1,2,3,4,5,6').split(',').map((s) => s.trim()).filter(Boolean);
const WAIT_MS = Math.max(60000, Number(process.env.LIVE_WAIT_MS || 600000));
const RETRIES = Math.max(1, Number(process.env.LIVE_RETRIES || 2));
const TURN_TIMEOUT = Math.max(30, Number(process.env.LIVE_TURN_TIMEOUT || 180));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = path.resolve('test/shots');
fs.mkdirSync(SHOTS, { recursive: true });
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => {
  for (let i = 0; ; i++) {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (!r.exceptionDetails) return r.result.value;
    if (i >= tries - 1) throw new Error(expr.slice(0, 80) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 320));
    await sleep(700);
  }
};
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 25 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {}
    if (!page) await sleep(700);
  }
  if (!page) throw new Error('找不到 PolyChat 页面 target（端口 ' + PORT + '）');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onclose = () => { const ps = [...pending.values()]; pending.clear(); ps.forEach((fn) => fn({ error: { message: 'WS_CLOSED' } })); };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 400)); };
  await send('Runtime.enable'); await send('Page.enable');
}
const waitFor = async (expr, ms = 30000, step = 800) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev('location.reload(); true').catch(() => {}), sleep(4000)]); await sleep(4000); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMultiState === 'function'`, 25000); await sleep(1000); };
const shot = async (n) => { try { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); } catch (_) {} };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + (typeof x === 'string' ? x : JSON.stringify(x)) : '')); };

const trio = SITES.length >= 3 ? SITES.slice(0, 3) : SITES.slice(0, 2);
const pair = REAL_SITES.length >= 2 ? REAL_SITES.slice(0, 2) : SITES.slice(0, 2);
const orch = trio[0];
const CASES = {
  1: {
    name: '示例1 串行接力', flow: 'relay', agents: pair, orchestrator: '', parallel: false,
    maxTurns: 4, tools: false, toolSteps: 2,
    goal: '目标：设计一个本机优先的命令行待办工具。请按轮次推进：先列出核心用户故事和验收标准；后续成员基于上一轮结果补充数据模型和命令行接口；再指出方案中最大的风险并给出最小实现顺序；最后由最后一轮整合成一份简洁可执行方案（总说明控制在 1200 字以内）。'
  },
  2: {
    name: '示例2 手动编排串行', flow: 'manual', agents: trio, orchestrator: orch, parallel: false,
    maxTurns: 4, tools: false, toolSteps: 2,
    goal: '为一个个人知识库工具制定 MVP 方案。由指定 Orchestrator 统一拆解并汇总：请在 ## 分工 中把任务分给每位 Specialist（按成员数合并，例如产品范围与用户故事、数据存储与检索实现、测试验收与风险）。各 Specialist 按顺序完成自己的部分，最后 Orchestrator 整合成一份可执行计划（总说明控制在 1200 字以内）。'
  },
  3: {
    name: '示例3 手动编排并行', flow: 'manual', agents: trio, orchestrator: orch, parallel: true,
    maxTurns: 4, tools: false, toolSteps: 2,
    goal: '为 Node.js 命令行待办工具做 MVP 设计。请 Orchestrator 在 ## 分工 中给每位 Specialist 分配一个独立子任务（例如数据模型与命令接口、交互体验与测试验收）；各位 Specialist 独立并行完成，最后由 Orchestrator 汇总成一份完整方案（总说明控制在 1200 字以内）。'
  },
  4: {
    name: '示例4 推举编排', flow: 'election', agents: trio, orchestrator: '', parallel: false,
    maxTurns: 4, tools: false, toolSteps: 2,
    goal: '目标：给个人开发者设计一个离线优先的笔记搜索工具。请每位成员先独立提出技术路线，说明存储方式、搜索索引方案、主要风险和适用场景；随后全员比较方案并投票选出最适合担任 Orchestrator 的成员；由当选者把方案拆成给各位 Specialist 的执行任务，并整合最终交付（总说明控制在 1200 字以内）。'
  },
  5: {
    name: '示例5 推举并行', flow: 'election', agents: trio, orchestrator: '', parallel: true,
    maxTurns: 4, tools: false, toolSteps: 2,
    goal: '目标：为一个个人财务管理桌面应用制定 MVP 方案。请每位成员先独立提出不同产品和技术路线并说明优缺点；随后投票选出 Orchestrator；当选者将后续工作拆成给每位 Specialist 的独立子任务，由 Specialist 并行完成，最后整合交付（总说明控制在 1200 字以内）。'
  },
  6: {
    name: '示例6 工具只读', flow: 'manual', agents: pair, orchestrator: pair[0], parallel: false,
    maxTurns: 2, tools: true, toolSteps: 4,
    goal: '只读分析当前工作区中 PolyChat 的 Harness 相关脚本：先用 fs.list 查看顶层，再用 fs.read 读取 polychat/src/harness 下的实际文件。列出 3 个可改进点，并给出对应文件路径和理由。仅做只读分析，只允许 fs.list、fs.read 等只读工具，不要调用 shell.exec 或做任何写操作。总说明控制在 800 字以内。'
  }
};

async function configureCase(cfg) {
  await waitFor(`(()=>{const s=window.PolyChatDebug.getMultiState();return !s.running})()`, 30000, 500);
  await ev(`(()=>{
    document.querySelector('.tab[data-tab="multi"]').click();
    const cl = document.querySelector('#maClear'); if (cl) cl.click();
    const want = new Set(${JSON.stringify(cfg.agents)});
    document.querySelectorAll('#maAgents input[data-ma]').forEach((el) => {
      const on = want.has(el.dataset.ma);
      if (el.checked !== on) { el.checked = on; el.dispatchEvent(new Event('change', { bubbles: true })); }
    });
    const fb = document.querySelector('#maFlow [data-maflow="${cfg.flow}"]'); if (fb) fb.click();
    if (${JSON.stringify(cfg.flow)} === 'manual') {
      const o = document.querySelector('#maOrchestrator'); o.value = ${JSON.stringify(cfg.orchestrator)}; o.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const par = document.querySelector('#maParallel'); if (par && par.checked !== ${!!cfg.parallel}) par.click();
    const ns = document.querySelector('#maNewSession'); if (ns && !ns.checked) ns.click();
    const mt = document.querySelector('#maMaxTurns'); mt.value = ${JSON.stringify(String(cfg.maxTurns))}; mt.dispatchEvent(new Event('change', { bubbles: true }));
    const mo = document.querySelector('#maTimeout'); mo.value = ${JSON.stringify(String(TURN_TIMEOUT))}; mo.dispatchEvent(new Event('change', { bubbles: true }));
    const tl = document.querySelector('#maTools'); if (tl && tl.checked !== ${!!cfg.tools}) tl.click();
    const ts = document.querySelector('#maToolSteps'); ts.value = ${JSON.stringify(String(cfg.toolSteps || 2))}; ts.dispatchEvent(new Event('change', { bubbles: true }));
    const goal = document.querySelector('#maGoal'); goal.value = ${JSON.stringify(cfg.goal)}; goal.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(`(()=>{const D=window.PolyChatDebug;return ${JSON.stringify(cfg.agents)}.every(id=>{if(id==='demo')return true;const rt=D.getRT()[id]||{};return !!(rt.wv&&rt.ready&&!rt.busy&&rt.state!=='loading')})})()`, 30000, 500);
  await sleep(500);
  return JSON.parse(await ev(`(()=>{const s=window.PolyChatDebug.getMultiState();return JSON.stringify({flow:s.flow,agents:s.agents,orch:s.orchestrator,parallel:!!s.parallel,tools:!!s.tools,toolSteps:s.toolSteps,newSession:!!document.querySelector('#maNewSession').checked,goal:document.querySelector('#maGoal').value})})()`));
}

async function runAndWait(cfg) {
  await ev(`document.querySelector('#maRunBtn').click(); true`);
  await waitFor(`(()=>{const s=window.PolyChatDebug.getMultiState();return s.running || s.goal===${JSON.stringify(cfg.goal)} && !s.running && (s.status==='done'||s.status==='failed'||s.status==='stopped')})()`, 30000, 500);
  const t0 = Date.now();
  let finished = false, denied = 0;
  while (Date.now() - t0 < WAIT_MS) {
    const st = JSON.parse(await ev(`(()=>{const s=window.PolyChatDebug.getMultiState();const no=document.querySelector('#maTimeline [data-maperm="no"]');return JSON.stringify({running:!!s.running,status:s.status,goal:s.goal||'',pendingNo:!!no})})()`));
    if (!st.running && st.goal === cfg.goal && ['done', 'stopped', 'failed'].includes(st.status)) { finished = true; break; }
    if (st.pendingNo) {
      const clicked = await ev(`(()=>{const b=document.querySelector('#maTimeline [data-maperm="no"]');if(!b)return false;b.click();return true})()`);
      if (clicked) { denied++; console.log('WARN | ' + cfg.name + ' 自动拒绝待批准操作 #' + denied); }
    }
    await sleep(1500);
  }
  if (!finished) {
    await ev(`(()=>{const b=document.querySelector('#maStop');if(b&&!b.disabled)b.click();return true})()`).catch(() => {});
    await waitFor(`!window.PolyChatDebug.getMultiState().running`, 15000, 500);
  }
  return { finished, denied, elapsed: Date.now() - t0 };
}

async function snapshotRun(cfg, meta) {
  return JSON.parse(await ev(`(()=>{const s=window.PolyChatDebug.getMultiState();return JSON.stringify({
    status:s.status,error:s.error||'',goal:s.goal||'',flow:s.flow,parallel:!!s.parallel,tools:!!s.tools,
    orchestrator:s.orchestrator||'',elected:s.elected||'',stopReason:s.stopReason||'',agents:s.agents||[],
    tasks:(s.turns||[]).map(t=>({taskId:t.taskId,pid:t.pid,name:t.name,kind:t.kind,role:t.role,status:t.status,final:!!t.final,ts:t.ts,ms:t.ms,source:t.source||'',complete:t.complete,cutKind:t.cutKind||'',repairKind:t.repairKind||'',repairAdded:t.repairAdded||0,text:(t.text||'').slice(0,1800),handoff:(t.handoff||'').slice(0,400),artifacts:t.artifacts||[],steps:(t.steps||[]).filter(x=>x&&x.tool).map(x=>({tool:x.tool,perm:x.perm||'',ok:!!(x.obs&&x.obs.ok)}))})),
    events:(s.run&&s.run.events||[]).map(e=>({seq:e.seq,type:e.type,data:e.data||{}})),
    run:s.run?{id:s.run.id,status:s.run.status,stopReason:s.run.stopReason||'',artifacts:(s.run.artifacts||[]).length}:null,
    stateText:(document.querySelector('#maStateText')||{}).textContent||'',
    metaText:(document.querySelector('#maMeta')||{}).textContent||'',
    domSteps:document.querySelectorAll('#maTimeline .ag-step').length,
    chips:[...document.querySelectorAll('#maAgents .ma-role-chip')].map(x=>x.textContent),
    waitingHidden:document.querySelector('#maWaiting')?document.querySelector('#maWaiting').hidden:true,
    collapsed:document.querySelector('.ma-composer')?document.querySelector('.ma-composer').classList.contains('ma-running'):false,
    inputEmpty:(document.querySelector('#maGoal')||{}).value===''
  })})()`));
}

const eventTypes = (r, t) => r.events.filter((e) => e.type === t);
const intervalsOf = (r, kind) => r.tasks.filter((t) => t.kind === kind && t.status === 'done').map((t) => ({ s: t.ts, e: t.ts + Math.max(0, t.ms || 0) }));
const hasOverlap = (ix) => {
  for (let i = 0; i < ix.length; i++) for (let j = i + 1; j < ix.length; j++) {
    if (Math.min(ix[i].e, ix[j].e) - Math.max(ix[i].s, ix[j].s) > 100) return true;
  }
  return false;
};
const noOverlap = (ix) => {
  const a = ix.slice().sort((x, y) => x.s - y.s);
  for (let i = 1; i < a.length; i++) if (a[i].s < a[i - 1].e - 150) return false;
  return true;
};

function assertCommon(cfg, r, wr) {
  const blocked = r.tasks.filter((t) => /对话次数上限|对话已达到.*上限|请先?登录|未登录/.test(t.text || ''));
  check(cfg.name + '：运行收敛为 done', wr.finished && r.status === 'done', JSON.stringify({ status: r.status, error: r.error, elapsed: wr.elapsed }));
  check(cfg.name + '：真实站点回复不含登录/次数上限提示', blocked.length === 0, blocked.map((t) => ({ pid: t.pid, kind: t.kind, text: (t.text || '').slice(0, 80) })));
  check(cfg.name + '：Run 收尾且事件序号连续', !!r.run && r.run.status === 'done' && r.run.stopReason === r.stopReason && r.events.every((e, i) => e.seq == null || e.seq === i + 1) && ['run.start', 'task.done', 'run.done'].every((t) => r.events.some((e) => e.type === t)), JSON.stringify({ run: r.run, events: r.events.map((e) => e.type) }));
  check(cfg.name + '：全部 Task 已完成并渲染', r.tasks.length > 0 && r.tasks.every((t) => t.status === 'done' && t.text.length > 10 && ['sse', 'dom'].includes(t.source)) && r.domSteps === r.tasks.length && r.stateText === '已完成', JSON.stringify({ tasks: r.tasks.map((t) => ({ pid: t.pid, kind: t.kind, status: t.status, len: t.text.length, src: t.source })), domSteps: r.domSteps, stateText: r.stateText }));
  check(cfg.name + '：发送后输入清空并恢复等待区', r.inputEmpty && r.waitingHidden === true && r.collapsed === false, JSON.stringify({ inputEmpty: r.inputEmpty, waitingHidden: r.waitingHidden, collapsed: r.collapsed }));
}

const results = [];
let snap = null;
try {
  await connectCDP();
  await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMultiState === 'function'`, 25000);
  snap = JSON.parse(await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return JSON.stringify(o)})()`));
  fs.writeFileSync(path.resolve('test/.pre-78-live-backup.json'), JSON.stringify(snap));
  await ev(`(()=>{const s=JSON.parse(localStorage.getItem('pc.settings')||'{}');s.hx=false;s.ctx=false;localStorage.setItem('pc.settings',JSON.stringify(s));localStorage.setItem('pc.memAuto','false');localStorage.setItem('pc.joined',JSON.stringify(${JSON.stringify(SITES)}));localStorage.setItem('pc.focused',JSON.stringify(${JSON.stringify(SITES[0])}));localStorage.removeItem('pc.brain');return true})()`);
  await reload();
  const ready = await waitFor(`(()=>{const D=window.PolyChatDebug;return ${JSON.stringify(SITES)}.every(id=>{const rt=D.getRT()[id];return !!(rt&&rt.wv&&rt.ready&&!rt.busy)})})()`, 90000, 1000);
  check('目标真实站点均已连接就绪', ready, await ev(`JSON.stringify(${JSON.stringify(SITES)}.map(id=>{const rt=window.PolyChatDebug.getRT()[id]||{};return {id,ready:!!rt.ready,busy:!!rt.busy,state:rt.state||'off'}}))`));
  if (!ready) throw new Error('目标站点未全部就绪（请确认已登录并已连接）：' + SITES.join(','));
  for (const n of WANT_CASES) {
    const cfg = CASES[String(n)];
    if (!cfg) continue;
    console.log('\n---------- ' + cfg.name + ' ----------');
    try {
      let wr = null, r = null, uiOk = false, attempts = 0;
      for (let attempt = 1; attempt <= RETRIES; attempt++) {
        attempts = attempt;
        if (attempt > 1) {
          console.log('WARN | ' + cfg.name + ' 第 ' + (attempt - 1) + ' 次失败，' + (r && (r.error || r.status)) + '；6000ms 后重试');
          await sleep(6000);
        }
        const ui = await configureCase(cfg);
        uiOk = ui.flow === cfg.flow && ui.agents.slice().sort().join(',') === cfg.agents.slice().sort().join(',') && (cfg.flow === 'relay' || ui.parallel === !!cfg.parallel) && ui.tools === !!cfg.tools && (!cfg.tools || ui.toolSteps === cfg.toolSteps) && ui.newSession === true && ui.goal === cfg.goal && (cfg.flow !== 'manual' || ui.orch === cfg.orchestrator);
        if (attempt === 1) check(cfg.name + '：配置已生效', uiOk, ui);
        if (!uiOk) break;
        wr = await runAndWait(cfg);
        r = await snapshotRun(cfg, wr);
        if (r.status === 'done') break;
      }
      if (!r) continue;
      results.push({ id: Number(n), name: cfg.name, status: r.status, stopReason: r.stopReason, tasks: r.tasks.length, elapsed: wr.elapsed, denied: wr.denied, attempts });
      assertCommon(cfg, r, wr);
      if (cfg.flow === 'relay') {
        check(cfg.name + '：串行轮转与终答角色', r.tasks.length >= 2 && r.tasks.length <= cfg.maxTurns && r.tasks.every((t) => t.kind === 'turn') && new Set(r.tasks.map((t) => t.pid)).size >= Math.min(2, cfg.agents.length) && r.tasks[r.tasks.length - 1].final === true && (r.tasks[0].role === '提议与拆解') && /整合/.test(r.tasks[r.tasks.length - 1].role || ''), JSON.stringify(r.tasks.map((t) => ({ pid: t.pid, role: t.role, final: t.final }))));
        check(cfg.name + '：停止原因为轮次上限或模型收尾', ['max_turns', 'route_done'].includes(r.stopReason) && r.run && r.run.stopReason === r.stopReason && (r.stopReason !== 'max_turns' || r.tasks.length === cfg.maxTurns), JSON.stringify({ stopReason: r.stopReason, turns: r.tasks.length }));
      } else {
        const isElection = cfg.flow === 'election';
        const specs = cfg.agents.filter((id) => id !== (isElection ? r.elected : cfg.orchestrator));
        const planTasks = r.tasks.filter((t) => t.kind === 'plan');
        const specTasks = r.tasks.filter((t) => t.kind === 'specialist');
        const intTasks = r.tasks.filter((t) => t.kind === 'integrate');
        const winner = isElection ? r.elected : cfg.orchestrator;
        const counts = {};
        r.tasks.forEach((t) => { counts[t.kind] = (counts[t.kind] || 0) + 1; });
        if (isElection) {
          check(cfg.name + '：推举阶段任务完整', counts.proposal === cfg.agents.length && counts.vote === cfg.agents.length && counts.plan === 1 && counts.specialist === specs.length && counts.integrate === 1 && r.agents.length === cfg.agents.length, JSON.stringify({ counts, elected: r.elected, agents: r.agents }));
          const votes = eventTypes(r, 'election.vote');
          const validVotes = votes.filter((e) => e.data && e.data.voteId && e.data.voteId !== 'invalid').length;
          check(cfg.name + '：选举事件与当选者同步', eventTypes(r, 'election.proposal').length === cfg.agents.length && votes.length === cfg.agents.length && eventTypes(r, 'orchestrator.elected').some((e) => e.data && e.data.winner === r.elected) && !!r.elected && cfg.agents.includes(r.elected) && r.orchestrator === r.elected && validVotes >= 1, JSON.stringify({ elected: r.elected, validVotes, events: r.events.map((e) => e.type).filter((t) => t.indexOf('election') === 0 || t === 'orchestrator.elected') }));
        } else {
          check(cfg.name + '：手动编排任务链为 规划→Specialist→整合', counts.plan === 1 && counts.specialist === specs.length && counts.integrate === 1 && planTasks[0].pid === cfg.orchestrator && intTasks[0].pid === cfg.orchestrator && intTasks[0].final === true && specTasks.map((t) => t.pid).sort().join(',') === specs.slice().sort().join(','), JSON.stringify({ counts, winner: cfg.orchestrator, specs, kinds: r.tasks.map((t) => t.kind + ':' + t.pid) }));
        }
        check(cfg.name + '：规划与整合由 Orchestrator 承担且停止原因为 integrated', r.stopReason === 'integrated' && r.run && r.run.stopReason === 'integrated' && eventTypes(r, 'plan.ready').length === 1 && eventTypes(r, 'run.done').some((e) => e.data && e.data.stopReason === 'integrated') && planTasks.length === 1 && intTasks.length === 1 && planTasks[0].pid === winner && intTasks[0].pid === winner && intTasks[0].final === true, JSON.stringify({ stopReason: r.stopReason, winner, plan: planTasks.map((t) => t.pid), integrate: intTasks.map((t) => t.pid), events: r.events.map((e) => e.type) }));
        const ix = intervalsOf(r, 'specialist');
        if (cfg.parallel && specs.length >= 2) {
          check(cfg.name + '：Specialist 并行执行（时间区间重叠）', hasOverlap(ix), JSON.stringify(ix));
        } else if (cfg.parallel) {
          console.log('SKIP | ' + cfg.name + ' 并行重叠校验（仅 1 位 Specialist，需至少 3 个成员）');
        } else {
          check(cfg.name + '：Specialist 串行执行（时间区间不重叠）', ix.length === specs.length && noOverlap(ix), JSON.stringify(ix));
        }
        if (isElection) {
          check(cfg.name + '：推举后角色标签同步', r.chips.includes('主持·推举') && r.chips.filter((x) => x === '执行').length === specs.length, JSON.stringify(r.chips));
        } else {
          check(cfg.name + '：手动编排角色标签同步', r.chips.includes('主持') && r.chips.filter((x) => x === '执行').length === specs.length, JSON.stringify(r.chips));
        }
      }
      if (cfg.tools) {
        const ts = r.tasks.flatMap((t) => t.steps || []);
        const readTools = ts.filter((x) => ['fs.list', 'fs.read', 'sys.info', 'memory.search', 'harness.guide'].includes(x.tool));
        const badTools = ts.filter((x) => ['fs.write', 'shell.exec', 'memory.write'].includes(x.tool));
        const approved = ts.filter((x) => x.perm === 'approved');
        check(cfg.name + '：真实站点调用只读工具并自动批准', readTools.length >= 1 && readTools.some((x) => x.perm === 'auto' && x.ok) && badTools.length === 0 && approved.length === 0 && wr.denied === 0, JSON.stringify({ tools: ts, denied: wr.denied }));
        const last = r.tasks[r.tasks.length - 1] || {};
        check(cfg.name + '：终答包含 Harness 文件与改进点', /\.js|harness|改进|风险/i.test(last.text || '') && (last.text || '').length > 30, (last.text || '').slice(0, 220));
      }
      await shot('129-live78-case' + n);
      console.log('[' + cfg.name + '] status=' + r.status + ' stop=' + r.stopReason + ' tasks=' + r.tasks.length + ' elapsed=' + (wr.elapsed / 1000).toFixed(1) + 's');
      const capSse = r.tasks.filter((t) => t.source === 'sse').length;
      const capDom = r.tasks.filter((t) => t.source === 'dom').length;
      const capInc = r.tasks.filter((t) => t.cutKind || t.complete === false).length;
      const capFix = r.tasks.filter((t) => t.repairKind).length;
      console.log('  [capture] SSE ' + capSse + ' · DOM ' + capDom + ' · 不完整 ' + capInc + ' · 已续写 ' + capFix + ' · task.repaired 事件 ' + eventTypes(r, 'task.repaired').length);
      r.tasks.forEach((t, i) => console.log('  ' + (i + 1) + '. ' + t.pid + ' · ' + t.kind + ' · ' + t.role + ' · ' + (t.text || '').replace(/\s+/g, ' ').slice(0, 100)));
    } catch (e) {
      console.log('ERROR | ' + cfg.name + ' | ' + (e && e.stack || e));
      fail++;
      await ev(`(()=>{const b=document.querySelector('#maStop');if(b&&!b.disabled)b.click();return true})()`).catch(() => {});
      await waitFor(`!window.PolyChatDebug.getMultiState().running`, 15000, 500);
    }
  }
  const fatal = errs.filter((e) => !/GUEST_VIEW_MANAGER_CALL/.test(e));
  if (errs.length !== fatal.length) console.log('WARN | 忽略页面切换期间 Electron guest IPC 瞬时异常 ×' + (errs.length - fatal.length));
  check('实时实测无应用控制台异常', fatal.length === 0, fatal.slice(0, 3).join(' | '));
} catch (e) {
  console.log('ERROR | ' + (e && e.stack || e));
  fail++;
} finally {
  try {
    if (snap) {
      await ev(`(()=>{const S=${JSON.stringify(snap)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(S).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
      await reload();
      const after = JSON.parse(await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return JSON.stringify(o)})()`));
      const keys = new Set([...Object.keys(snap), ...Object.keys(after)]);
      let same = true;
      for (const k of keys) if (snap[k] !== after[k]) { same = false; break; }
      check('还原：结束后 pc.* 与运行前快照逐键一致', same, same ? '' : 'keys=' + keys.size);
    }
  } catch (e) { console.log('RESTORE_ERR | ' + (e && e.message)); fail++; }
  try { ws && ws.close(); } catch (_) {}
  console.log('\n实测汇总：' + JSON.stringify(results));
  console.log('站点侧新建对话记录保留在真实站点中，请按需人工清理。');
  console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
  process.exit(fail ? 1 : 0);
}
