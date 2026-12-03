// 外部验证③：候选 idle 选择器判别力实测（只读短提示）。
// 验证「primary 圆钮不含停止图标」=空闲 的 :not(:has()) 表达在生成中=false、空闲=true，
// 并对比 send 图标正向表达。短提示快速收尾。确认判别干净后才在 adapters.js 启用 cfg.idle。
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
  const has=(s)=>{try{return !!document.querySelector(s)}catch(e){return 'ERR:'+e.message}};
  const prim=document.querySelector('.ds-button--primary.ds-button--circle');
  const p=prim?prim.querySelector('svg path'):null;
  return JSON.stringify({
    len,
    iconD:p?(p.getAttribute('d')||'').slice(0,20):null,
    C1_notHasStop:has('.ds-button--primary.ds-button--circle:not(:has(svg path[d^="M34,18"]))'),
    C2_sendPath:has('.ds-button--primary.ds-button--circle svg path[d^="M8.3125"]'),
    C3_hasSend:has('.ds-button--primary.ds-button--circle:has(svg path[d^="M8.3125"])'),
    C4_hasStop:has('.ds-button--primary.ds-button--circle:has(svg path[d^="M34,18"])'),
    hasSupported:has('.ds-button--primary:has(svg)')
  });
})()`;
const main = await conn((x) => x.type === 'page' && x.url.includes('index.html'));
if (!main) { console.log('NO main target'); process.exit(1); }
const ds = await conn((x) => (x.url || '').includes('chat.deepseek.com'));
if (!ds) { console.log('NO deepseek target'); process.exit(1); }
console.log('=== 空闲态（发送前）候选命中 ===');
console.log(await ds.ev(SNAP));
const orig = await main.ev(`window.PolyChatDebug.getActiveSession()`);
const drillSid = await main.ev(`(()=>{const s=window.PolyChatDebug.newSessionAgg('idle选择器判别');window.PolyChatDebug.switchSession(s.id);document.querySelector('#hxToggle').checked=true;return s.id})()`);
await main.ev(`window.PolyChatDebug.sendPrompt('只读告诉我 polychat 项目的版本号，一句话即可，不要执行写入', [], ['deepseek']); 'sent'`);
const samples = [];
let prevLen = -1, done = false;
const t0 = Date.now();
while (Date.now() - t0 < 120000 && !done) {
  await sleep(500);
  let s = null;
  try { s = JSON.parse(await ds.ev(SNAP)); } catch (_) { continue; }
  const st = JSON.parse(await main.ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];if(!r)return '{}';const d=r.replies.deepseek||{};const hx=(r.hx||{}).deepseek||[];return JSON.stringify({status:d.status,ks:hx.map(x=>x.k),repairs:hx.filter(x=>x.k==='repair').length})})()`));
  samples.push({ t: Date.now() - t0, len: s.len, st: st.status, grow: s.len !== prevLen, iconD: s.iconD, C1: s.C1_notHasStop, C2: s.C2_sendPath, C3: s.C3_hasSend, C4: s.C4_hasStop });
  prevLen = s.len;
  if (st.status === 'done' && st.ks.length && (st.ks.includes('final') || st.ks.includes('plain') || st.ks.includes('cap') || st.ks.includes('error'))) {
    done = true; await sleep(2000);
    console.log('=== 完成空闲态候选命中 ===');
    console.log(await ds.ev(SNAP));
  }
  if (st.status === 'failed') { console.log('ROUND FAILED', JSON.stringify(st)); done = true; }
}
const fin = JSON.parse(await main.ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];const hx=(r.hx||{}).deepseek||[];const d=r.replies.deepseek||{};return JSON.stringify({ks:hx.map(x=>x.k),repairs:hx.filter(x=>x.k==='repair').length,status:d.status})})()`));
console.log('=== 候选随时间（C1=notHasStop 期望:生成中false/空闲true; C4=hasStop 相反）===');
samples.forEach((s) => console.log(`t=${s.t} len=${s.len} st=${s.st} grow=${s.grow} icon=${s.iconD} C1=${s.C1} C2=${s.C2} C3=${s.C3} C4=${s.C4}`));
console.log('RESULT', JSON.stringify(fin));
await main.ev(`window.PolyChatDebug.switchSession(${JSON.stringify(orig)}); window.PolyChatDebug.deleteSession(${JSON.stringify(drillSid)}); 'cleaned'`);
try { main.ws.close(); ds.ws.close(); } catch (_) {}
setTimeout(() => process.exit(0), 300);