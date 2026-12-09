// 套件 53（向量库访问策略/目录）：private/tenant/shared/跨租户策略；LanceDB 私有/共享目录；清空与重建
// 安全约束：独立 profile；只清测试向量库；不发送站点消息；pc.* 快照/回写。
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
fs.writeFileSync(path.resolve('test/.pre-53-backup.json'), JSON.stringify(S));

const policy = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;const A={tenantId:'local',accountId:'a'},B={tenantId:'local',accountId:'b'};const base={tenantId:'local',accountId:'a',ownerId:'a',visibility:'private',sharedWith:[]};return JSON.stringify({
 privateA:D.canReadMemory(base,A), privateB:D.canReadMemory(base,B), privateBW:D.canWriteMemory(base,B),
 tenantB:D.canReadMemory(Object.assign({},base,{visibility:'tenant'}),B), tenantBW:D.canWriteMemory(Object.assign({},base,{visibility:'tenant'}),B),
 sharedB:D.canReadMemory(Object.assign({},base,{visibility:'shared',sharedWith:['b']}),B), sharedBW:D.canWriteMemory(Object.assign({},base,{visibility:'shared',sharedWith:['b']}),B),
 sharedC:D.canReadMemory(Object.assign({},base,{visibility:'shared',sharedWith:['b']}),{tenantId:'local',accountId:'c'}),
 cross:D.canReadMemory(base,{tenantId:'other',accountId:'a'}), crossW:D.canWriteMemory(base,{tenantId:'other',accountId:'a'}),
 ownerW:D.canWriteMemory(base,A)
})})()`));
check('访问策略：本人私有可读写', policy.privateA && policy.ownerW);
check('访问策略：他人私有不可读/写', !policy.privateB && !policy.privateBW);
check('访问策略：同租户 tenant 可读不可写', policy.tenantB && !policy.tenantBW);
check('访问策略：sharedWith 命中可读、默认只读', policy.sharedB && !policy.sharedBW && !policy.sharedC);
check('访问策略：跨租户一律拒绝', !policy.cross && !policy.crossW);

const stats = await ev(`window.polychat.memoryVectorStats()`);
const st = stats && stats.stats || {};
check('LanceDB 私有目录在 accounts/local/private.lance', !!stats.ok && /accounts[\\/]local[\\/]private\.lance$/.test(String(st.path || '')), JSON.stringify(st));
check('共享目录已预留 tenants/<tenantId>/shared.lance', /accounts[\\/]local[\\/]tenants[\\/]local[\\/]shared\.lance$/.test(String(st.sharedPath || '')), JSON.stringify({ sharedPath: st.sharedPath }));
const cleared = await ev(`window.polychat.memoryVectorClear()`);
const afterClear = await ev(`window.polychat.memoryVectorStats()`);
check('清空向量库后可正常重建统计', !!cleared.ok && !!afterClear.ok && Number(afterClear.stats && afterClear.stats.count || 0) === 0, JSON.stringify({ cleared, count: afterClear.stats && afterClear.stats.count }));
const reset = await ev(`window.PolyChatDebug.memVecReset('test-rebuild')`);
check('清空后 reset/rebuild 不崩且后端可用', !!reset && reset.ready === true && (reset.backend === 'lancedb' || reset.backend === 'json'), JSON.stringify(reset && { backend: reset.backend, ready: reset.ready, count: reset.count, error: reset.last_error }));

await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);