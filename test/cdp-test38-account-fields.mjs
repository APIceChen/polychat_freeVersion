// 套件 38（todo-011 S1/S2）：账号字段 + 账号向量命名空间
//   ① 当前匿名账号 id = local；主进程 accountIdSync 可用
//   ② 记忆保存后带 tenantId/accountId/ownerId/visibility/sharedWith/schemaVersion
//   ③ LanceDB 派生目录位于 accounts/local/，不在 userData 根目录
//   ④ 不写 localStorage 向量键
// 安全约束：无站点发送；工作区独立 profile；pc.* 全量快照/回写。
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CDP_PORT = Number(process.env.CDP_PORT || 9222);
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => { for (let i = 0; ; i++) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (!r.exceptionDetails) return r.result.value; if (i >= tries - 1) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); await sleep(600); } };
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 25 && !page; i++) {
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
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemories === 'function'`, 25000); await sleep(800); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemories === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-38-backup.json'), JSON.stringify(S));

const accountId = await ev(`window.polychat.accountIdSync()`);
check('匿名账号 id 为 local', accountId === 'local', accountId);

const stats = await ev(`(async()=>{const r=await window.polychat.memoryVectorStats();return JSON.stringify(r)})()`);
const ST = JSON.parse(stats);
check('LanceDB 统计 IPC 可用', ST.ok === true && ST.stats && ST.stats.backend === 'lancedb', stats.slice(0, 180));
check('向量目录位于 accounts/local', /accounts[\\/]local[\\/]private\.lance/.test(String(ST.stats && ST.stats.path)), String(ST.stats && ST.stats.path));

await ev(`document.querySelector('#memoryBtn').click(); true`); await sleep(500);
await ev(`document.querySelector('#memNew').click(); true`); await sleep(200);
await ev(`(()=>{const t=document.querySelector('#memTitle');t.value='账号字段探针';t.dispatchEvent(new Event('input',{bubbles:true}));const b=document.querySelector('#memBody');b.value='检查 tenantId accountId ownerId visibility schemaVersion';b.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#memSave').click();return true})()`);
await sleep(700);
const M = JSON.parse(await ev(`(()=>{const ms=JSON.parse(localStorage.getItem('pc.memory')||'[]');const m=ms.find(x=>x.title==='账号字段探针');return JSON.stringify(m||null)})()`));
check('记忆保存后带账号字段', !!M && M.schemaVersion === 2 && M.tenantId === 'local' && M.accountId === 'local' && M.ownerId === 'local' && M.visibility === 'private' && Array.isArray(M.sharedWith), JSON.stringify(M));
const VK = await ev(`(()=>{const keys=[];for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(/vector|embedding|lancedb/i.test(k))keys.push(k);}return JSON.stringify(keys)})()`);
check('向量索引不写 localStorage', VK === '[]', VK);

await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
console.log('--- result: ' + pass + ' pass / ' + fail + ' fail ---');
if (errs.length) console.log('runtime errors: ' + errs.slice(0, 3).join(' | '));
process.exit(fail ? 1 : 0);