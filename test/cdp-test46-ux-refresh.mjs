// 套件 46（UX P0）：图标顶栏、空态、Enter 发送、会话 Logo、底部分组、账号用户/开发版
// 安全约束：demo-only；独立 profile；pc.* 快照/回写。
import fs from 'node:fs';
import path from 'node:path';

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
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
const waitFor = async (expr, ms = 20000, step = 300) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(900); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const lastRound = `(()=>{const h=window.PolyChatDebug.getHistory();return h[h.length-1]})()`;
const doneFor = (text) => `(()=>{const r=${lastRound};return !!r&&r.prompt===${JSON.stringify(text)}&&r.replies&&r.replies.demo&&r.replies.demo.status==='done'})()`;

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-46-backup.json'), JSON.stringify(S));

await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));true`);
await reload();
check('demo 已连接', await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('demo-site')`, 25000));

// ---------- A. 顶栏图标化 ----------
const top = JSON.parse(await ev(`(()=>{const bs=[...document.querySelectorAll('.top-actions .btn')];return JSON.stringify({n:bs.length,labels:bs.every((b)=>{const l=b.querySelector('.btn-label');return l&&getComputedStyle(l).display==='none'}),titles:bs.every((b)=>!!b.title),w:bs[0].getBoundingClientRect().width})})()`));
check('顶栏动作全部图标化且保留 Tooltip', top.n === 6 && top.labels && top.titles && top.w <= 42, JSON.stringify(top));

// ---------- B. 空态 ----------
const empty = JSON.parse(await ev(`(()=>{const t=document.querySelector('#thread');return JSON.stringify({hero:!!t.querySelector('.hero'),text:t.textContent,hasDemo:!!document.querySelector('#heroDemoBtn')})})()`));
check('空态为“开始新的对话”，无清空/演示文案', empty.hero && /开始新的对话/.test(empty.text) && !/对话已清空/.test(empty.text) && !empty.hasDemo, JSON.stringify({ text: empty.text.replace(/\s+/g, ' ').slice(0, 80), demo: empty.hasDemo }));

// ---------- C. 底部栏分组 ----------
const groups = JSON.parse(await ev(`(()=>{const c=document.querySelector('.composer-seg.conv'),h=document.querySelector('.composer-seg.hx'),m=document.querySelector('.composer-seg.more');return JSON.stringify({conv:!!c,hx:!!h,more:!!m,inConv:c&&!!c.querySelector('#ctxToggle')&&!!c.querySelector('#memToggle'),inHx:h&&!!h.querySelector('#hxToggle')&&!!h.querySelector('#timeoutSel')&&!!h.querySelector('#modeSel'),inMore:m&&!!m.querySelector('#selSummary')})})()`));
check('底部栏按会话/Harness/更多分组', groups.conv && groups.hx && groups.more && groups.inConv && groups.inHx && groups.inMore, JSON.stringify(groups));

// ---------- D. Enter 发送 / Shift+Enter 不发送 ----------
const n0 = await ev(`window.PolyChatDebug.getHistory().length`);
const text = 'UX Enter 发送测试 ' + Date.now();
await ev(`(()=>{const i=document.querySelector('#promptInput');i.value=${JSON.stringify(text)};i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));return true})()`);
check('Enter 触发发送并完成', await waitFor(doneFor(text), 30000, 300));
const n1 = await ev(`window.PolyChatDebug.getHistory().length`);
await ev(`(()=>{const i=document.querySelector('#promptInput');i.value='不发送的第二行';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true,cancelable:true}));return true})()`);
await sleep(600);
const n2 = await ev(`window.PolyChatDebug.getHistory().length`);
check('Shift+Enter 不触发发送', n1 === n0 + 1 && n2 === n1, JSON.stringify({ n0, n1, n2 }));

// ---------- E. 新建会话空态与 Logo ----------
await ev(`document.querySelector('#sessNewBtn').click(); true`); await sleep(500);
const newEmpty = JSON.parse(await ev(`(()=>{const t=document.querySelector('#thread');return JSON.stringify({text:t.textContent,logo:document.querySelector('#sessCurLogo')&&document.querySelector('#sessCurLogo').textContent.trim(),chips:document.querySelectorAll('#sessChips .sess-chip').length,chipLogos:document.querySelectorAll('#sessChips .sess-logo').length})})()`));
check('新建会话显示柔和空态且无演示按钮', /开始新的对话/.test(newEmpty.text) && !/对话已清空/.test(newEmpty.text) && !(await ev(`!!document.querySelector('#heroDemoBtn')`)), newEmpty.text.replace(/\s+/g, ' ').slice(0, 80));
check('当前会话与 chips 均有 Logo', !!newEmpty.logo && newEmpty.chipLogos === newEmpty.chips && newEmpty.chips >= 1, JSON.stringify(newEmpty));

// ---------- F. 账号用户版/开发版 ----------
await ev(`document.querySelector('#acctBtn').click(); true`); await sleep(500);
const userMode = JSON.parse(await ev(`(()=>{const s=document.querySelector('#acctScrim');return JSON.stringify({mode:s.dataset.acctMode,pathHidden:getComputedStyle(document.querySelector('#acctPath')).display==='none',oauthLink:!!document.querySelector('#oauthLink')&&!document.querySelector('#oauthLink').closest('.dev-only'),on:document.querySelector('#acctMode [data-acctmode="user"]').classList.contains('on')})})()`));
check('账号面板默认用户版：隐藏路径、保留关联入口', userMode.mode === 'user' && userMode.pathHidden && userMode.oauthLink && userMode.on, JSON.stringify(userMode));
await ev(`document.querySelector('#acctMode [data-acctmode="dev"]').click(); true`); await sleep(250);
const devMode = JSON.parse(await ev(`(()=>{const s=document.querySelector('#acctScrim');return JSON.stringify({mode:s.dataset.acctMode,pathHidden:getComputedStyle(document.querySelector('#acctPath')).display==='none',on:document.querySelector('#acctMode [data-acctmode="dev"]').classList.contains('on')})})()`));
check('切开发版显示路径/诊断信息', devMode.mode === 'dev' && !devMode.pathHidden && devMode.on, JSON.stringify(devMode));
await ev(`document.querySelector('#acctMode [data-acctmode="user"]').click(); true`); await sleep(200);
await ev(`document.querySelector('#acctClose').click(); true`);

// ---------- G. 记忆批量开关 ----------
await ev(`document.querySelector('#memoryBtn').click(); true`); await sleep(400);
const memUi = JSON.parse(await ev(`(()=>JSON.stringify({toggle:!!document.querySelector('#memAutoAllToggle'),old:!!document.querySelector('#memAutoAll')||!!document.querySelector('#memAutoNone'),switchLabel:document.querySelector('.mem-auto-bulk .switch')&&document.querySelector('.mem-auto-bulk .switch').textContent.trim()}))()`));
check('记忆批量选项使用三态开关而非文字按钮', memUi.toggle && !memUi.old && /全部自动关联/.test(memUi.switchLabel), JSON.stringify(memUi));
await ev(`document.querySelector('#memoryClose').click(); true`);

await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);