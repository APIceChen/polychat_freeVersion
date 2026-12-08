// 套件 47（UX P1）：外观——主题跟随系统/浅色/深色、背景预设、自定义图片压缩、强度与持久化
// 安全约束：demo-only 不发送；独立 profile；pc.* 快照/回写；不改主实例数据。
import fs from 'node:fs';
import path from 'node:path';

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const SHOTS = path.resolve('test/shots');
const TMP_IMG = path.resolve('test/.tmp-appearance-bg.png');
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
  await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable');
}
const waitFor = async (expr, ms = 20000, step = 300) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(900); };
const shot = async (name) => {
  try { await send('Page.bringToFront'); } catch (_) {}
  await sleep(550);
  for (let i = 0; i < 4; i++) {
    try { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64')); return; } catch (_) { await sleep(800); }
  }
  console.log('WARN | 截图失败 ' + name);
};
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const appearance = `(()=>{try{return JSON.parse(localStorage.getItem('pc.appearance')||'null')}catch(_){return null}})()`;
const themeInfo = `(()=>{const b=getComputedStyle(document.body);return JSON.stringify({theme:document.documentElement.dataset.theme,mode:document.documentElement.dataset.themeMode,bg:document.body.dataset.bg,htmlBg:document.documentElement.dataset.bg,bodyBg:b.backgroundColor,text:b.color,dim:getComputedStyle(document.documentElement).getPropertyValue('--bg-image-opacity').trim(),onTheme:[...document.querySelectorAll('#themeSeg [data-theme]')].filter(x=>x.classList.contains('on')).map(x=>x.dataset.theme),onBg:[...document.querySelectorAll('#bgSeg [data-bg]')].filter(x=>x.classList.contains('on')).map(x=>x.dataset.bg),store:window.PolyChatDebug?JSON.parse(localStorage.getItem('pc.appearance')||'null'):null})})()`;
const contrastOf = `(()=>{
  const lum=(s)=>{const m=s.match(/[\\d.]+/g);if(!m)return 0;const [r,g,b]=m.slice(0,3).map(Number).map(v=>{v/=255;return v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4)});return .2126*r+.7152*g+.0722*b};
  const b=getComputedStyle(document.body);const l1=lum(b.color),l2=lum(b.backgroundColor);const c=(Math.max(l1,l2)+.05)/(Math.min(l1,l2)+.05);return Math.round(c*100)/100;
})()`;

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-47-backup.json'), JSON.stringify(S));

// 从明确的默认外观开始。先确保已初始化（pc.joined 存在），否则 core 会从主进程档案整包回灌，
// 把测试刚写入的外观覆盖成旧值（仅新 profile 首次启动会发生）。
await ev(`if(localStorage.getItem('pc.joined')===null)localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.appearance',JSON.stringify({theme:'system',bg:'aurora',image:'',dim:55}));true`);
await reload();
const systemDark = await ev(`matchMedia('(prefers-color-scheme: dark)').matches`);

// ---------- A. 外观卡与默认值 ----------
await ev(`document.querySelector('#acctBtn').click(); true`); await sleep(450);
const ui = JSON.parse(await ev(`(()=>{const card=document.querySelector('#acctCardAppearance');const dim=document.querySelector('#bgDimRow');const row=document.querySelector('#bgImageRow');return JSON.stringify({card:!!card,open:card&&card.open,brief:document.querySelector('#acctAppearanceBrief').textContent,themeN:document.querySelectorAll('#themeSeg [data-theme]').length,bgN:document.querySelectorAll('#bgSeg [data-bg]').length,rowHidden:row.hidden,dimHidden:dim.hidden})})()`));
check('外观卡存在，主题 3 项 / 背景 4 项，图片行默认隐藏', ui.card && ui.themeN === 3 && ui.bgN === 4 && ui.rowHidden && ui.dimHidden, JSON.stringify(ui));
const t0 = JSON.parse(await ev(themeInfo));
check('默认跟随系统主题并落在极光背景', t0.mode === 'system' && t0.theme === (systemDark ? 'dark' : 'light') && t0.bg === 'aurora' && t0.onBg.includes('aurora'), JSON.stringify({ mode: t0.mode, theme: t0.theme, bg: t0.bg }));
check('极光背景不显示图片层', await ev(`getComputedStyle(document.querySelector('#appBg')).display==='none'&&getComputedStyle(document.querySelector('.aurora')).display!=='none'`));

// ---------- B. 浅色主题与可读性 ----------
await ev(`document.querySelector('#themeSeg [data-theme="light"]').click(); true`); await sleep(450);
const light = JSON.parse(await ev(themeInfo));
const lightContrast = await ev(contrastOf);
check('浅色主题立即生效并持久化', light.theme === 'light' && light.mode === 'light' && light.bodyBg === 'rgb(243, 245, 250)' && light.onTheme.join() === 'light' && light.store && light.store.theme === 'light', JSON.stringify({ theme: light.theme, bg: light.bodyBg, on: light.onTheme }));
check('浅色正文对比度达到 WCAG AA', lightContrast >= 4.5, 'contrast=' + lightContrast);
check('浅色卡面/边线变量已切换', await ev(`(()=>{const s=getComputedStyle(document.documentElement);return s.getPropertyValue('--surface').trim()==='#ffffff'&&s.getPropertyValue('--line').trim()==='#d4dae8'})()`));
await ev(`document.querySelector('#acctCardAppearance').scrollIntoView({block:'center'}); true`); await sleep(500);
await shot('appearance-light-account');

// 浅色深层表面：Agent 轨 / 富文本代码块（防止只改主界面、深层仍是深色）
await ev(`document.querySelector('#acctClose').click();true`); await sleep(400);
await ev(`document.querySelector('.tab[data-tab="agent"]').click();true`); await sleep(650);
const agentLight = await ev(`(()=>{const read=(s)=>{const m=getComputedStyle(document.querySelector(s)).backgroundColor.match(/[\\d.]+/g);return m?m.slice(0,3).map(Number):[]};const rgb=[read('.agent-rail'),read('.agent-status'),read('.agent-composer')];return JSON.stringify({rgb,ok:rgb.every(a=>a.length===3&&a.every(v=>v>=245))})})()`);
const agentOk = JSON.parse(agentLight);
check('浅色下 Agent 工作台轨道/状态/输入区同步变浅', agentOk.ok, agentLight);
await ev(`document.querySelector('.tab[data-tab="aggregate"]').click();true`); await sleep(450);
const richMd = '### 浅色标题\n\n```js\nconsole.log("hello")\n```\n\n正文结论。';
await ev(`(()=>{const h=document.createElement('div');h.id='t47rich';h.className='rcard-body rich';h.style.setProperty('--hue','var(--indigo)');h.innerHTML=window.PolyChatDebug.mdToHtml(${JSON.stringify(richMd)});document.querySelector('#thread').appendChild(h);return true})()`);
await sleep(300);
const richLight = await ev(`(()=>{const code=getComputedStyle(document.querySelector('#t47rich pre code')).color;const body=getComputedStyle(document.querySelector('#t47rich')).color;const h3=getComputedStyle(document.querySelector('#t47rich h3')).color;const lum=(s)=>{const m=s.match(/[\\d.]+/g);if(!m)return 1;const [r,g,b]=m.slice(0,3).map(Number).map(v=>{v/=255;return v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4)});return .2126*r+.7152*g+.0722*b};return JSON.stringify({code,body,h3,h3Lum:lum(h3),ok:code==='rgb(39, 51, 74)'&&lum(body)<.2&&lum(h3)<.4})})()`);
const richOk = JSON.parse(richLight);
check('浅色下回复正文/代码块/标题使用深色文字', richOk.ok, richLight);
await ev(`document.querySelector('#t47rich').remove();document.querySelector('#acctBtn').click();true`); await sleep(500);

// ---------- C. 深色主题 ----------
await ev(`document.querySelector('#themeSeg [data-theme="dark"]').click(); true`); await sleep(420);
const dark = JSON.parse(await ev(themeInfo));
const darkContrast = await ev(contrastOf);
check('深色主题立即生效并持久化', dark.theme === 'dark' && dark.bodyBg === 'rgb(10, 13, 22)' && dark.onTheme.join() === 'dark' && dark.store && dark.store.theme === 'dark', JSON.stringify({ theme: dark.theme, bg: dark.bodyBg }));
check('深色正文对比度达到 WCAG AA', darkContrast >= 4.5, 'contrast=' + darkContrast);
await ev(`document.querySelector('#acctCardAppearance').scrollIntoView({block:'center'}); true`); await sleep(450);
await shot('appearance-dark-account');

// ---------- D. 跟随系统 ----------
await ev(`document.querySelector('#themeSeg [data-theme="system"]').click(); true`); await sleep(350);
const sys = JSON.parse(await ev(themeInfo));
check('跟随系统恢复为系统当前明暗', sys.mode === 'system' && sys.theme === (systemDark ? 'dark' : 'light') && sys.onTheme.join() === 'system', JSON.stringify({ mode: sys.mode, theme: sys.theme }));

// ---------- E. 背景预设 ----------
await ev(`document.querySelector('#bgSeg [data-bg="plain"]').click(); true`); await sleep(320);
const plain = JSON.parse(await ev(themeInfo));
check('纯净背景隐藏极光、颗粒与图片层', plain.bg === 'plain' && plain.htmlBg === 'plain' && await ev(`getComputedStyle(document.querySelector('.aurora')).display==='none'&&getComputedStyle(document.querySelector('.grain')).display==='none'&&getComputedStyle(document.querySelector('#appBg')).display==='none'`), JSON.stringify({ bg: plain.bg }));
await ev(`document.querySelector('#bgSeg [data-bg="grid"]').click(); true`); await sleep(320);
const grid = JSON.parse(await ev(themeInfo));
check('网格背景显示 34px 网格且隐藏极光', grid.bg === 'grid' && await ev(`(()=>{const s=getComputedStyle(document.querySelector('#appBg'));return s.display!=='none'&&s.backgroundImage.includes('linear-gradient')&&s.backgroundSize.includes('34px')&&getComputedStyle(document.querySelector('.aurora')).display==='none'})()`), JSON.stringify({ bg: grid.bg, on: grid.onBg }));

// ---------- F. 自定义图片：压缩、应用、强度、切回 ----------
// 用页面 canvas 生成一张 Chromium 确定可解码的 PNG，再经真实 file input 走压缩链路
const bgPng = await ev(`(()=>{const c=document.createElement('canvas');c.width=240;c.height=160;const x=c.getContext('2d');const g=x.createLinearGradient(0,0,240,160);g.addColorStop(0,'#4e6cf0');g.addColorStop(1,'#14b8a6');x.fillStyle=g;x.fillRect(0,0,240,160);x.fillStyle='#fff';x.font='28px sans-serif';x.fillText('PolyChat',24,86);return c.toDataURL('image/png')})()`);
fs.writeFileSync(TMP_IMG, Buffer.from(bgPng.split(',')[1], 'base64'));
const doc = await send('DOM.getDocument', { depth: 0 });
const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#bgFile' });
await send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [TMP_IMG] });
check('图片经压缩为 data URL 并切到图片背景', await waitFor(`(()=>{try{const a=JSON.parse(localStorage.getItem('pc.appearance'));return a.bg==='image'&&/^data:image\\/jpeg;base64,/.test(a.image)&&a.image.length>100}catch(_){return false}})()`, 12000), '');
const imgState = JSON.parse(await ev(themeInfo));
check('图片层应用且图片行/强度滑杆出现', imgState.bg === 'image' && await ev(`(()=>{const g=getComputedStyle(document.querySelector('#appBg'));return g.display!=='none'&&g.backgroundImage.includes('data:image/jpeg')&&!document.querySelector('#bgImageRow').hidden&&!document.querySelector('#bgDimRow').hidden})()`), JSON.stringify({ bg: imgState.bg, opacity: imgState.dim }));
await ev(`(()=>{const st=document.createElement('style');st.id='t47notrans';st.textContent='.app-bg{transition:none!important}';document.head.appendChild(st);return true})()`);
await ev(`(()=>{const i=document.querySelector('#bgDim');i.value='80';i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}));return true})()`); await sleep(400);
const dimmed = JSON.parse(await ev(themeInfo));
const dimProbe = JSON.parse(await ev(`(()=>{const s=getComputedStyle(document.querySelector('#appBg'));return JSON.stringify({opacity:s.opacity,display:s.display,bg:document.body.dataset.bg,varDim:getComputedStyle(document.documentElement).getPropertyValue('--bg-image-opacity').trim()})})()`));
const dimOk = dimmed.dim === '0.8' && Math.abs(parseFloat(dimProbe.opacity) - 0.8) <= 0.02 && dimmed.store && dimmed.store.dim === 80;
check('背景强度滑杆即时调整不透明度并持久化', dimOk, JSON.stringify({ dim: dimmed.dim, stored: dimmed.store && dimmed.store.dim, probe: dimProbe }));
await ev(`(()=>{const st=document.querySelector('#t47notrans');if(st)st.remove();return true})()`);
await ev(`document.querySelector('#bgSeg [data-bg="plain"]').click(); true`); await sleep(280);
await ev(`document.querySelector('#bgSeg [data-bg="image"]').click(); true`); await sleep(320);
check('已有图片时“图片”预设直接切回，不弹文件框', await ev(`(()=>{const a=JSON.parse(localStorage.getItem('pc.appearance'));return a.bg==='image'&&getComputedStyle(document.querySelector('#appBg')).display!=='none'})()`));

// ---------- G. 持久化：重载后主题/图片/强度保持 ----------
await ev(`document.querySelector('#themeSeg [data-theme="light"]').click(); true`); await sleep(260);
const beforeReload = JSON.parse(await ev(themeInfo));
await reload();
const afterReload = JSON.parse(await ev(themeInfo));
check('重载后浅色主题与图片背景保持', afterReload.theme === 'light' && afterReload.bg === 'image' && await ev(`getComputedStyle(document.querySelector('#appBg')).backgroundImage.includes('data:image/jpeg')`), JSON.stringify({ theme: afterReload.theme, bg: afterReload.bg }));
check('重载后背景强度保持', afterReload.dim === '0.8' && afterReload.store && afterReload.store.dim === 80, JSON.stringify({ dim: afterReload.dim }));

// ---------- H. 移除背景 ----------
await ev(`document.querySelector('#acctBtn').click(); true`); await sleep(420);
await ev(`document.querySelector('#bgClear').click(); true`); await sleep(320);
const cleared = JSON.parse(await ev(themeInfo));
check('移除图片后回到极光并清空 data URL', cleared.bg === 'aurora' && cleared.store && cleared.store.image === '' && await ev(`document.querySelector('#bgImageRow').hidden&&getComputedStyle(document.querySelector('.aurora')).display!=='none'`), JSON.stringify({ bg: cleared.bg }));
await ev(`document.querySelector('#bgSeg [data-bg="plain"]').click(); true`); await sleep(200);
await ev(`document.querySelector('#themeSeg [data-theme="system"]').click(); true`); await sleep(200);
await ev(`document.querySelector('#acctClose').click(); true`); await sleep(300);
await shot('appearance-main');

// ---------- 恢复 ----------
await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
try { fs.unlinkSync(TMP_IMG); } catch (_) {}
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);