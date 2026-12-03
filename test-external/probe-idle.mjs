// 外部验证：DeepSeek 空闲选择器实测（只读演练，新建临时会话，结束后删除）。
// 目标：找到「仅空闲(完成)时存在、生成中缺席」的判别元素，供 cfg.idle → idleSig → idleVeto 启用。
// 采样首页空闲态 + 会话页生成中/完成态的输入区按钮签名与候选选择器命中情况，diff 出判别器。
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
// 输入区快照：末条文本长度 + 可见按钮签名 + 候选 idle 选择器命中 + composer 身份
const SNAP = `(()=>{
  const q=(sels)=>{for(const s of sels){try{const el=document.querySelector(s);if(el)return el}catch(_){}}return null};
  const nodes=[...document.querySelectorAll('.ds-markdown')];const last=nodes[nodes.length-1];
  const len=last?(last.innerText||'').length:0;
  const stopEl=q(['div[role="button"] .ds-icon-stop','[class*="stop"]']);
  const stopVisible=!!(stopEl&&stopEl.getClientRects().length>0);
  // 可见可点击元素签名（输入区底部按钮）
  const btns=[...document.querySelectorAll('div[role="button"],button')].filter(b=>b.getClientRects().length>0).slice(-16).map(b=>{
    const svg=b.querySelector('svg');
    return {cls:String(b.className).slice(0,60),aria:b.getAttribute('aria-label'),title:b.getAttribute('title'),svg:svg?String(svg.getAttribute('class')||'').slice(0,50):null,txt:(b.innerText||'').trim().slice(0,16)};
  });
  // composer 身份
  const ta=document.querySelector('textarea');
  const ce=document.querySelector('div[contenteditable="true"]');
  const comp=ta||ce;
  const composer=comp?{tag:comp.tagName,id:comp.id||null,cls:String(comp.className).slice(0,60),ph:comp.getAttribute('placeholder')}:null;
  // 候选 idle 判别选择器命中（存在=true）
  const cand={
    'textarea#chat-input':!!document.querySelector('textarea#chat-input'),
    'div[contenteditable="true"]':!!document.querySelector('div[contenteditable="true"]'),
    '.ds-icon-stop':!!document.querySelector('.ds-icon-stop'),
    '[class*="stop"]':!!document.querySelector('[class*="stop"]'),
    'svg[class*="stop"]':!!document.querySelector('svg[class*="stop"]'),
    '[class*="send"]':!!document.querySelector('[class*="send"]'),
    '[class*="loading"]':!!document.querySelector('[class*="loading"]'),
    '[class*="generating"]':!!document.querySelector('[class*="generating"]'),
    '[class*="cursor"]':!!document.querySelector('[class*="cursor"]'),
    '.ds-markdown--cursor':!!document.querySelector('.ds-markdown--cursor'),
    '[class*="blink"]':!!document.querySelector('[class*="blink"]'),
    '[class*="typing"]':!!document.querySelector('[class*="typing"]')
  };
  return JSON.stringify({url:location.href,len,count:nodes.length,stopVisible,composer,btns,cand});
})()`;
const main = await conn((x) => x.type === 'page' && x.url.includes('index.html'));
if (!main) { console.log('NO main target'); process.exit(1); }
const ds0 = await conn((x) => (x.url || '').includes('chat.deepseek.com'));
if (!ds0) { console.log('NO deepseek target'); process.exit(1); }
console.log('=== 首页空闲态快照 ===');
console.log(await ds0.ev(SNAP));
// 新建临时演练会话，hx on，只读提示发往 deepseek
await main.send('Page.enable');
const orig = await main.ev(`window.PolyChatDebug.getActiveSession()`);
const drillSid = await main.ev(`(()=>{const s=window.PolyChatDebug.newSessionAgg('空闲选择器实测');window.PolyChatDebug.switchSession(s.id);document.querySelector('#hxToggle').checked=true;return s.id})()`);
console.log('DRILL SESSION', drillSid, 'orig', orig);
await main.ev(`window.PolyChatDebug.sendPrompt('只读告诉我当前项目 polychat 的名称与版本号即可，不要执行任何写入', [], ['deepseek']); 'sent'`);
let ds = null;
for (let i = 0; i < 30 && !ds; i++) { ds = await conn((x) => (x.url || '').includes('chat.deepseek.com')); if (!ds) await sleep(700); }
if (!ds) { console.log('NO deepseek target after send'); process.exit(1); }
const samples = [];
let prevLen = -1, done = false, dumpedGen = false, dumpedIdle = false;
const t0 = Date.now();
while (Date.now() - t0 < 180000 && !done) {
  await sleep(600);
  let s = null;
  try { s = JSON.parse(await ds.ev(SNAP)); } catch (_) { continue; }
  const st = JSON.parse(await main.ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];if(!r)return '{}';const d=r.replies.deepseek||{};const hx=(r.hx||{}).deepseek||[];return JSON.stringify({status:d.status,ks:hx.map(x=>x.k),repairs:hx.filter(x=>x.k==='repair').length})})()`));
  const generating = s.len !== prevLen && s.len > 0;
  samples.push({ t: Date.now() - t0, len: s.len, stopVisible: s.stopVisible, status: st.status, generating, cand: s.cand, btns: s.btns, composer: s.composer, url: s.url });
  // 生成中首次 dump 输入区祖先 DOM
  if (!dumpedGen && generating && s.len > 20) {
    dumpedGen = true;
    const dom = await ds.ev(`(()=>{const b=[...document.querySelectorAll('div[role="button"],button')].filter(x=>x.getClientRects().length>0).pop();let n=b;for(let i=0;i<5&&n;i++)n=n.parentElement;return n?(n.outerHTML||'').slice(0,3000):'NO ancestor'})()`);
    console.log('=== 会话页生成中输入区 DOM ===\n' + dom);
  }
  prevLen = s.len;
  if (st.status === 'done' && st.ks.length && (st.ks.includes('final') || st.ks.includes('plain') || st.ks.includes('cap') || st.ks.includes('error'))) {
    done = true;
    // 完成后再静置 2.5s 抓稳定空闲态
    await sleep(2500);
    const idle = JSON.parse(await ds.ev(SNAP));
    console.log('=== 会话页完成空闲态快照 ===');
    console.log(JSON.stringify(idle, null, 1));
    const dom = await ds.ev(`(()=>{const b=[...document.querySelectorAll('div[role="button"],button')].filter(x=>x.getClientRects().length>0).pop();let n=b;for(let i=0;i<5&&n;i++)n=n.parentElement;return n?(n.outerHTML||'').slice(0,3000):'NO ancestor'})()`);
    console.log('=== 会话页空闲输入区 DOM ===\n' + dom);
  }
  if (st.status === 'failed') { console.log('ROUND FAILED', JSON.stringify(st)); done = true; }
}
const fin = JSON.parse(await main.ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];const hx=(r.hx||{}).deepseek||[];const d=r.replies.deepseek||{};return JSON.stringify({ks:hx.map(x=>x.k),repairs:hx.filter(x=>x.k==='repair').length,status:d.status})})()`));
console.log('=== 候选选择器随时间命中（生成中 vs 完成）===');
samples.forEach((s) => console.log(`t=${s.t} len=${s.len} stop=${s.stopVisible} st=${s.status} gen=${s.generating} cand=${JSON.stringify(s.cand)}`));
console.log('RESULT', JSON.stringify(fin));
await main.ev(`window.PolyChatDebug.switchSession(${JSON.stringify(orig)}); window.PolyChatDebug.deleteSession(${JSON.stringify(drillSid)}); 'cleaned'`);
try { main.ws.close(); ds.ws.close(); ds0.ws.close(); } catch (_) {}
setTimeout(() => process.exit(0), 300);