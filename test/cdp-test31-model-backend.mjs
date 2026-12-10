// 套件 31（todo-003 / FR-3 + FR-4 + FR-6）：Harness 模型后端抽象端到端 —— 进程内 mock OpenAI 兼容 server（零付费零真实发送）
//   ① 后端注册表/基类/归一化 ② 探测灯（可用绿/不可用灰不报错） ③ Key 进主进程保险箱（localStorage 无明文）
//   ④ 原生 tool_calls 全链路：fs.list→fs.read→fs.write(批准)→shell.exec→final，批准闸门/撤销/记账不变
//   ⑤ WebProtocol 回归（切回网页协议步序正常） ⑥ 后端不可达自动回退网页协议 ⑦ FR-6 memory_search/memory_write（MCP 同鉴权）
// 安全约束：joined 临时 ['demo']；mock 只监听 127.0.0.1 随机端口；pc.* 全量快照/回写；演练文件撤销清理。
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
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(1000); };
const realClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
  if (!r || r.w < 2 || r.h < 2) return false;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};
const fxClick = async (sel) => { await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return false;const d=el.closest('details');if(d&&!d.open){const s=d.querySelector('summary');if(s)s.click();}el.scrollIntoView({block:'center',behavior:'instant'});return !!el})()`); await sleep(250); return realClick(sel); };
const shot = async (n) => { for (let i = 0; i < 4; i++) { try { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.resolve('test/shots', n + '.png'), Buffer.from(r.data, 'base64')); return; } catch (_) {} await sleep(800); } };
const lastRound = `(()=>{const h=window.PolyChatDebug.getHistory();return h[h.length-1]})()`;
const chainIdleFor = (text) => `(()=>{const r=${lastRound};if(!r||r.prompt!==${JSON.stringify(text)}||!r.hx||!r.replies.demo||r.replies.demo.status!=='done')return false;const s=r.hx.demo||[];const l=s[s.length-1];return !!l&&['final','cap','stop','plain','error'].indexOf(l.k)>=0&&window.PolyChatDebug.getHxActive().length===0})()`;
const sendUi = async (text) => {
  await ev(`(()=>{const i=document.querySelector('#promptInput');i.value=${JSON.stringify(text)};i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  await sleep(200);
  return realClick('#sendBtn');
};

// ---------- 进程内 mock OpenAI 兼容 server（随机端口，CORS 放行渲染进程 fetch） ----------
const mockCalls = [];
let mockPort = 0; let mockKeySeen = '';
function mj(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization,content-type', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' }); res.end(JSON.stringify(obj)); }
const mockServer = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization,content-type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
    const u = String(req.url || '').split('?')[0];
    if (u === '/v1/models') { mockKeySeen = String(req.headers.authorization || ''); return mj(res, 200, { object: 'list', data: [{ id: 'mock-brain', object: 'model' }] }); }
    if (u !== '/v1/chat/completions') return mj(res, 404, { error: { message: 'unknown' } });
    let j = null; try { j = JSON.parse(body || '{}'); } catch (_) {}
    mockCalls.push(j);
    const toolN = ((j && j.messages) || []).filter((m) => m.role === 'tool').length;
    const mk = (name, args) => ({ content: '', tool_calls: [{ id: 'call_' + toolN + '_' + name, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
    let msg;
    if (toolN === 0) msg = mk('fs_list', { path: '.' });
    else if (toolN === 1) msg = mk('fs_read', { path: 'polychat/package.json', max_bytes: 200 });
    else if (toolN === 2) msg = mk('fs_write', { path: 'polychat/test/ai-brain-demo.txt', content: 'AI 大脑演练产物 ' + Date.now() });
    else if (toolN === 3) msg = mk('shell_exec', { cmd: 'node --version' });
    else msg = { content: '原生 tool_calls 演练完成：已列目录、读文件、写文件并执行命令。' };
    mj(res, 200, { id: 'chatcmpl-mock', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: (j && j.model) || 'mock', choices: [{ index: 0, message: Object.assign({ role: 'assistant' }, msg), finish_reason: msg.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  });
});
await new Promise((r) => mockServer.listen(0, '127.0.0.1', () => { mockPort = mockServer.address().port; r(); }));
console.log('mock server on 127.0.0.1:' + mockPort);

await connectCDP();
// 批前硬重载：确保加载最新 src（backend.js 为新增文件）
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
// 独立新 profile 首次运行时 pc.joined 可能尚不存在；补一个空数组，避免还原后 hydrate
// 把测试期间写穿的 profile.vault 又灌回 localStorage，导致还原断言假失败。
await ev(`if(localStorage.getItem('pc.joined')===null)localStorage.setItem('pc.joined',JSON.stringify([]));true`);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-31-backup.json'), JSON.stringify(S));
const st0 = JSON.parse(await ev(`window.polychat.mcpStatus().then(s=>JSON.stringify(s))`));
await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));true`);
await reload();
check('演示站点已连接就绪', await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('demo-site')`, 20000));
await sleep(1200);

// ---------- A. 静态面：注册表/基类/归一化/UI 就位 ----------
const A = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;
const curRaw=localStorage.getItem('pc.brain');
localStorage.removeItem('pc.brain');
const defId=D.activeBrainBackend().id;
if(curRaw===null)localStorage.removeItem('pc.brain');else localStorage.setItem('pc.brain',curRaw);
return JSON.stringify({
registry:D.getBrainBackends(), norm1:D.brainNormBase('127.0.0.1:11434'), norm2:D.brainNormBase('http://x/v1/'), norm3:D.brainNormBase(''),
cfg:D.brainCfg(), inst:D.activeBrainBackend() instanceof D.ModelBackend, instId:D.activeBrainBackend().id, defId,
schemas:D.brainToolSchemas().map(t=>t.function.name), ui:!!document.querySelector('#brainModeSel')&&!!document.querySelector('#brainChip')&&!!document.querySelector('#brainDotOllama')&&!!document.querySelector('#brainPill')})})()`));
check('后端注册表含 web/openai，基类继承成立，缺省回退 web（尊重用户当前配置）', A.registry.join(',') === 'web,openai' && A.inst === true && A.defId === 'web' && A.instId === A.cfg.mode, JSON.stringify({ r: A.registry, id: A.instId, def: A.defId, mode: A.cfg.mode }));
check('baseURL 归一化（补 scheme / 补 /v1 / 空串）', A.norm1 === 'http://127.0.0.1:11434/v1' && A.norm2 === 'http://x/v1' && A.norm3 === '', JSON.stringify([A.norm1, A.norm2]));
check('工具 schema 七件套（fs 四项 + sys.info + memory 两工具）', A.schemas.join(',') === 'sys_info,fs_list,fs_read,fs_write,shell_exec,memory_search,memory_write', A.schemas.join(','));
check('大脑后端 UI 就位（模式选择/胶囊/探测灯/pill）', A.ui === true);

// ---------- B. 探测：只测本机 Ollama；mock 可用=绿，失败不报错 ----------
await ev(`localStorage.setItem('pc.brainProbePorts',JSON.stringify({ollama:${mockPort}}));true`);
await ev(`window.PolyChatDebug.brainProbeAndPaint()`);
const B = JSON.parse(await ev(`(()=>JSON.stringify({o:document.querySelector('#brainDotOllama').className,pc:window.PolyChatDebug.getBrainProbeCache(),hermesDot:!!document.querySelector('#brainDotHermes'),stat:(document.querySelector('#acctStatOllama .acct-stat-v')||{}).textContent||''}))()`));
check('探测：mock(Ollama) 绿；Hermes 探测已移除；状态卡同步', B.o.includes('ok') && !B.o.includes('bad') && B.pc.ollama.ok === true && B.hermesDot === false && B.stat === '已连接', JSON.stringify({ o: B.o, h: B.hermesDot, stat: B.stat }));

// ---------- C. Key 保险箱：UI 保存 → vault 回读；localStorage 无明文 ----------
await realClick('#acctBtn');
await waitFor(`!document.querySelector('#acctScrim').hidden`, 5000);
await ev(`(()=>{const d=document.querySelector('#acctCardBrain');if(d)d.open=true;const a=document.querySelector('.brain-adv');if(a)a.open=true;return true})()`);
await sleep(300);
await ev(`(()=>{const k=document.querySelector('#brainKey');k.value='sk-suite31-secret-7f3a';k.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
check('真实点击「保存」Key', await fxClick('#brainKeySave'));
const C1 = await ev(`window.polychat.brainKeyGet().then(r=>r.key)`);
const C2 = await ev(`(()=>{let hit='';for(let i=0;i<localStorage.length;i++){const v=localStorage.getItem(localStorage.key(i));if(String(v).includes('sk-suite31-secret-7f3a'))hit=localStorage.key(i);}return hit})()`);
check('Key 已进主进程保险箱且回读一致', C1 === 'sk-suite31-secret-7f3a');
check('localStorage 无 Key 明文', C2 === '', C2);
await ev(`window.polychat.brainKeyClear().then(r=>r.ok)`);
check('清除后回读为空', (await ev(`window.polychat.brainKeyGet().then(r=>r.key)`)) === '');
await ev(`document.querySelector('#acctScrim').hidden=true`);   // 关弹窗，后续要真实点击合成栏

// ---------- D. 原生 tool_calls 全链路（mock 脚本） ----------
// 记忆注入由套件 33 专项覆盖；这里关闭记忆开关，保持后端步序断言不受其它套件状态影响。
await ev(`(()=>{const m=document.querySelector('#agMem');if(m.checked){m.checked=false;m.dispatchEvent(new Event('change',{bubbles:true}));}return true})()`);
await ev(`(()=>{const c=document.querySelector('#hxToggle');if(!c.checked)c.click();return c.checked})()`);
await ev(`(()=>{const s=document.querySelector('#brainModeSel');s.value='openai';s.dispatchEvent(new Event('change'));const b=document.querySelector('#brainBase');b.value='http://127.0.0.1:${mockPort}/v1';b.dispatchEvent(new Event('change'));const m=document.querySelector('#brainModel');m.value='mock-brain';m.dispatchEvent(new Event('change'));return true})()`);
check('AI 后端配置已写入 store 且胶囊明示', await ev(`(()=>{const c=window.PolyChatDebug.brainCfg();return c.mode==='openai'&&c.baseURL.includes(':${mockPort}')&&c.model==='mock-brain'&&document.querySelector('#brainChipLabel').textContent==='mock-brain'})()`));
const dText = 'AI大脑演练（原生 tool_calls）';
check('真实点击发送 AI 演练', await sendUi(dText));
check('AI 循环弹出批准闸门（fs.write）', await waitFor(`!!document.querySelector('.round:last-child .hx-steps [data-hxperm="yes"]')`, 60000, 400));
await shot('126-brain-ai-pending');
check('真实点击「批准」', await fxClick('.round:last-child .hx-steps [data-hxperm="yes"]'));
check('AI 循环收敛到终答', await waitFor(chainIdleFor(dText), 90000, 500));
const D = JSON.parse(await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;return JSON.stringify({ks:s.map(x=>x.k),tools:s.filter(x=>x.tool).map(x=>x.tool),perms:s.filter(x=>x.tool).map(x=>x.perm),repairs:s.filter(x=>x.k==='repair').length,body:r.replies.demo.text,brain:r.brain,aiMsgs:((r.hxAI||{}).demo||{}).messages?((r.hxAI.demo).messages.length):0,head:(document.querySelector('.round:last-child .hx-head .hx-sub')||{}).textContent||'',act:window.PolyChatDebug.getActivity().filter(a=>a.label==='Harness 循环').map(a=>a.state)})})()`));
check('步骤轨 = 4 工具 + 阶段分隔 + 终答（零协议修复）', D.ks.join(',') === 'tool,tool,tool,tool,phase,final' && D.repairs === 0, JSON.stringify(D.ks));
check('批准语义不变：只读自动、fs.write 走真实批准', D.tools.join(',') === 'fs.list,fs.read,fs.write,shell.exec' && D.perms.join(',') === 'auto,auto,approved,auto', JSON.stringify(D.perms));
check('终答来自原生后端（无协议 JSON 上屏）', D.body.includes('原生 tool_calls 演练完成'), D.body.slice(0, 60));
check('round.brain 持久化 AI 后端（模型/地址）', D.brain && D.brain.mode === 'openai' && D.brain.model === 'mock-brain' && D.brain.baseURL.includes(':' + mockPort));
check('AI 会话消息持久化（system+user+tool_calls+tool 结果）', D.aiMsgs >= 8, String(D.aiMsgs));
check('头部阶段 2/3、4/12 步 + 终态 ok', D.head.includes('阶段 2/3') && D.head.includes('4/12 步') && D.act.includes('ok'), JSON.stringify({ head: D.head, act: D.act }));
check('mock 收到原生 tools 定义且 tool 结果回填', mockCalls.length >= 5 && mockCalls[0].tools.length >= 5 && mockCalls[mockCalls.length - 1].messages.some((m) => m.role === 'tool'), 'calls=' + mockCalls.length);
check('演练文件已落盘', await ev(`window.polychat.harness.read({path:'polychat/test/ai-brain-demo.txt'}).then(r=>r.ok)`));
check('真实点击「撤销写入」清理演练文件', await fxClick('.round:last-child .hx-steps [data-hxundo]'));
check('撤销后文件消失', await ev(`window.polychat.harness.read({path:'polychat/test/ai-brain-demo.txt'}).then(r=>r.ok===false)`));
await shot('127-brain-ai-done');

// ---------- E. WebProtocol 回归：切回网页协议，步序正常 ----------
await ev(`(()=>{const s=document.querySelector('#brainModeSel');s.value='web';s.dispatchEvent(new Event('change'));return true})()`);
const eText = '裂壳回退前置回归（Harness 代码块壳污染）';
check('真实点击发送网页协议回归', await sendUi(eText));
check('网页协议循环收敛（tool→final）', await waitFor(chainIdleFor(eText), 90000, 800));
const E = JSON.parse(await ev(`(()=>{const r=${lastRound};return JSON.stringify({ks:r.hx.demo.map(x=>x.k),brain:r.brain})})()`));
check('WebProtocol 不破坏：tool→final 且 brain.mode=web', E.ks.join(',') === 'tool,final' && (!E.brain || E.brain.mode === 'web'), JSON.stringify({ ks: E.ks, brain: E.brain }));

// ---------- F. 后端不可达 → 自动回退网页协议 ----------
await ev(`(()=>{const s=document.querySelector('#brainModeSel');s.value='openai';s.dispatchEvent(new Event('change'));const b=document.querySelector('#brainBase');b.value='http://127.0.0.1:1/v1';b.dispatchEvent(new Event('change'));return true})()`);
const fText = '裂壳回退演练（Harness 代码块壳污染）';
check('真实点击发送回退演练', await sendUi(fText));
check('不可达后端自动回退并收敛（网页协议）', await waitFor(chainIdleFor(fText), 90000, 800));
const F = JSON.parse(await ev(`(()=>{const r=${lastRound};return JSON.stringify({brain:r.brain,ks:r.hx.demo.map(x=>x.k)})})()`));
check('回退后 round.brain.mode=web 且步骤轨存在', F.brain && F.brain.mode === 'web' && F.ks.length > 0, JSON.stringify(F));

// ---------- G. FR-6：memory_search / memory_write（MCP JSON-RPC，同令牌鉴权） ----------
let mcpSt = JSON.parse(await ev(`window.polychat.mcpStatus().then(s=>JSON.stringify(s))`));
const mcpWasOff = !mcpSt.enabled;
if (mcpWasOff) { await ev(`window.polychat.mcpEnable(true)`); await waitFor(`window.polychat.mcpStatus().then(s=>s.running&&s.port>0)`, 15000); }
mcpSt = JSON.parse(await ev(`window.polychat.mcpStatus().then(s=>JSON.stringify(s))`));
const PORT = mcpSt.port, TOKEN = mcpSt.token;
const rpc = async (auth, body) => {
  const r = await fetch('http://127.0.0.1:' + PORT + '/mcp', { method: 'POST', headers: { Authorization: auth || ('Bearer ' + TOKEN), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const wr = await rpc(null, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_write', arguments: { text: '套件31记忆夹具：模型后端抽象与探测降级已落地。', tags: ['suite31', 'm3'] } } });
const wrBody = JSON.parse(wr.json.result.content[0].text);
check('memory_write 写入成功（返回 id/title/total）', wr.status === 200 && wr.json.result.isError === false && /^m/.test(wrBody.id) && (wrBody.tags || []).includes('suite31') && wrBody.total >= 1, JSON.stringify(wrBody));
const sr = await rpc(null, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memory_search', arguments: { query: '套件31记忆夹具' } } });
const srBody = JSON.parse(sr.json.result.content[0].text);
check('memory_search 命中（与记忆库 UI 同源落库）', srBody.total >= 1 && srBody.items[0].body.includes('套件31记忆夹具'), JSON.stringify({ total: srBody.total }));
const miss = await rpc(null, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'memory_search', arguments: { query: '绝不可能出现的检索词XYZQ' } } });
check('memory_search 未命中返回空列表（不报错）', JSON.parse(miss.json.result.content[0].text).total === 0);
const bad = await rpc(null, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'memory_write', arguments: {} } });
check('memory_write 缺 text → isError 结构化错误', bad.json.result.isError === true);
const noauth = await rpc('Bearer wrong', { jsonrpc: '2.0', id: 5, method: 'tools/list' });
check('记忆工具与 MCP 同鉴权（错令牌 401）', noauth.status === 401);
check('记忆落库到 pc.memory（UI 同源）', await ev(`localStorage.getItem('pc.memory')?localStorage.getItem('pc.memory').includes('套件31记忆夹具'):false`));
if (mcpWasOff) { await ev(`window.polychat.mcpEnable(false)`); await sleep(600); }

// ---------- H. 还原 ----------
await ev(`window.polychat.brainKeyClear().catch(()=>{})`);
await ev(`(()=>{const S=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(S).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
const R = JSON.parse(await ev(`(()=>JSON.stringify({joined:localStorage.getItem('pc.joined'),brain:localStorage.getItem('pc.brain'),probe:localStorage.getItem('pc.brainProbePorts'),settings:localStorage.getItem('pc.settings')}))()`));
const s1 = JSON.parse(R.settings || '{}'), s2 = JSON.parse(S['pc.settings'] || '{}');
const setEq = ['ctx', 'timeout', 'mode', 'hx'].every((k) => String(s1[k]) === String(s2[k]));
check('还原后 joined/brain/探测覆盖/设置与快照一致', String(R.joined) === String(S['pc.joined'] || 'null') && String(R.brain) === String(S['pc.brain'] || 'null') && String(R.probe) === String(S['pc.brainProbePorts'] || 'null') && setEq, JSON.stringify({ R }));
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
mockServer.close();
setTimeout(() => process.exit(fail ? 1 : 0), 300);
