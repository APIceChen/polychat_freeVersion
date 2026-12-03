const t = await (await fetch('http://127.0.0.1:9222/json')).json();
const p = t.find(x => x.type === 'page');
const ws = new WebSocket(p.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const pend = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const ev = (expr) => new Promise(res => { const i = ++id; pend.set(i, m => res(m)); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } })); });
const r = await ev(`(() => {
  const h = window.PolyChatDebug.getHistory();
  return h.map(r => ({
    p: (r.prompt || '').slice(0, 16),
    rep: Object.fromEntries(Object.entries(r.replies).map(([k, v]) => [k, { s: v.status, e: v.error || '', t: (v.text || '').slice(0, 60) }]))
  }));
})()`);
console.log(JSON.stringify(r.result ? r.result.value : r.exceptionDetails, null, 1));
ws.close();