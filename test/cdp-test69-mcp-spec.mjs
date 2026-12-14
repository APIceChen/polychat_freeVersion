// 套件 69（034）：MCP 2026-07-28 无状态协议 + 旧客户端兼容。
// 覆盖：server/discover、每请求 _meta、无 Mcp-Session-Id、tools/list、tools/call、
// 缺 _meta 拒绝、错误令牌、旧 initialize 兼容、GET 405、无控制台异常。
// 约束：只连本机 isolated 实例；只调 site_status（不发送站点消息）；结束恢复 MCP 开关。
import fs from 'node:fs';
import path from 'node:path';
const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
  await send('Runtime.enable'); await send('Page.enable');
}
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const waitFor = async (expr, ms = 15000, step = 400) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const mcpStatus = () => ev(`window.polychat.mcpStatus().then((s)=>JSON.stringify(s))`).then((j) => JSON.parse(j));
const setCb = (on) => ev(`(()=>{const c=document.querySelector('#mcpEnableCb');c.checked=${on};c.dispatchEvent(new Event('change'));return true})()`);

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {}
await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
const st0 = await mcpStatus();
await ev(`document.querySelector('#acctScrim').hidden=false;true`).catch(() => {});
await waitFor(`!!document.querySelector('#mcpEnableCb')`, 5000);
if (!st0.enabled) await setCb(true);
const up = await waitFor(`window.polychat.mcpStatus().then((s)=>s.running&&s.port>0)`, 20000);
const st = await mcpStatus();
const PORT = st.port, TOKEN = st.token;
check('MCP 服务启动', up && PORT > 0 && !!TOKEN, JSON.stringify({ port: PORT }));

const H = {
  'Content-Type': 'application/json',
  'Accept': 'application/json, text/event-stream',
  'MCP-Protocol-Version': '2026-07-28'
};
let rid = 500;
const modern = async (method, params, extra) => {
  const body = { jsonrpc: '2.0', id: ++rid, method, params: Object.assign({}, params || {}, {
    _meta: {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientCapabilities': {},
      'io.modelcontextprotocol/clientInfo': { name: 'suite69', version: '1.0' }
    }
  }) };
  const headers = Object.assign({}, H, { Authorization: 'Bearer ' + TOKEN, 'Mcp-Method': method }, extra || {});
  const res = await fetch('http://127.0.0.1:' + PORT + '/mcp', { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, headers: Object.fromEntries(res.headers.entries()), json, text };
};

// A. server/discover
const d = await modern('server/discover', {});
check('server/discover 返回 2026-07-28', d.status === 200 && d.json && d.json.result && (d.json.result.supportedVersions || []).includes('2026-07-28'), JSON.stringify({ st: d.status, v: d.json && d.json.result && d.json.result.supportedVersions }));
check('discover 声明 tools 与 serverInfo', d.json && d.json.result && d.json.result.capabilities && d.json.result.capabilities.tools && d.json.result._meta && d.json.result._meta['io.modelcontextprotocol/serverInfo'] && d.json.result._meta['io.modelcontextprotocol/serverInfo'].name === 'polychat', JSON.stringify(d.json && d.json.result && d.json.result._meta));
check('discover 无 Mcp-Session-Id', !d.headers['mcp-session-id'], JSON.stringify({ sid: d.headers['mcp-session-id'] }));

// B. modern tools/list
const tl = await modern('tools/list', {});
const tools = (tl.json && tl.json.result && tl.json.result.tools) || [];
check('现代 tools/list → 5 工具', tl.status === 200 && tools.length === 5 && ['site_status', 'aggregate_ask', 'site_image_gen', 'memory_search', 'memory_write'].every((n) => tools.some((t) => t.name === n && t.inputSchema)), tools.map((t) => t.name).join(','));
check('MCP 工具面不含 Harness/fs/shell/内部标记', !tools.some((t) => /^(fs_|shell_)/.test(t.name) || /\[\[POLYCHAT-|\[\[OBSERVATION\]\]|\[\[PROTOCOL-REPAIR\]\]/.test(String(t.description || '') + ' ' + String(t.name || ''))), tools.map((t) => t.name).join(','));
check('modern 响应无 session 头', !tl.headers['mcp-session-id'], JSON.stringify({ sid: tl.headers['mcp-session-id'] }));

// C. modern tools/call
const c = await modern('tools/call', { name: 'site_status', arguments: {} }, { 'Mcp-Name': 'site_status' });
let cdata = null; try { cdata = JSON.parse((((c.json || {}).result || {}).content || [])[0].text); } catch (_) {}
check('现代 tools/call site_status 成功', c.status === 200 && c.json && c.json.result && !c.json.result.isError && cdata && Array.isArray(cdata.sites) && cdata.pool_size >= 1, JSON.stringify({ st: c.status, pool: cdata && cdata.pool_size, err: c.json && c.json.error }));
check('tools/call 无 session 头', !c.headers['mcp-session-id']);

// D. 缺 _meta → 协议错误
const bad = await fetch('http://127.0.0.1:' + PORT + '/mcp', {
  method: 'POST',
  headers: Object.assign({}, H, { Authorization: 'Bearer ' + TOKEN, 'Mcp-Method': 'tools/list' }),
  body: JSON.stringify({ jsonrpc: '2.0', id: 999, method: 'tools/list', params: {} })
});
const badj = await bad.json().catch(() => null);
check('缺 _meta → 4xx 协议错误', bad.status >= 400 && badj && badj.error && [-32602, -32020].includes(badj.error.code), JSON.stringify({ st: bad.status, code: badj && badj.error && badj.error.code }));

// E. 旧客户端 initialize + tools/list（2025-06-18，无 Accept/无 _meta）
const legacyPost = async (body) => {
  const res = await fetch('http://127.0.0.1:' + PORT + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let json = null; try { json = await res.json(); } catch (_) {}
  return { status: res.status, json };
};
const li = await legacyPost({ jsonrpc: '2.0', id: 601, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'suite69-legacy', version: '1.0' } } });
check('旧 initialize 兼容并返回 2025-06-18', li.status === 200 && li.json && li.json.result && li.json.result.protocolVersion === '2025-06-18' && li.json.result.serverInfo && li.json.result.serverInfo.name === 'polychat', JSON.stringify({ st: li.status, pv: li.json && li.json.result && li.json.result.protocolVersion }));
const lt = await legacyPost({ jsonrpc: '2.0', id: 602, method: 'tools/list', params: {} });
check('旧 tools/list 兼容', lt.status === 200 && lt.json && lt.json.result && Array.isArray(lt.json.result.tools) && lt.json.result.tools.length === 5, JSON.stringify({ st: lt.status, n: lt.json && lt.json.result && lt.json.result.tools && lt.json.result.tools.length }));

// F. GET 405
const g = await fetch('http://127.0.0.1:' + PORT + '/mcp', { method: 'GET', headers: { Authorization: 'Bearer ' + TOKEN } });
check('GET /mcp → 405', g.status === 405, String(g.status));

// G. 错误令牌
const noauth = await fetch('http://127.0.0.1:' + PORT + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
check('错误/缺失令牌 → 401', noauth.status === 401, String(noauth.status));

check('无控制台异常', errs.length === 0, errs.slice(0, 2).join(' | '));

// 恢复 MCP 开关
try {
  if (!st0.enabled) await setCb(false);
  await sleep(800);
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
} catch (e) {
  console.log('FAIL | 清理异常 | ' + (e && e.message));
  process.exit(1);
}
