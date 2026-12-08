// 套件 41（todo-011 S8-5）：记忆 1k / 5k / 20k 基准
//   ① 关键词索引：启动、重建耗时、搜索 p95、JS heap
//   ② LanceDB 向量：同步耗时、检索 p95、目录体积
//   ③ 输出指标表，阈值取宽松上限，防止机器抖动误报；不真实发送站点。
// 安全约束：独立 test profile；mock embedding 只监听 127.0.0.1；pc.* 快照/回写。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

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
const reloadTimed = async () => {
  const t0 = Date.now();
  await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(3000)]);
  await sleep(1500);
  try { ws.close(); } catch (_) {}
  await connectCDP();
  await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemoryIndexStats === 'function'`, 30000);
  await sleep(500);
  return Date.now() - t0;
};
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const dirSize = (p) => { try { return fs.readdirSync(p, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? dirSize(path.join(p, e.name)) : fs.statSync(path.join(p, e.name)).size), 0); } catch (_) { return 0; } };
const p95 = (arr) => { const a = arr.slice().sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.max(0, Math.ceil(a.length * 0.95) - 1))] || 0; };
const fmt = (n) => n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + 'MB' : n >= 1024 ? (n / 1024).toFixed(1) + 'KB' : n + 'B';

// mock embeddings：16 维，只用于把文本变成稳定向量
let mockPort = 0;
const mock = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
    let j = null; try { j = JSON.parse(body || '{}'); } catch (_) {}
    if (String(req.url || '').startsWith('/v1/embeddings')) {
      const input = Array.isArray(j && j.input) ? j.input : [String((j && j.input) || '')];
      const vecOf = (s) => {
        const v = Array(16).fill(0);
        String(s || '').replace(/\s/g, '').split('').forEach((ch, i) => { v[i % 16] += (ch.charCodeAt(0) % 29) + 1; });
        return v;
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', model: 'bench-embed', data: input.map((s, i) => ({ object: 'embedding', index: i, embedding: vecOf(s) })), usage: { prompt_tokens: 1, total_tokens: 1 } }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}');
  });
});
await new Promise((r) => mock.listen(0, '127.0.0.1', () => { mockPort = mock.address().port; r(); }));
const BASE = 'http://127.0.0.1:' + mockPort + '/v1';

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemoryIndexStats === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-41-backup.json'), JSON.stringify(S));
const path0 = await ev(`window.polychat.profilePath().then((x)=>x.path)`);
const UD = path.dirname(path.dirname(path.dirname(path0)));
const LANCE_DIR = path.join(UD, 'accounts', 'local', 'private.lance');

const seed = async (n, vector) => {
  const vecCfg = vector ? `localStorage.setItem('pc.memoryEmbed',JSON.stringify({enabled:true,baseURL:${JSON.stringify(BASE)},model:'bench-embed',batch:16}));` : `localStorage.removeItem('pc.memoryEmbed');`;
  await ev(`(()=>{const a=[];const now=Date.now();for(let i=0;i<${n};i++){a.push({id:'b'+i,title:'记忆'+i,body:'记录'+i+'：关键词'+(i%97)+'，地点'+(i%31)+'，主题'+(i%20)+'。',tags:['bench'],sid:'',ts:now+i,updatedAt:now+i,source:'manual',tenantId:'local',accountId:'local',ownerId:'local',visibility:'private',sharedWith:[],schemaVersion:2});}localStorage.setItem('pc.memory',JSON.stringify(a));localStorage.setItem('pc.joined','[]');${vecCfg}return a.length})()`);
};

const metrics = [];
for (const n of [1000, 5000, 20000]) {
  await seed(n, false);
  const startMs = await reloadTimed();
  const st = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getMemoryIndexStats())`));
  const qs = [];
  for (let i = 0; i < 80; i++) qs.push('关键词' + (i % 97));
  const t0 = Date.now();
  const p = JSON.parse(await ev(`(()=>{const qs=${JSON.stringify(qs)};const xs=[];for(const q of qs){const a=performance.now();window.PolyChatDebug.searchMemoryIndex(q,{limit:10});xs.push(performance.now()-a);}xs.sort((x,y)=>x-y);return JSON.stringify({p50:xs[Math.floor(xs.length/2)],p95:xs[Math.floor(xs.length*0.95)],max:xs[xs.length-1],heap:(performance.memory&&performance.memory.usedJSHeapSize)||0})})()`));
  const wall = Date.now() - t0;
  metrics.push({ kind: 'keyword', n, records: st.records, buildMs: st.last_build_ms, startMs, p50: +p.p50.toFixed(2), p95: +p.p95.toFixed(2), max: +p.max.toFixed(2), heap: p.heap });
  check(`关键词 ${n} 条：已建索引`, st.records >= n, JSON.stringify({ records: st.records, buildMs: st.last_build_ms }));
  check(`关键词 ${n} 条：重建/启动/p95 在阈值内`, st.last_build_ms < 5000 && startMs < 30000 && p.p95 < 250, JSON.stringify({ build: st.last_build_ms, start: startMs, p95: +p.p95.toFixed(2), wall, heap: fmt(p.heap) }));
}

for (const n of [1000, 5000, 20000]) {
  await ev(`window.polychat.memoryVectorClear()`);
  await seed(n, true);
  const startMs = await reloadTimed();
  const ready = await waitFor(`(()=>{const s=window.PolyChatDebug.getMemoryVectorStats();return !!s&&s.ready&&s.count>=${n}})()`, 180000, 1000);
  const st = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getMemoryVectorStats())`));
  let p = { p50: 0, p95: 0, max: 0 };
  if (ready) {
    p = JSON.parse(await ev(`(async()=>{const xs=[];for(let i=0;i<30;i++){const a=performance.now();await window.PolyChatDebug.searchMemoryVector('关键词'+(i%97)+' 地点'+(i%31),{limit:10});xs.push(performance.now()-a);}xs.sort((x,y)=>x-y);return JSON.stringify({p50:xs[Math.floor(xs.length/2)],p95:xs[Math.floor(xs.length*0.95)],max:xs[xs.length-1]})})()`));
  }
  const size = dirSize(LANCE_DIR);
  metrics.push({ kind: 'lancedb', n, count: st.count, model: st.model, dim: st.dim, startMs, p50: +p.p50.toFixed(2), p95: +p.p95.toFixed(2), max: +p.max.toFixed(2), bytes: size });
  check(`LanceDB ${n} 条：同步完成`, ready && st.count >= n && st.dim > 0, JSON.stringify({ count: st.count, dim: st.dim, model: st.model, start: startMs }));
  check(`LanceDB ${n} 条：检索 p95 在阈值内`, ready && p.p95 < 1000, JSON.stringify({ p95: +p.p95.toFixed(2), max: +p.max.toFixed(2), size: fmt(size) }));
}

console.log('\n指标表：');
for (const m of metrics) console.log(JSON.stringify(m));
check('基准文件体积已产出', dirSize(LANCE_DIR) > 0, fmt(dirSize(LANCE_DIR)));
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));

await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reloadTimed();
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
mock.close();
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);