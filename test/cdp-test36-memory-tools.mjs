// 套件 36（todo-008 S3）：记忆工具化 —— memory_search / memory_write 进入 Harness/Agent 工具层
//   ① brainToolSchemas / hxProtocol 暴露记忆工具
//   ② AI 后端原生 tool_calls：memory_search 自动只读、memory_write 走批准
//   ③ 写入落库，可被索引/MCP 检索；scope=s当前会话/global 参数生效
// 安全约束：无站点发送；mock OpenAI 只监听 127.0.0.1 随机端口；pc.* 快照/回写。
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
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.searchMemoryIndex === 'function'`, 25000); await sleep(800); };
const realClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
  if (!r || r.w < 2 || r.h < 2) return false;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};
const fxClick = async (sel) => { await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return false;const d=el.closest('details');if(d&&!d.open){const s=d.querySelector('summary');if(s)s.click();}el.scrollIntoView({block:'center',behavior:'instant'});return !!el})()`); await sleep(250); return realClick(sel); };
const sendUi = async (text) => {
  await ev(`(()=>{const i=document.querySelector('#promptInput');i.value=${JSON.stringify(text)};i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  await sleep(200);
  return realClick('#sendBtn');
};
const lastRound = `(()=>{const h=window.PolyChatDebug.getHistory();return h[h.length-1]})()`;
const chainIdleFor = (text) => `(()=>{const r=${lastRound};if(!r||r.prompt!==${JSON.stringify(text)}||!r.hx||!r.replies.brain||r.replies.brain.status!=='done')return false;const s=r.hx.brain||[];const l=s[s.length-1];return !!l&&['final','cap','stop','plain','error'].indexOf(l.k)>=0&&window.PolyChatDebug.getHxActive().length===0})()`;

// ---------- mock：first call memory_search → second memory_write → final ----------
const mockCalls = [];
let mockPort = 0;
const mockServer = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization,content-type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
    const u = String(req.url || '').split('?')[0];
    if (u === '/v1/models') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-s3', object: 'model' }] })); return; }
    if (u !== '/v1/chat/completions') { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}'); return; }
    let j = null; try { j = JSON.parse(body || '{}'); } catch (_) {}
    mockCalls.push(j);
    const toolN = ((j && j.messages) || []).filter((m) => m.role === 'tool').length;
    const mk = (name, args) => ({ content: '', tool_calls: [{ id: 'call_s3_' + toolN + '_' + name, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
    let msg;
    if (toolN === 0) msg = mk('memory_search', { query: '砚舟', limit: 5 });
    else if (toolN === 1) msg = mk('memory_write', { text: 'S3 工具写入：砚舟偏好温麦茶。', title: 'S3工具写入', tags: ['s3', '偏好'] });
    else msg = { content: 'S3 记忆工具演练完成' };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 'chatcmpl-mock-s3', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: 'mock-s3', choices: [{ index: 0, message: Object.assign({ role: 'assistant' }, msg), finish_reason: msg.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  });
});
await new Promise((r) => mockServer.listen(0, '127.0.0.1', () => { mockPort = mockServer.address().port; r(); }));
console.log('mock server on 127.0.0.1:' + mockPort);

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.searchMemoryIndex === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-36-backup.json'), JSON.stringify(S));

const now = Date.now();
const mems = [{ id: 'm36a', title: '砚舟', body: '姓名：砚舟，喜欢温麦茶。', tags: ['角色'], sid: '', ts: now, updatedAt: now, source: 'manual' }];
await ev(`(()=>{localStorage.setItem('pc.memory',JSON.stringify(${JSON.stringify(mems)}));localStorage.setItem('pc.brain',JSON.stringify({mode:'openai',baseURL:'http://127.0.0.1:${mockPort}/v1',model:'mock-s3'}));localStorage.setItem('pc.joined',JSON.stringify([]));localStorage.setItem('pc.memAuto','false');return true})()`);
await reload();

// ---------- A. 工具声明 ----------
const A = JSON.parse(await ev(`(()=>{const p=window.PolyChatDebug.hxProtocol('测试', '', '', 4, 1);return JSON.stringify({p})})()`));
check('hxProtocol 暴露 memory.search / memory.write', /memory\.search/.test(A.p) && /memory\.write/.test(A.p));

// ---------- B. AI 原生 tool_calls：search 自动 / write 批准 ----------
await ev(`(()=>{const c=document.querySelector('#hxToggle');if(!c.checked)c.click();return c.checked})()`);
const text = 'S3 记忆工具演练（AI 后端）';
check('发送 AI 记忆工具演练', await sendUi(text));
check('等待 memory_search 自动执行 + memory_write 批准闸门', await waitFor(`(()=>{const r=${lastRound};if(!r||r.prompt!==${JSON.stringify(text)})return false;const s=(r.hx&&r.hx.brain)||[];return s.some(x=>x.tool==='memory.search'&&x.perm==='auto')&&!!document.querySelector('.round:last-child .hx-steps [data-hxperm="yes"]')})()`, 60000, 400));
const B1 = JSON.parse(await ev(`(()=>{const r=${lastRound};const s=r.hx.brain||[];return JSON.stringify({ks:s.map(x=>x.k),tools:s.filter(x=>x.tool).map(x=>x.tool),perms:s.filter(x=>x.tool).map(x=>x.perm),searchObs:(s.find(x=>x.tool==='memory.search')||{}).obs})})()`));
check('memory_search 只读自动执行且观察命中砚舟', B1.tools[0] === 'memory.search' && B1.perms[0] === 'auto' && B1.searchObs && B1.searchObs.ok && /砚舟/.test(B1.searchObs.preview), JSON.stringify({ tools: B1.tools, perms: B1.perms }));
check('mock 收到原生 tools 含 memory_search / memory_write', (mockCalls[0].tools || []).some((t) => t.function && t.function.name === 'memory_search') && (mockCalls[0].tools || []).some((t) => t.function && t.function.name === 'memory_write'));
check('真实点击批准 memory_write', await fxClick('.round:last-child .hx-steps [data-hxperm="yes"]'));
check('AI 循环收敛到终答', await waitFor(chainIdleFor(text), 60000, 400));
const B2 = JSON.parse(await ev(`(()=>{const r=${lastRound};const s=r.hx.brain||[];const w=s.find(x=>x.tool==='memory.write');return JSON.stringify({ks:s.map(x=>x.k),perms:s.filter(x=>x.tool).map(x=>x.perm),writeObs:w&&w.obs,body:(r.replies.brain||{}).text||''})})()`));
check('memory_write 走批准并返回 id', B2.perms.includes('approved') && B2.writeObs && B2.writeObs.ok && /S3工具写入/.test(B2.writeObs.preview), JSON.stringify({ perms: B2.perms }));
check('终答正常', /S3 记忆工具演练完成/.test(B2.body), B2.body.slice(0, 80));

// ---------- C. 落库 + 索引可检索 ----------
const C = JSON.parse(await ev(`JSON.stringify({mem:window.PolyChatDebug.getMemories().filter(m=>m.title==='S3工具写入').length,hit:window.PolyChatDebug.searchMemoryIndex('S3工具写入',{limit:5})})`));
check('memory_write 已落库到 pc.memory', C.mem === 1, JSON.stringify({ mem: C.mem }));
check('新记忆可被索引检索', C.hit.total >= 1 && C.hit.items[0].title === 'S3工具写入', JSON.stringify({ total: C.hit.total }));

// ---------- D. 终答「存入记忆库」按钮（模型只声称未调用工具时的兜底） ----------
const beforeMem = await ev(`window.PolyChatDebug.getMemories().filter(m=>!m.draft).length`);
check('终答出现「存入记忆库」按钮', await ev(`!!document.querySelector('.round:last-child .hx-mem-actions [data-hxmem]')`));
check('真实点击终答存入记忆库', await fxClick('.round:last-child .hx-mem-actions [data-hxmem]'));
await sleep(500);
const D = JSON.parse(await ev(`(()=>{const ms=window.PolyChatDebug.getMemories().filter(m=>!m.draft);return JSON.stringify({n:ms.length,has:ms.some(m=>/S3 记忆工具演练/.test(m.title)),saved:!!document.querySelector('.round:last-child .hx-mem-actions .pill.ok')})})()`));
check('终答按钮实际写入记忆库并标记已存入', D.n === beforeMem + 1 && D.has && D.saved, JSON.stringify(D));

// ---------- 还原 ----------
await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
console.log('--- result: ' + pass + ' pass / ' + fail + ' fail ---');
if (errs.length) console.log('runtime errors: ' + errs.slice(0, 3).join(' | '));
mockServer.close();
process.exit(fail ? 1 : 0);