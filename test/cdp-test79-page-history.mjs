// 套件 79：顶层外壳/一级页面布局 + MultiAgent 运行历史（离线 stub）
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
const clickTab = async (id) => { await ev(`document.querySelector('.tab[data-tab="${id}"]').click(); true`); await sleep(350); };

await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMultiHistory === 'function'`, 25000);
await sleep(600);

// ---------- 外壳：功能导航与站点标签分组 ----------
check('导航分组：featureTabs 与 siteTabs 同属 #tabs', await ev(`(()=>{const f=document.querySelector('#featureTabs'),s=document.querySelector('#siteTabs'),t=document.querySelector('#tabs');return !!f&&!!s&&!!t&&f.parentElement===t&&s.parentElement===t&&f.querySelectorAll('.tab[data-tab]').length>=5})()`));
const probe = await ev(`(()=>{addTab({id:'probe79',name:'探针站',hue:'#123456'});const t=document.querySelector('.tab[data-tab="probe79"]');const inSite=!!(t&&t.closest('#siteTabs'));const sep=getComputedStyle(document.querySelector('#siteTabs')).borderLeftWidth!=='0px';if(t)t.remove();return JSON.stringify({inSite,sep})})()`);
const P = JSON.parse(probe);
check('动态站点标签进入 siteTabs 且与功能导航分隔', P.inSite && P.sep, probe);

// ---------- 聚合页：自有侧栏 / 关联面板 / 内容列 ----------
await clickTab('aggregate');
check('聚合页拥有 sidebar、bind-dock 与 bind-edge', await ev(`(()=>{const a=document.querySelector('#aggregateView'),s=document.querySelector('.sidebar'),b=document.querySelector('#bindScrim'),e=document.querySelector('#bindEdge'),c=a.querySelector('.agg-column');return !!a&&!!s&&s.closest('#aggregateView')===a&&!!b&&b.closest('#aggregateView')===a&&!!e&&e.closest('#aggregateView')===a&&!!c&&!!c.querySelector('.agg-body')&&!!c.querySelector('.statusbar')&&!!c.querySelector('.composer')})()`));
const aggGeom = await ev(`(()=>{const s=document.querySelector('.sidebar').getBoundingClientRect(),c=document.querySelector('.agg-column').getBoundingClientRect();return JSON.stringify({sw:Math.round(s.width),sh:Math.round(s.height),cl:Math.round(c.left),cw:Math.round(c.width)})})()`);
const AG = JSON.parse(aggGeom);
check('聚合页侧栏可见且内容列位于其右侧', AG.sw > 200 && AG.sh > 200 && AG.cl >= AG.sw - 2 && AG.cw > 300, aggGeom);

// ---------- 一级页面切换：聚合侧栏不再占位 ----------
await clickTab('agent');
check('切到 Agent 后聚合 sidebar 隐藏不占位', await ev(`(()=>{const v=document.querySelector('#agentView'),s=document.querySelector('.sidebar'),r=s.getBoundingClientRect(),rail=document.querySelector('#agentView .agent-rail').getBoundingClientRect();return v.classList.contains('active')&&r.width===0&&rail.left<60})()`));
await clickTab('multi');
const multiGeom = await ev(`(()=>{const v=document.querySelector('#multiView'),h=document.querySelector('#maHistoryPane'),rail=v.querySelector('.ma-rail'),main=v.querySelector('.agent-main');const hr=h.getBoundingClientRect(),rr=rail.getBoundingClientRect(),mr=main.getBoundingClientRect();return JSON.stringify({inView:h.closest('#multiView')===v,hw:Math.round(hr.width),rl:Math.round(rr.left),rr:Math.round(rr.right),ml:Math.round(mr.left),mw:Math.round(mr.width),sideHidden:document.querySelector('.sidebar').getBoundingClientRect().width===0})})()`);
const MG = JSON.parse(multiGeom);
check('MultiAgent 三分栏：历史 sidebar + 配置 rail + 时间线主区', MG.inView && MG.hw >= 150 && MG.rl >= MG.hw - 2 && MG.ml >= MG.rr - 2 && MG.mw > 300 && MG.sideHidden, multiGeom);
await shot('79-shell-multi');

// ---------- 准备离线 stub ----------
await ev(`(()=>{document.querySelector('#maHistClear').click();document.querySelector('#maClear').click();document.querySelector('#maFlow [data-maflow="relay"]').click();const mt=document.querySelector('#maMaxTurns');mt.value='2';mt.dispatchEvent(new Event('change',{bubbles:true}));const p=document.querySelector('#maParallel');if(p.checked)p.click();const tl=document.querySelector('#maTools');if(tl.checked)tl.click();const ns=document.querySelector('#maNewSession');if(ns.checked)ns.click();return true})()`);
await sleep(250);
const prep = await ev(`(()=>{
  window.__ma79OrigRun = runProvider;
  window.__ma79Calls = [];
  window.__ma79OrigConnect = window.connect;
  window.__ma79OrigSwitch = window.switchTab;
  window.connect = () => null;
  window.switchTab = () => {};
  runProvider = async function(p, round, payload, timeoutMs) {
    const r = round.replies[p.id];
    r.source = 'sse'; r.finishSignal = 'sse_finished'; r.complete = true; r.cutKind = '';
    await new Promise((res) => setTimeout(res, 50));
    const n = window.__ma79Calls.push({ pid: p.id, text: (payload && payload.text) || '' });
    const out = '## 结论\\n' + p.name + ' 完成第 ' + n + ' 轮。\\n\\n## 交接给下一位\\n- 已交接给下一位。';
    r.status = 'done'; r.text = out; r.answerText = out; r.html = '';
  };
  const want = new Set(['demo', 'kimi']);
  document.querySelectorAll('#maAgents input[data-ma]').forEach((el) => {
    const on = want.has(el.dataset.ma);
    if (el.checked !== on) { el.checked = on; el.dispatchEvent(new Event('change', { bubbles: true })); }
  });
  return window.PolyChatDebug.getMultiState().agents.slice().sort().join(',') === 'demo,kimi';
})()`);
check('测试桩接管并只选 demo+kimi', prep === true, String(prep));
check('历史初始为空', await ev(`PolyChatDebug.getMultiHistory().length===0 && document.querySelectorAll('#maHistList .ma-hist-item').length===0 && document.querySelector('#maHistCount').textContent==='0 条'`));

// ---------- 第 1 次运行：保存快照 ----------
await ev(`(()=>{window.__ma79Calls=[];document.querySelector('#maGoal').value='历史回放演练 79-alpha';document.querySelector('#maRunBtn').click();return true})()`);
check('首次运行完成并写入 1 条历史', await waitFor(`(()=>{const s=PolyChatDebug.getMultiState(),h=PolyChatDebug.getMultiHistory();return !s.running&&s.status==='done'&&s.turns.length===2&&h.length===1&&h[0].goal==='历史回放演练 79-alpha'&&h[0].tasks.length===2&&h[0].flow==='relay'})()`, 20000));
const H = JSON.parse(await ev(`(()=>{const h=PolyChatDebug.getMultiHistory();let raw=[];try{raw=JSON.parse(localStorage.getItem('pc.maHistory')||'[]')}catch(_){}const item=document.querySelector('#maHistList .ma-hist-item');return JSON.stringify({hLen:h.length,rawLen:raw.length,id:h[0]&&h[0].id,rawId:raw[0]&&raw[0].id,dom:document.querySelectorAll('#maHistList .ma-hist-item').length,count:document.querySelector('#maHistCount').textContent,on:document.querySelectorAll('#maHistList .ma-hist-item.on').length,meta:(document.querySelector('#maHistList .ma-hist-meta')||{}).textContent||'',goal:(item&&item.querySelector('b')||{}).textContent||'',snapTasks:h[0]&&h[0].tasks.map(t=>t.text.slice(0,20))})})()`));
check('历史列表/本地存储/当前高亮/摘要正确', H.hLen === 1 && H.rawLen === 1 && H.dom === 1 && H.count === '1 条' && H.on === 1 && H.meta.includes('串行接力') && H.meta.includes('2 项') && H.goal === '历史回放演练 79-alpha' && H.id === H.rawId && H.snapTasks.length === 2, JSON.stringify(H).slice(0, 400));

// ---------- 清空当前：历史保留 ----------
await ev(`document.querySelector('#maClear').click(); true`);
await sleep(250);
check('清空当前时间线不删除历史', await ev(`(()=>{const s=PolyChatDebug.getMultiState();return s.turns.length===0&&s.status==='idle'&&PolyChatDebug.getMultiHistory().length===1&&document.querySelectorAll('#maHistList .ma-hist-item').length===1&&!document.querySelector('#maTimeline .ag-step')})()`));

// ---------- 点击历史：只读回放并回填目标 ----------
await ev(`document.querySelector('#maHistList .ma-hist-item').click(); true`);
await sleep(400);
const replay = JSON.parse(await ev(`(()=>{const s=PolyChatDebug.getMultiState();const item=document.querySelector('#maHistList .ma-hist-item');return JSON.stringify({turns:s.turns.length,status:s.status,goal:document.querySelector('#maGoal').value,viewing:s.viewingId,dom:document.querySelectorAll('#maTimeline .ag-step').length,on:item?item.classList.contains('on'):false,firstText:s.turns[0]?s.turns[0].text:'',flow:s.flow,agents:s.agents.slice().sort().join(',')})})()`));
check('历史只读回放：时间线恢复、目标回填、条目高亮', replay.turns === 2 && replay.status === 'done' && replay.goal === '历史回放演练 79-alpha' && replay.viewing === H.id && replay.dom === 2 && replay.on && replay.firstText.includes('完成第 1 轮') && replay.flow === 'relay' && replay.agents === 'demo,kimi', JSON.stringify(replay).slice(0, 400));
await shot('79-history-replay');

// ---------- 回放配置可直接再次运行 ----------
await ev(`(()=>{document.querySelector('#maGoal').value='历史回放演练 79-beta';window.__ma79Calls=[];document.querySelector('#maRunBtn').click();return true})()`);
check('回放后直接复跑并新增历史（新在前）', await waitFor(`(()=>{const s=PolyChatDebug.getMultiState(),h=PolyChatDebug.getMultiHistory();return !s.running&&s.status==='done'&&h.length===2&&h[0].goal==='历史回放演练 79-beta'&&h[1].goal==='历史回放演练 79-alpha'&&s.viewingId===h[0].id})()`, 20000));
check('历史列表显示两条且新条目高亮', await ev(`(()=>{const items=[...document.querySelectorAll('#maHistList .ma-hist-item')];return items.length===2&&items[0].querySelector('b').textContent==='历史回放演练 79-beta'&&items[0].classList.contains('on')&&items[1].querySelector('b').textContent==='历史回放演练 79-alpha'})()`));

// ---------- 删除单条 ----------
await ev(`document.querySelector('#maHistList .ma-hist-item [data-mahist-del]').click(); true`);
await sleep(350);
check('删除当前查看的历史条目并收敛当前视图', await ev(`(()=>{const h=PolyChatDebug.getMultiHistory(),s=PolyChatDebug.getMultiState(),items=[...document.querySelectorAll('#maHistList .ma-hist-item')];return h.length===1&&h[0].goal==='历史回放演练 79-alpha'&&items.length===1&&s.turns.length===0&&s.status==='idle'&&!s.viewingId})()`));

// ---------- 清空全部历史（不影响当前时间线） ----------
await ev(`document.querySelector('#maHistList .ma-hist-item').click(); true`);
await sleep(300);
await ev(`document.querySelector('#maHistClear').click(); true`);
await sleep(300);
const cleared = JSON.parse(await ev(`(()=>{let raw=[];try{raw=JSON.parse(localStorage.getItem('pc.maHistory')||'[]')}catch(_){}return JSON.stringify({h:PolyChatDebug.getMultiHistory().length,raw:raw.length,dom:document.querySelectorAll('#maHistList .ma-hist-item').length,count:document.querySelector('#maHistCount').textContent,empty:!!document.querySelector('#maHistList .ma-hist-empty'),disabled:document.querySelector('#maHistClear').disabled,endTurns:PolyChatDebug.getMultiState().turns.length})})()`));
check('清空历史后列表/存储为空且不破坏当前时间线', cleared.h === 0 && cleared.raw === 0 && cleared.dom === 0 && cleared.count === '0 条' && cleared.empty && cleared.disabled && cleared.endTurns === 2, JSON.stringify(cleared));

check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log(`\n==== ${pass} passed, ${fail} failed ====\n`);
process.exit(fail ? 1 : 0);
