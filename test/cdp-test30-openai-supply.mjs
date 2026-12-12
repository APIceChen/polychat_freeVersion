// 套件 30（todo-002 / FR-2 + FR-2a）：网页供给 OpenAI 兼容端点端到端 —— demo-only
//   ① UI 供给开关 + /v1 端点/curl 示例上屏 ② /v1/models 与 chat.completion 结构、OpenAI error 形
//   ③ stream:true SSE 真流式（事件序列+[DONE]+usage；缓存命中走快速回放）/ 未知 model 400 / 缺 user 400 ④ 缓存 24h：HIT 不计数 ⑤ pc.supplyCap 配额 429+Retry-After
//   ⑥ 禁言夹具 429+Retry-After ⑦ pc.queueCapMs 夹具 504（在飞 MCP 轮占 sending）⑧ MCP 关而供给开 → /mcp 503
//   ⑨ 令牌轮换即时生效 ⑩ FR-2a：banCalls 来源桶 + banForensics 落盘 docs/ban-forensics/*.md + pc.banLog。
//   ⑪ K 段客户端报文回放：OpenCode 形态（system+tools 容忍）/ run 双调 / Hermes 形态 / 并发串行 / 缓存流式一致。
// 安全约束：joined 临时 ['demo']；pc.* 全量快照/回写；夹具文件即删；结束恢复 MCP/供给原始开关态。
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
fs.mkdirSync(SHOTS, { recursive: true });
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
const shot = async (n) => { for (let i = 0; i < 4; i++) { for (const opt of [{ format: 'png' }, { format: 'png', captureBeyondViewport: true }]) { try { const r = await send('Page.captureScreenshot', opt); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); return; } catch (_) {} } await sleep(800); } console.log('SHOT MISS ' + n); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const waitFor = async (expr, ms = 15000, step = 400) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(1200); };
const mcpStatus = () => ev(`window.polychat.mcpStatus().then((s)=>JSON.stringify(s))`).then((j) => JSON.parse(j));
const setSupply = (on) => ev(`(()=>{const c=document.querySelector('#mcpSupplyCb');c.checked=${on};c.dispatchEvent(new Event('change'));return true})()`);
let rid = 200;
const http = async (port, method, u, auth, bodyObj) => {
  const headers = {};
  if (auth) headers.Authorization = 'Bearer ' + auth;
  if (bodyObj !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch('http://127.0.0.1:' + port + u, { method, headers, body: bodyObj === undefined ? undefined : JSON.stringify(bodyObj) });
  let json = null; try { json = await res.json(); } catch (_) {}
  return { status: res.status, json, headers: Object.fromEntries(res.headers.entries()) };
};
let PORT = 0, TOKEN = '';
const comp = async (messages, extra, token) => http(PORT, 'POST', '/v1/chat/completions', token || TOKEN, { model: 'polychat-web', messages, ...(extra || {}) });

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
const st0 = await mcpStatus();
check('主进程已支持 supply 开关位（status.supply 字段）', typeof st0.supply === 'boolean' && typeof st0.v1_url === 'string', JSON.stringify({ enabled: st0.enabled, supply: st0.supply }));
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-30-backup.json'), JSON.stringify(S));
await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));true`);
await reload();
check('演示站点已连接就绪', await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('demo-site')`, 20000));
await sleep(1500);

// ---------- A. UI 开启供给端点 ----------
await ev(`document.querySelector('#acctScrim').hidden=false;true`);
await waitFor(`!!document.querySelector('#mcpSupplyCb')`, 5000);
await setSupply(true);
const runOk = await waitFor(`window.polychat.mcpStatus().then((s)=>s.running&&s.port>0)`, 15000, 500);
const st1 = await mcpStatus();
PORT = st1.port; TOKEN = st1.token;
check('供给开关启动服务并绑定端口', runOk && [17322, 17323, 17324, 17325, 17326].includes(PORT), 'port=' + PORT);
const v1u = await ev(`document.querySelector('#mcpV1Url').textContent`);
const v1ex = await ev(`document.querySelector('#mcpV1Example').textContent`);
check('/v1 端点与 curl 示例上屏', v1u === 'http://127.0.0.1:' + PORT + '/v1' && v1ex.includes('chat/completions') && v1ex.includes('Bearer ' + TOKEN), v1u);
await shot('125-supply-ui-panel');

// ---------- B. 协议结构与错误形 ----------
const m1 = await http(PORT, 'GET', '/v1/models', TOKEN);
check('GET /v1/models → list/polychat-web', m1.status === 200 && m1.json.object === 'list' && m1.json.data[0].id === 'polychat-web', JSON.stringify(m1.json && m1.json.data));
const st400 = await comp([{ role: 'user', content: '流式测试' }], { stream: true });
check('stream:true → SSE 流式 200（真流式/缓存回放，OpenCode/Hermes 实盘验证后转正）', st400.status === 200, String(st400.status));
const sse = await (async () => {
  const r = await fetch('http://127.0.0.1:' + PORT + '/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'polychat-web', stream: true, stream_options: { include_usage: true }, messages: [{ role: 'user', content: 'SSE夹具 ' + Date.now() + '：用一个词回答——天空的颜色' }] }) });
  const rd = r.body.getReader(); const td = new TextDecoder(); let raw = '';
  for (;;) { const d = await rd.read(); if (d.done) break; raw += td.decode(d.value, { stream: true }); }
  return { status: r.status, ct: r.headers.get('content-type'), cache: r.headers.get('x-polychat-cache'), raw };
})();
const evs = sse.raw.split('\n\n').filter((x) => x.startsWith('data: '));
const deltas = evs.map((x) => { try { const j = JSON.parse(x.slice(6)); return (j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content) || ''; } catch (_) { return ''; } }).join('');
check('SSE 事件序列：role delta→内容分片→finish stop→usage→[DONE]，重组非空', evs.length >= 4 && evs[evs.length - 1] === 'data: [DONE]' && deltas.length > 0 && evs.some((x) => x.includes('"usage"')) && evs.some((x) => /"finish_reason":"stop"/.test(x)) && /text\/event-stream/.test(sse.ct || ''), 'ev=' + evs.length + ' len=' + deltas.length);
const mo400 = await comp([{ role: 'user', content: 'x' }], { model: 'gpt-9' });
check('未知 model → 400 明示仅 polychat-web', mo400.status === 400 && /polychat-web/.test(mo400.json.error.message));
const nu400 = await comp([{ role: 'assistant', content: '没有 user' }]);
check('缺 user 文本 → 400', nu400.status === 400 && /user/.test(nu400.json.error.message));
const noauth = await http(PORT, 'GET', '/v1/models', null);
check('无令牌 → 401 authentication_error（OpenAI error 形）', noauth.status === 401 && noauth.json.error.type === 'authentication_error' && noauth.json.error.code === 'invalid_api_key');

// ---------- C. 正常补全 + 缓存 ----------
const qC = '套件30 供给端点验证 ' + Date.now() + '：请简短回答。';
const c1 = await comp([{ role: 'user', content: qC }]);
const msg1 = (((c1.json || {}).choices || [])[0] || {}).message || {};
check('chat.completion 结构完整（choices/usage/finish_reason）', c1.status === 200 && c1.json.object === 'chat.completion' && c1.json.model === 'polychat-web' && /DemoMind/.test(msg1.content || '') && c1.json.usage.total_tokens > 0 && String(c1.json.id).startsWith('chatcmpl-polychat-'), JSON.stringify({ st: c1.status, len: (msg1.content || '').length }));
check('响应头 MISS + site=demo', c1.headers['x-polychat-cache'] === 'MISS' && c1.headers['x-polychat-site'] === 'demo', JSON.stringify({ c: c1.headers['x-polychat-cache'], s: c1.headers['x-polychat-site'] }));
const dailyBefore = await ev(`JSON.stringify({pace:(JSON.parse(localStorage.getItem('pc.paceDaily')||'{}').counts||{}).demo||0,supply:(JSON.parse(localStorage.getItem('pc.supplyDaily')||'{}').n||0)})`);
const c2 = await comp([{ role: 'user', content: qC }]);
const dailyAfter = await ev(`JSON.stringify({pace:(JSON.parse(localStorage.getItem('pc.paceDaily')||'{}').counts||{}).demo||0,supply:(JSON.parse(localStorage.getItem('pc.supplyDaily')||'{}').n||0)})`);
check('缓存命中：HIT 头 + 同 body + 不计数（决议配套）', c2.headers['x-polychat-cache'] === 'HIT' && c2.json.id === c1.json.id && dailyBefore === dailyAfter, dailyBefore + ' → ' + dailyAfter);

// ---------- D. 配额 429（pc.supplyCap 夹具） ----------
await ev(`localStorage.setItem('pc.supplyCap','0');true`);
const q429 = await comp([{ role: 'user', content: '配额夹具：' + Date.now() }]);
check('supplyCap=0 → 429 + Retry-After（到零点）', q429.status === 429 && q429.json.error.type === 'rate_limit_error' && Number(q429.headers['retry-after']) > 0, 'ra=' + q429.headers['retry-after']);
await ev(`localStorage.removeItem('pc.supplyCap');true`);
const qBack = await comp([{ role: 'user', content: '配额解除复测：' + Date.now() }]);
check('解除配额后立即恢复 200（默认不封顶）', qBack.status === 200);

// ---------- E. 禁言夹具 429 ----------
await ev(`(()=>{const r=JSON.parse(localStorage.getItem('pc.restrict')||'{}');r.demo={until:Date.now()+120000,hit:'套件30禁言夹具',ts:Date.now(),clean:0};localStorage.setItem('pc.restrict',JSON.stringify(r));window.PolyChatDebug.restrictRefresh();return true})()`);
const r429 = await comp([{ role: 'user', content: '禁言夹具：' + Date.now() }]);
check('全候选禁言 → 429 + Retry-After≤120', r429.status === 429 && Number(r429.headers['retry-after']) > 0 && Number(r429.headers['retry-after']) <= 120, 'ra=' + r429.headers['retry-after'] + ' ' + r429.json.error.message);
await ev(`(()=>{localStorage.setItem('pc.restrict','{}');window.PolyChatDebug.restrictRefresh();return true})()`);

// ---------- F. MCP 关而供给开：/mcp 路由 503 ----------
if (!st0.enabled) {
  const mcpOff = await http(PORT, 'POST', '/mcp', TOKEN, { jsonrpc: '2.0', id: ++rid, method: 'ping' });
  check('MCP 未启用时 /mcp → 503 明示（供给不受影响）', mcpOff.status === 503 && mcpOff.json.error.code === -32000, JSON.stringify(mcpOff.json && mcpOff.json.error));
} else { console.log('skipped-env: 用户 MCP 开关为开，跳过 /mcp 503 检查'); }

// ---------- G. 排队 504（pc.queueCapMs 夹具 + 调试钩子占住 sending，确定性竞态免疫） ----------
await ev(`localStorage.setItem('pc.queueCapMs','2000');true`);
await ev(`window.PolyChatDebug.mcpSetBusy(true)`);
check('钩子占用后 aggregate_busy 可见', await waitFor(`window.PolyChatDebug.mcpSiteStatus().aggregate_busy===true`, 8000, 300));
const g504 = await comp([{ role: 'user', content: '排队夹具：' + Date.now() }]);
check('排队超 queueCapMs → 504 timeout_error（交互优先语义）', g504.status === 504 && g504.json.error.type === 'timeout_error', g504.status + ' ' + JSON.stringify(g504.json && g504.json.error));
await ev(`window.PolyChatDebug.mcpSetBusy(false)`);
await ev(`localStorage.removeItem('pc.queueCapMs');true`);

// G2. 真实 MCP 轮端到端（供 I 段 mcp:aggregate 取证桶）：开 MCP → tools/call aggregate_ask
await ev(`(()=>{const c=document.querySelector('#mcpEnableCb');c.checked=true;c.dispatchEvent(new Event('change'));return true})()`);
check('MCP 路由随供给同端口开启', await waitFor(`(async()=>{const r=await window.polychat.mcpStatus();return r.enabled&&r.running&&r.port>0})()`, 15000, 400));
const infl = await http(PORT, 'POST', '/mcp', TOKEN, { jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name: 'aggregate_ask', arguments: { question: '排队夹具（demo生图）', sites: ['demo'], timeout_ms: 60000 } } });
check('在飞 MCP 轮正常完成（isError false，回复+图片齐）', infl.json && infl.json.result && infl.json.result.isError === false, JSON.stringify(infl.json && (infl.json.error || (infl.json.result || {}).isError)));
if (!st0.enabled) { await ev(`(()=>{const c=document.querySelector('#mcpEnableCb');c.checked=false;c.dispatchEvent(new Event('change'));return true})()`); await sleep(800); }

// ---------- H. 令牌轮换即时生效（供给路由同样鉴权） ----------
const oldTok = TOKEN;
await ev(`window.polychat.mcpRotate().then((r)=>r.ok)`);
const st2 = await mcpStatus();
TOKEN = st2.token;
const oldHit = await http(PORT, 'GET', '/v1/models', oldTok);
const newHit = await http(PORT, 'GET', '/v1/models', TOKEN);
check('轮换后旧令牌 401、新令牌 200（/v1 同令牌体系）', oldHit.status === 401 && newHit.status === 200);

// ---------- I. FR-2a 封禁复盘取证 ----------
const bc = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getBanCalls())`));
const srcs = Array.from(new Set(bc.map((x) => x.src)));
check('取证账本 banCalls：supply/mcp:aggregate 桶均有记录', bc.length > 0 && srcs.includes('supply') && srcs.includes('mcp:aggregate'), srcs.join(','));
check('banCalls 含请求指纹（≤60 字 sig）', bc.every((x) => typeof x.sig === 'string' && x.sig.length <= 60 && typeof x.ts === 'number'));
const fr = JSON.parse(await ev(`window.PolyChatDebug.banForensics('demo','套件30夹具',Date.now()+100000).then((r)=>JSON.stringify(r))`));
check('banForensics 触发成功并落盘 docs/ban-forensics/', fr.ok === true && !!fr.event.file, JSON.stringify({ file: fr.event && fr.event.file }));
const fpath = path.resolve('docs', fr.event.file.replace(/^polychat\/docs\//, '').replace(/^\.\.\//, ''));
const realPath = path.resolve(fr.event.file.startsWith('polychat/') ? fr.event.file : 'polychat/' + fr.event.file);
const absPath = path.resolve('..', fr.event.file);
const found = [fpath, realPath, absPath].map((p) => fs.existsSync(p) ? p : null).find(Boolean);
check('画像文件真实存在（harnessRoot 沙箱内）', !!found, String(found));
if (found) {
  const md = fs.readFileSync(found, 'utf8');
  check('画像含 24h 来源桶/间隔分布/指纹/决议引注', md.includes('来源桶') && md.includes('supply') && md.includes('相邻调用间隔') && md.includes('请求指纹') && md.includes('以数据换认知'), md.slice(0, 60).replace(/\n/g, ' '));
  fs.rmSync(found);
  check('夹具画像已清理', !fs.existsSync(found));
}
const bl = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getBanLog())`));
check('pc.banLog 事件入册（含 profile 与文件路径）', bl.length >= 1 && bl[bl.length - 1].pid === 'demo' && bl[bl.length - 1].profile && bl[bl.length - 1].profile.total_all > 0, 'events=' + bl.length);

// ---------- K. 真实客户端报文回放（OpenCode/Hermes 线上形态固化，demo-only 零真实站点） ----------
const sseReplay = async (body) => {
  const r = await fetch('http://127.0.0.1:' + PORT + '/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const rd = r.body.getReader(); const td = new TextDecoder(); let raw = '';
  for (;;) { const d = await rd.read(); if (d.done) break; raw += td.decode(d.value, { stream: true }); }
  const evs = raw.split('\n\n').filter((x) => x.startsWith('data: '));
  const text = evs.map((x) => { try { const j = JSON.parse(x.slice(6)); return (j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content) || ''; } catch (_) { return ''; } }).join('');
  const toolDelta = evs.some((x) => { try { const j = JSON.parse(x.slice(6)); const ch = (j.choices || [])[0] || {}; return !!(ch.delta && ch.delta.tool_calls); } catch (_) { return false; } });
  return { status: r.status, cache: r.headers.get('x-polychat-cache'), site: r.headers.get('x-polychat-site'), done: evs[evs.length - 1] === 'data: [DONE]', text, toolDelta };
};
// K1. OpenCode 形态：stream:true + 大 system 提示 + tools/tool_choice/生成参数等无关字段必须被容忍
const k1 = await sseReplay({
  model: 'polychat-web', stream: true, max_tokens: 512, temperature: 0.7, top_p: 0.9,
  messages: [
    { role: 'system', content: 'You are opencode, an agentic CLI coding assistant. Use tools when needed. '.repeat(20) },
    { role: 'user', content: '客户端回放（OpenCode 形态）' + Date.now() + '：一句话打招呼' }
  ],
  tools: [{ type: 'function', function: { name: 'bash', description: 'run a shell command', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } }],
  tool_choice: 'auto'
});
check('OpenCode 形态（system+tools/参数杂项被容忍）SSE 200 文本或 tool_calls 非空', k1.status === 200 && k1.done && (k1.text.length > 0 || k1.toolDelta) && k1.site === 'demo', JSON.stringify({ st: k1.status, len: k1.text.length, tool: k1.toolDelta }));
// K2. opencode run 双调形态：title 小请求 + 主请求（不同 prompt）各自 MISS
const k2a = await comp([{ role: 'user', content: '标题：问候 ' + Date.now() }], { max_tokens: 16 });
const k2b = await comp([{ role: 'user', content: '主请求：一句话自我介绍 ' + Date.now() }]);
check('opencode run 双调（title+主请求）均 200 且各自 MISS', k2a.status === 200 && k2b.status === 200 && k2a.headers['x-polychat-cache'] === 'MISS' && k2b.headers['x-polychat-cache'] === 'MISS');
// K3. Hermes 形态：非流式 + provider 自定义 UA/X-Title 头
const k3 = await (async () => {
  const r = await fetch('http://127.0.0.1:' + PORT + '/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json', 'User-Agent': 'hermes-agent/0.19.0', 'X-Title': 'Hermes' }, body: JSON.stringify({ model: 'polychat-web', messages: [{ role: 'system', content: 'You are Hermes.' }, { role: 'user', content: 'Hermes 形态回放 ' + Date.now() + '：一句话回答' }] }) });
  return { status: r.status, json: await r.json() };
})();
check('Hermes 形态（非流式+UA/X-Title）标准 chat.completion 200', k3.status === 200 && k3.json.object === 'chat.completion' && k3.json.choices[0].message.content.length > 0);
// K4. 并发两路客户端流式调用 → sending 互斥串行化，双双成功不 5xx
const [k4a, k4b] = await Promise.all([
  sseReplay({ model: 'polychat-web', stream: true, messages: [{ role: 'user', content: '并发A ' + Date.now() }] }),
  sseReplay({ model: 'polychat-web', stream: true, messages: [{ role: 'user', content: '并发B ' + Date.now() }] })
]);
check('并发两路流式调用：互斥串行、双双 200 内容非空', k4a.status === 200 && k4b.status === 200 && k4a.text.length > 0 && k4b.text.length > 0, JSON.stringify({ a: k4a.status, b: k4b.status }));
// K5. 同 prompt 缓存 HIT 仍可流式（HIT 头保留 + 内容与非流一致）
const kp = '缓存流式一致性 ' + Date.now();
const k5a = await comp([{ role: 'user', content: kp }]);
const k5b = await sseReplay({ model: 'polychat-web', stream: true, messages: [{ role: 'user', content: kp }] });
check('同 prompt：非流 MISS → 流式 HIT 且内容逐字一致', k5a.status === 200 && k5b.status === 200 && k5b.cache === 'HIT' && k5b.done && k5b.text === (k5a.json.choices[0].message.content || ''), JSON.stringify({ c: k5b.cache, a: (k5a.json.choices[0].message.content || '').length, b: k5b.text.length }));

// ---------- J. 关闭与还原 ----------
await setSupply(false);
await sleep(800);
const st3 = await mcpStatus();
if (st0.enabled) {
  // 用户 MCP 常开：关供给后服务按设计保持监听，/mcp 仍可用
  const still = await http(PORT, 'POST', '/mcp', TOKEN, { jsonrpc: '2.0', id: ++rid, method: 'ping' });
  check('关闭供给后服务保持监听（MCP 常开），/mcp 仍可用', st3.running === true && still.status === 200, JSON.stringify({ running: st3.running, st: still.status }));
} else {
  check('关闭供给后端口释放（MCP 亦未开时）', st3.running === false && st3.port === 0, JSON.stringify({ running: st3.running, port: st3.port }));
}
await setSupply(!!st0.supply);
if (st0.enabled) await ev(`(()=>{const c=document.querySelector('#mcpEnableCb');c.checked=true;c.dispatchEvent(new Event('change'));return true})()`);
await sleep(600);
await ev(`(()=>{const S=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(S).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
const restoredOk = await ev(`(()=>JSON.stringify(JSON.parse(localStorage.getItem('pc.joined')||[]))===${JSON.stringify(S['pc.joined'] || '["demo"]')})()`);
check('还原后 pc.joined 与快照一致', restoredOk);
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
process.exit(fail ? 1 : 0);
