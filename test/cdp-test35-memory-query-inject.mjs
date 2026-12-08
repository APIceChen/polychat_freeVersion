// 套件 35（用户反馈）：聚合栏「关联记忆」查询检索 + 所有大脑/站点注入
//   ① 全局未关联记忆按当前提问命中，普通聚合（本地大脑）收到记忆前缀
//   ② 未命中的其它记忆不被硬塞
//   ③ 关闭聚合栏「关联记忆」后不注入
//   ④ memoryQueryLine 的检索/无命中/Agent fallback 行为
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
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.memoryQueryLine === 'function'`, 25000); await sleep(800); };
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

// mock OpenAI：记录 messages，直接回终答
const mockCalls = [];
let mockPort = 0;
const mockServer = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization,content-type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
    const u = String(req.url || '').split('?')[0];
    if (u === '/v1/models') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-memory-agg', object: 'model' }] })); return; }
    if (u !== '/v1/chat/completions') { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}'); return; }
    let j = null; try { j = JSON.parse(body || '{}'); } catch (_) {}
    mockCalls.push(j);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 'chatcmpl-mock-agg', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: 'mock-memory-agg', choices: [{ index: 0, message: { role: 'assistant', content: '聚合记忆演练完成' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  });
});
await new Promise((r) => mockServer.listen(0, '127.0.0.1', () => { mockPort = mockServer.address().port; r(); }));
console.log('mock server on 127.0.0.1:' + mockPort);

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.memoryQueryLine === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-35-backup.json'), JSON.stringify(S));

const now = Date.now();
const memories = [
  { id: 'm35a', title: '砚舟', body: '姓名：砚舟，没有姓，是自习室管理员为自己取的名字。', tags: ['角色'], sid: '', ts: now, updatedAt: now, source: 'manual' },
  { id: 'm35b', title: '部署约定', body: '本机 Ollama 端口 11434，Qwen4 端口 8080。', tags: ['部署'], sid: '', ts: now + 1, updatedAt: now + 1, source: 'manual' }
];
await ev(`(()=>{localStorage.setItem('pc.memory',JSON.stringify(${JSON.stringify(memories)}));localStorage.setItem('pc.brain',JSON.stringify({mode:'openai',baseURL:'http://127.0.0.1:${mockPort}/v1',model:'mock-memory-agg'}));localStorage.setItem('pc.joined',JSON.stringify([]));localStorage.setItem('pc.memAuto','true');return true})()`);
await reload();
// 本套件验证普通聚合（非 Harness）；前序套件可能持久化 settings.hx，显式关闭。
await ev(`(()=>{const c=document.querySelector('#hxToggle');if(c&&c.checked)c.click();return true})()`);

// A. 直接检索行为
const A = JSON.parse(await ev(`JSON.stringify({a:window.PolyChatDebug.memoryQueryLine('砚舟是谁'),b:window.PolyChatDebug.memoryQueryLine('端口 11434'),c:window.PolyChatDebug.memoryQueryLine('ZZZQQQ'),d:window.PolyChatDebug.memoryQueryLine('ZZZQQQ',{fallback:true})})`));
check('查询“砚舟”命中对应记忆，且不夹带部署记忆', /砚舟/.test(A.a.line) && !/部署约定/.test(A.a.line), A.a.line.slice(0, 80));
check('查询“端口”命部署记忆', /部署约定/.test(A.b.line) && A.b.titles.includes('部署约定'), A.b.line.slice(0, 80));
check('普通聚合无命中时不回退', A.c.line === '' && A.c.titles.length === 0, JSON.stringify(A.c));
check('Agent fallback 无命中时回退最近记忆', /砚舟|部署约定/.test(A.d.line), A.d.line.slice(0, 80));

// B. 普通聚合：本地大脑收到记忆前缀
const text = '砚舟是谁？';
check('聚合栏记忆开关默认开启', await ev(`document.querySelector('#memToggle').checked === true`));
check('发送普通聚合', await sendUi(text));
check('普通聚合完成', await waitFor(doneFor(text), 30000, 300));
const B = mockCalls[mockCalls.length - 1];
const userMsg = ((B && B.messages) || []).find((m) => m.role === 'user') || {};
check('所有大脑收到【记忆库】前缀且只含砚舟', /【记忆库 · 关联记忆】/.test(userMsg.content || '') && /砚舟/.test(userMsg.content || '') && !/部署约定/.test(userMsg.content || ''), String(userMsg.content || '').slice(0, 160));

// C. 关闭开关后不注入
await ev(`(()=>{const m=document.querySelector('#memToggle');m.checked=false;m.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
const text2 = '砚舟是谁（关闭记忆）';
check('关闭后再次发送', await sendUi(text2));
check('关闭后聚合完成', await waitFor(doneFor(text2), 30000, 300));
const lastUser = (((mockCalls[mockCalls.length - 1] || {}).messages || []).find((m) => m.role === 'user') || {}).content || '';
check('关闭关联记忆后不再注入', !/【记忆库 · 关联记忆】/.test(lastUser), lastUser.slice(0, 100));

// 还原
await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
console.log('--- result: ' + pass + ' pass / ' + fail + ' fail ---');
if (errs.length) console.log('runtime errors: ' + errs.slice(0, 3).join(' | '));
mockServer.close();
process.exit(fail ? 1 : 0);