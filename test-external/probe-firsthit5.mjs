// 外部只读探针⑤：抓取 DeepSeek 最近两个会话的整页有序文本（body.innerText），
// 以还原 首命中payload→失败回复→提醒→重试payload→成功回复 的完整顺序。仅导航不发送。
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
const urls = ['https://chat.deepseek.com/a/chat/s/34f161d4-cfb6-4c0c-97aa-7904a6791b64', 'https://chat.deepseek.com/a/chat/s/c8e25593-a338-4874-87db-1ddec83bb2f4'];
for (const u of urls) {
  await ds.ev(`location.href=${JSON.stringify(u)}; 'nav'`);
  await sleep(7000);
  const body = await ds.ev(`(()=>{const m=document.querySelector('main')||document.body;return (m.innerText||'').slice(0,26000)})()`);
  console.log('===== CONV ' + u + ' =====');
  console.log(body);
}
try { ds.ws.close(); } catch (_) {}
setTimeout(() => process.exit(0), 300);