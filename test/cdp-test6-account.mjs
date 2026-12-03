// ⚠ 破坏性套件：内含 localStorage.clear()，会清空真实用户历史/配置。
// 默认拒跑；确需运行请设 PC_ALLOW_DESTRUCTIVE=1，并先字节备份 profile.vault / oauth.vault 与 leveldb。
if (process.env.PC_ALLOW_DESTRUCTIVE !== '1') {
  console.log('SKIP | 破坏性套件默认拒跑（会清空真实用户数据）。需运行请设 PC_ALLOW_DESTRUCTIVE=1 并先备份。');
  console.log('==== 0 passed, 0 failed (skipped) ====');
  process.exit(0);
}
// 账号与持久化测试：加密档案回灌 + OAuth2 PKCE 全链路（本地 mock issuer）
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
const SHOTS = path.resolve('test/shots');

// ---- mock Gitea OIDC issuer（仅测试夹具，非产品代码） ----
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idToken = b64url({ alg: 'none' }) + '.' + b64url({ sub: 'gitea-uid-1', name: 'id_token 名字' }) + '.sig';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
let sawChallenge = false, sawVerifier = false, sawRefresh = false, sawRedirect = '', sawSecret = '';
const issuer = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/login/oauth/authorize') {
    sawChallenge = !!u.searchParams.get('code_challenge') && u.searchParams.get('code_challenge_method') === 'S256';
    const redirect = u.searchParams.get('redirect_uri');
    const state = u.searchParams.get('state');
    res.writeHead(302, { Location: redirect + '?code=mockcode&state=' + state });
    res.end();
  } else if (u.pathname === '/login/oauth/access_token') {
    let body = '';
    req.on('data', (d) => body += d);
    req.on('end', () => {
      const p = new URLSearchParams(body);
      if (p.get('grant_type') === 'refresh_token') {
        sawRefresh = p.get('refresh_token') === 'rt' && !!p.get('client_id');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'at2', refresh_token: 'rt2', expires_in: 3600, scope: 'openid profile email' }));
        return;
      }
      sawVerifier = !!p.get('code_verifier') && p.get('code') === 'mockcode';
      sawRedirect = p.get('redirect_uri') || '';
      sawSecret = p.get('client_secret') || '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(sawVerifier
        ? { access_token: 'at', refresh_token: 'rt', id_token: idToken, expires_in: 3600, scope: 'openid profile email' }
        : { error: 'invalid_grant' }));
    });
  } else if (u.pathname === '/login/oauth/userinfo') {
    if ((req.headers.authorization || '') !== 'Bearer at' && (req.headers.authorization || '') !== 'Bearer at2') { res.writeHead(401); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ sub: 'gitea-uid-1', preferred_username: 'xxl-admin', name: '象新力管理员', email: 'admin@xxltech.pw', picture: ISSUER + '/avatar.png' }));
  } else if (u.pathname === '/avatar.png') {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(PNG);
  } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => issuer.listen(0, '127.0.0.1', r));
const ISSUER = 'http://127.0.0.1:' + issuer.address().port;

// ---- CDP ----
const targets = await (await fetch('http://127.0.0.1:9222/json')).json();
const page = targets.find((t) => t.type === 'page' && t.url.includes('index.html'));
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.onopen = r);
let mid = 0; const pending = new Map(); const errs = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 250));
};
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 60) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 250)); return r.result.value; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (n) => { for (let i = 0; i < 4; i++) { try { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); return; } catch (_) { await sleep(900); } } };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
await send('Runtime.enable'); await send('Page.enable');

// 1. 档案已加密落盘
const meta = await ev(`window.polychat.profilePath()`);
check('档案路径存在', !!meta.path, meta.path);
check('DPAPI 加密可用', meta.encrypted === true);
const vault0 = await ev(`window.polychat.profileLoadSync()`);
check('档案含 joined/history', !!vault0 && !!vault0.data && Array.isArray(vault0.data.joined));

// 2. 清空本地缓存后重启回灌（模拟"数据丢失"）
const joinedBefore = await ev(`localStorage.getItem('pc.joined')`);
const histBefore = await ev(`(JSON.parse(localStorage.getItem('pc.history')||'[]')).length`);
await ev(`localStorage.clear(); location.reload(); 'ok'`).catch(() => {});
let toastSeen = false;
for (let i = 0; i < 24; i++) {
  await sleep(500);
  if (!toastSeen) toastSeen = await ev(`[...document.querySelectorAll('.toast')].some(t=>t.textContent.includes('加密档案恢复'))`).catch(() => false);
  if (await ev(`localStorage.getItem('pc.joined') !== null`).catch(() => false)) break;
}
await sleep(1500);
const joinedAfter = await ev(`localStorage.getItem('pc.joined')`);
const histAfter = await ev(`(JSON.parse(localStorage.getItem('pc.history')||'[]')).length`);
check('清空后 joined 从档案回灌', joinedAfter === joinedBefore, joinedAfter);
check('清空后 history 从档案回灌', histAfter === histBefore, histBefore + '->' + histAfter);
check('回灌提示 toast', toastSeen);
await shot('21-vault-restore');

// 3. Gitea OAuth PKCE 全链路
await ev(`document.getElementById('acctBtn').click()`); await sleep(400);
check('固定回调地址展示', (await ev(`document.getElementById('oauthRedirectVal').textContent`)) === 'http://127.0.0.1:17321/callback');
check('预设为 Gitea/自定义（无 Qoder）', await ev(`(()=>{const o=[...document.getElementById('oauthPreset').options].map(x=>x.value);return o.includes('gitea')&&o.includes('custom')&&!o.includes('qoder');})()`));
await ev(`(()=>{const s=document.getElementById('oauthPreset');s.value='custom';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
await ev(`document.getElementById('oauthIssuer').value=${JSON.stringify(ISSUER)}`);
await ev(`document.getElementById('oauthClient').value='test-client'`);
await ev(`document.getElementById('oauthSecret').value='s3cret'`);
await ev(`document.getElementById('oauthLink').click()`);
let linked = false;
for (let i = 0; i < 30; i++) { await sleep(1000); linked = await ev(`window.polychat.oauthStatus().then(s=>s.linked)`); if (linked) break; }
check('PKCE 授权完成并关联', linked);
check('issuer 收到 S256 challenge', sawChallenge);
check('token 交换携带 code_verifier', sawVerifier);
check('固定环回 redirect_uri 一致', sawRedirect === 'http://127.0.0.1:17321/callback', sawRedirect);
check('保密客户端 secret 随 token 请求', sawSecret === 's3cret');
const st = await ev(`window.polychat.oauthStatus()`);
check('Gitea 身份取自 userinfo', st.sub === 'xxl-admin' && st.name === '象新力管理员', st.sub + '/' + st.name);
check('头像内联为 data URL（CSP 安全）', typeof st.avatar === 'string' && st.avatar.startsWith('data:image/'), (st.avatar || '').slice(0, 30));
check('关联身份渲染头像与姓名', await ev(`!!document.querySelector('#oauthState .oauth-avatar') && document.querySelector('#oauthState .oauth-id-text b').textContent.includes('象新力管理员')`));
await shot('22-oauth-linked');
const rf = await ev(`window.polychat.oauthRefresh()`);
check('refresh_token 刷新成功', rf.ok === true && sawRefresh);
check('刷新后身份保持', (await ev(`window.polychat.oauthStatus()`)).sub === 'xxl-admin');
await ev(`document.getElementById('oauthUnlink').click()`); await sleep(400);
check('解除关联', (await ev(`window.polychat.oauthStatus()`)).linked === false);
check('表单凭据记忆（不含 secret）', await ev(`(()=>{const c=JSON.parse(localStorage.getItem('pc.oauthCfg')||'null');return !!c && c.clientId==='test-client' && !('clientSecret' in c);})()`));

console.log('\n控制台异常:', errs.length); errs.slice(0, 5).forEach((e) => console.log(' ', e));
console.log(`==== ${pass} passed, ${fail} failed ====`);
issuer.close();
ws.close(); process.exit(fail ? 1 : 0);