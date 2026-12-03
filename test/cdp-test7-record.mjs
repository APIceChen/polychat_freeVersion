// 个人配置记录测试：账号署名 + 分账号存档 + Gitea 云备份/恢复 + 权限扩展授权
// 注意：运行前字节级备份真实 oauth.vault / profile.vault，结束后原样恢复，绝不破坏用户真实关联。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
const SHOTS = path.resolve('test/shots');
const BK = path.resolve('test/.vault-backup');
fs.mkdirSync(BK, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });

// ---- mock Gitea OIDC + repository API ----
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idToken = b64url({ alg: 'none' }) + '.' + b64url({ sub: 'gitea-uid-1' }) + '.sig';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
let tokenScope = '', repoCreated = false, sawPrivate = false, fileContent = null, fileSha = 'sha0', putCount = 0, sawShaChain = true, saw403 = false;
const issuer = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/login/oauth/authorize') {
    tokenScope = u.searchParams.get('scope') || '';
    res.writeHead(302, { Location: u.searchParams.get('redirect_uri') + '?code=mockcode&state=' + u.searchParams.get('state') });
    res.end();
  } else if (u.pathname === '/login/oauth/access_token') {
    let body = '';
    req.on('data', (d) => body += d);
    req.on('end', () => {
      const p = new URLSearchParams(body);
      if (p.get('grant_type') === 'refresh_token') return json(200, { access_token: 'at2', refresh_token: 'rt2', expires_in: 3600, scope: tokenScope });
      json(200, { access_token: 'at', refresh_token: 'rt', id_token: idToken, expires_in: 3600, scope: tokenScope });
    });
  } else if (u.pathname === '/login/oauth/userinfo') {
    json(200, { sub: 'gitea-uid-1', preferred_username: 'xxl-admin', name: '象新力管理员', email: 'admin@xxltech.pw', picture: ISSUER + '/avatar.png' });
  } else if (u.pathname === '/avatar.png') {
    res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(PNG);
  } else if (u.pathname.startsWith('/api/v1/')) {
    if (!tokenScope.includes('write:repository')) { saw403 = true; return json(403, { message: 'token does not have required scope: write:repository' }); }
    let body = '';
    req.on('data', (d) => body += d);
    req.on('end', () => {
      const b = body ? JSON.parse(body) : {};
      if (req.method === 'POST' && u.pathname === '/api/v1/user/repos') { repoCreated = true; sawPrivate = b.private === true; return json(201, { name: b.name, private: b.private }); }
      if (req.method === 'GET' && u.pathname === '/api/v1/repos/xxl-admin/polychat-profile') return repoCreated ? json(200, { name: 'polychat-profile' }) : json(404, { message: 'not found' });
      if (req.method === 'GET' && u.pathname === '/api/v1/repos/xxl-admin/polychat-profile/contents/profile.json') {
        return fileContent ? json(200, { sha: fileSha, content: fileContent, html_url: ISSUER + '/xxl-admin/polychat-profile/src/branch/main/profile.json' }) : json(404, { message: 'not found' });
      }
      if (req.method === 'PUT' && u.pathname === '/api/v1/repos/xxl-admin/polychat-profile/contents/profile.json') {
        putCount++;
        if (putCount > 1 && b.sha !== fileSha) sawShaChain = false;
        fileContent = b.content; fileSha = 'sha' + putCount;
        return json(200, { content: { sha: fileSha, html_url: ISSUER + '/xxl-admin/polychat-profile/src/branch/main/profile.json' } });
      }
      json(404, { message: 'not found' });
    });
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

// 0. 字节级备份真实保险箱
const meta0 = await ev(`window.polychat.profilePath()`);
const UD = path.dirname(meta0.path);
const realOAuth = fs.existsSync(path.join(UD, 'oauth.vault')) ? fs.readFileSync(path.join(UD, 'oauth.vault')) : null;
const realProfile = fs.existsSync(path.join(UD, 'profile.vault')) ? fs.readFileSync(path.join(UD, 'profile.vault')) : null;
if (realOAuth) fs.writeFileSync(path.join(BK, 'oauth.vault'), realOAuth);
if (realProfile) fs.writeFileSync(path.join(BK, 'profile.vault'), realProfile);
const realJoined = await ev(`localStorage.getItem('pc.joined')`);
check('真实保险箱已字节备份', !!realProfile);

const openHub = async () => { await ev(`document.getElementById('acctBtn').click()`); await sleep(500); };
const linkMock = async () => {
  await ev(`(()=>{const s=document.getElementById('oauthPreset');s.value='custom';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await ev(`document.getElementById('oauthIssuer').value=${JSON.stringify(ISSUER)}`);
  await ev(`document.getElementById('oauthClient').value='test-client'`);
  await ev(`document.getElementById('oauthLink').click()`);
  for (let i = 0; i < 30; i++) { await sleep(700); if (await ev(`window.polychat.oauthStatus().then(s=>s.linked)`)) return true; }
  return false;
};
const waitReload = async () => { for (let i = 0; i < 24; i++) { await sleep(500); if (await ev(`localStorage.getItem('pc.joined') !== null`).catch(() => false)) break; } await sleep(1200); };
const setJoin = async (pid, want) => {
  const cur = await ev(`(()=>{const i=document.querySelector('[data-pid=${pid}] input[data-act=join]');return i?i.checked:null})()`);
  if (cur !== want) { await ev(`document.querySelector('[data-pid=${pid}] input[data-act=join]').click()`); await sleep(800); }
};

// 1. 关联 + 署名
await openHub();
check('mock 关联成功', await linkMock());
await ev(`document.getElementById('acctSaveNow').click()`); await sleep(600);
const stamped = await ev(`window.polychat.profileLoadSync()`);
check('档案自动署名到账号', stamped.account && stamped.account.sub === 'xxl-admin', stamped.account && stamped.account.sub);
check('归属卡片渲染姓名', await ev(`document.getElementById('recOwner').textContent.includes('象新力管理员')`));
await shot('25-record-stamped');

// 2. 云备份：身份权限不足 → 403 → 扩展授权 → 自动重试成功
await ev(`document.getElementById('giteaBackup').click()`); await sleep(1200);
check('身份令牌备份被 403 拒绝', saw403);
check('权限不足提示与扩展授权按钮可见', await ev(`!document.getElementById('recScopeWarn').hidden`));
await ev(`document.getElementById('oauthScopeUpgrade').click()`);
let backed = false;
for (let i = 0; i < 30; i++) { await sleep(800); backed = await ev(`window.polychat.giteaSyncStatus().then(s=>!!s.lastBackupAt)`); if (backed) break; }
check('扩展授权后自动重试备份成功', backed);
check('私有仓库自动创建', repoCreated && sawPrivate);
const cloud = JSON.parse(Buffer.from(fileContent, 'base64').toString('utf8'));
const localNow = await ev(`window.polychat.profileLoadSync()`);
check('云记录与本机档案一致', JSON.stringify(cloud.data) === JSON.stringify(localNow.data));
check('云记录含账号署名', cloud.account && cloud.account.sub === 'xxl-admin');
await shot('26-record-cloud');

// 3. 本地改动后从云恢复
await setJoin('demo', false);
const joinedModified = await ev(`localStorage.getItem('pc.joined')`);
await ev(`document.getElementById('giteaRestore').click()`);
await waitReload();
const joinedRestored = await ev(`localStorage.getItem('pc.joined')`);
check('云恢复覆盖本地改动', joinedRestored !== joinedModified && JSON.stringify(JSON.parse(joinedRestored)) === JSON.stringify(cloud.data.joined), joinedModified + ' -> ' + joinedRestored);

// 4. 解绑归档 → 改配置 → 重联自动切换回该账号存档
await openHub();
await ev(`document.getElementById('oauthUnlink').click()`); await sleep(700);
const arcs1 = await ev(`window.polychat.profileArchives()`);
check('解绑时按账号归档', arcs1.some((a) => a.sub === 'xxl-admin'), JSON.stringify(arcs1.map((a) => a.sub)));
await setJoin('deepseek', false);
const joinedDrift = await ev(`localStorage.getItem('pc.joined')`);
await openHub();
check('重联触发档案切换', await linkMock());
await waitReload();
const joinedSwitched = await ev(`localStorage.getItem('pc.joined')`);
check('重联恢复该账号存档而非漂移配置', joinedSwitched !== joinedDrift && JSON.stringify(JSON.parse(joinedSwitched)) === JSON.stringify(cloud.data.joined), joinedDrift + ' -> ' + joinedSwitched);

// 5. 存档列表：恢复 / 删除
await openHub();
await ev(`document.getElementById('oauthUnlink').click()`); await sleep(700);
await setJoin('demo', false);
await openHub();
check('存档行渲染恢复/删除按钮', await ev(`!!document.querySelector('#recArchives [data-restore]') && !!document.querySelector('#recArchives [data-delarc]')`));
await ev(`document.querySelector('#recArchives [data-restore=xxl-admin]').click()`);
await waitReload();
check('存档恢复生效', JSON.stringify(JSON.parse(await ev(`localStorage.getItem('pc.joined')`))) === JSON.stringify(cloud.data.joined));
await openHub();
for (let i = 0; i < 6; i++) {
  const has = await ev(`!!document.querySelector('#recArchives [data-delarc]')`);
  if (!has) break;
  await ev(`document.querySelector('#recArchives [data-delarc]').click()`); await sleep(600);
}
check('存档删除生效', (await ev(`window.polychat.profileArchives()`)).length === 0);
await shot('27-record-archives');

// 6. 清理 mock 痕迹并恢复真实保险箱
await ev(`document.getElementById('oauthUnlink').click()`); await sleep(700);
for (const f of fs.readdirSync(UD)) if (/^profile-.+\.vault$/.test(f) || f === 'sync.vault') fs.unlinkSync(path.join(UD, f));
if (realOAuth) fs.writeFileSync(path.join(UD, 'oauth.vault'), realOAuth);
if (realProfile) fs.writeFileSync(path.join(UD, 'profile.vault'), realProfile);
await ev(`Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k)); location.reload(); 'ok'`).catch(() => {});
await waitReload();
const realSt = await ev(`window.polychat.oauthStatus()`);
check('真实 Gitea 关联完好恢复', realSt.linked === true && realSt.sub === 'chenhuibin', realSt.sub);
const realJoinedAfter = await ev(`localStorage.getItem('pc.joined')`);
check('真实参与配置恢复', realJoinedAfter === realJoined, realJoinedAfter);
await setJoin('deepseek', true);
await setJoin('demo', true);
await ev(`document.getElementById('acctSaveNow').click()`); await sleep(600);
const finalVault = await ev(`window.polychat.profileLoadSync()`);
check('最终档案署名真实账号', finalVault.account && finalVault.account.sub === 'chenhuibin', finalVault.account && finalVault.account.sub);
await shot('28-record-final');

console.log('\n控制台异常:', errs.length); errs.slice(0, 5).forEach((e) => console.log(' ', e));
console.log(`==== ${pass} passed, ${fail} failed ====`);
issuer.close();
ws.close(); process.exit(fail ? 1 : 0);