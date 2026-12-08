// 套件 44（向量化时机与可见性）：每轮查询向量化 ≠ 每轮写入向量库
//   ① 发送前：当前提问被向量化，轮次显示“关联记忆 N 条（向量混合）”
//   ② 轮次完成：不会自动把整轮写入向量库，条数保持不变
//   ③ 用户点击回复卡“存入记忆库”：保存问答并同步向量，按钮显示“向量已同步”
//   ④ MCP memory_write：等待同步并返回 vector.synced/reason
//   ⑤ 活动状态栏能观察到 round-query / write:* 的向量活动
// 安全约束：demo-only；mock embedding；独立 profile；pc.* 快照/回写。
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
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemoryVectorStats === 'function'`, 25000); await sleep(1000); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const realClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el||el.hidden)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
  if (!r || r.w < 2 || r.h < 2) return false;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};
const sendUi = async (text) => {
  await ev(`(()=>{const i=document.querySelector('#promptInput');i.value=${JSON.stringify(text)};i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  await sleep(200);
  return realClick('#sendBtn');
};
const lastRound = `(()=>{const h=window.PolyChatDebug.getHistory();return h[h.length-1]})()`;
const doneFor = (text) => `(()=>{const r=${lastRound};return !!r&&r.prompt===${JSON.stringify(text)}&&r.replies&&r.replies.demo&&r.replies.demo.status==='done'})()`;
const mcpStatus = () => ev(`window.polychat.mcpStatus().then((s)=>JSON.stringify(s))`).then(JSON.parse);
const mcpCall = async (port, token, name, args) => {
  const res = await fetch('http://127.0.0.1:' + port + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 44, method: 'tools/call', params: { name, arguments: args || {} } }) });
  const json = await res.json();
  const tr = json && json.result;
  let data = null; try { data = JSON.parse(tr.content[0].text); } catch (_) {}
  return { status: res.status, isError: !!(tr && tr.isError), data };
};

const vecOf = (s) => {
  s = String(s || '');
  if (/茶|喝|饮/.test(s)) return [1, 0, 0, 0];
  if (/赤霄|朱红/.test(s)) return [0, 1, 0, 0];
  return [0, 0, 1, 0];
};
let mockPort = 0;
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
fs.writeFileSync(path.resolve('test/.pre-44-backup.json'), JSON.stringify(S));

const now = Date.now();
const mems = [{ id: 'm44a', title: '砚舟', body: '姓名：砚舟，喜欢温麦茶，平时喝热茶。', tags: ['角色'], sid: '', ts: now, updatedAt: now, source: 'manual', tenantId: 'local', accountId: 'local', ownerId: 'local', visibility: 'private', sharedWith: [], schemaVersion: 2 }];
await ev(`(()=>{localStorage.setItem('pc.memory',JSON.stringify(${JSON.stringify(mems)}));localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));localStorage.setItem('pc.memAuto','true');localStorage.setItem('pc.memoryEmbed',JSON.stringify({enabled:true,backend:'lancedb',baseURL:${JSON.stringify(BASE)},model:'mock-embed',batch:4}));return true})()`);
await reload();
check('demo 已连接且向量索引 1 条', await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('demo-site') && window.PolyChatDebug.getMemoryVectorStats().count===1`, 30000, 400));

// ---------- A. 发送前：提问向量化并注入 ----------
const text = '他平时喝什么？';
const before = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getMemoryVectorStats())`));
check('发送前向量库条数为 1', before.count === 1, JSON.stringify(before));
check('发送聚合问题', await sendUi(text));
check('本轮完成', await waitFor(doneFor(text), 30000, 300));
const meta = await ev(`document.querySelector('.round:last-child .ub-meta').textContent`);
check('轮次显示关联记忆与向量混合模式', /关联记忆 1 条/.test(meta) && /向量混合/.test(meta), meta);
const afterRound = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getMemoryVectorStats())`));
check('轮次完成不会自动写入向量库（条数仍为 1）', afterRound.count === 1, JSON.stringify(afterRound));
const acts = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getActivity())`));
check('活动状态栏记录 round-query 向量检索', acts.some((a) => a.key === 'memory-vector' && /round-query/.test(a.detail || '')), JSON.stringify(acts.map((a) => ({ k: a.key, d: a.detail, s: a.state }))));

// ---------- B. 用户显式保存本轮：此时才写入并同步向量 ----------
check('回复卡显示“存入记忆库”按钮', await realClick('.round:last-child .rcard[data-pid="demo"] [data-ra="memory"]'));
check('本轮已标记为存入记忆库', await waitFor(`(()=>{const r=${lastRound};return !!(r&&r.replies&&r.replies.demo&&r.replies.demo.memSaved)})()`, 20000, 300));
check('显式保存后向量同步到 2 条', await waitFor(`window.PolyChatDebug.getMemoryVectorStats().count===2`, 20000, 300));
const tip = await ev(`document.querySelector('.round:last-child .rcard[data-pid="demo"] [data-ra="memory"]').dataset.tip`);
check('按钮提示向量已同步', /已存入记忆库/.test(tip) && /向量已同步/.test(tip), tip);
const acts2 = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getActivity())`));
check('活动状态栏记录 write:round 同步', acts2.some((a) => a.key === 'memory-vector' && /write:round/.test(a.detail || '')), JSON.stringify(acts2.map((a) => ({ k: a.key, d: a.detail, s: a.state }))));

// ---------- C. MCP 写入等待向量并返回状态 ----------
const st0 = await mcpStatus();
await ev(`window.polychat.mcpEnable(true)`);
let st = null;
for (let i = 0; i < 20; i++) { const x = await mcpStatus(); if (x.running && x.port) { st = x; break; } await sleep(500); }
const w = await mcpCall(st.port, st.token, 'memory_write', { text: 'MCP 写入后应等待向量同步。', title: 'MCP 向量状态', tags: ['mcp'] });
check('MCP memory_write 返回 vector.synced 与 reason', !w.isError && w.data.vector && w.data.vector.synced === true && w.data.vector.reason === 'write:mcp' && w.data.vector.count >= 3, JSON.stringify(w.data.vector));
check('MCP 写入后向量同步到 3 条', await waitFor(`window.PolyChatDebug.getMemoryVectorStats().count===3`, 20000, 300));
if (!st0.enabled) await ev(`window.polychat.mcpEnable(false)`);

await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
mock.close();
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);