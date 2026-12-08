// 套件 33（todo-008 S1）：记忆注入 + 最近优先 + 手动/自动去重
//   ① agentMemLine() 按 ts 倒序取 6 条（不是最早 6 条）
//   ② 手动【记忆 · 标题】已出现在目标里时，自动注入跳过同一条
//   ③ OpenAI 兼容 Harness 首轮 system 消息包含记忆，且只注入一次
// 安全约束：无站点发送；mock OpenAI 只监听 127.0.0.1 随机端口；pc.* 全量快照/回写。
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
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(800); };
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
const chainIdleFor = (text) => `(()=>{const r=${lastRound};if(!r||r.prompt!==${JSON.stringify(text)}||!r.hx||!r.replies.brain||r.replies.brain.status!=='done')return false;const s=r.hx.brain||[];const l=s[s.length-1];return !!l&&['final','cap','stop','plain','error'].indexOf(l.k)>=0&&window.PolyChatDebug.getHxActive().length===0})()`;

// ---------- mock OpenAI 兼容 server（随机端口） ----------
const mockCalls = [];
let mockPort = 0;
const mockServer = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization,content-type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
    const u = String(req.url || '').split('?')[0];
    if (u === '/v1/models') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-memory', object: 'model' }] })); return; }
    if (u !== '/v1/chat/completions') { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"unknown"}}'); return; }
    let j = null; try { j = JSON.parse(body || '{}'); } catch (_) {}
    mockCalls.push(j);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: 'chatcmpl-mock-memory', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: 'mock-memory',
      choices: [{ index: 0, message: { role: 'assistant', content: '记忆注入演练完成' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
    }));
  });
});
await new Promise((r) => mockServer.listen(0, '127.0.0.1', () => { mockPort = mockServer.address().port; r(); }));
console.log('mock server on 127.0.0.1:' + mockPort);

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-33-backup.json'), JSON.stringify(S));

// 造 7 条全局记忆（ts 递增），验证 6 条上限 + 最近优先
const now = Date.now();
const mems = Array.from({ length: 7 }, (_, i) => ({ id: 'm33' + i, title: 'S1记忆' + (i + 1), body: '正文' + (i + 1), tags: ['s1'], sid: '', ts: now + i }));
await ev(`(()=>{localStorage.setItem('pc.memory',JSON.stringify(${JSON.stringify(mems)}));localStorage.setItem('pc.brain',JSON.stringify({mode:'openai',baseURL:'http://127.0.0.1:${mockPort}/v1',model:'mock-memory'}));localStorage.setItem('pc.joined',JSON.stringify([]));return true})()`);
await reload();

// ---------- A. 最近优先 ----------
const A = JSON.parse(await ev(`(()=>{const l=window.PolyChatDebug.agentMemLine();return JSON.stringify({line:l,has7:l.includes('S1记忆7'),has2:l.includes('S1记忆2'),has1:l.includes('S1记忆1'),order7:l.indexOf('S1记忆7'),order2:l.indexOf('S1记忆2'),count:(l.match(/- S1记忆/g)||[]).length})})()`));
check('agentMemLine 取最近 6 条（含 S1记忆7，排除最旧 S1记忆1）', A.has7 && A.has2 && !A.has1 && A.count === 6, JSON.stringify({ has7: A.has7, has2: A.has2, has1: A.has1, count: A.count }));
check('注入顺序为最近优先（S1记忆7 在 S1记忆2 之前）', A.order7 >= 0 && A.order2 >= 0 && A.order7 < A.order2, JSON.stringify({ o7: A.order7, o2: A.order2 }));

// ---------- B. 手动/自动去重 ----------
const B = JSON.parse(await ev(`(()=>{const l=window.PolyChatDebug.agentMemLine('【记忆 · S1记忆6】\\n手动注入正文');return JSON.stringify({line:l,has6:l.includes('S1记忆6'),has7:l.includes('S1记忆7'),count:(l.match(/- S1记忆/g)||[]).length})})()`));
check('目标框已含【记忆 · S1记忆6】时自动注入跳过同条', !B.has6 && B.has7 && B.count === 5, JSON.stringify({ has6: B.has6, has7: B.has7, count: B.count }));

// ---------- C. AI 后端首轮注入 ----------
await ev(`(()=>{const c=document.querySelector('#hxToggle');if(!c.checked)c.click();const m=document.querySelector('#agMem');if(!m.checked){m.checked=true;m.dispatchEvent(new Event('change',{bubbles:true}));}const a=document.querySelector('#memToggle');if(a&&!a.checked){a.checked=true;a.dispatchEvent(new Event('change',{bubbles:true}));}return true})()`);
const text = '记忆注入演练（AI 后端）';
check('真实点击发送 AI 演练', await sendUi(text));
check('AI Harness 收敛到终答', await waitFor(chainIdleFor(text), 30000, 300));
const C = JSON.parse(await ev(`(()=>{const r=${lastRound};const sys=((r.hxAI||{}).brain||{}).messages?((r.hxAI.brain.messages||[]).find(m=>m.role==='system')||{}).content||'':'';return JSON.stringify({sys:sys,body:(r.replies.brain||{}).text||'',u:(r.hxAI&&r.hxAI.brain&&r.hxAI.brain.messages||[]).filter(m=>m.role==='user').length,steps:(r.hx.brain||[]).map(s=>({k:s.k,text:s.text||''}))})})()`));
const allSys = mockCalls.map((c) => (((c || {}).messages || []).find((m) => m.role === 'system') || {}).content || '');
const hitCount = allSys.filter((s) => s.includes('【记忆库 · 关联记忆】')).length;
check('AI 首轮 system 含记忆段落与最近条目', C.sys.includes('【记忆库 · 关联记忆】') && C.sys.includes('S1记忆7') && C.sys.includes('背景资料'), C.sys.slice(0, 120));
check('步骤轨显示本轮注入清单', C.steps[0] && C.steps[0].k === 'mem' && /注入记忆 6 条/.test(C.steps[0].text) && /S1记忆7/.test(C.steps[0].text), JSON.stringify(C.steps[0]));
check('记忆只注入一次（每次请求的 system 至多一份）', hitCount === 1, 'hit=' + hitCount + ' calls=' + mockCalls.length);
check('AI 终答正常且 user 消息只有目标', /记忆注入演练完成/.test(C.body) && C.u === 1, JSON.stringify({ body: C.body, user: C.u }));

// ---------- D. 关闭开关后不注入 ----------
await ev(`(()=>{const m=document.querySelector('#agMem');m.checked=false;m.dispatchEvent(new Event('change',{bubbles:true}));const a=document.querySelector('#memToggle');if(a){a.checked=false;a.dispatchEvent(new Event('change',{bubbles:true}));}return true})()`);
const text2 = '记忆关闭演练（AI 后端）';
check('关闭记忆开关后再次发送', await sendUi(text2));
check('关闭后 AI Harness 收敛', await waitFor(chainIdleFor(text2), 30000, 300));
const lastSys = (((mockCalls[mockCalls.length - 1] || {}).messages || []).find((m) => m.role === 'system') || {}).content || '';
check('未勾选「注入关联记忆」时 system 不含记忆段落', lastSys.length > 0 && !lastSys.includes('【记忆库 · 关联记忆】'), lastSys.slice(0, 100));

// ---------- E. 配额失败可见，草稿保留 ----------
const memBefore = await ev(`JSON.parse(localStorage.getItem('pc.memory')||'[]').length`);
await ev(`window.__s1SetItem = Storage.prototype.setItem; Storage.prototype.setItem = function(k,v){ if(k==='pc.memory') throw new Error('QuotaExceededError'); return window.__s1SetItem.call(this,k,v); }; true`);
await ev(`document.querySelector('#memoryBtn').click(); true`);
await waitFor(`!document.querySelector('#memoryScrim').hidden`, 5000);
await ev(`document.querySelector('#memNew').click(); true`);
await ev(`(()=>{const t=document.querySelector('#memTitle');t.value='S1配额草稿';t.dispatchEvent(new Event('input',{bubbles:true}));const b=document.querySelector('#memBody');b.value='配额失败时不应落盘';b.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
await ev(`document.querySelector('#memSave').click(); true`);
await sleep(300);
const E = JSON.parse(await ev(`(()=>{const stored=JSON.parse(localStorage.getItem('pc.memory')||'[]');const toast=[...document.querySelectorAll('#toastZone .toast')].pop();const it=[...document.querySelectorAll('#memList .mem-item')].find(x=>x.textContent.includes('S1配额草稿'));return JSON.stringify({stored:stored.length,has:stored.some(m=>m.title==='S1配额草稿'),draft:!!it&&/草稿/.test(it.textContent),toast:(toast&&toast.textContent)||''})})()`));
check('localStorage 写入失败时提示未保存', /未保存/.test(E.toast) && E.stored === memBefore && !E.has, JSON.stringify({ toast: E.toast, stored: E.stored, before: memBefore }));
check('配额失败后草稿保留在列表', E.draft === true);
await ev(`Storage.prototype.setItem = window.__s1SetItem; true`);
await ev(`document.querySelector('#memSave').click(); true`);
await sleep(300);
check('恢复存储后重试保存成功', await ev(`JSON.parse(localStorage.getItem('pc.memory')||'[]').some(m=>m.title==='S1配额草稿')`));
await ev(`document.querySelector('#memoryClose').click(); true`);

// ---------- 还原 ----------
await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
console.log('--- result: ' + pass + ' pass / ' + fail + ' fail ---');
if (errs.length) console.log('runtime errors: ' + errs.slice(0, 3).join(' | '));
mockServer.close();
process.exit(fail ? 1 : 0);