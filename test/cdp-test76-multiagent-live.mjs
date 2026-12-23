// 套件 76：MultiAgent 真实 WebLLM 实测（显式 opt-in，不进默认离线回归）。
// 用法：POLYCHAT_LIVE_WEBLLM=1 node test/cdp-test76-multiagent-live.mjs
//   前置：带 --remote-debugging-port 的 PolyChat 开发实例（默认 9222）且目标站点已登录。
//   可选：CDP_PORT、LIVE_SITES=doubao,deepseek、LIVE_TURNS=2、LIVE_WAIT_MS=360000。
// 安全约束：先快照 pc.*，结束后原样写回并 reload 校验；为新对话开启站点新会话；只读任务，不调用本机工具。
import fs from 'node:fs';
import path from 'node:path';

if (process.env.POLYCHAT_LIVE_WEBLLM !== '1') {
  console.log('SKIP | MultiAgent 实测需显式开启：POLYCHAT_LIVE_WEBLLM=1');
  process.exit(0);
}
const PORT = Number(process.env.CDP_PORT || 9222);
const SITES = (process.env.LIVE_SITES || 'doubao,deepseek').split(',').map((s) => s.trim()).filter(Boolean);
const TURNS = Math.max(2, Math.min(8, Number(process.env.LIVE_TURNS || 2)));
const WAIT_MS = Number(process.env.LIVE_WAIT_MS || 360000);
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

let snap = null;
try {
  await connectCDP();
  await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMultiState === 'function'`, 25000);
  snap = JSON.parse(await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return JSON.stringify(o)})()`));
  await ev(`(()=>{const s=JSON.parse(localStorage.getItem('pc.settings')||'{}');s.hx=false;s.ctx=false;localStorage.setItem('pc.settings',JSON.stringify(s));localStorage.setItem('pc.memAuto','false');localStorage.setItem('pc.joined',JSON.stringify(${JSON.stringify(SITES)}));localStorage.setItem('pc.focused',${JSON.stringify(SITES[0])});localStorage.removeItem('pc.brain');return true})()`);
  await reload();
  const ready = await waitFor(`(()=>{const D=window.PolyChatDebug;return ${JSON.stringify(SITES)}.every(id=>{const rt=D.getRT()[id];return !!(rt&&rt.wv&&rt.ready)})})()`, 45000, 1000);
  check('目标站点已连接就绪', ready, SITES.join(','));
  if (!ready) throw new Error('目标站点未就绪（请确认已登录并连接）');

  await ev(`document.querySelector('.tab[data-tab="multi"]').click(); true`);
  await sleep(400);
  await ev(`(()=>{
    const want = new Set(${JSON.stringify(SITES)});
    document.querySelectorAll('#maAgents input[data-ma]').forEach((el) => {
      const on = want.has(el.dataset.ma);
      if (el.checked !== on) { el.checked = on; el.dispatchEvent(new Event('change', { bubbles: true })); }
    });
    const ns = document.querySelector('#maNewSession'); if (ns && !ns.checked) ns.click();
    const mt = document.querySelector('#maMaxTurns'); mt.value = ${JSON.stringify(String(TURNS))}; mt.dispatchEvent(new Event('change', { bubbles: true }));
    const mo = document.querySelector('#maTimeout'); mo.value = '180'; mo.dispatchEvent(new Event('change', { bubbles: true }));
    const goal = document.querySelector('#maGoal');
    goal.value = '联合开发演练（MultiAgent 实测）：两位独立网页 AI 协作，给出一个最小可用的 Node.js 命令行待办工具（CLI）方案与完整可运行代码。第一位先拆解并给第一版实现，最后一位整合出最终代码、文件结构与验证命令；总说明控制在 500 字以内。';
    return true;
  })()`);
  check('已为各站点开启新的对话上下文', await ev(`document.querySelector('#maNewSession').checked`));
  await ev(`document.querySelector('#maRunBtn').click(); true`);
  const done = await waitFor(`(()=>{const s=window.PolyChatDebug.getMultiState();return !s.running && ['done','stopped','failed'].includes(s.status)})()`, WAIT_MS, 1500);
  const R = JSON.parse(await ev(`(()=>{const s=window.PolyChatDebug.getMultiState();return JSON.stringify({status:s.status,error:s.error||'',agents:s.agents,turns:s.turns.map(t=>({pid:t.pid,name:t.name,role:t.role,status:t.status,source:t.source,complete:t.complete,text:(t.text||'').slice(0,1200)})),stateText:document.querySelector('#maStateText').textContent,domSteps:document.querySelectorAll('#maTimeline .ag-step').length})})()`));
  const lastTurn = R.turns[R.turns.length - 1] || {};
  console.log('[' + 'MultiAgent live] status=' + R.status + ' error=' + (R.error || '') + ' turns=' + R.turns.map((t) => t.name + ':' + t.role + ':' + t.status + ':' + t.source).join(' → '));
  const doneTurns = R.turns.filter((t) => t.status === 'done');
  check('真实 WebLLM 串行接力收敛', done && R.status === 'done' && doneTurns.length === TURNS, JSON.stringify({ status: R.status, ks: R.turns.map((t) => t.name + ':' + t.status) }));
  check('两位站点都实际发言并轮转', R.turns.length === TURNS && new Set(R.turns.map((t) => t.pid)).size === 2 && R.turns.every((t, i) => t.pid === R.agents[i % R.agents.length]), R.turns.map((t) => t.pid).join(','));
  check('每轮都有非空正文与统一回复契约标记', doneTurns.every((t) => t.text.length > 20 && ['sse', 'dom'].includes(t.source) && t.complete === true), doneTurns.map((t) => ({ name: t.name, src: t.source, len: t.text.length })));
  check('首轮提议/末轮整合角色正确', (R.turns[0] || {}).role === '提议与拆解' && lastTurn.role === '整合交付', R.turns.map((t) => t.role).join(','));
  const allText = doneTurns.map((t) => t.text).join('\n');
  check('联合开发交付包含代码/命令线索', /```|node |fs\.|readline|todo|待办/i.test(allText) && allText.length > 120, allText.slice(0, 160));
  check('时间线渲染完成态', R.domSteps === TURNS && R.stateText === '已完成', JSON.stringify({ steps: R.domSteps, text: R.stateText }));
  console.log('[' + '末轮节选]\n' + (lastTurn.text || '').slice(0, 600));
  await shot('127-multiagent-live');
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
  console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
  process.exit(fail ? 1 : 0);
}
