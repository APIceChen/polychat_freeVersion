// 套件 80：MultiAgent 执行路径监测、截断告警与提示词预算（离线 stub）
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

await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMultiState === 'function'`, 25000);
await sleep(500);

// ---------- A. 合成 DOM：思考容器不进入正文 ----------
const probe = await ev(`(()=>{
  const root=document.createElement('div'); root.id='ma80probe';
  root.innerHTML='<div class="answerItem"><div class="qk-thinking"><div class="markdown">已思考（用时 5 秒）这里是思考中间步骤</div></div><div class="markdown">## 结论\\n这是最终答案。</div></div>';
  document.body.appendChild(root);
  const base={ stop:[], send:[], composer:[], thinking:['[class*="think" i]'] };
  const r1=PolyAdapters.guestPoll(Object.assign({},base,{response:['[class*="answerItem"]']}));
  const r2=PolyAdapters.guestPoll(Object.assign({},base,{response:['[class*="answerItem"] [class*="markdown"]']}));
  root.innerHTML='<div class="answerItem"><div class="markdown">已完成分析，参考了10篇资料</div></div>';
  const q1=PolyAdapters.guestPoll(Object.assign({},base,{response:['[class*="answerItem"] [class*="markdown"]']}));
  root.innerHTML='<div class="answerItem"><div class="markdown">已完成分析，参考了10篇资料<br><h2>结论</h2><p>最终答案。</p></div></div>';
  const q2=PolyAdapters.guestPoll(Object.assign({},base,{response:['[class*="answerItem"] [class*="markdown"]']}));
  root.remove();
  return JSON.stringify({t1:r1.text,t2:r2.text,q1:q1.text,q2:q2.text});
})()`);
const PR = JSON.parse(probe);
check('合成 DOM：外层容器响应会移除思考子树', PR.t1.includes('最终答案') && !PR.t1.includes('思考中间') && !PR.t1.includes('已思考'), probe);
check('合成 DOM：markdown 响应优先叶子并过滤思考节点', PR.t2.includes('最终答案') && !PR.t2.includes('思考中间') && !PR.t2.includes('已思考'), probe);
check('合成 DOM：千问进度行不当作正文终答，且与正文拼接时剥离', PR.q1 === '' && PR.q2.includes('最终答案') && !PR.q2.includes('已完成分析'), probe);

// ---------- B. 推举流程 + 长 Specialist 输出 + 不完整告警 ----------
await ev(`document.querySelector('.tab[data-tab="multi"]').click(); true`);
await sleep(300);
await ev(`(()=>{document.querySelector('#maHistClear').click();document.querySelector('#maClear').click();document.querySelector('#maFlow [data-maflow="election"]').click();const p=document.querySelector('#maParallel');if(p.checked)p.click();const tl=document.querySelector('#maTools');if(tl.checked)tl.click();const ns=document.querySelector('#maNewSession');if(ns.checked)ns.click();return true})()`);
await sleep(200);
const prep = await ev(`(()=>{
  window.__ma80OrigRun = runProvider;
  window.__ma80Calls = [];
  window.__ma80Open = [];
  window.__ma80Links = [];
  window.connect = (p) => { window.__ma80Links.push(p && p.id); return null; };
  window.switchTab = (id) => { window.__ma80Open.push(id); };
  const want = new Set(['demo', 'deepseek', 'kimi']);
  const ids = Array.from(document.querySelectorAll('#maAgents input[data-ma]')).map((el) => el.dataset.ma);
  ids.forEach((id) => {
    const el = document.querySelector('#maAgents input[data-ma="' + id + '"]');
    const on = want.has(id);
    if (el && el.checked !== on) { el.checked = on; el.dispatchEvent(new Event('change', { bubbles: true })); }
  });
  const long = '## 结论\\n' + '长文输出测试内容。'.repeat(260) + '\\n\\n## 产出 / 文件\\n- out/long-80.md\\n\\n## 交接给 Orchestrator\\n- TAIL_80_MARKER 已交接。\\n这是最后停在持续但还没有写完的';
  window.__ma80Long = long;
  runProvider = async function(p, round, payload, timeoutMs) {
    const text = (payload && payload.text) || '';
    const kind = text.includes('推举阶段的候选 Orchestrator') ? 'proposal'
      : text.includes('推举阶段的投票成员') ? 'vote'
      : text.includes('请把目标拆成每位 Specialist') ? 'plan'
      : text.includes('你是 PolyChat MultiAgent 的 Specialist') ? 'specialist'
      : text.includes('请整合全部 Specialist 结果') ? 'integrate' : 'other';
    window.__ma80Calls.push({ pid: p.id, kind, text });
    const r = round.replies[p.id];
    r.source = 'sse'; r.finishSignal = 'sse_finished'; r.complete = true; r.cutKind = '';
    await new Promise((res) => setTimeout(res, 25));
    let out = '';
    if (kind === 'proposal') out = '## 结论\\n' + p.name + ' 方案。\\n\\n## 方案\\n分阶段执行并验证。\\n\\n## 建议分工\\n- 两位 Specialist 分工。\\n\\n## 风险\\n控制范围。';
    else if (kind === 'vote') out = '## 结论\\n方案 P2 更清晰。\\n\\n[[VOTE:P2]]';
    else if (kind === 'plan') out = '## 总计划\\n先分工再整合。\\n\\n## 分工\\n- [demo] 验证视觉链路\\n- [deepseek] 检查内存与功耗\\n\\n## 整合要求\\n合并结果。';
    else if (kind === 'specialist') {
      if (p.id === 'demo') {
        out = long;
        r.source = 'dom'; r.finishSignal = 'dom_stable'; r.complete = false; r.cutKind = 'prose';
      } else {
        out = '## 结论\\nDeepSeek 完成核查。\\n\\n## 产出 / 文件\\n- out/check-80.md\\n\\n## 交接给 Orchestrator\\n- 核查完成。';
      }
    } else if (kind === 'integrate') out = '## 结论\\n整合完成。\\n\\n## 产出 / 文件\\n- out/final-80.md\\n\\n## 验证方式\\n- 人工复核\\n\\n## 遗留风险\\n- 无';
    else out = '## 结论\\n未知阶段。';
    r.status = 'done'; r.text = out; r.answerText = out; r.html = '';
  };
  return window.PolyChatDebug.getMultiState().agents.slice().sort().join(',') === 'deepseek,demo,kimi';
})()`);
check('测试桩接管并选中 3 个站点（推举流程）', prep === true, String(prep));

await ev(`(()=>{document.querySelector('#maGoal').value='执行路径监测演练 80：验证长文与截断告警';document.querySelector('#maRunBtn').click();return true})()`);
check('推举编排完成（10 个任务）', await waitFor(`(()=>{const s=PolyChatDebug.getMultiState();return !s.running&&s.status==='done'&&s.turns.length===10})()`, 30000));
const R = JSON.parse(await ev(`(()=>{const s=PolyChatDebug.getMultiState();const r=s.run;const dom=document.querySelector('#maTimeline');const p=dom.querySelector('.ma-path');const step=dom.querySelector('.ag-step');const ps=p?getComputedStyle(p):null;const ss=step?getComputedStyle(step):null;return JSON.stringify({run:s.run&&{events:r.events.map(e=>e.type),incomplete:r.events.filter(e=>e.type==='task.incomplete').map(e=>e.data)},tasks:s.turns.map(t=>({pid:t.pid,kind:t.kind,role:t.role,source:t.source,complete:t.complete,cutKind:t.cutKind,finish:t.finishSignal,len:(t.text||'').length})),path:!!p,stages:[...dom.querySelectorAll('.ma-path-step')].map(x=>x.textContent),cap:p&&p.querySelector('.ma-path-cap')?p.querySelector('.ma-path-cap').textContent:'',warnCaps:[...dom.querySelectorAll('.ma-cap.warn')].map(x=>x.textContent),okCaps:dom.querySelectorAll('.ma-cap.ok').length,warnNote:dom.querySelector('.ma-cap-warn')?dom.querySelector('.ma-cap-warn').textContent:'',hasToggle:!!dom.querySelector('[data-mapathtoggle]'),glass:ps&&ss?{pathBg:ps.backgroundColor,pathBlur:ps.backdropFilter||ps.webkitBackdropFilter||'',stepBg:ss.backgroundColor,stepBlur:ss.backdropFilter||ss.webkitBackdropFilter||''}:null})})()`));
check('任务链：3 提案 + 3 投票 + 规划 + 2 Specialist + 整合', R.tasks.filter((t) => t.kind === 'proposal').length === 3 && R.tasks.filter((t) => t.kind === 'vote').length === 3 && R.tasks.filter((t) => t.kind === 'plan').length === 1 && R.tasks.filter((t) => t.kind === 'specialist').length === 2 && R.tasks.filter((t) => t.kind === 'integrate').length === 1, JSON.stringify(R.tasks.map((t) => t.kind)));
check('长 Specialist 输出完整保留（>1400 字）且带 DOM 不完整元数据', R.tasks.some((t) => t.pid === 'demo' && t.kind === 'specialist' && t.len > 1400 && t.source === 'dom' && t.complete === false && t.cutKind === 'prose' && t.finish === 'dom_stable'), JSON.stringify(R.tasks.filter((t) => t.kind === 'specialist')));
check('不完整任务写入 task.incomplete 事件', R.run && R.run.events.includes('task.incomplete') && R.run.incomplete.length === 1 && R.run.incomplete[0].cutKind === 'prose', JSON.stringify(R.run && R.run.incomplete));
const integrateCall = await ev(`(()=>{const c=window.__ma80Calls.find(x=>x.kind==='integrate')||{};return JSON.stringify({hasTail:(c.text||'').includes('TAIL_80_MARKER'),hasLong:(c.text||'').includes('长文输出测试内容'),omitted:(c.text||'').includes('中段省略'),len:(c.text||'').length})})()`);
const IC = JSON.parse(integrateCall);
check('整合提示词保留完整 Specialist 长文（不被 1400 字截断）', IC.hasTail && IC.hasLong && !IC.omitted && IC.len > 2000, integrateCall);
check('执行路径面板：阶段链、采集统计、失败徽标与告警说明', R.path && R.hasToggle && R.stages.join('|').includes('提案') && R.stages.join('|').includes('3 份') && R.stages.join('|').includes('匿名投票') && R.stages.join('|').includes('当选') && R.stages.join('|').includes('规划') && R.stages.join('|').includes('Specialist') && R.stages.join('|').includes('整合交付') && /SSE 9/.test(R.cap) && /DOM 1/.test(R.cap) && /不完整 1/.test(R.cap) && R.warnCaps.some((x) => /DOM · 不完整 · prose/.test(x)) && R.okCaps >= 8 && /正文可能不完整/.test(R.warnNote), JSON.stringify({ stages: R.stages, cap: R.cap, warnCaps: R.warnCaps, okCaps: R.okCaps, warnNote: R.warnNote }));
const alphaOf = (s) => { const m = String(s || '').match(/rgba?\(([^)]+)\)/); if (!m) return 1; const p = m[1].split(',').map(Number); return p.length > 3 ? p[3] : 1; };
check('执行路径与任务卡适配磨砂玻璃（半透明 + backdrop blur）', !!R.glass && /blur\(/.test(R.glass.pathBlur) && /blur\(/.test(R.glass.stepBlur) && alphaOf(R.glass.pathBg) > 0 && alphaOf(R.glass.pathBg) < 1 && alphaOf(R.glass.stepBg) > 0 && alphaOf(R.glass.stepBg) < 1, JSON.stringify(R.glass));

// 滚动吸顶磨砂玻璃 + 整块收起/展开
await ev(`(()=>{const tl=document.querySelector('#maTimeline');tl.scrollTop=Math.min(700,Math.max(0,tl.scrollHeight-tl.clientHeight-20));tl.dispatchEvent(new Event('scroll'));return tl.scrollTop})()`);
await sleep(350);
const STUCK = JSON.parse(await ev(`(()=>{const p=document.querySelector('.ma-path');const tl=document.querySelector('#maTimeline');const s=getComputedStyle(p);const tr=tl.getBoundingClientRect(),pr=p.getBoundingClientRect();const b=p.querySelector('[data-mapathcollapse]');return JSON.stringify({scroll:tl.scrollTop,stuck:p.classList.contains('stuck'),pos:s.position,blur:s.backdropFilter||s.webkitBackdropFilter||'',bg:s.backgroundColor,topGap:Math.round(pr.top-tr.top),leftGap:Math.round(pr.left-tr.left),collapseTip:b?b.dataset.tip:'',collapseIcon:!!(b&&b.querySelector('svg'))})})()`));
check('滚动跟随：执行路径直接置顶并切换为更强磨砂玻璃', STUCK.scroll > 0 && STUCK.stuck && STUCK.pos === 'sticky' && /blur\(/.test(STUCK.blur) && alphaOf(STUCK.bg) < 0.6 && Math.abs(STUCK.topGap) <= 2 && Math.abs(STUCK.leftGap) <= 2 && STUCK.collapseIcon && /收起/.test(STUCK.collapseTip), JSON.stringify(STUCK));
const COL = JSON.parse(await ev(`(()=>{const p=document.querySelector('.ma-path');p.querySelector('[data-mapathcollapse]').click();const p2=document.querySelector('.ma-path');const b=p2.querySelector('[data-mapathcollapse]');return JSON.stringify({collapsed:p2.classList.contains('collapsed'),stages:p2.querySelectorAll('.ma-path-step').length,detail:!!p2.querySelector('.ma-path-detail'),btn:b?b.dataset.tip:'',icon:!!(b&&b.querySelector('svg')),prog:(p2.querySelector('.ma-path-prog')||{}).textContent||'',cap:!!p2.querySelector('.ma-path-cap')})})()`));
await sleep(300);
const COLS = JSON.parse(await ev(`(()=>{const p=document.querySelector('.ma-path');const tl=document.querySelector('#maTimeline');const s=getComputedStyle(p);const tr=tl.getBoundingClientRect(),pr=p.getBoundingClientRect();return JSON.stringify({stuck:p.classList.contains('stuck'),pos:s.position,topGap:Math.round(pr.top-tr.top),leftGap:Math.round(pr.left-tr.left),h:Math.round(pr.height)})})()`));
check('执行路径支持整块收起：图标按钮 + 当前阶段进度摘要 + 吸顶', COL.collapsed && COL.stages === 0 && !COL.detail && COL.btn === '展开执行路径' && COL.icon && COL.cap && /已完成/.test(COL.prog) && /整合交付/.test(COL.prog) && /SSE/.test(COL.prog) && COLS.stuck && COLS.pos === 'sticky' && Math.abs(COLS.topGap) <= 2 && Math.abs(COLS.leftGap) <= 2, JSON.stringify({ COL, COLS }));
await shot('80-path-collapsed');
const EXP = JSON.parse(await ev(`(()=>{const p=document.querySelector('.ma-path');p.querySelector('[data-mapathcollapse]').click();const p2=document.querySelector('.ma-path');const b=p2.querySelector('[data-mapathcollapse]');const d=p2.querySelector('[data-mapathtoggle]');return JSON.stringify({collapsed:p2.classList.contains('collapsed'),stages:p2.querySelectorAll('.ma-path-step').length,detail:!!p2.querySelector('.ma-path-detail'),btn:b?b.dataset.tip:'',icon:!!(b&&b.querySelector('svg')),detailTip:d?d.dataset.tip:'',detailIcon:!!(d&&d.querySelector('svg'))})})()`));
check('执行路径展开恢复阶段链与图标化详情入口', !EXP.collapsed && EXP.stages >= 6 && !EXP.detail && EXP.btn === '收起为吸顶摘要' && EXP.icon && EXP.detailTip === '展开任务采集详情' && EXP.detailIcon, JSON.stringify(EXP));
await ev(`(()=>{const tl=document.querySelector('#maTimeline');tl.scrollTop=0;tl.dispatchEvent(new Event('scroll'));return true})()`);
await sleep(250);
check('回到顶部后解除吸顶玻璃状态', await ev(`!document.querySelector('.ma-path').classList.contains('stuck')`));

// 展开执行路径详情
await ev(`document.querySelector('#maTimeline [data-mapathtoggle]').click(); true`);
await sleep(350);
const D = JSON.parse(await ev(`(()=>{const p=document.querySelector('.ma-path');const d=p.querySelector('[data-mapathtoggle]');return JSON.stringify({open:!!p.querySelector('.ma-path-detail'),rows:p.querySelectorAll('.ma-path-row').length,warnRows:p.querySelectorAll('.ma-path-row.warn').length,evs:p.querySelectorAll('.ma-path-ev').length,hasIncomplete:[...p.querySelectorAll('.ma-path-ev')].some(x=>x.textContent.includes('task.incomplete')),hasReason:[...p.querySelectorAll('.ma-path-ev')].some(x=>x.textContent.includes('orchestrator.elected')),detailTip:d?d.dataset.tip:'',detailIcon:!!(d&&d.querySelector('svg')),expanded:d?d.getAttribute('aria-expanded'):''})})()`));
check('执行路径详情展开：任务采集表 + 事件日志 + 图标按钮状态', D.open && D.rows === 10 && D.warnRows === 1 && D.evs >= 8 && D.hasIncomplete && D.hasReason && D.detailTip === '收起任务采集详情' && D.detailIcon && D.expanded === 'true', JSON.stringify(D));

// 定位任务卡、打开站点对话、事件跳转
await ev(`(()=>{document.querySelector('.ma-path-row[data-mapath-row="0"] [data-mapath-locate]').click();return true})()`);
await sleep(700);
const LOC = JSON.parse(await ev(`(()=>{const s=PolyChatDebug.getMultiState();const el=document.querySelector('.ag-step[data-ma-task="0"]');const r=el.getBoundingClientRect();const tl=document.querySelector('#maTimeline').getBoundingClientRect();return JSON.stringify({hit:el.classList.contains('ma-locate-hit'),topVisible:r.top>=tl.top-8&&r.top<tl.bottom-20,hasOpen:!!el.querySelector('[data-ma-task-open]'),pid:el.dataset.maPid,pidOk:el.dataset.maPid===s.turns[0].pid,rowBtns:!!document.querySelector('.ma-path-row [data-mapath-open]')})})()`));
check('执行路径行可定位并高亮任务卡，任务卡提供对话入口', LOC.hit && LOC.topVisible && LOC.hasOpen && LOC.pidOk && LOC.rowBtns, JSON.stringify(LOC));
const OPEN1 = JSON.parse(await ev(`(()=>{const s=PolyChatDebug.getMultiState();const di=s.turns.findIndex(t=>t.pid==='deepseek');const ki=s.turns.findIndex(t=>t.pid==='kimi');const row=document.querySelector('.ma-path-row[data-mapath-row="'+di+'"] [data-mapath-open]');if(row)row.click();const cardBtn=document.querySelector('.ag-step[data-ma-task="'+ki+'"] [data-ma-task-open]');if(cardBtn)cardBtn.click();return JSON.stringify({di,ki,open:window.__ma80Open.slice(),links:window.__ma80Links.slice()})})()`));
check('执行路径“对话”与任务卡按钮可跳转站点对话', OPEN1.open.includes('deepseek') && OPEN1.open.includes('kimi') && OPEN1.links.includes('deepseek') && OPEN1.links.includes('kimi'), JSON.stringify(OPEN1));
const EVJ = JSON.parse(await ev(`(()=>{const ev=document.querySelector('.ma-path-ev.jump[data-mapath-jump]');if(!ev)return JSON.stringify({none:true});const idx=ev.dataset.mapathJump;ev.click();const card=document.querySelector('.ag-step[data-ma-task="'+idx+'"]');return JSON.stringify({idx,hit:!!card&&card.classList.contains('ma-locate-hit')})})()`));
check('执行路径事件可跳转定位对应任务卡', !EVJ.none && EVJ.hit, JSON.stringify(EVJ));

// HxRunner 直连路径：不完整输出自动续写拼接并标记修复
const CONT = JSON.parse(await ev(`(async()=>{
  const origLive = window.hxLiveSite;
  const origRun = runProvider;
  window.__ma80ContCalls = [];
  window.hxLiveSite = () => true;
  runProvider = async function(p, round, payload) {
    const text = (payload && payload.text) || '';
    window.__ma80ContCalls.push(text);
    const r = round.replies[p.id];
    await new Promise((res) => setTimeout(res, 20));
    if (window.__ma80ContCalls.length === 1) {
      r.status = 'done'; r.source = 'dom'; r.finishSignal = 'dom_stable'; r.complete = false; r.cutKind = 'prose';
      r.text = '## 结论\\n' + '长文正文内容。'.repeat(140) + '最后停在持续'; r.answerText = r.text; r.html = '';
    } else {
      r.status = 'done'; r.source = 'sse'; r.finishSignal = 'sse_finished'; r.complete = true; r.cutKind = '';
      r.text = '的后半段内容，完整收尾。\\n\\n## 产出 / 文件\\n- out/续写-80.md'; r.answerText = r.text; r.html = '';
    }
  };
  let out;
  try {
    const runner = new HxRunner({ provider: PROVIDERS.find((x) => x.id === 'demo'), pid: 'demo', goal: '截断续写验证' });
    out = await runner.run({ prompt: '请输出长文', timeoutMs: 5000 });
  } finally {
    runProvider = origRun;
    window.hxLiveSite = origLive;
  }
  return JSON.stringify({out, calls: window.__ma80ContCalls});
})()`));
check('HxRunner 截断输出自动续写：合并正文、记录 repairKind 并保持完整', CONT.calls.length === 2 && CONT.calls[1].includes('请只输出续写部分') && CONT.out.ok && CONT.out.complete === true && CONT.out.cutKind === '' && CONT.out.repairKind === 'prose' && CONT.out.repairAdded > 0 && CONT.out.text.includes('最后停在持续') && CONT.out.text.includes('后半段内容') && CONT.out.text.includes('续写-80.md'), JSON.stringify({ calls: CONT.calls.length, out: { ok: CONT.out.ok, complete: CONT.out.complete, cutKind: CONT.out.cutKind, repairKind: CONT.out.repairKind, repairAdded: CONT.out.repairAdded, tail: String(CONT.out.text || '').slice(-80) } }));

await ev(`(()=>{const tl=document.querySelector('#maTimeline');if(tl)tl.scrollTop=0;return true})()`);
await sleep(200);
await shot('80-execution-path');

check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log(`\n==== ${pass} passed, ${fail} failed ====\n`);
process.exit(fail ? 1 : 0);
