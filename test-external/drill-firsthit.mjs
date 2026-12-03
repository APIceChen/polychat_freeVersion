// 外部验证钻①：真实 DeepSeek 首命中验证（只读目标，新建临时会话，结束后删除本地会话）。
// 期间每 700ms 采样站点 stop/send/composer 信号与末条文本长度，核对完成门是否提前收尾；
// 流式期间 dump 输入区 DOM 以确认 stop 选择器是否失配。断言：repairs=0 且拿到 final。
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
const main = await conn((x) => x.type === 'page' && x.url.includes('index.html'));
if (!main) { console.log('NO main target'); process.exit(1); }
await main.send('Page.enable');
await main.send('Page.reload', { ignoreCache: true });
for (let i = 0; i < 40; i++) { await sleep(700); try { if (await main.ev(`!!window.PolyChatDebug`)) break; } catch (_) {} }
await sleep(1500);
const orig = await main.ev(`window.PolyChatDebug.getActiveSession()`);
const drillSid = await main.ev(`(()=>{const s=window.PolyChatDebug.newSessionAgg('首命中验证');window.PolyChatDebug.switchSession(s.id);document.querySelector('#hxToggle').checked=true;return s.id})()`);
console.log('DRILL SESSION', drillSid, 'orig', orig);
await main.ev(`window.PolyChatDebug.sendPrompt('只读检查当前工作区顶层目录与 polychat/package.json，告诉我项目名与版本', [], ['deepseek']); 'sent'`);
let ds = null;
for (let i = 0; i < 30 && !ds; i++) { ds = await conn((x) => (x.url || '').includes('chat.deepseek.com')); if (!ds) await sleep(700); }
if (!ds) { console.log('NO deepseek target'); process.exit(1); }
const timeline = [];
let dumped = false, prevLen = -1, done = false;
const t0 = Date.now();
while (Date.now() - t0 < 240000 && !done) {
  await sleep(700);
  let s = null;
  try {
    s = JSON.parse(await ds.ev(`(()=>{const q=(sels)=>{for(const s of sels){try{const el=document.querySelector(s);if(el)return el}catch(_){}}return null};const stopEl=q(['div[role="button"] .ds-icon-stop','[class*="stop"]']);const stopVisible=!!(stopEl&&stopEl.getClientRects().length>0);const nodes=[...document.querySelectorAll('.ds-markdown')];const last=nodes[nodes.length-1];const sendEl=q(['div[role="button"]:has(svg)','.ds-button--primary']);const composer=q(['textarea#chat-input','textarea[placeholder]','textarea']);const btns=[...document.querySelectorAll('div[role="button"],button')].filter(b=>b.getClientRects().length>0).slice(-14).map(b=>({cls:String(b.className).slice(0,50),aria:b.getAttribute('aria-label'),svg:b.querySelector('svg')?String(b.querySelector('svg').getAttribute('class')||'').slice(0,40):null}));return JSON.stringify({len:last?(last.innerText||'').length:0,count:nodes.length,stopVisible,stopCls:stopEl?String(stopEl.className).slice(0,60):null,sendState:!sendEl?'absent':(sendEl.disabled||sendEl.getAttribute('aria-disabled')==='true'?'disabled':'enabled'),composerEmpty:composer?!composer.value.trim():true,hasTa:!!document.querySelector('textarea#chat-input'),idleSig:!!document.querySelector('textarea#chat-input'),btns})})()`));
  } catch (_) { continue; }
  timeline.push({ t: Date.now() - t0, ...s });
  if (!dumped && s.len > 0 && s.len !== prevLen) {
    dumped = true;
    const dom = await ds.ev(`(()=>{const c=document.querySelector('textarea#chat-input')||[...document.querySelectorAll('div[role="button"]')].filter(b=>b.getClientRects().length>0).pop();let n=c;for(let i=0;i<4&&n;i++)n=n.parentElement;return n?(n.outerHTML||'').slice(0,2600):'NO composer ancestor'})()`);
    console.log('COMPOSER DOM DURING STREAM:\n' + dom);
  }
  prevLen = s.len;
  const st = JSON.parse(await main.ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];if(!r)return '{}';const d=r.replies.deepseek||{};const hx=(r.hx||{}).deepseek||[];return JSON.stringify({status:d.status,ks:hx.map(x=>x.k),repairs:hx.filter(x=>x.k==='repair').length})})()`));
  if (st.status === 'done' && st.ks.length && (st.ks.includes('final') || st.ks.includes('plain') || st.ks.includes('cap') || st.ks.includes('error'))) done = true;
  if (st.status === 'failed') { console.log('ROUND FAILED', JSON.stringify(st)); done = true; }
}
const fin = JSON.parse(await main.ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];const hx=(r.hx||{}).deepseek||[];const d=r.replies.deepseek||{};return JSON.stringify({ks:hx.map(x=>x.k),repairs:hx.filter(x=>x.k==='repair').length,finalHead:((hx.find(x=>x.k==='final')||{}).text||'').slice(0,200),textHead:(d.text||'').slice(0,160),status:d.status})})()`));
console.log('TIMELINE', JSON.stringify(timeline));
console.log('RESULT', JSON.stringify(fin, null, 1));
console.log((fin.repairs === 0 && fin.ks.includes('final')) ? 'DRILL PASS 首命中无违约' : 'DRILL FAIL 仍有违约/无终答');
await main.ev(`window.PolyChatDebug.switchSession(${JSON.stringify(orig)}); window.PolyChatDebug.deleteSession(${JSON.stringify(drillSid)}); 'cleaned'`);
try { main.ws.close(); ds.ws.close(); } catch (_) {}
setTimeout(() => process.exit(0), 300);