// 套件 50（图片背景可读性）：自定义图片下状态栏/侧栏/输入区不透色 + 右键菜单浅深主题可读
// 安全约束：demo-only；独立 profile；pc.* 快照/回写。
import fs from 'node:fs';
import path from 'node:path';

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const SHOTS = path.resolve('test/shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => { for (let i = 0; ; i++) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (!r.exceptionDetails) return r.result.value; if (i >= tries - 1) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); await sleep(600); } };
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
const waitFor = async (expr, ms = 25000, step = 300) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(900); };
const shot = async (name) => { await send('Page.bringToFront').catch(() => {}); await sleep(700); const r = await send('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64')); console.log('shot', name); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const alphaOf = (s) => { const m = String(s).match(/rgba?\(([^)]+)\)/); if (!m) return 1; const p = m[1].split(',').map(Number); return p.length > 3 ? p[3] : 1; };
const lum = (s) => { const m = String(s).match(/[\d.]+/g); if (!m) return 0; const [r, g, b] = m.slice(0, 3).map(Number).map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }); return .2126 * r + .7152 * g + .0722 * b; };
const contrast = (a, b) => { const l1 = lum(a), l2 = lum(b); return Math.round(((Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05)) * 100) / 100; };

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-50-backup.json'), JSON.stringify(S));
await ev(`if(localStorage.getItem('pc.joined')===null)localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));true`);
const img = await ev(`(()=>{const c=document.createElement('canvas');c.width=900;c.height=600;const x=c.getContext('2d');const g=x.createLinearGradient(0,0,900,600);g.addColorStop(0,'#f97316');g.addColorStop(.35,'#db2777');g.addColorStop(.7,'#4f46e5');g.addColorStop(1,'#0ea5e9');x.fillStyle=g;x.fillRect(0,0,900,600);x.fillStyle='rgba(255,255,255,.5)';for(let i=0;i<60;i++){x.beginPath();x.arc(Math.random()*900,Math.random()*600,8+Math.random()*26,0,7);x.fill()}return c.toDataURL('image/jpeg',.82)})()`);
const appearance = { theme: 'light', bg: 'image', image: img, dim: 70, density: 'comfortable', size: 'normal' };
await ev(`localStorage.setItem('pc.appearance',${JSON.stringify(JSON.stringify(appearance))});true`);
await reload();
await waitFor(`document.body.dataset.bg==='image'`, 15000);

// ---------- A. 图片背景下的表面不透明度 ----------
const surfaces = JSON.parse(await ev(`(()=>{const q=(s)=>document.querySelector(s);const bg=(s)=>{const e=q(s);return e?getComputedStyle(e).backgroundColor:''};return JSON.stringify({theme:document.documentElement.dataset.theme,bg:document.body.dataset.bg,top:bg('.topbar'),side:bg('.sidebar'),tab:bg('.tabbar'),composer:bg('.composer'),status:bg('.statusbar'),mon:bg('.mon-rail'),box:bg('.composer-box')})})()`));
const surfaceAlpha = [surfaces.top, surfaces.side, surfaces.tab, surfaces.composer, surfaces.status, surfaces.mon].map(alphaOf);
check('图片背景已生效且主题为浅色', surfaces.bg === 'image' && surfaces.theme === 'light' && await ev(`getComputedStyle(document.querySelector('#appBg')).backgroundImage.includes('data:image/jpeg')`), JSON.stringify({ theme: surfaces.theme, bg: surfaces.bg }));
check('顶栏/侧栏/标签条/输入区/状态栏均提高不透明度（>=0.88）', surfaceAlpha.every((a) => a >= 0.88), JSON.stringify({ top: surfaces.top, side: surfaces.side, tab: surfaces.tab, composer: surfaces.composer, status: surfaces.status, mon: surfaces.mon }));
check('输入框在图片背景上保持纯白', /rgb\(255, 255, 255\)/.test(surfaces.box) && alphaOf(surfaces.box) === 1, surfaces.box);

// 生成一条演示回复用于右键菜单
const text = '图片背景右键菜单验证 ' + Date.now();
await ev(`window.PolyChatDebug.sendPrompt(${JSON.stringify(text)},[],undefined)`);
await waitFor(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];return !!r&&r.prompt===${JSON.stringify(text)}&&r.replies&&r.replies.demo&&r.replies.demo.status==='done'})()`, 40000, 300);
await sleep(900);
// 仅测试截图：窗口可能被遮挡导致入场动画暂停，强制动画完成后再截
await ev(`(()=>{if(document.querySelector('#t50shot'))return true;const st=document.createElement('style');st.id='t50shot';st.textContent='#ctxMenu,.round,.hero{animation:none!important;opacity:1!important}';document.head.appendChild(st);return true})()`);
const geo = await ev(`(()=>{const c=document.querySelector('.round:last-child .rcard[data-pid="demo"]');if(!c)return null;c.scrollIntoView({block:'center'});const b=c.getBoundingClientRect();return {x:b.left+Math.min(100,b.width/2),y:b.top+40}})()`);
await ev(`(()=>{const c=document.querySelector('.round:last-child .rcard[data-pid="demo"]');c.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:${geo.x},clientY:${geo.y}}));return true})()`);
await sleep(450);
const menuLight = JSON.parse(await ev(`(()=>{const m=document.querySelector('#ctxMenu');const s=getComputedStyle(m);const item=m.querySelector('.ctx-item');const si=item?getComputedStyle(item):null;return JSON.stringify({open:!m.hidden,items:m.querySelectorAll('.ctx-item').length,bg:s.backgroundColor,color:si?si.color:'',text:item?item.textContent.trim():'',filter:s.backdropFilter||s.webkitBackdropFilter||'none',w:Math.round(m.getBoundingClientRect().width),h:Math.round(m.getBoundingClientRect().height),alpha:(s.backgroundColor.match(/[\\d.]+/g)||[])[3]||1})})()`));
check('浅色+图片背景：右键菜单为实色浅底且文字可见', menuLight.open && menuLight.items >= 3 && alphaOf(menuLight.bg) === 1 && contrast(menuLight.bg, menuLight.color) >= 4.5 && !!menuLight.text, JSON.stringify(menuLight));
await shot('image-bg-context-light');
await ev(`document.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));true`); await sleep(300);

// ---------- B. 深色主题同位置 ----------
await ev(`document.querySelector('#acctBtn').click();true`); await sleep(500);
await ev(`document.querySelector('#themeSeg [data-theme="dark"]').click();true`); await sleep(450);
await ev(`document.querySelector('#acctClose').click();true`); await sleep(450);
await ev(`(()=>{const c=document.querySelector('.round:last-child .rcard[data-pid="demo"]');const b=c.getBoundingClientRect();c.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:b.left+100,clientY:b.top+40}));return true})()`);
await sleep(450);
const menuDark = JSON.parse(await ev(`(()=>{const m=document.querySelector('#ctxMenu');const s=getComputedStyle(m);const item=m.querySelector('.ctx-item');const si=item?getComputedStyle(item):null;const top=getComputedStyle(document.querySelector('.topbar')).backgroundColor;return JSON.stringify({theme:document.documentElement.dataset.theme,open:!m.hidden,bg:s.backgroundColor,color:si?si.color:'',top,alpha:(s.backgroundColor.match(/[\\d.]+/g)||[])[3]||1})})()`));
check('深色+图片背景：右键菜单深底浅字且顶栏不透色', menuDark.theme === 'dark' && menuDark.open && alphaOf(menuDark.bg) === 1 && contrast(menuDark.bg, menuDark.color) >= 4.5 && alphaOf(menuDark.top) >= 0.9, JSON.stringify(menuDark));
await shot('image-bg-context-dark');
await ev(`document.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));true`);

// ---------- 恢复 ----------
await ev(`(()=>{const st=document.querySelector('#t50shot');if(st)st.remove();const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);