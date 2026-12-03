// 外部只读探针⑥：DeepSeek 会话列表为虚拟滚动 —— 先滚到顶再抓整页文本，
// 还原首命中 payload（含提示行）与违约回复原文。仅导航/滚动，不发送。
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
await ds.ev(`location.href='https://chat.deepseek.com/a/chat/s/c8e25593-a338-4874-87db-1ddec83bb2f4'; 'nav'`);
await sleep(7000);
const info = JSON.parse(await ds.ev(`(()=>{const md=document.querySelector('.ds-markdown');let n=md;const sc=[];while(n&&n!==document.body){if(n.scrollHeight>n.clientHeight+80)sc.push({cls:(n.className||'').toString().slice(0,60),sh:n.scrollHeight,ch:n.clientHeight,st:n.scrollTop});n=n.parentElement}return JSON.stringify(sc)})()`));
console.log('SCROLLABLE', JSON.stringify(info));
await ds.ev(`(()=>{const md=document.querySelector('.ds-markdown');let n=md;while(n&&n!==document.body){if(n.scrollHeight>n.clientHeight+80){n.scrollTop=0}n=n.parentElement}window.scrollTo(0,0);return 'top'})()`);
await sleep(3500);
const body = await ds.ev(`(()=>{const m=document.querySelector('main')||document.body;return (m.innerText||'').slice(0,30000)})()`);
console.log('===== TOP OF CONV =====');
console.log(body);
try { ds.ws.close(); } catch (_) {}
setTimeout(() => process.exit(0), 300);