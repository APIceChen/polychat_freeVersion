// 套件 29（todo-001 / FR-1）：MCP 生态接入端到端 —— 主进程 Streamable HTTP JSON-RPC 服务
//   ① UI 开关启动 + 端点/令牌/pill 呈现 ② 协议面：GET 405 / 错令牌 401 / initialize / 通知 202 / tools/list
//   ③ 三工具：site_status、aggregate_ask（文本+生图外链）、site_image_gen（含未知站点报错）
//   ④ 与人工发送互斥（并发两调用排队 queued_ms）⑤ 令牌轮换旧Token失效 ⑥ 关闭后端口释放。
// 安全约束：发送仅演示站点（joined 临时 ['demo']）；pc.* 全量快照/回写；结束恢复 MCP 原开关态。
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
const realClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
  if (!r || r.w < 2 || r.h < 2) return false;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};
const fxClick = async (sel) => { await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(el)el.scrollIntoView({block:'center',behavior:'instant'});return !!el})()`); await sleep(200); return realClick(sel); };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(1200); };
const mcpStatus = () => ev(`window.polychat.mcpStatus().then((s)=>JSON.stringify(s))`).then((j) => JSON.parse(j));
const setCb = (on) => ev(`(()=>{const c=document.querySelector('#mcpEnableCb');c.checked=${on};c.dispatchEvent(new Event('change'));return true})()`);

/* ---- 主进程侧 HTTP JSON-RPC 客户端（node fetch，模拟外部 MCP 客户端） ---- */
let rid = 100;
const rpc = async (port, auth, bodyObj, method = 'POST') => {
  const headers = { 'Content-Type': 'application/json' };
  if (auth) headers.Authorization = auth;
  const res = await fetch('http://127.0.0.1:' + port + '/mcp', { method, headers, body: method === 'POST' ? JSON.stringify(bodyObj) : undefined });
  let json = null; try { json = await res.json(); } catch (_) {}
  return { status: res.status, json };
};
let PORT = 0, TOKEN = '';
const call = async (name, args, token) => {
  const r = await rpc(PORT, 'Bearer ' + (token || TOKEN), { jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args || {} } });
  const tr = r.json && r.json.result;
  let data = null; try { data = JSON.parse(tr.content[0].text); } catch (_) {}
  return { http: r.status, isError: !!(tr && tr.isError), data };
};

await connectCDP();
// 批前硬重载：加载最新 main/preload/src（MCP 为新增主进程模块，须已用新版重启 Electron）
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
const st0 = await mcpStatus();
check('主进程 MCP IPC 已就绪（preload 桥可用）', !!st0 && typeof st0.enabled === 'boolean' && !!st0.token, JSON.stringify({ enabled: st0.enabled, port: st0.port }));
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-29-backup.json'), JSON.stringify(S));
await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));true`);
await reload();
check('演示站点已连接就绪', await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('demo-site')`, 20000));
await sleep(1500);

// ---------- A. UI 开关启动服务 ----------
await ev(`document.querySelector('#acctScrim').hidden=false;true`);
await ev(`(()=>{const d=document.querySelector('#acctCardSvc');if(d)d.open=true;return true})()`);
await waitFor(`!!document.querySelector('#mcpPill')`, 5000);
check('账号弹窗呈现「生态接入（MCP 服务）」区块', await ev(`document.querySelector('#mcpPill').textContent!=='—'||!!document.querySelector('#mcpEnableCb')`));
await setCb(true);
const runOk = await waitFor(`window.polychat.mcpStatus().then((s)=>s.running&&s.port>0)`, 15000, 500);
const st1 = await mcpStatus();
PORT = st1.port; TOKEN = st1.token;
check('UI 开关启动 MCP 服务并绑定 127.0.0.1 端口', runOk && [17322, 17323, 17324, 17325, 17326].includes(PORT), 'port=' + PORT);
const uEl = await ev(`document.querySelector('#mcpUrl').textContent`);
const pEl = await ev(`document.querySelector('#mcpPill').textContent`);
const exEl = await ev(`document.querySelector('#mcpExample').textContent`);
check('端点/pill/示例配置正确上屏', uEl === 'http://127.0.0.1:' + PORT + '/mcp' && pEl.includes('运行中') && exEl.includes('Bearer ' + TOKEN), uEl + ' | ' + pEl);
await shot('124-mcp-ui-panel');

// ---------- B. 协议面 ----------
const g405 = await rpc(PORT, 'Bearer ' + TOKEN, null, 'GET');
check('GET /mcp → 405（仅 POST，不实现 SSE）', g405.status === 405, String(g405.status));
const a401 = await rpc(PORT, 'Bearer wrong-token', { jsonrpc: '2.0', id: 1, method: 'ping' });
check('错误令牌 → 401 + WWW-Authenticate', a401.status === 401, String(a401.status));
const ini = await rpc(PORT, 'Bearer ' + TOKEN, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'suite29', version: '1.0' } } });
check('initialize 返回 protocolVersion/serverInfo/instructions', ini.status === 200 && ini.json.result.protocolVersion === '2025-06-18' && ini.json.result.serverInfo.name === 'polychat' && /聚合/.test(ini.json.result.instructions || ''));
const iniNotif = await rpc(PORT, 'Bearer ' + TOKEN, { jsonrpc: '2.0', method: 'notifications/initialized' });
check('notifications/* → 202 空响应（无 id 不回包）', iniNotif.status === 202 && iniNotif.json === null, String(iniNotif.status));
const tl = await rpc(PORT, 'Bearer ' + TOKEN, { jsonrpc: '2.0', id: 3, method: 'tools/list' });
const toolNames = ((tl.json || {}).result || {}).tools || [];
check('tools/list 含 5 工具且含 inputSchema（FR-6 记忆两工具随 M3 入表）', toolNames.length === 5 && ['site_status', 'aggregate_ask', 'site_image_gen', 'memory_search', 'memory_write'].every((n) => toolNames.some((t) => t.name === n && t.inputSchema && t.description)), toolNames.map((t) => t.name).join(','));
const badM = await rpc(PORT, 'Bearer ' + TOKEN, { jsonrpc: '2.0', id: 4, method: 'foo/bar' });
check('未知方法 → JSON-RPC -32601', badM.json && badM.json.error && badM.json.error.code === -32601);
const badJ = await (async () => { const res = await fetch('http://127.0.0.1:' + PORT + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: '{not json' }); return { status: res.status, json: await res.json().catch(() => null) }; })();
check('非法 JSON → 400/-32700', badJ.status === 400 && badJ.json && badJ.json.error.code === -32700);

// ---------- C. site_status ----------
const ss = await call('site_status', {});
const sd = ss.data || {};
check('site_status：demo 就绪且在 ok_sites', !ss.isError && (sd.sites || []).some((x) => x.pid === 'demo' && x.ready) && (sd.ok_sites || []).includes('demo'), JSON.stringify({ ok: sd.ok_sites, busy: sd.aggregate_busy }));
check('site_status：额度只记账字段存在（daily_left 数字）', (sd.sites || []).every((x) => typeof x.daily_left === 'number'), 'pool=' + sd.pool_size);

// ---------- D. aggregate_ask ----------
const qA = '套件29 MCP 连通性验证，请简短回答。';
const aA = await call('aggregate_ask', { question: qA, sites: ['demo'], timeout_ms: 120000 });
const dA = aA.data || {};
check('aggregate_ask：primary=demo 且回复文本落地', !aA.isError && dA.primary === 'demo' && dA.replies && dA.replies.demo && dA.replies.demo.status === 'done' && /DemoMind/.test(dA.replies.demo.text || ''), JSON.stringify({ p: dA.primary, st: dA.replies && dA.replies.demo && dA.replies.demo.status }));
check('aggregate_ask：governed 记账字段齐全', dA.governed && typeof dA.governed.queued_ms === 'number' && dA.governed.sites_used === 1 && dA.governed.done === 1, JSON.stringify(dA.governed));
const qB = '画一只橘猫（demo生图）';
const aB = await call('aggregate_ask', { question: qB, sites: ['demo'], timeout_ms: 120000 });
const dB = aB.data || {};
check('aggregate_ask：回复图片外链抽取到 imgs', !aB.isError && (dB.imgs || []).includes('https://example.com/demo-generated.png') && (dB.replies.demo.imgs || []).length === 1, JSON.stringify(dB.imgs));
const aC = await call('aggregate_ask', {});
check('aggregate_ask：缺 question → isError 且说明原因', aC.isError && /question/.test((aC.data || {}).error || ''), JSON.stringify(aC.data));
const aD = await call('aggregate_ask', { question: 'x', sites: ['nope'], timeout_ms: 20000 });
check('aggregate_ask：未知站点过滤后为空 → isError 提示', aD.isError && /站点/.test((aD.data || {}).error || ''));

// ---------- E. site_image_gen ----------
const eA = await call('site_image_gen', { site: 'demo', prompt: '日落海滩（demo生图）', timeout_ms: 120000 });
const dE = eA.data || {};
check('site_image_gen：image_urls 外链 + note 指引下载', !eA.isError && dE.image_urls.length === 1 && dE.image_urls[0] === 'https://example.com/demo-generated.png' && /GET|下载/.test(dE.note), JSON.stringify({ urls: dE.image_urls, note: (dE.note || '').slice(0, 40) }));
const eB = await call('site_image_gen', { site: 'nope', prompt: 'x' });
check('site_image_gen：未知站点 → isError 引导查 site_status', eB.isError && /site_status/.test((eB.data || {}).error || ''));
const eC = await call('site_image_gen', { site: 'demo', prompt: '你好（不含生图意图）', timeout_ms: 120000 });
check('site_image_gen：无图回复 → ok 且 note 给换 prompt 提示（不误报错误）', !eC.isError && eC.data.image_urls.length === 0 && /prompt|生图|指令/.test(eC.data.note), (eC.data || {}).note);

// ---------- F. 互斥排队（并发两调用） ----------
const [fA, fB] = await Promise.all([
  call('aggregate_ask', { question: '并发甲（demo生图）', sites: ['demo'], timeout_ms: 120000 }),
  call('aggregate_ask', { question: '并发乙（demo生图）', sites: ['demo'], timeout_ms: 120000 })
]);
const qmA = ((fA.data || {}).governed || {}).queued_ms || -1;
const qmB = ((fB.data || {}).governed || {}).queued_ms || -1;
check('并发两 MCP 轮均成功（sending 互斥排队而非失败）', !fA.isError && !fB.isError && fA.data.primary === 'demo' && fB.data.primary === 'demo', JSON.stringify({ qa: qmA, qb: qmB }));
check('后者排队 queued_ms ≥ 1000（确实互斥等待）', Math.max(qmA, qmB) >= 1000, 'q=' + qmA + '/' + qmB);

// ---------- G. 令牌轮换（UI 按钮）+ H. 关闭释放 ----------
check('真实点击「轮换」令牌', await fxClick('#mcpTokenRotate'));
const st2 = await mcpStatus();
const oldTok401 = await rpc(PORT, 'Bearer ' + TOKEN, { jsonrpc: '2.0', id: 5, method: 'ping' });
const newPing = await rpc(PORT, 'Bearer ' + st2.token, { jsonrpc: '2.0', id: 6, method: 'ping' });
check('轮换后旧令牌 401、新令牌即用', oldTok401.status === 401 && newPing.status === 200 && newPing.json.result && st2.token !== TOKEN);
TOKEN = st2.token;
await setCb(false);
await sleep(800);
const st3 = await mcpStatus();
if (st3.supply) {
  // 供给端点（/v1）开着：按设计服务保持监听（任一开关开即监听的决议），/mcp 路由应 503 明示
  const offRpc = await rpc(PORT, 'Bearer ' + TOKEN, { jsonrpc: '2.0', id: 7, method: 'ping' });
  check('UI 关闭后 /mcp → 503 明示（供给端点开着时服务保持监听不释放端口）', st3.running === true && st3.port === PORT && offRpc.status === 503 && (offRpc.json || {}).error && offRpc.json.error.code === -32000, JSON.stringify({ running: st3.running, st: offRpc.status }));
} else {
  check('UI 关闭后服务停止、端口释放', !st3.running && st3.port === 0, JSON.stringify({ running: st3.running, port: st3.port }));
  let refused = false; try { await rpc(PORT, 'Bearer ' + TOKEN, { jsonrpc: '2.0', id: 7, method: 'ping' }); } catch (_) { refused = true; }
  check('关闭后台连接被拒（端口不可达）', refused);
}
const statsTxt = await ev(`document.querySelector('#mcpStats').textContent`);
check('调用计数上屏（含三工具）', /aggregate_ask×\d/.test(statsTxt) && /site_status×\d/.test(statsTxt) && /site_image_gen×\d/.test(statsTxt), statsTxt.slice(0, 90));

// ---------- 还原 ----------
await setCb(!!st0.enabled);   // 恢复用户原始开关态
await sleep(600);
await ev(`(()=>{const S=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(S).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
const restoredOk = await ev(`(()=>{const s=JSON.parse(localStorage.getItem('pc.joined')||'[]');return JSON.stringify(s)===${JSON.stringify(S['pc.joined'] || '["demo"]')}})()`);
check('还原后 pc.joined 与快照一致', restoredOk);
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
process.exit(fail ? 1 : 0);
