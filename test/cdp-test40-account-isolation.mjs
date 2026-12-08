// 套件 40（todo-011 单机游客模型）：OAuth 只绑定身份，不切数据目录
//   ① 本机数据固定 accounts/local/profile.vault；匿名/登录/解绑都不搬目录
//   ② 登录 A 后 accountIdSync 仍为 local；MCP 令牌不变、不重启、不产生 A 账号目录
//   ③ 登录前后同一令牌均可读写记忆；/v1 缓存不因登录失效；解绑后数据仍在
//   ④ profile.account 只做身份署名；profileLoadSync 可见绑定/解绑变化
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

// 登录 A：只绑定身份，不 reload、不切目录
await ev(`document.querySelector('#acctBtn').click(); true`); await sleep(600);
await ev(`(()=>{const s=document.querySelector('#oauthPreset');s.value='custom';s.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#oauthIssuer').value=${JSON.stringify(issuer)};document.querySelector('#oauthClient').value='single-client';document.querySelector('#oauthLink').click();return true})()`);
const linkedA = await waitFor(`window.polychat.oauthStatus().then((s)=>s.linked && s.accountId===${JSON.stringify(AID)})`, 30000, 500);
check('OAuth A 绑定完成（identity accountId 写入 status）', linkedA);
const pathA = await ev(`window.polychat.profilePath().then((x)=>x.path)`);
const aidA = await ev(`window.polychat.accountIdSync()`);
check('登录后数据 accountId 仍为 local', aidA === 'local', aidA);
check('登录后 profile 仍在 accounts/local', pathA === path0 || /accounts[\\/]local[\\/]profile\.vault$/.test(pathA), pathA);
check('不会创建 OAuth 身份的数据目录', !fs.existsSync(A_PROFILE), A_PROFILE);

const stA = await ev(`window.polychat.mcpStatus().then((s)=>JSON.stringify(s))`).then(JSON.parse);
check('登录不改 MCP 令牌/账号作用域', stA.token === LTOK && stA.accountId === 'local' && stA.running === true, JSON.stringify({ same: stA.token === LTOK, aid: stA.accountId, run: stA.running }));
const wrong = await rpc(stA.port, 'wrong-token', { jsonrpc: '2.0', id: ++rid, method: 'ping' });
check('错误令牌仍 401（没有账号 409 分支）', wrong.status === 401, String(wrong.status));
const pingA = await rpc(stA.port, LTOK, { jsonrpc: '2.0', id: ++rid, method: 'ping' });
check('登录后旧游客令牌继续可用', pingA.status === 200 && pingA.json.result, String(pingA.status));

const sA = await call('memory_search', { query: 'SINGLE-GUEST-SECRET' }, LTOK, stA.port);
check('登录后游客记忆仍可检索（不因绑定身份丢失）', !sA.isError && sA.data.total >= 1 && sA.data.items.every((m) => m.accountId === 'local'), JSON.stringify({ total: sA.data.total }));
const wA = await call('memory_write', { text: '登录后仍写游客账户', title: 'guest after login' }, LTOK, stA.port);
check('登录后 MCP 写入仍落 local', !wA.isError && wA.data.accountId === 'local', JSON.stringify(wA.data));
const cA = await comp(CP, LTOK, stA.port);
check('登录后同一 prompt 缓存仍 HIT（未切账号）', cA.status === 200 && cA.cache === 'HIT', JSON.stringify({ c: cA.cache }));
const profA = await ev(`window.polychat.profileLoadSync()`);
check('profile.account 绑定到 A，但数据不动', profA.account && profA.account.accountId === AID && !fs.existsSync(A_PROFILE), JSON.stringify(profA.account && { sub: profA.account.sub, aid: profA.account.accountId }));

// 解绑：仍是同一个游客档案
await ev(`document.querySelector('#acctBtn').click(); true`); await sleep(800);
check('解绑按钮可见', await waitFor(`!!document.querySelector('#oauthUnlink') && !document.querySelector('#oauthUnlink').hidden`, 5000));
await ev(`document.querySelector('#oauthUnlink').click()`); await sleep(1500);
const stOut = await ev(`window.polychat.oauthStatus()`);
check('解绑后 OAuth 断开关联', stOut.linked === false);
check('解绑后 accountId 仍为 local', (await ev(`window.polychat.accountIdSync()`)) === 'local');
check('解绑后 profile 仍是 accounts/local', /accounts[\\/]local[\\/]profile\.vault$/.test(await ev(`window.polychat.profilePath().then((x)=>x.path)`)));
check('解绑不创建/复制 A 数据目录', !fs.existsSync(A_PROFILE));
const stBack = await ev(`window.polychat.mcpStatus().then((s)=>JSON.stringify(s))`).then(JSON.parse);
check('解绑后 MCP 令牌不变且仍可用', stBack.token === LTOK && stBack.running === true, JSON.stringify({ same: stBack.token === LTOK, run: stBack.running }));
const sBack = await call('memory_search', { query: 'SINGLE-GUEST-SECRET' }, LTOK, stBack.port);
check('解绑后游客记忆仍在', !sBack.isError && sBack.data.total >= 1, JSON.stringify({ total: sBack.data.total }));
const cBack = await comp(CP, LTOK, stBack.port);
check('解绑后缓存仍 HIT', cBack.status === 200 && cBack.cache === 'HIT', JSON.stringify({ c: cBack.cache }));
const profOut = await ev(`window.polychat.profileLoadSync()`);
check('解绑后 profile.account 清空为游客', !profOut.account, JSON.stringify(profOut.account));

await ev(`(()=>{const S=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(S).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
mock.close();
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);