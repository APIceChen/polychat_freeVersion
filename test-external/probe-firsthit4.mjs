// 外部只读探针④：打开 DeepSeek 侧栏最近会话（仅导航不发送），抓取完整消息链：
// 首命中 payload（含提示行+协议）→ 失败回复 → 约束提醒 → 重试 payload → 成功回复。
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
const ds = await conn((x) => (x.url || '').includes('chat.deepseek.com'));
if (!ds) { console.log('NO deepseek webview target'); process.exit(1); }
const links = JSON.parse(await ds.ev(`JSON.stringify([...document.querySelectorAll('a[href*="/a/chat/s/"]')].slice(0,5).map(a=>({href:a.href,text:(a.innerText||'').slice(0,60)})))`));
console.log('LINKS', JSON.stringify(links, null, 1));
if (!links.length) { console.log('NO sidebar conversations'); process.exit(0); }
await ds.ev(`location.href=${JSON.stringify(links[0].href)}; 'nav'`);
await sleep(7000);
const disc = JSON.parse(await ds.ev(`(()=>{const c={};['.ds-markdown','[class*="user-message"]','[class*="UserMessage"]','.ds-user-message','[class*="question"]','[class*="chat-message"]','[class*="message-item"]','[class*="bubble"]','[class*="dialogue"]','[class*="turn"]'].forEach(s=>{c[s]=document.querySelectorAll(s).length});return JSON.stringify({url:location.href,counts:c})})()`));
console.log('DISC', JSON.stringify(disc, null, 1));
const chain = JSON.parse(await ds.ev(`(()=>{const nodes=[...document.querySelectorAll('.ds-markdown,[class*="user-message"],[class*="UserMessage"],.ds-user-message,[class*="question"]')];nodes.sort((a,b)=>(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING)?-1:1);const seen=[];const out=[];nodes.forEach(n=>{if(seen.some(p=>p.contains(n)))return;seen.push(n);const t=n.innerText||'';const isMd=n.classList.contains('ds-markdown');out.push({role:isMd?'assistant':'user',len:t.length,fences:(t.match(/\`\`\`/g)||[]).length,head:t.slice(0,2200)})});return JSON.stringify(out)})()`));
console.log('CHAIN', JSON.stringify(chain, null, 1));
try { ds.ws.close(); } catch (_) {}
setTimeout(() => process.exit(0), 300);