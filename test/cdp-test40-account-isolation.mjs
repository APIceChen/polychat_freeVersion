// 套件 40：登录切到该账号自己的工作区，退出回到游客
//   ① 游客数据在 accounts/local
//   ② 登录 A 后 accountId 变为 A，档案目录跟着走；A 还没有档案时领走游客工作区
//   ③ A 使用自己的 MCP 令牌；退出后游客令牌仍是原来那枚，A 的档案留在 A 的目录
// 安全约束：demo-only；独立 test profile；pc.* 快照/回写；不改真实站点。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

const CDP_PORT = Number(process.env.CDP_PORT || 9333);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => { for (let i = 0; ; i++) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (!r.exceptionDetails) return r.result.value; if (i >= tries - 1) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); await sleep(600); } };
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 30 && !page; i++) {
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
const waitFor = async (expr, ms = 20000, step = 300) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemories === 'function'`, 25000); await sleep(900); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };

/* ---- mock Gitea OIDC issuer（仅身份绑定，测试夹具） ---- */
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idToken = b64url({ alg: 'none' }) + '.' + b64url({ sub: 'gitea-single-guest', name: 'Guest A' }) + '.sig';
let issuer = '';
const mock = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/login/oauth/authorize') {
    res.writeHead(302, { Location: u.searchParams.get('redirect_uri') + '?code=single-code&state=' + u.searchParams.get('state') });
    res.end();
  } else if (u.pathname === '/login/oauth/access_token') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ access_token: 'guest-at', refresh_token: 'guest-rt', id_token: idToken, expires_in: 3600, scope: 'openid profile email' }));
  } else if (u.pathname === '/login/oauth/userinfo') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 7101, sub: 'gitea-single-guest', preferred_username: 'guest-a', name: 'Single Guest A', email: 'guest@example.invalid' }));
  } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
issuer = 'http://127.0.0.1:' + mock.address().port;
const AID = 'a_' + crypto.createHash('sha256').update(issuer + ':7101').digest('hex').slice(0, 24);

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemories === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-40-backup.json'), JSON.stringify(S));

const path0 = await ev(`window.polychat.profilePath().then((x)=>x.path)`);
const UD = path.dirname(path.dirname(path.dirname(path0)));
const LOCAL_PROFILE = path.join(UD, 'accounts', 'local', 'profile.vault');
const A_PROFILE = path.join(UD, 'accounts', AID, 'profile.vault');
check('数据固定位于 accounts/local/profile.vault', /accounts[\\/]local[\\/]profile\.vault$/.test(path0), path0);

await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));true`);
await reload();
check('演示站点已连接就绪', await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('demo-site')`, 20000));
await ev(`(async()=>{const data={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))data[k.slice(3)]=JSON.parse(localStorage.getItem(k));}return window.polychat.profileSave({v:1,savedAt:Date.now(),data});})()`);

const st0 = await ev(`window.polychat.mcpStatus().then((s)=>JSON.stringify(s))`).then(JSON.parse);
const LTOK = st0.token;
check('匿名/游客状态 accountId=local', (await ev(`window.polychat.accountIdSync()`)) === 'local' && st0.accountId === 'local', JSON.stringify({ status: st0.accountId }));
const en = await ev(`(async()=>{const a=await window.polychat.mcpEnable(true);const b=await window.polychat.mcpSupply(true);return JSON.stringify({a,b})})()`).then(JSON.parse);
check('游客 MCP + /v1 启动', en.a.ok && en.b.ok && en.a.running, JSON.stringify(en));
const LPORT = (await ev(`window.polychat.mcpStatus().then((s)=>JSON.stringify(s))`).then(JSON.parse)).port;

const rpc = async (port, token, body, method = 'POST') => {
  const res = await fetch('http://127.0.0.1:' + port + '/mcp', { method, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: method === 'POST' ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch (_) {}
  return { status: res.status, json };
};
let rid = 500;
const call = async (name, args, token, port = LPORT) => {
  const r = await rpc(port, token || LTOK, { jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args || {} } });
  const tr = r.json && r.json.result;
  let data = null; try { data = JSON.parse(tr.content[0].text); } catch (_) {}
  return { http: r.status, isError: !!(tr && tr.isError), data };
};
const comp = async (prompt, token, port = LPORT) => {
  const res = await fetch('http://127.0.0.1:' + port + '/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'polychat-web', messages: [{ role: 'user', content: prompt }] }) });
  let json = null; try { json = await res.json(); } catch (_) {}
  return { status: res.status, json, cache: res.headers.get('x-polychat-cache') };
};

const localText = 'SINGLE-GUEST-SECRET 游客本地记忆';
const wl = await call('memory_write', { text: localText, title: 'guest secret' });
check('游客令牌写入记忆，accountId=local', !wl.isError && wl.data.accountId === 'local', JSON.stringify(wl.data));
const CP = 'SINGLE-GUEST-CACHE ' + Date.now() + '：一句话回答';
const c1 = await comp(CP, LTOK);
check('/v1 缓存预热 MISS', c1.status === 200 && c1.cache === 'MISS', JSON.stringify({ st: c1.status, c: c1.cache }));

// 登录 A：页面会自己重载进 A 的工作区
await ev(`document.querySelector('#acctBtn').click(); true`); await sleep(600);
try {
  await ev(`(()=>{const s=document.querySelector('#oauthPreset');s.value='custom';s.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#oauthIssuer').value=${JSON.stringify(issuer)};document.querySelector('#oauthClient').value='single-client';document.querySelector('#oauthLink').click();return true})()`);
} catch (_) {}
await sleep(1200);
try { ws.close(); } catch (_) {}
await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemories === 'function'`, 25000);
const linkedA = await waitFor(`window.polychat.oauthStatus().then((s)=>s.linked && s.accountId===${JSON.stringify(AID)})`, 30000, 500);
check('OAuth A 绑定完成，工作区切到 A', linkedA);
const pathA = await ev(`window.polychat.profilePath().then((x)=>x.path)`);
const aidA = await ev(`window.polychat.accountIdSync()`);
check('登录后 accountId 是 A', aidA === AID, aidA);
check('登录后 profile 在 A 的目录', pathA === A_PROFILE || /accounts[\\/]/.test(pathA) && pathA.includes(AID), pathA);
check('游客档案已被领进 A', fs.existsSync(A_PROFILE) && !fs.existsSync(LOCAL_PROFILE), A_PROFILE);

const stA = await ev(`window.polychat.mcpStatus().then((s)=>JSON.stringify(s))`).then(JSON.parse);
check('登录后使用 A 自己的 MCP 令牌', stA.token && stA.token !== LTOK && stA.accountId === AID && stA.running === true, JSON.stringify({ same: stA.token === LTOK, aid: stA.accountId, run: stA.running }));
const wrong = await rpc(stA.port, 'wrong-token', { jsonrpc: '2.0', id: ++rid, method: 'ping' });
check('错误令牌仍 401', wrong.status === 401, String(wrong.status));
const pingOld = await rpc(stA.port, LTOK, { jsonrpc: '2.0', id: ++rid, method: 'ping' });
check('游客令牌在 A 的工作区不可用', pingOld.status === 401, String(pingOld.status));
const pingA = await rpc(stA.port, stA.token, { jsonrpc: '2.0', id: ++rid, method: 'ping' });
check('A 的令牌可用', pingA.status === 200 && pingA.json.result, String(pingA.status));
const wA = await call('memory_write', { text: '账号 A 的记忆', title: 'account A' }, stA.token, stA.port);
check('登录后 MCP 写入落在 A', !wA.isError && wA.data.accountId === AID, JSON.stringify(wA.data));

// 退出：回到游客工作区，A 的档案留在 A 的目录
await ev(`document.querySelector('#acctBtn').click(); true`); await sleep(800);
check('退出按钮可见', await waitFor(`!!document.querySelector('#oauthUnlink') && !document.querySelector('#oauthUnlink').hidden`, 5000));
try { await ev(`document.querySelector('#oauthUnlink').click()`); } catch (_) {}
await sleep(1200);
try { ws.close(); } catch (_) {}
await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemories === 'function'`, 25000);
const stOut = await ev(`window.polychat.oauthStatus()`);
check('退出后 OAuth 断开', stOut.linked === false);
check('退出后 accountId 回到 local', (await ev(`window.polychat.accountIdSync()`)) === 'local');
check('退出后 profile 回到 accounts/local', /accounts[\\/]local[\\/]profile\.vault$/.test(await ev(`window.polychat.profilePath().then((x)=>x.path)`)));
check('A 的档案还在', fs.existsSync(A_PROFILE));
const stBack = await ev(`window.polychat.mcpStatus().then((s)=>JSON.stringify(s))`).then(JSON.parse);
check('退出后恢复游客 MCP 令牌', stBack.token === LTOK && stBack.accountId === 'local' && stBack.running === true, JSON.stringify({ same: stBack.token === LTOK, aid: stBack.accountId, run: stBack.running }));
const sBack = await call('memory_search', { query: '账号 A 的记忆' }, LTOK, stBack.port);
check('游客工作区看不到 A 的记忆', !sBack.isError && sBack.data.total === 0, JSON.stringify({ total: sBack.data && sBack.data.total }));

await ev(`(()=>{const S=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(S).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
mock.close();
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);