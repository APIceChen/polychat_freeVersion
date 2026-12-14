// 套件 70（035 P1）：外部供给 / MCP 与用户可见会话的数据隔离。
// 覆盖：① /v1 走隐藏 Agent webview（可见站点 URL/lastSendTs 不变）② MCP aggregate_ask 同隔离
//       ③ pc.history / pc.sessions / 回复卡在外部调用前后完全不变 ④ 隐藏 Agent 就绪且为独立实例。
// 安全约束：只用本地演示站点；isolated user-data-dir；不访问真实站点。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const PORT = Number(process.env.CDP_PORT || 9355);
const PROFILE = path.resolve('test/.tmp-70');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child = null, ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (m, p = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (x) => x.error ? rej(new Error(JSON.stringify(x.error))) : res(x.result)); ws.send(JSON.stringify({ id, method: m, params: p })); });
const ev = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(e.slice(0, 80) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 240)); return r.result.value; };
const tryEval = async (e) => { try { return await ev(e); } catch (_) { return undefined; } };
const waitFor = async (expr, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await tryEval(expr)) return true; await sleep(300); } return false; };
function killTree() {
  try { if (child && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) {}
  try { const out = spawnSync('netstat', ['-ano'], { encoding: 'utf8' }).stdout || ''; const line = out.split('\n').find((l) => l.includes('127.0.0.1:' + PORT) && l.includes('LISTENING')); if (line) { const pid = line.trim().split(/\s+/).pop(); if (pid && pid !== '0') spawnSync('taskkill', ['/PID', pid, '/T', '/F'], { stdio: 'ignore' }); } } catch (_) {}
}
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };

async function connectPage() {
  let page = null;
  for (let i = 0; i < 40 && !page; i++) { try { const t = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {} if (!page) await sleep(500); }
  if (!page) throw new Error('找不到 PolyChat 页面 target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
  await send('Runtime.enable'); await send('Page.enable');
}

const snap = async () => JSON.parse(await ev(`JSON.stringify({
  url: window.PolyChatDebug.getSiteUrl('demo'),
  rtSendTs: (window.PolyChatDebug.getRT().demo || {}).lastSendTs || 0,
  rtBusy: !!(window.PolyChatDebug.getRT().demo || {}).busy,
  cid: null,
  histLen: window.PolyChatDebug.getHistory().length,
  sessLen: window.PolyChatDebug.getSessions().length,
  cards: document.querySelectorAll('.rcard').length,
  histRaw: localStorage.getItem('pc.history'),
  sessRaw: localStorage.getItem('pc.sessions')
})`));
const cidNow = () => ev(`window.PolyChatDebug.convInfoOf('demo').then((i)=>JSON.stringify(i||null))`);

try {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  fs.mkdirSync(PROFILE, { recursive: true });
  child = spawn(ELECTRON, ['.', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + PORT], { cwd: ROOT, stdio: 'ignore' });
  await connectPage();
  check('实例启动', await waitFor(`!!window.PolyChatDebug && typeof supplyPromptOf === 'function'`));
  await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));location.reload();true`).catch(() => {});
  await sleep(5000); try { ws.close(); } catch (_) {}
  await connectPage();
  await waitFor(`!!window.PolyChatDebug`, 20000);
  await ev(`(()=>{const p=PROVIDERS.find(x=>x.id==='demo');connect(p);return true})()`);
  check('可见演示站点就绪', await waitFor(`window.PolyChatDebug.getRT().demo.state==='ready'`, 30000));

  const before = await snap();
  const cid0 = await cidNow();
  check('可见会话基线采集', !!before.url && !!cid0, JSON.stringify({ url: before.url, hist: before.histLen, sess: before.sessLen, cards: before.cards }));

  // ---------- A. /v1 文本供给 ----------
  await ev(`window.polychat.mcpSupply(true)`);
  check('供给端点启动', await waitFor(`window.polychat.mcpStatus().then(s=>s.running&&s.port>0)`, 15000));
  const st = JSON.parse(await ev(`window.polychat.mcpStatus().then(s=>JSON.stringify(s))`));
  const H = { Authorization: 'Bearer ' + st.token, 'Content-Type': 'application/json' };
  const comp = async (content) => {
    const r = await fetch('http://127.0.0.1:' + st.port + '/v1/chat/completions', { method: 'POST', headers: H, body: JSON.stringify({ model: 'polychat-web', messages: [{ role: 'user', content }] }) });
    return { status: r.status, headers: Object.fromEntries(r.headers.entries()), json: await r.json().catch(() => null) };
  };
  const a = await comp('隔离套件 A：请简短回答 ' + Date.now());
  check('/v1 文本供给成功（未使用可见会话）', a.status === 200 && a.json && a.json.choices && a.json.choices[0].message.content.length > 0 && a.headers['x-polychat-site'] === 'demo', JSON.stringify({ st: a.status, site: a.headers['x-polychat-site'] }));
  check('隐藏 Agent webview 已就绪（独立实例）', await waitFor(`(()=>{const a=window.PolyChatDebug.getART().demo;return !!(a&&a.wv&&a.ready)})()`, 10000));

  // ---------- B. MCP aggregate_ask ----------
  await ev(`window.polychat.mcpEnable(true)`);
  check('MCP 服务随供给启动', await waitFor(`window.polychat.mcpStatus().then(s=>s.enabled&&s.running&&s.port>0)`, 15000));
  const call = async (name, args) => {
    const r = await fetch('http://127.0.0.1:' + st.port + '/mcp', { method: 'POST', headers: H, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const j = await r.json().catch(() => null);
    return { status: r.status, json: j };
  };
  const ag = await call('aggregate_ask', { question: '隔离套件 B（demo生图）' + Date.now(), sites: ['demo'], timeout_ms: 60000 });
  const agtr = (ag.json && ag.json.result) || {};
  let agd = null; try { agd = JSON.parse(agtr.content[0].text); } catch (_) {}
  check('MCP aggregate_ask 成功（隐藏会话执行）', ag.status === 200 && agtr.isError === false && agd && agd.primary === 'demo', JSON.stringify({ st: ag.status, primary: agd && agd.primary, err: ag.json && ag.json.error }));

  // ---------- C. 隔离断言 ----------
  const after = await snap();
  const cid1 = await cidNow();
  check('可见站点 URL 未被外部调用改变', after.url === before.url, before.url + ' → ' + after.url);
  check('可见会话 cid 未变', cid1 === cid0, JSON.stringify({ before: cid0, after: cid1 }));
  check('可见站点未被外部调用发送（lastSendTs=0）', after.rtSendTs === 0 && after.rtSendTs === before.rtSendTs, String(after.rtSendTs));
  check('pc.history 未被外部调用写入', after.histRaw === before.histRaw && after.histLen === before.histLen, JSON.stringify({ before: before.histLen, after: after.histLen }));
  check('pc.sessions 未被外部调用写入', after.sessRaw === before.sessRaw && after.sessLen === before.sessLen, JSON.stringify({ before: before.sessLen, after: after.sessLen }));
  check('聚合台回复卡数量未变（外部轮不上屏）', after.cards === before.cards, before.cards + ' → ' + after.cards);
  const art = JSON.parse(await ev(`(()=>{const a=window.PolyChatDebug.getART().demo||{};return JSON.stringify({has:!!a.wv,ready:!!a.ready,busy:!!a.busy,last: (a.lastText||'').length})})()`));
  check('隐藏 Agent 承载了外部会话（与可见会话分离）', art.has && art.ready && !art.busy && art.last > 0, JSON.stringify(art));
  const rtOk = await ev(`(()=>{const r=window.PolyChatDebug.getRT().demo;return !!(r&&r.wv&&r.ready&&!r.busy)})()`);
  check('可见站点仍就绪且空闲', rtOk === true, String(rtOk));

  await ev(`window.polychat.mcpSupply(false)`).catch(() => {});
  await ev(`window.polychat.mcpEnable(false)`).catch(() => {});
  check('全程无控制台异常', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (e) {
  fail++;
  console.log('FAIL | 套件异常 | ' + (e && e.message));
} finally {
  try { ws && ws.close(); } catch (_) {}
  killTree();
  fs.rmSync(PROFILE, { recursive: true, force: true });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
