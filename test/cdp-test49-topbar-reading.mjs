// 套件 49（UX P1）：顶栏收起/固定 + 更多菜单；阅读密度/字号
// 安全约束：demo-only 不发送；独立 profile；pc.* 快照/回写。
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
const shot = async (name) => { await send('Page.bringToFront').catch(() => {}); await sleep(500); const r = await send('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64')); console.log('shot', name); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-49-backup.json'), JSON.stringify(S));
await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));true`);
await reload();

// ---------- A. 默认展开 + 收起 ----------
const t0 = JSON.parse(await ev(`(()=>{const a=document.querySelector('.top-actions');return JSON.stringify({actionsHidden:a.hidden,moreHidden:document.querySelector('#topMore').hidden,pinned:document.querySelector('#topPin').classList.contains('pinned'),actions:[...a.querySelectorAll('.btn')].length,menuHidden:document.querySelector('#topMenu').hidden})})()`));
check('默认固定展开：6 个动作可见，更多隐藏', !t0.actionsHidden && t0.moreHidden && t0.pinned && t0.actions === 6 && t0.menuHidden, JSON.stringify(t0));
await ev(`document.querySelector('#topPin').click();true`); await sleep(300);
const t1 = JSON.parse(await ev(`(()=>{const a=document.querySelector('.top-actions');return JSON.stringify({actionsHidden:a.hidden,moreHidden:document.querySelector('#topMore').hidden,pinned:document.querySelector('#topPin').classList.contains('pinned'),pinTitle:document.querySelector('#topPin').title})})()`));
check('点击图钉收起功能栏，只留更多/图钉', t1.actionsHidden && !t1.moreHidden && !t1.pinned && /固定/.test(t1.pinTitle), JSON.stringify(t1));
await ev(`document.querySelector('#topMore').click();true`); await sleep(300);
const menu = JSON.parse(await ev(`(()=>{const m=document.querySelector('#topMenu');const items=[...m.querySelectorAll('.top-menu-item')];return JSON.stringify({open:!m.hidden,expanded:document.querySelector('#topMore').getAttribute('aria-expanded'),n:items.length,labels:items.map(i=>i.textContent.trim()),top:Math.round(m.getBoundingClientRect().top),right:Math.round(window.innerWidth-m.getBoundingClientRect().right)})})()`));
check('更多菜单列出全部 6 个动作并贴右', menu.open && menu.expanded === 'true' && menu.n === 6 && ['账号与同步', '记忆库', '治理', '会话接力', '导出对话', '清空'].every((x) => menu.labels.includes(x)) && menu.right >= 0 && menu.right < 80, JSON.stringify(menu));
await shot('topbar-collapsed-menu');

// 从菜单打开记忆库
await ev(`(()=>{const i=[...document.querySelectorAll('#topMenu .top-menu-item')].find(x=>x.textContent.includes('记忆库'));i.click();return true})()`); await sleep(500);
const memOpen = JSON.parse(await ev(`(()=>JSON.stringify({open:!document.querySelector('#memoryScrim').hidden,menuHidden:document.querySelector('#topMenu').hidden,expanded:document.querySelector('#topMore').getAttribute('aria-expanded')}))()`));
check('更多菜单动作落到原按钮（打开记忆库并收菜单）', memOpen.open && memOpen.menuHidden && memOpen.expanded === 'false', JSON.stringify(memOpen));
await ev(`document.querySelector('#memoryClose').click();true`); await sleep(300);

// 外点 / Esc 关闭
await ev(`document.querySelector('#topMore').click();true`); await sleep(200);
await ev(`document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));true`); await sleep(200);
check('点击菜单外关闭', await ev(`document.querySelector('#topMenu').hidden`));
await ev(`document.querySelector('#topMore').click();true`); await sleep(200);
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`); await sleep(200);
check('Esc 关闭更多菜单', await ev(`document.querySelector('#topMenu').hidden`));

// 收起状态持久化
await reload();
const t2 = JSON.parse(await ev(`(()=>{const a=document.querySelector('.top-actions');return JSON.stringify({actionsHidden:a.hidden,moreHidden:document.querySelector('#topMore').hidden,pinned:document.querySelector('#topPin').classList.contains('pinned')})})()`));
check('重载后保持收起状态', t2.actionsHidden && !t2.moreHidden && !t2.pinned, JSON.stringify(t2));
await ev(`document.querySelector('#topPin').click();true`); await sleep(300);
const t3 = JSON.parse(await ev(`(()=>{const a=document.querySelector('.top-actions');return JSON.stringify({actionsHidden:a.hidden,moreHidden:document.querySelector('#topMore').hidden,pinned:document.querySelector('#topPin').classList.contains('pinned')})})()`));
check('再次点击图钉恢复展开', !t3.actionsHidden && t3.moreHidden && t3.pinned, JSON.stringify(t3));

// ---------- B. 阅读密度 / 字号 ----------
await ev(`document.querySelector('#acctBtn').click();true`); await sleep(500);
await ev(`document.querySelector('#acctCardAppearance').scrollIntoView({block:'center'});true`); await sleep(400);
const readUi = JSON.parse(await ev(`(()=>JSON.stringify({densityN:document.querySelectorAll('#densitySeg [data-density]').length,sizeN:document.querySelectorAll('#sizeSeg [data-size]').length,densityOn:document.querySelector('#densitySeg .on')&&document.querySelector('#densitySeg .on').dataset.density,sizeOn:document.querySelector('#sizeSeg .on')&&document.querySelector('#sizeSeg .on').dataset.size,brief:document.querySelector('#acctAppearanceBrief').textContent}))()`));
check('外观卡新增阅读密度/字号控件且默认舒适/标准', readUi.densityN === 2 && readUi.sizeN === 3 && readUi.densityOn === 'comfortable' && readUi.sizeOn === 'normal' && /舒适/.test(readUi.brief), JSON.stringify(readUi));
const measure = `(()=>{const d=document.createElement('div');d.id='t49body';d.className='rcard-body';d.textContent='阅读测试';document.body.appendChild(d);const s=getComputedStyle(d);const o={density:document.documentElement.dataset.density,size:document.documentElement.dataset.readSize,font:parseFloat(s.fontSize),line:parseFloat(s.lineHeight),pad:s.padding};d.remove();return JSON.stringify(o)})()`;
await ev(`document.querySelector('#densitySeg [data-density="compact"]').click();true`); await sleep(300);
const compact = JSON.parse(await ev(measure));
check('紧凑密度减少内边距与行高', compact.density === 'compact' && compact.font === 13.5 && compact.line < 23 && /9px/.test(compact.pad), JSON.stringify(compact));
await ev(`document.querySelector('#sizeSeg [data-size="large"]').click();true`); await sleep(300);
const large = JSON.parse(await ev(measure));
check('大字号把正文提升到 15px', large.size === 'large' && large.font === 15, JSON.stringify(large));
await ev(`document.querySelector('#sizeSeg [data-size="small"]').click();true`); await sleep(250);
const small = JSON.parse(await ev(measure));
check('小字号把正文降到 12.5px', small.size === 'small' && small.font === 12.5, JSON.stringify(small));
await ev(`document.querySelector('#sizeSeg [data-size="normal"]').click();true`); await sleep(250);
const normal = JSON.parse(await ev(measure));
check('标准字号恢复 13.5px', normal.size === 'normal' && normal.font === 13.5, JSON.stringify(normal));

// 持久化：紧凑 + 大字号
await ev(`document.querySelector('#densitySeg [data-density="compact"]').click();document.querySelector('#sizeSeg [data-size="large"]').click();true`); await sleep(400);
await shot('appearance-reading-light');
await ev(`document.querySelector('#acctClose').click();true`); await sleep(250);
await reload();
const persisted = JSON.parse(await ev(measure));
check('重载后阅读密度/字号保持', persisted.density === 'compact' && persisted.size === 'large' && persisted.font === 15, JSON.stringify(persisted));

await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);