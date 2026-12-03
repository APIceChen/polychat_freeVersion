// 外部验证④：长单条回复(hx OFF)密集采样停止图标，确认持续流式/文本平台期 C1(notHasStop)=false。
// 关键证据：len 平台期(>=2.4s 不变)时若停止图标仍在 → C1=false → idleVeto 正确挡住早收。
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function conn(match) {
  let page = null;
  for (let i = 0; i < 20 && !page; i++) {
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
  return { ev, send, ws };
}
const SNAP = `(()=>{
  const nodes=[...document.querySelectorAll('.ds-markdown')];const last=nodes[nodes.length-1];
  const len=last?(last.innerText||'').length:0;
  const has=(s)=>{try{return !!document.querySelector(s)}catch(e){return 'ERR'}};
  const prim=document.querySelector('.ds-button--primary.ds-button--circle');
  const p=prim?prim.querySelector('svg path'):null;
  return JSON.stringify({len,iconD:p?(p.getAttribute('d')||'').slice(0,16):null,
    C1:has('.ds-button--primary.ds-button--circle:not(:has(svg path[d^="M34,18"]))'),
    C4:has('.ds-button--primary.ds-button--circle:has(svg path[d^="M34,18"])')});
})()`;
const main = await conn((x) => x.type === 'page' && x.url.includes('index.html'));
if (!main) { console.log('NO main target'); process.exit(1); }
const ds = await conn((x) => (x.url || '').includes('chat.deepseek.com'));
if (!ds) { console.log('NO deepseek target'); process.exit(1); }
const orig = await main.ev(`window.PolyChatDebug.getActiveSession()`);
const drillSid = await main.ev(`(()=>{const s=window.PolyChatDebug.newSessionAgg('idle长回复实测');window.PolyChatDebug.switchSession(s.id);document.querySelector('#hxToggle').checked=false;return s.id})()`);
await main.ev(`window.PolyChatDebug.sendPrompt('只读详细解释聚言 PolyChat 这个项目为什么要把 app.js 拆成多个经典脚本模块、以及站点适配器候选选择器机制的好处，请尽量完整分点展开，不要执行任何写入或命令', [], ['deepseek']); 'sent'`);
const samples = [];
let prevLen = -1, done = false, plateauStart = 0, maxPlateau = 0, plateauWhileStop = 0;
const t0 = Date.now();
while (Date.now() - t0 < 150000 && !done) {
  await sleep(350);
  let s = null;
  try { s = JSON.parse(await ds.ev(SNAP)); } catch (_) { continue; }
  const st = JSON.parse(await main.ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];if(!r)return '{}';const d=r.replies.deepseek||{};return JSON.stringify({status:d.status})})()`));
  const now = Date.now() - t0;
  if (s.len === prevLen && s.len > 0) { if (!plateauStart) plateauStart = now; const dur = now - plateauStart; if (dur > maxPlateau) maxPlateau = dur; if (dur >= 2400 && s.C4) plateauWhileStop = Math.max(plateauWhileStop, dur); }
  else plateauStart = 0;
  samples.push({ t: now, len: s.len, st: st.status, icon: s.iconD, C1: s.C1, C4: s.C4 });
  prevLen = s.len;
  if (st.status === 'done' || st.status === 'failed') { done = true; await sleep(1500); console.log('=== 完成态 ===', await ds.ev(SNAP)); }
}
console.log('=== 密集采样（icon/C1/C4）===');
samples.forEach((s) => console.log(`t=${s.t} len=${s.len} st=${s.st} icon=${s.icon} C1=${s.C1} C4=${s.C4}`));
console.log(`MAX_PLATEAU_MS=${maxPlateau} PLATEAU>=2.4s_WHILE_STOP_MS=${plateauWhileStop}`);
console.log(plateauWhileStop > 0 ? '证据成立：文本平台期停止图标仍在 → idleVeto 可挡早收' : '本次未捕获平台期停止图标（回复可能无长平台）');
await main.ev(`window.PolyChatDebug.switchSession(${JSON.stringify(orig)}); window.PolyChatDebug.deleteSession(${JSON.stringify(drillSid)}); 'cleaned'`);
try { main.ws.close(); ds.ws.close(); } catch (_) {}
setTimeout(() => process.exit(0), 300);