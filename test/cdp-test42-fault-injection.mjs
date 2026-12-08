// 套件 42（todo-011 S8-6）：记忆向量故障注入
//   ① LanceDB 原生模块缺失（POLYCHAT_DISABLE_LANCEDB=1）→ JSON 回退
//   ② private.lance 被同名文件占用 → 打开失败 → JSON 回退
//   ③ memory-vectors.json 损坏 → 不崩，按 pc.memory 重建
//   ④ embedding 不可达 → MCP memory_search 回退关键词，仍可命中
// 测试自行 spawn 独立 Electron 实例与 profile；不触碰主实例数据，不使用真实站点。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = path.resolve('.');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const TMP = path.join(ROOT, 'test', '.tmp-fault');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => { for (let i = 0; ; i++) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (!r.exceptionDetails) return r.result.value; if (i >= tries - 1) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); await sleep(600); } };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const waitFor = async (expr, ms = 20000, step = 300) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };

async function connect(port) {
  let page = null;
  for (let i = 0; i < 40 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:' + port + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {}
    if (!page) await sleep(500);
  }
  if (!page) throw new Error('找不到页面 target: ' + port);
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onclose = () => { const ps = [...pending.values()]; pending.clear(); ps.forEach((fn) => fn({ error: { message: 'WS_CLOSED' } })); };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
  await send('Runtime.enable'); await send('Page.enable');
  await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemoryVectorStats === 'function'`, 25000);
}
async function stopApp(child) {
  try { ws && ws.close(); } catch (_) {}
  ws = null;
  try { child.kill(); } catch (_) {}
  try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) {}
  await sleep(900);
}
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
async function launch(name, env, prepare) {
  const profile = path.join(TMP, name);
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  if (prepare) prepare(profile);
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const port = await freePort();
    const child = spawn(ELECTRON, ['.', '--user-data-dir=' + profile, '--remote-debugging-port=' + port], { cwd: ROOT, env: Object.assign({}, process.env, env || {}), stdio: 'ignore' });
    try { await connect(port); return { profile, port, child }; }
    catch (e) { lastErr = e; await stopApp(child); await sleep(500); }
  }
  throw lastErr || new Error('Electron 启动失败：' + name);
}
const reload = async (port) => {
  await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(3000)]);
  await sleep(1200);
  try { ws.close(); } catch (_) {}
  await connect(port);
};
const setSeed = async (baseURL, backend) => {
  const mems = [
    { id: 'f1', title: '故障夹具', body: '嵌入失败关键词命中：向量不可用时应回退关键词。', tags: ['fault'], sid: '', ts: Date.now(), updatedAt: Date.now(), source: 'manual', tenantId: 'local', accountId: 'local', ownerId: 'local', visibility: 'private', sharedWith: [], schemaVersion: 2 },
    { id: 'f2', title: '另一条', body: '普通记录，用于验证回退后索引数量。', tags: ['fault'], sid: '', ts: Date.now() + 1, updatedAt: Date.now() + 1, source: 'manual', tenantId: 'local', accountId: 'local', ownerId: 'local', visibility: 'private', sharedWith: [], schemaVersion: 2 }
  ];
  await ev(`(()=>{localStorage.setItem('pc.memory',JSON.stringify(${JSON.stringify(mems)}));localStorage.setItem('pc.joined',JSON.stringify([]));localStorage.setItem('pc.memoryEmbed',JSON.stringify({enabled:true,backend:${JSON.stringify(backend)},baseURL:${JSON.stringify(baseURL)},model:'fault-embed',batch:8}));return true})()`);
};

// mock embedding（正常时用于 JSON 回退重建；embedding 失败模式不使用它）
let mockPort = 0;
const mock = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
    let j = null; try { j = JSON.parse(body || '{}'); } catch (_) {}
    if (String(req.url || '').startsWith('/v1/embeddings')) {
      const input = Array.isArray(j && j.input) ? j.input : [String((j && j.input) || '')];
      const v = (s) => { const a = Array(8).fill(0); String(s || '').split('').forEach((c, i) => { a[i % 8] += (c.charCodeAt(0) % 17) + 1; }); return a; };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: input.map((s, i) => ({ index: i, embedding: v(s) })) }));
      return;
    }
    res.writeHead(404); res.end('{}');
  });
});
await new Promise((r) => mock.listen(0, '127.0.0.1', () => { mockPort = mock.address().port; r(); }));
const MOCK = 'http://127.0.0.1:' + mockPort + '/v1';

// ① 原生模块缺失
{
  const app = await launch('lancedb-off', { POLYCHAT_DISABLE_LANCEDB: '1' });
  try {
    await setSeed(MOCK, 'lancedb');
    await reload(app.port);
    const r = await ev(`window.polychat.memoryVectorStats().then((x)=>JSON.stringify(x))`).then(JSON.parse);
    check('原生模块禁用：主进程返回 lancedb-unavailable', r.ok === false && r.reason === 'lancedb-unavailable', JSON.stringify({ ok: r.ok, reason: r.reason }));
    const ok = await waitFor(`(()=>{const s=window.PolyChatDebug.getMemoryVectorStats();return !!s&&s.backend==='json'&&s.ready&&s.count>=2})()`, 20000, 400);
    const s = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getMemoryVectorStats())`));
    check('原生模块禁用：自动回退 JSON 并重建 2 条', ok && s.backend === 'json' && s.count >= 2, JSON.stringify({ backend: s.backend, count: s.count, err: s.last_error }));
  } finally { await stopApp(app.child); }
}

// ② private.lance 被文件占用
{
  const app = await launch('lance-path-file', null, (profile) => {
    const d = path.join(profile, 'accounts', 'local');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'private.lance'), 'not a directory', 'utf8');
  });
  try {
    await setSeed(MOCK, 'lancedb');
    await reload(app.port);
    const r = await ev(`window.polychat.memoryVectorStats().then((x)=>JSON.stringify(x))`).then(JSON.parse);
    check('目录被占用：主进程返回 lancedb-unavailable', r.ok === false && r.reason === 'lancedb-unavailable', JSON.stringify({ ok: r.ok, reason: r.reason, err: (r.error || '').slice(0, 80) }));
    const ok = await waitFor(`(()=>{const s=window.PolyChatDebug.getMemoryVectorStats();return !!s&&s.backend==='json'&&s.ready&&s.count>=2})()`, 20000, 400);
    check('目录被占用：回退 JSON 不崩', ok, JSON.stringify(JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getMemoryVectorStats())`))));
  } finally { await stopApp(app.child); }
}

// ③ memory-vectors.json 损坏
{
  const app = await launch('json-corrupt');
  try {
    await setSeed(MOCK, 'json');
    await reload(app.port);
    let ok = await waitFor(`(()=>{const s=window.PolyChatDebug.getMemoryVectorStats();return !!s&&s.backend==='json'&&s.count>=2})()`, 20000, 400);
    check('JSON 基线：2 条向量就绪', ok, JSON.stringify(JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getMemoryVectorStats())`))));
    const vf = path.join(app.profile, 'accounts', 'local', 'memory-vectors.json');
    fs.writeFileSync(vf, '{broken-json', 'utf8');
    await reload(app.port);
    ok = await waitFor(`(()=>{const s=window.PolyChatDebug.getMemoryVectorStats();return !!s&&s.backend==='json'&&s.ready&&s.count>=2})()`, 20000, 400);
    const s = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getMemoryVectorStats())`));
    let repaired = false; try { repaired = !!JSON.parse(fs.readFileSync(vf, 'utf8')).items; } catch (_) {}
    check('损坏 JSON：不崩并重建 2 条', ok && s.count >= 2 && repaired, JSON.stringify({ count: s.count, repaired, err: s.last_error }));
  } finally { await stopApp(app.child); }
}

// ④ embedding 不可达 → MCP memory_search 回退关键词
{
  const app = await launch('embed-fail');
  try {
    await setSeed('http://127.0.0.1:1/v1', 'lancedb');
    await reload(app.port);
    await sleep(2500);
    const s = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getMemoryVectorStats())`));
    check('embedding 不可达：向量标记错误但不阻塞', !!s && (s.last_error || s.backend === 'json'), JSON.stringify({ backend: s && s.backend, ready: s && s.ready, err: s && s.last_error }));
    await ev(`window.polychat.mcpEnable(true)`);
    let st = null;
    for (let i = 0; i < 20; i++) { const x = await ev(`window.polychat.mcpStatus().then((v)=>JSON.stringify(v))`).then(JSON.parse); if (x.running && x.port) { st = x; break; } await sleep(500); }
    const res = await fetch('http://127.0.0.1:' + st.port + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + st.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_search', arguments: { query: '嵌入失败关键词', limit: 5 } } }) });
    const json = await res.json();
    const data = JSON.parse(json.result.content[0].text);
    check('embedding 不可达：MCP memory_search 回退关键词并命中', !json.result.isError && data.mode === 'keyword' && (data.items || []).some((m) => m.title === '故障夹具'), JSON.stringify({ mode: data.mode, vec: data.vector, hits: (data.items || []).map((m) => m.title) }));
  } finally { await stopApp(app.child); }
}

fs.rmSync(TMP, { recursive: true, force: true });
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
mock.close();
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
process.exit(fail ? 1 : 0);