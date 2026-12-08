// 套件 37（todo-008 S4）：记忆向量索引 + 混合检索
//   ① 本地 embedding provider（mock /v1/embeddings）建索引并落独立 userData 文件
//   ② 无关键词重叠时向量召回命中（他平时喝什么 → 砚舟/温麦茶）
//   ③ 聚合自动关联把语义命中注入所有大脑
//   ④ 索引元数据可观测，且不写 localStorage
// 安全约束：无站点发送；mock 只监听 127.0.0.1 随机端口；pc.* 快照/回写。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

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
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const waitFor = async (expr, ms = 20000, step = 400) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemoryVectorStats === 'function'`, 25000); await sleep(1200); };
const realClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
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
const doneFor = (text) => `(()=>{const r=${lastRound};return !!r&&r.prompt===${JSON.stringify(text)}&&r.replies&&r.replies.brain&&r.replies.brain.status==='done'})()`;

// mock：embedding 用关键词映射成 3 维向量；chat 记录 messages 并返回终答
const vecOf = (s) => {
  s = String(s || '');
  if (/喝|茶|饮/.test(s)) return [1, 0, 0];
  if (/抗战|战争|时间线/.test(s)) return [0, 1, 0];
  return [0, 0, 1];
};
const chatCalls = [];
let mockPort = 0;
const mockServer = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization,content-type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
    const u = String(req.url || '').split('?')[0];
    let j = null; try { j = JSON.parse(body || '{}'); } catch (_) {}
    if (u === '/v1/models') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-embed', object: 'model' }] })); return; }
    if (u === '/v1/embeddings') {
      const input = Array.isArray(j && j.input) ? j.input : [String((j && j.input) || '')];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', model: 'mock-embed', data: input.map((s, i) => ({ object: 'embedding', index: i, embedding: vecOf(s) })), usage: { prompt_tokens: 1, total_tokens: 1 } }));
      return;
    }
    if (u === '/v1/chat/completions') {
      chatCalls.push(j);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'chatcmpl-vec', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: 'mock-embed', choices: [{ index: 0, message: { role: 'assistant', content: '向量检索演练完成' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}');
  });
});
await new Promise((r) => mockServer.listen(0, '127.0.0.1', () => { mockPort = mockServer.address().port; r(); }));
console.log('mock server on 127.0.0.1:' + mockPort);
const mcpStatus = () => ev(`window.polychat.mcpStatus().then((s)=>JSON.stringify(s))`).then(JSON.parse);
const mcpCall = async (port, token, name, args) => {
  const res = await fetch('http://127.0.0.1:' + port + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 37, method: 'tools/call', params: { name, arguments: args || {} } }) });
  const json = await res.json();
  const tr = json && json.result;
  let data = null; try { data = JSON.parse(tr.content[0].text); } catch (_) {}
  return { status: res.status, isError: !!(tr && tr.isError), data };
};

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemoryVectorStats === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-37-backup.json'), JSON.stringify(S));

const now = Date.now();
const mems = [
  { id: 'm37a', title: '砚舟', body: '姓名：砚舟，喜欢温麦茶，平时喝热茶。', tags: ['角色'], sid: '', ts: now, updatedAt: now, source: 'manual' },
  { id: 'm37b', title: '抗战时间线', body: '1937 至 1945，抗日战争重要时间线。', tags: ['历史'], sid: '', ts: now + 1, updatedAt: now + 1, source: 'manual' }
];
const base = 'http://127.0.0.1:' + mockPort + '/v1';
await ev(`(()=>{localStorage.setItem('pc.memory',JSON.stringify(${JSON.stringify(mems)}));localStorage.setItem('pc.brain',JSON.stringify({mode:'openai',baseURL:'${base}',model:'mock-embed'}));localStorage.setItem('pc.joined',JSON.stringify([]));localStorage.setItem('pc.memAuto','true');localStorage.setItem('pc.memoryEmbed',JSON.stringify({enabled:true,baseURL:'${base}',model:'mock-embed',batch:2}));return true})()`);
await reload();

// ---------- A. 向量索引建立 ----------
check('向量索引 ready 且 2 条', await waitFor(`(()=>{const s=window.PolyChatDebug.getMemoryVectorStats();return !!s&&s.ready&&s.count>=2})()`, 30000, 500));
const A = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getMemoryVectorStats())`));
check('向量索引模型/维度正确', A.model === 'mock-embed' && A.dim === 3 && !A.last_error, JSON.stringify(A));
const F = await ev(`(()=>{const keys=[];for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(/vector|embedding/i.test(k))keys.push(k);}return JSON.stringify(keys)})()`);
check('向量索引未写入 localStorage', F === '[]', F);

// ---------- B. 语义检索：无关键词重叠也能命中 ----------
const B = JSON.parse(await ev(`(async()=>{const r=await window.PolyChatDebug.memorySemanticLine('他平时喝什么',{fallback:false});return JSON.stringify(r)})()`));
check('语义检索命中砚舟/温麦茶', /砚舟|温麦茶/.test(B.line) && B.mode === 'hybrid', JSON.stringify({ mode: B.mode, line: B.line.slice(0, 80) }));
check('语义检索不夹带无关抗战记忆', !/抗战时间线/.test(B.line), B.line.slice(0, 100));

// ---------- B2. S5-4：MCP memory_search 返回向量命中 ----------
const st0 = await mcpStatus();
await ev(`window.polychat.mcpEnable(true)`);
let st1 = null;
for (let i = 0; i < 20; i++) { const s = await mcpStatus(); if (s.running && s.port) { st1 = s; break; } await sleep(500); }
if (!st1) st1 = await mcpStatus();
check('MCP 服务可用于记忆语义检索', st1.running && st1.port > 0, JSON.stringify({ p: st1.port }));
const VB = await mcpCall(st1.port, st1.token, 'memory_search', { query: '他平时喝什么', limit: 5 });
check('MCP memory_search 返回 hybrid/vector 命中砚舟', !VB.isError && (VB.data.mode === 'hybrid' || VB.data.mode === 'vector') && VB.data.vector && VB.data.vector.used === true && (VB.data.items || []).some((m) => m.title === '砚舟' && (m.match === 'hybrid' || m.match === 'vector')), JSON.stringify({ mode: VB.data && VB.data.mode, vec: VB.data && VB.data.vector, hits: (VB.data && VB.data.items || []).map((m) => m.title) }));
check('MCP 向量命中仍带游客账号/正文且不夹带无关记忆', (VB.data.items || []).every((m) => m.accountId === 'local' && m.body) && !(VB.data.items || []).some((m) => m.title === '抗战时间线'), JSON.stringify((VB.data.items || []).map((m) => ({ t: m.title, a: m.accountId }))));
if (!st0.enabled) await ev(`window.polychat.mcpEnable(false)`);

// ---------- C. 聚合自动注入（所有大脑） ----------
const text = '他平时喝什么？';
check('发送聚合语义问题', await sendUi(text));
check('聚合完成', await waitFor(doneFor(text), 30000, 300));
const userMsg = ((((chatCalls[chatCalls.length - 1] || {}).messages) || []).find((m) => m.role === 'user') || {}).content || '';
check('聚合 prompt 含语义命中的记忆', /【记忆库 · 关联记忆】/.test(userMsg) && /砚舟|温麦茶/.test(userMsg) && !/抗战时间线/.test(userMsg), userMsg.slice(0, 180));

// ---------- 还原 ----------
await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
console.log('--- result: ' + pass + ' pass / ' + fail + ' fail ---');
if (errs.length) console.log('runtime errors: ' + errs.slice(0, 3).join(' | '));
mockServer.close();
process.exit(fail ? 1 : 0);