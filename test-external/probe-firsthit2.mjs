// 外部只读探针②：导航到 DeepSeek 已关联会话（不发送任何消息），
// 抓取完整消息链（首命中 payload / 失败回复 / 提醒 / 重试回复），核对首次命中精度。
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
if (!main) { console.log('NO main target'); process.exit(1); }
const overview = JSON.parse(await main.ev(`(()=>{const ss=window.PolyChatDebug.getSessions();const act=window.PolyChatDebug.getActiveSession();const out=[];ss.forEach(s=>{(s.rounds||[]).forEach((r,i)=>{const d=(r.replies||{}).deepseek;const hx=(r.hx||{}).deepseek;if(!d&&!hx)return;out.push({sid:s.id,active:s.id===act,i,prompt:(r.prompt||'').slice(0,50),status:d&&d.status,ks:(hx||[]).map(x=>x.k),repairs:(hx||[]).filter(x=>x.k==='repair').length})})});return JSON.stringify({rounds:out,bindings:window.PolyChatDebug.getBindings(act).map(b=>({pid:b.pid,url:b.url}))})})()`));
console.log('ROUNDS', JSON.stringify(overview, null, 1));
const b = overview.bindings.find((x) => x.pid === 'deepseek');
if (!b) { console.log('NO deepseek binding; cannot reopen conversation'); process.exit(0); }
await main.ev(`window.PolyChatDebug.ensureBindingNav('deepseek', window.PolyChatDebug.getBindings(window.PolyChatDebug.getActiveSession()).find(x=>x.pid==='deepseek')); 'nav'`);
await sleep(6000);
const ds = await conn((x) => (x.url || '').includes('chat.deepseek.com'));
if (!ds) { console.log('NO deepseek webview target'); process.exit(1); }
const disc = JSON.parse(await ds.ev(`(()=>{const c={};['.ds-markdown','[class*="user-message"]','[class*="UserMessage"]','.ds-user-message','[class*="question"]','[class*="chat-message"]','[class*="message-item"]','[class*="bubble"]'].forEach(s=>{c[s]=document.querySelectorAll(s).length});const main=document.querySelector('main')||document.body;const kids=[...main.querySelectorAll('*')].slice(0,0);return JSON.stringify({url:location.href,counts:c})})()`));
console.log('DISC', JSON.stringify(disc, null, 1));
const chain = JSON.parse(await ds.ev(`(()=>{const nodes=[...document.querySelectorAll('.ds-markdown,[class*="user-message"],[class*="UserMessage"],.ds-user-message')];nodes.sort((a,b)=>(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING)?-1:1);const seen=new Set();const out=[];nodes.forEach(n=>{if([...seen].some(p=>p.contains(n)))return;seen.add(n);const t=n.innerText||'';const isMd=n.classList.contains('ds-markdown');out.push({role:isMd?'assistant':'user',len:t.length,fences:(t.match(/\`\`\`/g)||[]).length,head:t.slice(0,700)})});return JSON.stringify(out)})()`));
console.log('CHAIN', JSON.stringify(chain, null, 1));
try { main.ws.close(); ds.ws.close(); } catch (_) {}
setTimeout(() => process.exit(0), 300);