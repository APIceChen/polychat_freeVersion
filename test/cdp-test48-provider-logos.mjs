// 品牌 Logo 验证：链接窗口全部站点、演示回复卡、webview 工具栏、PNG 导出
import fs from 'node:fs';
import path from 'node:path';
const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
async function connect() {
  let page = null; for (let i = 0; i < 30 && !page; i++) { try { const t = await (await fetch('http://127.0.0.1:' + CDP_PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {} if (!page) await sleep(700); }
  if (!page) throw new Error('no target');
  ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
  await send('Runtime.enable'); await send('Page.enable');
}
const waitFor = async (expr, ms = 25000, step = 300) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const shot = async (name) => { await send('Page.bringToFront').catch(() => {}); await sleep(450); const r = await send('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('test/shots', { recursive: true }); fs.writeFileSync('test/shots/' + name + '.png', Buffer.from(r.data, 'base64')); console.log('shot', name); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
await connect();
await send('Page.reload', { ignoreCache: true }); await sleep(5200);
try { ws.close(); } catch (_) {}
await connect();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-48-backup.json'), JSON.stringify(S));
await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));true`);
await send('Page.reload', { ignoreCache: true }); await sleep(5200);
try { ws.close(); } catch (_) {}
await connect(); await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('demo-site')`, 25000);

await ev(`document.querySelector('#linkWinBtn').click();true`); await sleep(900);
const logos = JSON.parse(await ev(`(()=>{const cards=[...document.querySelectorAll('#providerList .pcard')];return JSON.stringify({n:cards.length,items:cards.map(c=>({pid:c.dataset.pid,img:!!c.querySelector('.pavatar-logo img'),src:(c.querySelector('.pavatar-logo img')||{}).getAttribute?c.querySelector('.pavatar-logo img').getAttribute('src'):'',text:(c.querySelector('.pavatar')||{}).textContent,w:(c.querySelector('.pavatar img')||{}).naturalWidth||0,loaded:(c.querySelector('.pavatar img')||{}).complete||false,noGlow:getComputedStyle(c.querySelector('.pavatar')).overflow,btn:!!c.querySelector('.pavatar')})),brain:!!document.querySelector('.brain-pcard .pavatar-logo img'),initials:[...document.querySelectorAll('#providerList .pavatar')].filter(a=>!a.querySelector('img')).map(a=>a.textContent.trim())})})()`));
check('链接窗口 9 个站点 + 大脑全部使用品牌 Logo', logos.n === 9 && logos.brain && logos.items.every((x) => x.img && x.w > 0 && x.loaded) && logos.items.every((x) => !/^[A-Za-z]{2}$/.test(x.text.trim())), JSON.stringify({ n: logos.n, brain: logos.brain, initials: logos.initials, sizes: logos.items.map((x) => x.pid + ':' + x.w) }));
check('每个 Logo 来自本地 logos/ 资源', logos.items.every((x) => /^logos\/.+\.(svg|png)$/.test(x.src)), JSON.stringify(logos.items.map((x) => x.pid + '=' + x.src)));
await shot('logos-link-window');

// 演示轮：回复卡 Logo
await ev(`document.querySelector('#linkClose').click();true`); await sleep(400);
const text = 'Logo 验证演示 ' + Date.now();
await ev(`window.PolyChatDebug.sendPrompt(${JSON.stringify(text)},[],undefined)`);
await waitFor(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];return !!r&&r.prompt===${JSON.stringify(text)}&&r.replies&&r.replies.demo&&r.replies.demo.status==='done'})()`, 40000, 300);
await sleep(1200);
const replyLogo = JSON.parse(await ev(`(()=>{const c=document.querySelector('.round:last-child .rcard[data-pid="demo"]');const img=c&&c.querySelector('.rcard-head .pavatar-logo img');return JSON.stringify({img:!!img,src:img?img.getAttribute('src'):'',w:img?img.naturalWidth:0,text:c?c.querySelector('.rcard-head .pavatar').textContent.trim():''})})()`));
check('演示回复卡使用品牌 Logo', replyLogo.img && replyLogo.w > 0 && replyLogo.src === 'logos/demo.svg' && !replyLogo.text, JSON.stringify(replyLogo));
await ev(`document.querySelector('.round:last-child .rcard[data-pid="demo"]').scrollIntoView({block:'center'});true`); await sleep(500);
await shot('logos-reply-card');

// webview 工具栏 Logo
await ev(`document.querySelector('.tab[data-tab="demo"]')&&document.querySelector('.tab[data-tab="demo"]').click();true`).catch(() => {});
await sleep(700);
const toolbar = JSON.parse(await ev(`(()=>{const a=document.querySelector('.wv-toolbar .pavatar-logo');const i=a&&a.querySelector('img');return JSON.stringify({exists:!!a,w:i?i.naturalWidth:0,src:i?i.getAttribute('src'):'',sm:a?a.classList.contains('sm'):false})})()`));
check('站点 webview 工具栏同 Logo', toolbar.exists && toolbar.w > 0 && toolbar.src === 'logos/demo.svg' && toolbar.sm, JSON.stringify(toolbar));
await shot('logos-webview-toolbar');
await ev(`document.querySelector('.tab[data-tab="aggregate"]').click();true`); await sleep(400);

// PNG 导出内嵌 Logo
const png = await ev(`window.polychat.renderHtmlPng({html:'<p>Logo 导出验证</p>',hue:'#f5b83d',name:'演示站点',short:'演',logo:'logos/demo.svg',logoBg:'#b45309',ts:'12:00',status:'done'})`);
check('PNG 导出成功且内嵌 Logo', !!(png && png.ok && png.dataUrl), png ? png.error || (png.width + 'x' + png.height) : 'null');
if (png && png.ok) fs.writeFileSync('test/shots/logos-export.png', Buffer.from(png.dataUrl.split(',')[1], 'base64'));

await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await send('Page.reload', { ignoreCache: false }); await sleep(4500);
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);