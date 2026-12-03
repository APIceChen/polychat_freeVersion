// 外部只读探针③：dump 活跃会话最近两轮的完整 hx 步骤 + repairTrace，核对首命中失败痕迹。
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function conn(match) {
  let page = null;
  for (let i = 0; i < 15 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:9222/json')).json(); page = t.find(match); } catch (_) {}
    if (!page) await sleep(600);
  }
  if (!page) return null;
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let mid = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pend.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  await send('Runtime.enable');
  return { ev, ws };
}
const main = await conn((x) => x.type === 'page' && x.url.includes('index.html'));
const dump = JSON.parse(await main.ev(`(()=>{const h=window.PolyChatDebug.getHistory();const pick=h.slice(-2);const out=pick.map(r=>({id:r.id,prompt:(r.prompt||'').slice(0,40),hxOn:r.hxOn,steps:((r.hx||{}).deepseek||[]).map(s=>({k:s.k,phase:s.phase,tool:s.tool,args:s.args,thought:(s.thought||'').slice(0,120),text:(s.text||'').slice(0,200),obsHead:s.obs?String(typeof s.obs==='string'?s.obs:JSON.stringify(s.obs)).slice(0,150):null})),dTextHead:(((r.replies||{}).deepseek||{}).text||'').slice(0,300),dStatus:((r.replies||{}).deepseek||{}).status}));return JSON.stringify({rounds:out,repairTrace:window.PolyChatDebug.getRepairTrace(),budget:window.PolyChatDebug.getHxBudget()})})()`));
console.log(JSON.stringify(dump, null, 1));
try { main.ws.close(); } catch (_) {}
setTimeout(() => process.exit(0), 300);