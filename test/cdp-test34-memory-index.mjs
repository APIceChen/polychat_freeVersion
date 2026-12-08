// 套件 34（todo-008 S2）：记忆索引底座 —— 1k 条重建、检索、作用域/标签过滤、UI 接线、性能基准
// 安全约束：无站点发送；pc.* 全量快照/回写；索引是内存派生数据，不写 localStorage/profile。
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => { for (let i = 0; ; i++) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (!r.exceptionDetails) return r.result.value; if (i >= tries - 1) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); await sleep(600); } };
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 25 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:9222/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {}
    if (!page) await sleep(700);
  }
  if (!page) throw new Error('找不到 PolyChat 页面 target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onclose = () => { const ps = [...pending.values()]; pending.clear(); ps.forEach((fn) => fn({ error: { message: 'WS_CLOSED' } })); };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
  await send('Runtime.enable'); await send('Page.enable');
}
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const waitFor = async (expr, ms = 20000, step = 400) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.searchMemoryIndex === 'function'`, 25000); await sleep(800); };

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.searchMemoryIndex === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-34-backup.json'), JSON.stringify(S));

const now = Date.now();
const mems = Array.from({ length: 1000 }, (_, i) => ({
  id: 'm34' + i,
  title: 'S2记忆' + i,
  body: i % 10 === 0 ? '端口 11434 部署约定，模型 qwen3:8b，工作区 polychat。' : '批量索引样本 ' + i + '，用于检索底座基准。',
  tags: i % 5 === 0 ? ['架构', '约定'] : ['批量'],
  sid: i % 3 === 0 ? 'sA' : '',
  ts: now + i,
  updatedAt: now + i
}));
await ev(`(()=>{localStorage.setItem('pc.memory',JSON.stringify(${JSON.stringify(mems)}));return true})()`);
await reload();

// ---------- A. 重建与统计 ----------
const A = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getMemoryIndexStats())`));
check('1k 条记忆已建索引', A && A.records === 1000 && A.tokens > 100, JSON.stringify(A));
check('索引重建耗时在可接受范围（<1000ms）', A && A.last_build_ms >= 0 && A.last_build_ms < 1000, JSON.stringify({ build_ms: A && A.last_build_ms }));

// ---------- B. 检索 ----------
const B = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.searchMemoryIndex('S2记忆999',{limit:10}))`));
check('精确标题检索命中', B.total === 1 && B.items[0] && B.items[0].title === 'S2记忆999', JSON.stringify({ total: B.total, title: B.items[0] && B.items[0].title }));
const B2 = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.searchMemoryIndex('部署 端口',{limit:20}))`));
check('多词/中文检索命中端口约定', B2.total >= 100 && B2.items.some((m) => m.body.includes('11434')), JSON.stringify({ total: B2.total, first: B2.items[0] && B2.items[0].title }));
const B3 = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.searchMemoryIndex('ZZZQQQXYZ',{limit:10}))`));
check('未命中返回空列表', B3.total === 0 && B3.items.length === 0);

// ---------- C. 过滤 ----------
const C1 = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.searchMemoryIndex('S2记忆',{limit:100000,scope:'global'}))`));
check('scope=global 只返回全局条目', C1.total === 666 && C1.items.every((m) => !m.sid), String(C1.total));
const C2 = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.searchMemoryIndex('S2记忆',{limit:100000,scope:'session',sid:'sA'}))`));
check('scope=session 只返回指定会话条目', C2.total === 334 && C2.items.every((m) => m.sid === 'sA'), String(C2.total));
const C3 = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.searchMemoryIndex('S2记忆',{limit:100000,tags:['架构','约定']}))`));
check('标签过滤同时满足', C3.total === 200 && C3.items.every((m) => m.tags.includes('架构') && m.tags.includes('约定')), String(C3.total));

// ---------- D. 性能基准（30 次混合检索） ----------
const D = JSON.parse(await ev(`(()=>{const qs=['S2记忆999','部署 端口','架构约定','qwen3:8b','批量索引','S2记忆1','端口','工作区','S2记忆500','不存在XYZ'];const ds=[];for(let i=0;i<30;i++){const t=performance.now();window.PolyChatDebug.searchMemoryIndex(qs[i%qs.length],{limit:20});ds.push(performance.now()-t);}ds.sort((a,b)=>a-b);return JSON.stringify({avg:ds.reduce((a,b)=>a+b,0)/ds.length,p95:ds[Math.floor(ds.length*.95)],max:ds[ds.length-1],n:ds.length})})()`));
check('30 次混合检索 p95 < 50ms', D.p95 < 50, JSON.stringify(D));

// ---------- E. UI 搜索接线 ----------
await ev(`document.querySelector('#memoryBtn').click(); true`);
await waitFor(`!document.querySelector('#memoryScrim').hidden`, 5000);
await ev(`(()=>{const i=document.querySelector('#memSearch');i.value='S2记忆999';i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
await sleep(300);
check('记忆库 UI 搜索使用索引并命中', await ev(`(()=>{const b=[...document.querySelectorAll('#memList .mem-item')];return b.length===1&&b[0].textContent.includes('S2记忆999')})()`));
await ev(`document.querySelector('#memList .mem-item').click(); true`);
await ev(`document.querySelector('#memDelete').click(); true`);
await sleep(300);
check('删除后索引同步减少', await ev(`window.PolyChatDebug.getMemoryIndexStats().records===999`));
await ev(`(()=>{const t=[...document.querySelectorAll('#toastZone .toast')].pop();const b=t&&t.querySelector('button');if(b)b.click();return true})()`);
await sleep(300);
check('撤销删除后索引同步恢复', await ev(`window.PolyChatDebug.getMemoryIndexStats().records===1000`));
await ev(`document.querySelector('#memoryClose').click(); true`);

// ---------- F. 索引不落盘 ----------
const F = await ev(`(()=>{const keys=[];for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(/index|vector|embedding/i.test(k))keys.push(k);}return JSON.stringify(keys)})()`);
check('索引未写入 localStorage', F === '[]', F);

// ---------- 还原 ----------
await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
console.log('--- result: ' + pass + ' pass / ' + fail + ' fail ---');
if (errs.length) console.log('runtime errors: ' + errs.slice(0, 3).join(' | '));
process.exit(fail ? 1 : 0);