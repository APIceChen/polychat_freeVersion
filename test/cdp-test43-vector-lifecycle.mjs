// 套件 43（todo-011 向量化可用性）：UI 开关 → 建索引 → CRUD 同步 → 语义检索 → 重载 → 关闭回退
//   ① 记忆库 UI 开启向量检索，状态显示 LanceDB/条数
//   ② 新增/编辑/删除记忆后向量计数与内容同步
//   ③ MCP memory_search 返回向量命中；重载后仍可检索
//   ④ 关闭向量后 MCP 回退 keyword，不报错
//   ⑤ 不写 localStorage 向量键；目录固定在 accounts/local/private.lance
// 安全约束：mock embedding 只监听 127.0.0.1；无站点发送；pc.* 快照/回写。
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
const waitFor = async (expr, ms = 20000, step = 400) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemoryVectorStats === 'function'`, 25000); await sleep(1000); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const mcpStatus = () => ev(`window.polychat.mcpStatus().then((s)=>JSON.stringify(s))`).then(JSON.parse);
const mcpCall = async (port, token, name, args) => {
  const res = await fetch('http://127.0.0.1:' + port + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 43, method: 'tools/call', params: { name, arguments: args || {} } }) });
  const json = await res.json();
  const tr = json && json.result;
  let data = null; try { data = JSON.parse(tr.content[0].text); } catch (_) {}
  return { status: res.status, isError: !!(tr && tr.isError), data };
};

// mock embedding：4 个语义桶，专用来验证 CRUD 后向量是否跟随更新
let mockPort = 0;
const vecOf = (s) => {
  s = String(s || '');
  if (/茶|喝|饮/.test(s)) return [1, 0, 0, 0];
  if (/赤霄|红色|朱红/.test(s)) return [0, 1, 0, 0];
  if (/青鸾|蓝色计划|青色/.test(s)) return [0, 0, 1, 0];
  if (/抗战|战争/.test(s)) return [0, 0, 0, 1];
  return [0.25, 0.25, 0.25, 0.25];
};
const mock = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
    let j = null; try { j = JSON.parse(body || '{}'); } catch (_) {}
    if (String(req.url || '').startsWith('/v1/embeddings')) {
      const input = Array.isArray(j && j.input) ? j.input : [String((j && j.input) || '')];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: input.map((s, i) => ({ index: i, embedding: vecOf(s) })) }));
      return;
    }
    res.writeHead(404); res.end('{}');
  });
});
await new Promise((r) => mock.listen(0, '127.0.0.1', () => { mockPort = mock.address().port; r(); }));
const BASE = 'http://127.0.0.1:' + mockPort + '/v1';

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemoryVectorStats === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-43-backup.json'), JSON.stringify(S));
const path0 = await ev(`window.polychat.profilePath().then((x)=>x.path)`);

const now = Date.now();
const mems = [
  { id: 'm43a', title: '砚舟', body: '姓名：砚舟，喜欢温麦茶，平时喝热茶。', tags: ['角色'], sid: '', ts: now, updatedAt: now, source: 'manual', tenantId: 'local', accountId: 'local', ownerId: 'local', visibility: 'private', sharedWith: [], schemaVersion: 2 },
  { id: 'm43b', title: '抗战时间线', body: '1937 至 1945，抗日战争重要时间线。', tags: ['历史'], sid: '', ts: now + 1, updatedAt: now + 1, source: 'manual', tenantId: 'local', accountId: 'local', ownerId: 'local', visibility: 'private', sharedWith: [], schemaVersion: 2 }
];
await ev(`(()=>{localStorage.setItem('pc.memory',JSON.stringify(${JSON.stringify(mems)}));localStorage.setItem('pc.joined',JSON.stringify([]));localStorage.setItem('pc.memAuto','true');localStorage.setItem('pc.memoryEmbed',JSON.stringify({enabled:false,backend:'lancedb',baseURL:${JSON.stringify(BASE)},model:'mock-embed',batch:4}));return true})()`);
await reload();

// ---------- A. UI 开启向量 ----------
await ev(`document.querySelector('#memoryBtn').click(); true`); await sleep(500);
check('记忆库向量开关初始关闭', await ev(`!document.querySelector('#memVecToggle').checked`));
check('关闭状态显示未启用', /未启用/.test(await ev(`document.querySelector('#memVecStatus').textContent`)));
await ev(`(()=>{const m=document.querySelector('#memVecModel');m.value='mock-embed';m.dispatchEvent(new Event('change',{bubbles:true}));const t=document.querySelector('#memVecToggle');t.checked=true;t.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
const ready = await waitFor(`(()=>{const s=window.PolyChatDebug.getMemoryVectorStats();return !!s&&s.enabled&&s.ready&&s.backend==='lancedb'&&s.count>=2})()`, 30000, 400);
const A = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getMemoryVectorStats())`));
check('UI 开启后 LanceDB 建索引 2 条', ready && A.backend === 'lancedb' && A.count >= 2 && A.dim === 4, JSON.stringify(A));
check('状态栏显示 LanceDB/条数/模型', await waitFor(`/LanceDB/.test(document.querySelector('#memVecStatus').textContent) && /2 条/.test(document.querySelector('#memVecStatus').textContent) && /mock-embed/.test(document.querySelector('#memVecStatus').textContent)`, 10000, 300), await ev(`document.querySelector('#memVecStatus').textContent`));
check('向量目录固定在 accounts/local', /accounts[\\/]local[\\/]private\.lance/.test(A.path || ''), A.path);

// ---------- B. MCP 语义检索 + 新增 ----------
const st0 = await mcpStatus();
await ev(`window.polychat.mcpEnable(true)`);
let st = null;
for (let i = 0; i < 20; i++) { const x = await mcpStatus(); if (x.running && x.port) { st = x; break; } await sleep(500); }
const b1 = await mcpCall(st.port, st.token, 'memory_search', { query: '他平时喝什么', limit: 5 });
check('初始语义检索命中砚舟（vector.used）', !b1.isError && b1.data.vector && b1.data.vector.used === true && (b1.data.items || []).some((m) => m.title === '砚舟'), JSON.stringify({ mode: b1.data.mode, hits: (b1.data.items || []).map((m) => m.title) }));

await ev(`(()=>{document.querySelector('#memNew').click();const t=document.querySelector('#memTitle');t.value='赤霄计划';t.dispatchEvent(new Event('input',{bubbles:true}));const b=document.querySelector('#memBody');b.value='赤霄项目代号，红色计划资料。';b.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#memSave').click();return true})()`);
check('新增记忆后向量同步到 3 条', await waitFor(`(()=>{const s=window.PolyChatDebug.getMemoryVectorStats();return !!s&&s.count>=3})()`, 20000, 400), JSON.stringify(JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getMemoryVectorStats())`))));
const b2 = await mcpCall(st.port, st.token, 'memory_search', { query: '朱红', limit: 5 });
check('新增内容可被 MCP 向量检索命中', !b2.isError && b2.data.vector && b2.data.vector.used === true && (b2.data.items || []).some((m) => m.title === '赤霄计划'), JSON.stringify({ mode: b2.data.mode, hits: (b2.data.items || []).map((m) => m.title) }));

// ---------- C. 编辑后旧向量失效、新向量命中 ----------
await ev(`(()=>{const t=document.querySelector('#memTitle');t.value='青鸾计划';t.dispatchEvent(new Event('input',{bubbles:true}));const b=document.querySelector('#memBody');b.value='青鸾项目代号，蓝色计划资料。';b.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#memSave').click();return true})()`);
check('编辑已落库为新正文', await ev(`window.PolyChatDebug.getMemories().some((m)=>m.title==='青鸾计划'&&/青鸾/.test(m.body))`));
const editSynced = await waitFor(`window.PolyChatDebug.searchMemoryVector('青色',{limit:5}).then((r)=>!!(r&&r.ok&&(r.items||[]).some((h)=>h.record&&/青鸾/.test(h.record.body))))`, 20000, 400);
const editStats = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getMemoryVectorStats())`));
check('编辑后向量表包含新内容', editSynced, JSON.stringify(editStats));
const b3 = await mcpCall(st.port, st.token, 'memory_search', { query: '青色', limit: 5 });
const b4 = await mcpCall(st.port, st.token, 'memory_search', { query: '朱红', limit: 5 });
check('编辑后新内容命中、旧内容不命中', !b3.isError && (b3.data.items || []).some((m) => m.title === '青鸾计划') && !(b4.data.items || []).some((m) => m.title === '青鸾计划'), JSON.stringify({ newHits: (b3.data.items || []).map((m) => m.title), oldHits: (b4.data.items || []).map((m) => m.title) }));

// ---------- D. 重载后索引可恢复 ----------
await reload();
const r1 = await waitFor(`window.PolyChatDebug.searchMemoryVector('青色',{limit:5}).then((r)=>!!(r&&r.ok&&(r.items||[]).some((h)=>h.record&&/青鸾/.test(h.record.body))))`, 30000, 400);
const d1 = await mcpCall(st.port, st.token, 'memory_search', { query: '青色', limit: 5 });
check('重载后向量索引恢复且仍可语义命中', r1 && !d1.isError && (d1.data.items || []).some((m) => m.title === '青鸾计划'), JSON.stringify({ hits: (d1.data.items || []).map((m) => m.title) }));

// ---------- E. 删除记忆同步删向量 ----------
await ev(`document.querySelector('#memoryBtn').click(); true`); await sleep(600);
const clicked = await ev(`(()=>{const b=[...document.querySelectorAll('#memList .mem-item')].find((x)=>x.textContent.includes('青鸾计划'));if(!b)return false;b.click();return true})()`);
check('可选中新增记忆', clicked);
await ev(`document.querySelector('#memDelete').click(); true`);
check('删除后向量回落到 2 条', await waitFor(`(()=>{const s=window.PolyChatDebug.getMemoryVectorStats();return !!s&&s.count===2})()`, 20000, 400), JSON.stringify(JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getMemoryVectorStats())`))));
const d2 = await mcpCall(st.port, st.token, 'memory_search', { query: '青色', limit: 5 });
check('删除后语义检索不再命中旧内容', !d2.isError && !(d2.data.items || []).some((m) => m.title === '青鸾计划'), JSON.stringify((d2.data.items || []).map((m) => m.title)));

// ---------- F. 关闭向量回退关键词 ----------
await ev(`(()=>{const t=document.querySelector('#memVecToggle');t.checked=false;t.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
const off = await waitFor(`/未启用/.test(document.querySelector('#memVecStatus').textContent)`, 8000, 300);
const k = await mcpCall(st.port, st.token, 'memory_search', { query: '砚舟', limit: 5 });
check('关闭向量后状态为未启用', off);
check('关闭向量后 MCP 回退 keyword 且仍命中', !k.isError && k.data.mode === 'keyword' && k.data.vector && k.data.vector.enabled === false && (k.data.items || []).some((m) => m.title === '砚舟'), JSON.stringify({ mode: k.data.mode, vec: k.data.vector, hits: (k.data.items || []).map((m) => m.title) }));

const VK = await ev(`(()=>{const keys=[];for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(/vector|embedding|lancedb/i.test(k))keys.push(k);}return JSON.stringify(keys)})()`);
check('向量索引不写 localStorage', VK === '[]', VK);

if (!st0.enabled) await ev(`window.polychat.mcpEnable(false)`);
await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
mock.close();
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);