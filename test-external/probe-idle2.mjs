// 外部验证②：DeepSeek 发送/停止按钮签名实测（只读演练）。
// 抓 .ds-button--primary 与底部可见按钮的完整类名 + svg 图标指纹(path d 前 36 字符) + textarea 禁用态，
// 对比「生成中 vs 空闲」，找出仅空闲存在(或仅生成存在)的判别器。较长只读提示以获得持续生成窗口。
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
  const ta=document.querySelector('textarea');
  const taState=ta?{disabled:ta.disabled,readOnly:ta.readOnly,aria:ta.getAttribute('aria-disabled')}:null;
  const prim=[...document.querySelectorAll('.ds-button--primary')].filter(b=>b.getClientRects().length>0);
  const primSig=prim.map(b=>{const p=b.querySelector('svg path');return {cls:String(b.className),d:p?(p.getAttribute('d')||'').slice(0,36):null,disabled:b.disabled||b.getAttribute('aria-disabled')==='true'}});
  // 底部可见按钮指纹（末 8 个）
  const btns=[...document.querySelectorAll('div[role="button"],button')].filter(b=>b.getClientRects().length>0).slice(-8).map(b=>{const p=b.querySelector('svg path');return {cls:String(b.className).slice(0,70),d:p?(p.getAttribute('d')||'').slice(0,36):null}});
  return JSON.stringify({len,count:nodes.length,taState,primCount:prim.length,primSig,btns});
})()`;
const main = await conn((x) => x.type === 'page' && x.url.includes('index.html'));
if (!main) { console.log('NO main target'); process.exit(1); }
const ds = await conn((x) => (x.url || '').includes('chat.deepseek.com'));
if (!ds) { console.log('NO deepseek target'); process.exit(1); }
console.log('=== 会话页空闲态按钮签名（发送前）===');
console.log(await ds.ev(SNAP));
const orig = await main.ev(`window.PolyChatDebug.getActiveSession()`);
const drillSid = await main.ev(`(()=>{const s=window.PolyChatDebug.newSessionAgg('空闲按钮实测');window.PolyChatDebug.switchSession(s.id);document.querySelector('#hxToggle').checked=true;return s.id})()`);
console.log('DRILL SESSION', drillSid, 'orig', orig);
await main.ev(`window.PolyChatDebug.sendPrompt('只读列出 polychat 项目 src 目录下所有 .js 文件名，并各用一句话说明其职责，不要执行任何写入或命令', [], ['deepseek']); 'sent'`);
const samples = [];
let prevLen = -1, done = false, dumpedGen = false;
const t0 = Date.now();
while (Date.now() - t0 < 180000 && !done) {
  await sleep(550);
  let s = null;
  try { s = JSON.parse(await ds.ev(SNAP)); } catch (_) { continue; }
  const st = JSON.parse(await main.ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];if(!r)return '{}';const d=r.replies.deepseek||{};const hx=(r.hx||{}).deepseek||[];return JSON.stringify({status:d.status,ks:hx.map(x=>x.k),repairs:hx.filter(x=>x.k==='repair').length})})()`));
  const growing = s.len !== prevLen;
  samples.push({ t: Date.now() - t0, len: s.len, status: st.status, growing, primCount: s.primCount, primSig: s.primSig, taState: s.taState });
  if (!dumpedGen && growing && s.len > 30) {
    dumpedGen = true;
    console.log('=== 生成中输入区祖先 DOM（textarea 上溯 4 层）===');
    console.log(await ds.ev(`(()=>{const ta=document.querySelector('textarea');let n=ta;for(let i=0;i<4&&n;i++)n=n.parentElement;return n?(n.outerHTML||'').slice(0,3200):'NO ta ancestor'})()`));
    console.log('=== 生成中底部按钮指纹 ===', JSON.stringify(s.btns));
  }
  prevLen = s.len;
  if (st.status === 'done' && st.ks.length && (st.ks.includes('final') || st.ks.includes('plain') || st.ks.includes('cap') || st.ks.includes('error'))) {
    done = true;
    await sleep(2500);
    const idle = JSON.parse(await ds.ev(SNAP));
    console.log('=== 会话页完成空闲态按钮签名 ===');
    console.log(JSON.stringify(idle, null, 1));
    console.log('=== 空闲输入区祖先 DOM ===');
    console.log(await ds.ev(`(()=>{const ta=document.querySelector('textarea');let n=ta;for(let i=0;i<4&&n;i++)n=n.parentElement;return n?(n.outerHTML||'').slice(0,3200):'NO ta ancestor'})()`));
  }
  if (st.status === 'failed') { console.log('ROUND FAILED', JSON.stringify(st)); done = true; }
}
const fin = JSON.parse(await main.ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];const hx=(r.hx||{}).deepseek||[];const d=r.replies.deepseek||{};return JSON.stringify({ks:hx.map(x=>x.k),repairs:hx.filter(x=>x.k==='repair').length,status:d.status})})()`));
console.log('=== 按钮签名随时间（primCount/primSig/taState）===');
samples.forEach((s) => console.log(`t=${s.t} len=${s.len} st=${s.status} grow=${s.growing} prim=${s.primCount} ta=${JSON.stringify(s.taState)} primSig=${JSON.stringify(s.primSig)}`));
console.log('RESULT', JSON.stringify(fin));
await main.ev(`window.PolyChatDebug.switchSession(${JSON.stringify(orig)}); window.PolyChatDebug.deleteSession(${JSON.stringify(drillSid)}); 'cleaned'`);
try { main.ws.close(); ds.ws.close(); } catch (_) {}
setTimeout(() => process.exit(0), 300);