// 套件 51（UX P2）：会话切换时导航已打开的关联站点；未打开不自动连接；未关联保持当前页
// 安全约束：只用演示站点 webview；不发送任何消息；独立 profile；pc.* 快照/回写。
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
const waitFor = async (expr, ms = 25000, step = 300) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(900); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-51-backup.json'), JSON.stringify(S));
await ev(`if(localStorage.getItem('pc.joined')===null)localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));true`);
await reload();

// 打开演示站点 webview（只连接，不发送）
await ev(`document.querySelector('#linkWinBtn').click();true`); await sleep(500);
await ev(`(()=>{const b=document.querySelector('.pcard[data-pid="demo"] [data-act="connect"]');if(!b)return false;b.click();return true})()`);
check('演示站点 webview 已打开', await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('demo-site.html')`, 25000));
await ev(`document.querySelector('.tab[data-tab="aggregate"]').click();true`); await sleep(300);
const urls = JSON.parse(await ev(`(()=>{const base=location.href.replace(/index\\.html.*$/,'demo-site.html');return JSON.stringify({a:base+'?bind=A',b:base+'?bind=B'})})()`));

const sidA = await ev(`window.PolyChatDebug.getActiveSession()`);
const bA = await ev(`window.PolyChatDebug.bindConversation('demo',{cid:'bind-A',url:${JSON.stringify(urls.a)},title:'演示 A'},${JSON.stringify(sidA)})`);
check('会话 A 绑定演示站点 URL A', !!bA && bA.cid === 'bind-A');
const sidB = await ev(`window.PolyChatDebug.newSessionAgg('P2-B').id`);
await sleep(400);
const bB = await ev(`window.PolyChatDebug.bindConversation('demo',{cid:'bind-B',url:${JSON.stringify(urls.b)},title:'演示 B'},${JSON.stringify(sidB)})`);
check('会话 B 绑定演示站点 URL B', !!bB && bB.cid === 'bind-B');

await ev(`window.PolyChatDebug.switchSession(${JSON.stringify(sidA)})`); await sleep(300);
check('切到会话 A 后 webview 导航到 A', await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('bind=A')`, 15000));
await ev(`window.PolyChatDebug.switchSession(${JSON.stringify(sidB)})`); await sleep(300);
check('切到会话 B 后 webview 导航到 B', await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('bind=B')`, 15000));
const beforeUnbound = await ev(`window.PolyChatDebug.getSiteUrl('demo')`);
const sidC = await ev(`window.PolyChatDebug.newSessionAgg('P2-C').id`);
await sleep(300);
await ev(`window.PolyChatDebug.switchSession(${JSON.stringify(sidC)})`); await sleep(2200);
const afterUnbound = await ev(`window.PolyChatDebug.getSiteUrl('demo')`);
check('切到未关联会话不强行导航站点', beforeUnbound === afterUnbound && afterUnbound.includes('bind=B'), JSON.stringify({ before: beforeUnbound.slice(-20), after: afterUnbound.slice(-20) }));

await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);