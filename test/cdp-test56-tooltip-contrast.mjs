// 套件 56（Tooltip 可见性）：明暗主题下，图标按钮 Tooltip 必须使用深色底+浅色字，
// 不允许跟随主题变量变成“深字深底”。只注入本地 mock 卡片，不发送消息、不改真实历史/设置。
import fs from 'node:fs';
import path from 'node:path';

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const SHOTS = path.resolve('test/shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 60) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 240)); return r.result.value; };
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 30 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:' + CDP_PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {}
    if (!page) await sleep(700);
  }
  if (!page) throw new Error('找不到 PolyChat 页面 target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onclose = () => { const ps = [...pending.values()]; pending.clear(); ps.forEach((fn) => fn({ error: { message: 'WS_CLOSED' } })); };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
  await send('Runtime.enable'); await send('Page.enable');
}
const waitFor = async (expr, ms = 5000, step = 150) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64')); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };

const hover = async (sel) => {
  const b = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;el.scrollIntoView({block:'center',behavior:'instant'});const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  if (!b) return false;
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 });
  await sleep(80);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x - 3, y: b.y - 3 });
  await sleep(80);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x, y: b.y });
  await waitFor(`getComputedStyle(document.querySelector(${JSON.stringify(sel)}),'::after').opacity==='1'`, 2000, 120);
  return true;
};

const inspectTip = (sel) => ev(`(()=>{
  const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return null;
  const cs=getComputedStyle(el,'::after');
  const fg=(cs.color.match(/[\\d.]+/g)||[]).map(Number);
  const bg=(cs.backgroundColor.match(/[\\d.]+/g)||[]).map(Number);
  const lum=(c)=>{const s=c.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4)});return .2126*s[0]+.7152*s[1]+.0722*s[2]};
  const l1=lum(fg),l2=lum(bg); const ratio=(Math.max(l1,l2)+.05)/(Math.min(l1,l2)+.05);
  const r=el.getBoundingClientRect(); const m=new DOMMatrixReadOnly(cs.transform==='none'?'':cs.transform);
  const L=parseFloat(cs.left)||0,T=parseFloat(cs.top)||0,W=parseFloat(cs.width),H=parseFloat(cs.height);
  return {opacity:cs.opacity,tip:(el.dataset.tip||''),fg:cs.color,bg:cs.backgroundColor,ratio:Math.round(ratio*100)/100,
    w:Math.round(W),left:Math.round(r.left+1+L+m.e),right:Math.round(r.left+1+L+m.e+W),top:Math.round(r.top+1+T+m.f),bottom:Math.round(r.top+1+T+m.f+H),
    vw:innerWidth,vh:innerHeight};
})()`);

await connectCDP();
await sleep(1200);
const originalTheme = await ev(`document.documentElement.dataset.theme||'dark'`);
await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r={id:'tip56',ts:'09:46',prompt:'你好',replies:{demo:{status:'done',text:'你好呀 😊 有什么我可以帮你的吗？'}}};h.push(r);renderRound(r,true);return true})()`);
await sleep(600);

const acts = ['primary', 'copy', 'png', 'retry'];
for (const theme of ['light', 'dark']) {
  await ev(`document.documentElement.dataset.theme=${JSON.stringify(theme)};true`);
  await sleep(250);
  for (const act of acts) {
    const sel = `.round[data-rid="tip56"] .rcard-foot [data-ra="${act}"]`;
    const vis = await ev(`(()=>{const b=document.querySelector(${JSON.stringify(sel)});return !!b&&getComputedStyle(b).display!=='none'})()`);
    if (!vis) { console.log('SKIP | ' + theme + ' · ' + act + ' 按钮隐藏'); continue; }
    await hover(sel);
    const tip = await inspectTip(sel);
    check(`Tooltip 明暗主题对比度 · ${theme} · ${act}`,
      !!tip && tip.opacity === '1' && !!tip.tip && tip.ratio >= 4.5 && tip.w > 20 && tip.left >= 0 && tip.right <= tip.vw && tip.top >= 0 && tip.bottom <= tip.vh,
      tip && JSON.stringify({ ratio: tip.ratio, fg: tip.fg, bg: tip.bg, w: tip.w, left: tip.left, right: tip.right, text: tip.tip.slice(0, 18) }));
    if (act === 'copy') await shot('56-tooltip-' + theme);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 });
  await sleep(150);
}

await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const i=h.findIndex(r=>r.id==='tip56');if(i>=0)h.splice(i,1);const el=document.querySelector('.round[data-rid="tip56"]');if(el)el.remove();try{delete cardRefs['tip56'];}catch(_){}document.documentElement.dataset.theme=${JSON.stringify(originalTheme)};if(!document.querySelector('#hero'))restoreHero();syncConversationChrome();return true})()`);
await sleep(300);
check('清理 mock 卡片并恢复主题', await ev(`!document.querySelector('.round[data-rid="tip56"]')&&document.documentElement.dataset.theme===${JSON.stringify(originalTheme)}`));
check('全程无控制台异常', errs.length === 0, errs.slice(0, 2).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);