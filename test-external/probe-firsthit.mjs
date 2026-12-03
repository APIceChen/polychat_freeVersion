// 外部只读探针：首命中精度排查 —— 对比本地存储的 DeepSeek 回复与站点 DOM 原文，
// 核对实际传入的首条协议消息结构。不发送任何消息。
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
const local = JSON.parse(await main.ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];const d=r.replies.deepseek||{};const s=(r.hx||{}).deepseek||[];return JSON.stringify({prompt:r.prompt,ctx:r.ctx,status:d.status,textHead:(d.text||'').slice(0,900),textLen:(d.text||'').length,fences:((d.text||'').match(/\`\`\`/g)||[]).length,ks:s.map(x=>x.k),repairs:s.filter(x=>x.k==='repair').length})})()`));
console.log('LOCAL', JSON.stringify(local, null, 1));
const ds = await conn((x) => (x.url || '').includes('chat.deepseek.com'));
if (!ds) { console.log('NO deepseek webview target'); process.exit(0); }
const site = JSON.parse(await ds.ev(`(()=>{const md=[...document.querySelectorAll('.ds-markdown')];const last=md[md.length-1];const t=last?(last.innerText||''):'';const us=[...document.querySelectorAll('[class*="user-message"],[class*="UserMessage"],.ds-user-message')];const u=us[us.length-1];return JSON.stringify({mdCount:md.length,replyHead:t.slice(0,1200),replyLen:t.length,fences:(t.match(/\`\`\`/g)||[]).length,hasTool:/\"tool\"|tool\\s*:/.test(t),hasFinal:/\"final\"|final\\s*:/.test(t),userHead:u?(u.innerText||'').slice(0,500):null,userCount:us.length,url:location.href})})()`));
console.log('SITE', JSON.stringify(site, null, 1));
process.exit(0);