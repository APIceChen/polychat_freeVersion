const { app, BrowserWindow, ipcMain, dialog, session, shell, safeStorage, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const { memoryPolicyCtx, canReadMemory, canWriteMemory } = require('./src/memory-policy.js');
const { Server: McpSdkServer, createMcpHandler, isLegacyRequest } = require('@modelcontextprotocol/server');
const { toNodeHandler, toWebRequest, NodeStreamableHTTPServerTransport } = require('@modelcontextprotocol/node');
let autoUpdater = null;
try { ({ autoUpdater } = require('electron-updater')); } catch (e) { console.warn('[update] electron-updater unavailable:', e.message); }
const PKG = require('./package.json');
const { createLocalServices } = require('./local-services.js');
const { createFileStore } = require('./file-store.js');
const { createNetCapture } = require('./net-capture.js');
const { OAUTH_PROVIDERS, oauthReadToken, oauthMapUser, githubApi, oauthAccountId, oauthCloudProvider, oauthCloudPlan } = require('./src/services/oauth-id.js');
const { backupGenerateKey, backupPack, backupUnpack, backupToApi, backupFromApi } = require('./src/services/backup-crypt.js');
const APP_ICON = path.join(__dirname, 'src', 'assets', 'brand-icon.ico');

const CLEAN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

let win = null;
const netCapture = createNetCapture();

// 开发版专属能力（开发视图、原始 HTML、热刷新）只在源码运行启用；安装包（用户版）默认全部关闭。
// 还需同时满足：已登录（非游客）且当前处于开发版视图。内部验证用户版形态可用 POLYCHAT_EDITION=user。
const DEV_BUILD = !app.isPackaged && process.env.POLYCHAT_EDITION !== 'user';
let devView = false;   // 渲染层上报：已登录 + 当前开发版视图
function devActive() { return DEV_BUILD && devView; }

// 开发热刷新：仅开发版启用；安装包不含 dev-reload.js，用户版形态也不加载。
let devReload = null;
if (DEV_BUILD) {
  try { devReload = require('./dev-reload.js').createDevReload({ app, root: __dirname, getWin: () => win, isEnabled: devActive }); }
  catch (e) { console.warn('[dev] 热刷新未启用：' + e.message); }
}
ipcMain.on('edition-info-sync', (event) => {
  event.returnValue = {
    devBuild: DEV_BUILD,
    hotReload: !!devReload && process.env.POLYCHAT_DEV_WATCH !== '0'
  };
});
ipcMain.handle('dev-view-set', (event, on) => {
  devView = !!on && DEV_BUILD;
  return devActive();
});

try { app.setAppUserModelId((PKG.build && PKG.build.appId) || 'com.polychat.desktop'); } catch (_) {}

// 源码运行默认使用项目内独立档案，避免与安装版共用 userData。
// 显式 --user-data-dir（测试/调试）或 POLYCHAT_USE_DEFAULT_USERDATA=1 时保持原行为。
if (!app.isPackaged && !app.commandLine.hasSwitch('user-data-dir') && process.env.POLYCHAT_USE_DEFAULT_USERDATA !== '1') {
  try { app.setPath('userData', path.join(__dirname, '.pc-run', 'dev')); } catch (_) {}
}

/* ================= 持久化档案（主进程加密保险箱） =================
   渲染进程 localStorage 易被清空/受配额限制；这里以 userData 下的加密文件
   作为配置与历史的真正来源，启动时回灌，保证"每次打开都在"。 */
/* 011 S2：账号命名空间。profile、MCP、向量都落在 accounts/<accountId>/；
   匿名未登录使用 local。旧根目录文件在启动时做一次只读迁移。 */
const accountRootOf = (accountId) => path.join(app.getPath('userData'), 'accounts', accountId || 'local');
const profileFileFor = (accountId) => path.join(accountRootOf(accountId), 'profile.vault');
const profileFile = () => profileFileFor(currentAccountId());
const legacyProfileFile = () => path.join(app.getPath('userData'), 'profile.vault');
const tokenFile = () => path.join(app.getPath('userData'), 'oauth.vault');

function vaultWrite(file, obj) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch (_) {}
  const json = JSON.stringify(obj);
  let buf;
  try {
    buf = safeStorage.isEncryptionAvailable()
      ? safeStorage.encryptString(json)
      : Buffer.from('plain:' + json, 'utf8');
  } catch (_) { buf = Buffer.from('plain:' + json, 'utf8'); }
  fs.writeFileSync(file, buf);
}
function vaultRead(file) {
  try {
    const buf = fs.readFileSync(file);
    if (buf.slice(0, 6).toString('utf8') === 'plain:') return JSON.parse(buf.slice(6).toString('utf8'));
    return JSON.parse(safeStorage.decryptString(buf));
  } catch (_) { return null; }
}

/* ================= OAuth 2.0 Authorization Code + PKCE =================
   标准环回 redirect + 系统浏览器授权 + 加密令牌保险箱。可指向任何合规
   _identity provider_（含用户自填的 Qoder 开放平台凭据）。 */
let oauthServer = null;
let oauthWaiter = null;

function b64url(buf) { return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }

function stopOAuthServer() {
  if (oauthServer) { try { oauthServer.close(); } catch (_) {} oauthServer = null; }
  if (oauthWaiter) { const w = oauthWaiter; oauthWaiter = null; w.reject(new Error('OAUTH_CANCELLED')); }
}

// Gitea OAuth2 端点与固定环回回调（端口固定，便于在 Gitea 应用中登记 redirect URI）
const OAUTH_REDIRECT_PORT = 17321;
const OAUTH_REDIRECT_URI = 'http://127.0.0.1:' + OAUTH_REDIRECT_PORT + '/callback';
const GITEA_AUTH_PATH = '/login/oauth/authorize';
const GITEA_TOKEN_PATH = '/login/oauth/access_token';

ipcMain.handle('oauth-redirect', () => ({ uri: OAUTH_REDIRECT_URI, port: OAUTH_REDIRECT_PORT }));
ipcMain.handle('oauth-providers', () => OAUTH_PROVIDERS);

ipcMain.handle('oauth-start', async (event, cfg) => {
  stopOAuthServer();
  if (!cfg || !cfg.issuer || !cfg.clientId) return { ok: false, error: '缺少 issuer / client_id' };
  const issuer = String(cfg.issuer).replace(/\/+$/, '');
  const authPath = cfg.authPath || GITEA_AUTH_PATH;
  const tokenPath = cfg.tokenPath || GITEA_TOKEN_PATH;
  const userKind = cfg.userKind || 'gitea';
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(16));
  try {
    await new Promise((res, rej) => {
      oauthServer = http.createServer((req, rsp) => {
        const u = new URL(req.url, 'http://127.0.0.1');
        if (u.pathname !== '/callback') { rsp.writeHead(404); rsp.end(); return; }
        const code = u.searchParams.get('code');
        const st = u.searchParams.get('state');
        const err = u.searchParams.get('error');
        rsp.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        rsp.end('<!doctype html><meta charset="utf-8"><body style="font-family:sans-serif;background:#0a0d16;color:#5eead4;display:grid;place-items:center;height:100vh"><div style="text-align:center"><h2>' + (err ? '授权被拒绝' : '授权完成') + '</h2><p style="color:#8b93a7">可以关闭此页，返回聚言 PolyChat。</p></div>');
        if (oauthWaiter) { const w = oauthWaiter; oauthWaiter = null; err ? w.reject(new Error(err)) : w.resolve({ code, state: st }); }
        setTimeout(stopOAuthServer, 300);
      });
      oauthServer.on('error', rej);
      oauthServer.listen(OAUTH_REDIRECT_PORT, '127.0.0.1', res);
    });
  } catch (e) { return { ok: false, error: '回调端口 ' + OAUTH_REDIRECT_PORT + ' 被占用：' + e.message }; }
  const authUrl = issuer + authPath + '?' + new URLSearchParams({
    response_type: 'code', client_id: cfg.clientId, redirect_uri: OAUTH_REDIRECT_URI,
    scope: cfg.scope || 'openid profile email', state,
    code_challenge: challenge, code_challenge_method: 'S256'
  }).toString();
  const wait = new Promise((res, rej) => { oauthWaiter = { resolve: res, reject: rej }; });
  const timeout = setTimeout(() => { if (oauthWaiter) { const w = oauthWaiter; oauthWaiter = null; w.reject(new Error('OAUTH_TIMEOUT')); } stopOAuthServer(); }, 180000);
  shell.openExternal(authUrl);
  let cb;
  try { cb = await wait; } catch (e) { clearTimeout(timeout); return { ok: false, error: e.message }; }
  clearTimeout(timeout);
  if (cb.state !== state) return { ok: false, error: 'state 不匹配（疑似 CSRF）' };
  try {
    const form = {
      grant_type: 'authorization_code', code: cb.code, redirect_uri: OAUTH_REDIRECT_URI,
      client_id: cfg.clientId, code_verifier: verifier
    };
    if (cfg.clientSecret) form.client_secret = cfg.clientSecret;
    const tr = await fetch(issuer + tokenPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': 'PolyChat' },
      body: new URLSearchParams(form).toString()
    });
    const tok = oauthReadToken(await tr.text(), tr.headers.get('content-type'));
    if (!tr.ok || tok.error) return { ok: false, error: tok.error_description || tok.error || ('HTTP ' + tr.status) };
    const record = {
      issuer, clientId: cfg.clientId, clientSecret: cfg.clientSecret || '', authPath, tokenPath, userKind,
      scope: tok.scope || cfg.scope || '', obtainedAt: Date.now(), ...tok
    };
    record.user = await fetchOAuthUser({ issuer, userKind }, tok.access_token);
    const beforeIdentity = identityAccountId();
    vaultWrite(tokenFile(), record);
    const nextIdentity = identityAccountId();
    if (nextIdentity !== beforeIdentity) await claimGuestWorkspace(nextIdentity);
    syncProfileAccountStamp();
    reloadAccountScope();
    return { ok: true, account: describeToken(record), accountChanged: nextIdentity !== beforeIdentity };
  } catch (e) { return { ok: false, error: e.message }; }
});

async function pullUser(url, kind, hdr) {
  try {
    const r = await fetch(url, { headers: hdr });
    if (!r.ok) return null;
    return oauthMapUser(kind, await r.json());
  } catch (_) { return null; }
}
async function fetchOAuthUser(cfg, accessToken) {
  const kind = cfg.userKind || 'gitea';
  const issuer = String(cfg.issuer || '').replace(/\/+$/, '');
  const hdr = { Authorization: 'Bearer ' + accessToken, Accept: 'application/json', 'User-Agent': 'PolyChat' };
  let u = null;
  if (kind === 'github') {
    u = await pullUser(githubApi(issuer, '/user'), 'github', hdr);
    if (u && !u.email) {
      try {
        const r = await fetch(githubApi(issuer, '/user/emails'), { headers: hdr });
        if (r.ok) {
          const list = await r.json();
          const hit = (Array.isArray(list) ? list : []).find((x) => x && x.primary && x.verified) || (Array.isArray(list) ? list[0] : null);
          if (hit && hit.email) u.email = hit.email;
        }
      } catch (_) {}
    }
  } else if (kind === 'gitlab') u = await pullUser(issuer + '/api/v4/user', 'gitlab', hdr);
  else if (kind === 'oidc') u = await pullUser(issuer + '/userinfo', 'oidc', hdr) || await pullUser(issuer + '/login/oauth/userinfo', 'oidc', hdr);
  else u = await pullUser(issuer + '/login/oauth/userinfo', 'gitea', hdr) || await pullUser(issuer + '/api/v1/user', 'gitea', hdr);
  if (u && u.avatar && /^https?:\/\//i.test(u.avatar)) u.avatar = await avatarDataUrl(u.avatar);
  return u;
}
// 头像转 data URL：渲染页 CSP 只允许 self/data/blob，远程头像需主进程代取
async function avatarDataUrl(url) {
  try {
    const r = await fetch(url);
    if (!r.ok) return '';
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 400000) return '';
    return 'data:' + (r.headers.get('content-type') || 'image/png') + ';base64,' + buf.toString('base64');
  } catch (_) { return ''; }
}

function accountIdOf(rec) { return oauthAccountId(rec); }
/* 未登录是 local。登录后的分区键与以后后端租户相同：accounts/<accountId>/。 */
function identityAccountId() { return accountIdOf(vaultRead(tokenFile())); }
function currentAccountId() { return identityAccountId(); }
/* 更早的版本把档案放在 userData 根目录。只这一次归并到游客目录，不把已分开的账号目录再倒回去。 */
function migrateLegacyProfile() {
  try {
    const dst = profileFileFor('local');
    const root = legacyProfileFile();
    if (!vaultRead(dst) && fs.existsSync(root)) {
      const p = vaultRead(root);
      if (p && p.data) vaultWrite(dst, p);
    }
    if (fs.existsSync(root)) { try { fs.renameSync(root, root + '.migrated'); } catch (_) {} }
    return true;
  } catch (_) { return false; }
}
/* 011 S1-3/S6：主进程统一访问上下文。渲染进程不能指定 accountId。 */
function accessContext(source, extra) {
  const e = extra || {};
  return {
    tenantId: String(e.tenantId || 'local'),
    accountId: String(e.accountId || currentAccountId()),
    tokenId: e.tokenId ? String(e.tokenId) : null,
    scopes: Array.isArray(e.scopes) ? e.scopes.map(String) : ['memory:read', 'memory:write'],
    source: source || 'ui'
  };
}

function describeToken(rec) {
  let sub = (rec.user && rec.user.login) || '';
  if (!sub && rec.id_token) {
    try { sub = JSON.parse(Buffer.from(rec.id_token.split('.')[1], 'base64').toString('utf8')).sub || ''; } catch (_) {}
  }
  return {
    issuer: rec.issuer, sub, id: (rec.user && rec.user.id) || '',
    accountId: accountIdOf(rec),
    userKind: rec.userKind || 'gitea',
    name: (rec.user && rec.user.name) || sub,
    email: (rec.user && rec.user.email) || '',
    avatar: (rec.user && rec.user.avatar) || '',
    scope: rec.scope,
    expiresAt: rec.expires_in ? rec.obtainedAt + rec.expires_in * 1000 : null,
    hasRefresh: !!rec.refresh_token
  };
}

ipcMain.handle('oauth-status', () => {
  const rec = vaultRead(tokenFile());
  return rec ? { linked: true, ...describeToken(rec) } : { linked: false };
});
ipcMain.handle('oauth-signout', async () => {
  const before = identityAccountId();
  try { fs.unlinkSync(tokenFile()); } catch (_) {}
  stopOAuthServer();
  syncProfileAccountStamp();
  reloadAccountScope();
  return { ok: true, accountId: 'local', accountChanged: before !== 'local' };
});
ipcMain.handle('oauth-cancel', () => { stopOAuthServer(); return { ok: true }; });

let oauthDeviceStop = null;
ipcMain.handle('oauth-device-cancel', () => { if (oauthDeviceStop) oauthDeviceStop(); return { ok: true }; });
ipcMain.handle('oauth-device-start', async (event, providerId) => {
  const spec = OAUTH_PROVIDERS.find((p) => p.id === providerId);
  if (!spec || spec.id !== 'github' || !spec.clientId) return { ok: false, error: '此平台还没有登记官方应用' };
  if (oauthDeviceStop) oauthDeviceStop();
  let stopped = false;
  oauthDeviceStop = () => { stopped = true; };
  const headers = { Accept: 'application/json', 'User-Agent': 'PolyChat', 'Content-Type': 'application/x-www-form-urlencoded' };
  let code;
  try {
    const r = await fetch('https://github.com/login/device/code', {
      method: 'POST', headers, body: new URLSearchParams({ client_id: spec.clientId, scope: spec.scope }).toString()
    });
    code = oauthReadToken(await r.text(), r.headers.get('content-type'));
    if (code.error === 'device_flow_disabled') return { ok: false, error: '请先在这个 GitHub OAuth App 里勾选 Enable Device Flow' };
    if (!r.ok || code.error) return { ok: false, error: code.error_description || code.error || ('HTTP ' + r.status) };
  } catch (e) { return { ok: false, error: e.message }; }
  const page = (code.verification_uri || 'https://github.com/login/device') + '?user_code=' + encodeURIComponent(code.user_code || '');
  shell.openExternal(page);
  if (event.sender && !event.sender.isDestroyed()) event.sender.send('oauth-device-code', { userCode: code.user_code || '', url: page });
  const deadline = Date.now() + (Number(code.expires_in) || 900) * 1000;
  let wait = Math.max(5, Number(code.interval) || 5) * 1000;
  while (!stopped && Date.now() < deadline) {
    await new Promise((res) => setTimeout(res, wait));
    if (stopped) return { ok: false, error: '已取消' };
    let tok;
    try {
      const tr = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST', headers,
        body: new URLSearchParams({
          client_id: spec.clientId, device_code: code.device_code,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
        }).toString()
      });
      tok = oauthReadToken(await tr.text(), tr.headers.get('content-type'));
    } catch (e) { return { ok: false, error: e.message }; }
    if (tok.error === 'authorization_pending') continue;
    if (tok.error === 'slow_down') { wait += 5000; continue; }
    if (tok.error === 'device_flow_disabled') return { ok: false, error: '请先在这个 GitHub OAuth App 里勾选 Enable Device Flow' };
    if (tok.error) return { ok: false, error: tok.error_description || tok.error };
    if (!tok.access_token) continue;
    const record = {
      issuer: spec.issuer, clientId: spec.clientId, clientSecret: '', authPath: spec.authPath, tokenPath: spec.tokenPath,
      userKind: 'github', scope: tok.scope || spec.scope, obtainedAt: Date.now(), ...tok
    };
    record.user = await fetchOAuthUser({ issuer: spec.issuer, userKind: 'github' }, tok.access_token);
    const beforeIdentity = identityAccountId();
    vaultWrite(tokenFile(), record);
    const nextIdentity = identityAccountId();
    if (nextIdentity !== beforeIdentity) await claimGuestWorkspace(nextIdentity);
    syncProfileAccountStamp();
    reloadAccountScope();
    oauthDeviceStop = null;
    return { ok: true, account: describeToken(record), accountChanged: nextIdentity !== beforeIdentity };
  }
  oauthDeviceStop = null;
  return { ok: false, error: stopped ? '已取消' : '授权超时' };
});

async function refreshRecord(rec) {
  const form = { grant_type: 'refresh_token', refresh_token: rec.refresh_token, client_id: rec.clientId };
  if (rec.clientSecret) form.client_secret = rec.clientSecret;
  const tr = await fetch(rec.issuer + (rec.tokenPath || GITEA_TOKEN_PATH), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': 'PolyChat' },
    body: new URLSearchParams(form).toString()
  });
  const tok = oauthReadToken(await tr.text(), tr.headers.get('content-type'));
  if (!tr.ok || tok.error) return { ok: false, error: tok.error_description || tok.error || ('HTTP ' + tr.status) };
  const next = { ...rec, ...tok, obtainedAt: Date.now() };
  next.user = (await fetchOAuthUser(rec, tok.access_token)) || rec.user;
  vaultWrite(tokenFile(), next);
  return { ok: true, next };
}
ipcMain.handle('oauth-refresh', async () => {
  const rec = vaultRead(tokenFile());
  if (!rec || !rec.refresh_token) return { ok: false, error: '无 refresh_token' };
  try {
    const r = await refreshRecord(rec);
    return r.ok ? { ok: true, account: describeToken(r.next) } : r;
  } catch (e) { return { ok: false, error: e.message }; }
});

/* ================= 个人配置记录：账号署名 + 分账号存档 + Gitea 云记录 =================
   档案永远先落本机加密保险箱；关联后自动署名到账号，切换/解绑时按账号归档，
   并可选地把整份个人配置记录备份到用户自己 Gitea 的私有仓库（跨设备恢复）。 */
const archiveFile = (sub) => path.join(app.getPath('userData'), 'profile-' + String(sub).replace(/[^a-zA-Z0-9_-]/g, '_') + '.vault');
const syncFile = () => path.join(accountRootOf(currentAccountId()), 'sync.vault');
const legacySyncFile = () => path.join(app.getPath('userData'), 'sync.vault');
function readSyncMeta() {
  return vaultRead(syncFile()) || (currentAccountId() === 'local' ? vaultRead(legacySyncFile()) : null) || {};
}

function currentStamp() {
  const rec = vaultRead(tokenFile());
  if (!rec) return null;
  const d = describeToken(rec);
  if (!d.sub) return null;
  return { issuer: d.issuer, sub: d.sub, accountId: d.accountId, name: d.name, email: d.email, stampedAt: Date.now() };
}
function syncProfileAccountStamp() {
  try {
    const p = vaultRead(profileFile());
    if (p && p.data) { p.account = currentStamp(); vaultWrite(profileFile(), p); }
  } catch (_) {}
}
function archiveCurrentProfile() {
  const p = vaultRead(profileFile());
  if (!p || !p.data || !p.account || !p.account.sub) return null;
  vaultWrite(archiveFile(p.account.sub), p);
  return p.account.sub;
}

ipcMain.handle('profile-archives', () => {
  const dir = app.getPath('userData');
  const out = [];
  let files = [];
  try { files = fs.readdirSync(dir); } catch (_) {}
  for (const f of files) {
    const m = f.match(/^profile-(.+)\.vault$/);
    if (!m) continue;
    const p = vaultRead(path.join(dir, f));
    if (!p || !p.data) continue;
    out.push({
      sub: (p.account && p.account.sub) || m[1],
      name: (p.account && p.account.name) || m[1],
      savedAt: p.savedAt || 0,
      joined: (p.data.joined || []).length,
      history: (p.data.history || []).length
    });
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
});
ipcMain.handle('profile-archive-restore', (event, sub) => {
  const p = vaultRead(archiveFile(sub));
  if (!p || !p.data) return { ok: false, error: '该账号存档不存在' };
  const aid = currentAccountId();
  const identity = identityAccountId();
  const arcAid = p.account && p.account.accountId;
  if (arcAid && arcAid !== aid && arcAid !== identity) return { ok: false, error: '该存档不属于当前绑定身份；请先登录对应账号再恢复' };
  if (!arcAid && p.account && p.account.sub) {
    const rec = vaultRead(tokenFile());
    const login = rec && rec.user && rec.user.login;
    if (!login || login !== p.account.sub) return { ok: false, error: '该存档不属于当前绑定身份；请先登录对应账号再恢复' };
  }
  archiveCurrentProfile();
  vaultWrite(profileFile(), p);
  return { ok: true, savedAt: p.savedAt };
});
ipcMain.handle('profile-archive-delete', (event, sub) => {
  try { fs.unlinkSync(archiveFile(sub)); return { ok: true }; }
  catch (e) { return { ok: false, error: e.message }; }
});

// 带自动续期的仓库 API（GitHub 与 Gitea 共用；仅主进程持有令牌）
async function cloudCall(url, method, body, retried) {
  let rec = vaultRead(tokenFile());
  if (!rec) return { ok: false, status: 0, error: '未登录' };
  try {
    if (!retried && rec.refresh_token && rec.expires_in && rec.obtainedAt + rec.expires_in * 1000 < Date.now() + 30000) {
      const rr = await refreshRecord(rec);
      if (rr.ok) rec = rr.next;
    }
    const headers = {
      Authorization: 'Bearer ' + rec.access_token,
      Accept: oauthCloudProvider(rec) === 'github' ? 'application/vnd.github+json' : 'application/json',
      'User-Agent': 'PolyChat'
    };
    if (body) headers['Content-Type'] = 'application/json';
    const r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    let data = null;
    try { data = await r.json(); } catch (_) {}
    if (r.status === 401 && !retried && rec.refresh_token) {
      const rr = await refreshRecord(rec);
      if (rr.ok) return cloudCall(url, method, body, true);
    }
    return { ok: r.ok, status: r.status, data };
  } catch (e) { return { ok: false, status: 0, error: e.message }; }
}
const cloudErr = (g) => (g.data && (g.data.message || g.data.error)) || g.error || ('HTTP ' + g.status);
const backupKeyFile = () => path.join(accountRootOf(currentAccountId()), 'backup-key.vault');
function loadBackupKey() {
  const cur = vaultRead(backupKeyFile());
  if (cur && cur.publicKey && cur.privateKey) return cur;
  const made = backupGenerateKey();
  vaultWrite(backupKeyFile(), made);
  return made;
}
function readCloudProfile(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, error: '云记录格式不正确' };
  if (raw.alg) {
    const key = vaultRead(backupKeyFile());
    if (!key || !key.privateKey) return { ok: false, error: '这台机器没有解密密钥，无法恢复这份云记录' };
    try { return { ok: true, data: backupUnpack(JSON.stringify(raw), key.privateKey) }; }
    catch (e) { return { ok: false, error: e.message }; }
  }
  if (raw.data) return { ok: true, data: raw, legacyPlain: true };
  return { ok: false, error: '云记录格式不正确' };
}

ipcMain.handle('gitea-backup', async (event, payload) => {
  const rec = vaultRead(tokenFile());
  if (!rec) return { ok: false, error: '未登录' };
  const owner = (rec.user && rec.user.login) || describeToken(rec).sub;
  const plan = oauthCloudPlan(rec, owner);
  if (!plan) return { ok: false, error: '云备份需要 GitHub 或 Gitea 登录' };
  let g = await cloudCall(plan.getRepo, 'GET');
  if (g.status === 404) {
    const c = await cloudCall(plan.createRepo, 'POST', {
      name: plan.repo, private: true, auto_init: true,
      description: '聚言 PolyChat 个人配置记录（加密档案的云端副本）'
    });
    if (!c.ok) return { ok: false, status: c.status, error: cloudErr(c) };
  } else if (!g.ok) return { ok: false, status: g.status, error: cloudErr(g) };
  const base = payload && payload.data ? payload : (vaultRead(profileFile()) || { v: 1, savedAt: Date.now(), data: {} });
  const stamped = { ...base, account: currentStamp() };
  if (payload && payload.accountId && payload.accountId !== currentAccountId()) return { ok: false, error: '账号已切换，已丢弃过期保存' };
  vaultWrite(profileFile(), stamped);
  const key = loadBackupKey();
  let fileText;
  try { fileText = backupPack(stamped, key.publicKey); }
  catch (e) { return { ok: false, error: '加密失败：' + e.message }; }
  let proved;
  try { proved = backupUnpack(backupFromApi(backupToApi(fileText)), key.privateKey); }
  catch (e) { return { ok: false, error: '加密自检失败，已取消上传：' + e.message }; }
  if (!proved || !proved.data || proved.savedAt !== stamped.savedAt) return { ok: false, error: '加密自检未还原原档案，已取消上传' };
  const content = backupToApi(fileText);
  const cur = await cloudCall(plan.fileUrl, 'GET');
  const sha = cur.ok && cur.data && cur.data.sha ? cur.data.sha : undefined;
  const put = await cloudCall(plan.fileUrl, 'PUT', {
    content, message: '聚言个人配置记录 ' + new Date().toISOString(), ...(sha ? { sha } : {})
  });
  if (!put.ok) return { ok: false, status: put.status, error: cloudErr(put) };
  const fileMeta = (put.data && put.data.content) || {};
  const meta = {
    lastBackupAt: Date.now(), owner, repo: plan.repo, file: plan.file, issuer: rec.issuer,
    provider: plan.kind, encrypted: true, alg: 'RSA-OAEP-256+A256GCM', kid: key.kid, sha: fileMeta.sha,
    url: fileMeta.html_url || (plan.kind === 'github' ? 'https://github.com/' + owner + '/' + plan.repo : (rec.issuer + '/' + owner + '/' + plan.repo))
  };
  vaultWrite(syncFile(), meta);
  return { ok: true, savedAt: stamped.savedAt, ...meta };
});
ipcMain.handle('gitea-restore', async () => {
  const rec = vaultRead(tokenFile());
  if (!rec) return { ok: false, error: '未登录' };
  const owner = (rec.user && rec.user.login) || describeToken(rec).sub;
  const plan = oauthCloudPlan(rec, owner);
  if (!plan) return { ok: false, error: '云备份需要 GitHub 或 Gitea 登录' };
  const g = await cloudCall(plan.fileUrl, 'GET');
  if (!g.ok) return { ok: false, status: g.status, error: cloudErr(g) };
  try {
    const raw = JSON.parse(backupFromApi(g.data.content));
    const opened = readCloudProfile(raw);
    if (!opened.ok) return opened;
    const payload = opened.data;
    archiveCurrentProfile();
    vaultWrite(profileFile(), payload);
    const meta = readSyncMeta();
    meta.lastRestoreAt = Date.now();
    vaultWrite(syncFile(), meta);
    return { ok: true, data: payload, legacyPlain: !!opened.legacyPlain, encrypted: !opened.legacyPlain };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('gitea-sync-status', () => {
  const rec = vaultRead(tokenFile());
  const provider = oauthCloudProvider(rec) || ((rec && rec.userKind) || (rec ? 'gitea' : ''));
  return { linked: !!oauthCloudProvider(rec), identity: !!rec, provider, ...(readSyncMeta()) };
});

/* ================= Harness：本机感知 + 工具执行（手脚） =================
   免费 Web 端 LLM 只做推理；这里提供受沙箱与白名单约束的本地工具，
   由渲染进程的 Agent 循环（过程控制）按「决策 → 执行 → 观察」驱动。 */
const { exec } = require('child_process');
const { TextDecoder } = require('util');
let harnessRoot = path.resolve(__dirname, '..');
const undoBin = new Map();

/* 工作区根目录按账号记住。游客沿用旧的全局设置；新账号没有记录时用自己的 workspace 目录。 */
const harnessRootFile = () => path.join(accountRootOf(currentAccountId()), 'harness-root.json');
const legacyHarnessRootFile = () => path.join(app.getPath('userData'), 'harness-root.json');
function saveHarnessRoot() {
  try {
    fs.mkdirSync(path.dirname(harnessRootFile()), { recursive: true });
    fs.writeFileSync(harnessRootFile(), JSON.stringify({ root: harnessRoot }), 'utf8');
  } catch (_) {}
}
function readRootFile(file) {
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8')).root;
    if (typeof r === 'string' && fs.existsSync(r) && fs.statSync(r).isDirectory()) return path.resolve(r);
  } catch (_) {}
  return '';
}
function loadHarnessRoot() {
  const own = readRootFile(harnessRootFile());
  if (own) { harnessRoot = own; return; }
  if (currentAccountId() === 'local') {
    const old = readRootFile(legacyHarnessRootFile());
    if (old) { harnessRoot = old; return; }
    harnessRoot = path.resolve(__dirname, '..');
    return;
  }
  const fresh = path.join(accountRootOf(currentAccountId()), 'workspace');
  try { fs.mkdirSync(fresh, { recursive: true }); } catch (_) {}
  harnessRoot = fresh;
}
function movePath(src, dst) {
  if (!fs.existsSync(src) || fs.existsSync(dst)) return;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try { fs.renameSync(src, dst); }
  catch (_) {
    try { fs.cpSync(src, dst, { recursive: true }); fs.rmSync(src, { recursive: true, force: true }); } catch (_) {}
  }
}
/* 第一次进入某账号且对方还没有档案时，把当前游客工作区领走。
   游客目录改成空工作区，退出登录后不再看到这个账号的记忆。 */
async function claimGuestWorkspace(accountId) {
  if (!accountId || accountId === 'local') return false;
  if (vaultRead(profileFileFor(accountId))) return false;
  const localRoot = accountRootOf('local');
  const localProfile = vaultRead(profileFileFor('local'));
  if (!localProfile || !localProfile.data) return false;
  const stamp = localProfile.account;
  if (stamp && stamp.accountId && stamp.accountId !== 'local' && stamp.accountId !== accountId) return false;
  try { await lanceStore.close(); } catch (_) {}
  const dst = accountRootOf(accountId);
  fs.mkdirSync(dst, { recursive: true });
  vaultWrite(profileFileFor(accountId), localProfile);
  try { fs.unlinkSync(profileFileFor('local')); } catch (_) {}
  movePath(path.join(localRoot, 'memory-vectors.json'), path.join(dst, 'memory-vectors.json'));
  movePath(path.join(localRoot, 'private.lance'), path.join(dst, 'private.lance'));
  movePath(path.join(localRoot, 'sync.vault'), path.join(dst, 'sync.vault'));
  movePath(legacySyncFile(), path.join(dst, 'sync.vault'));
  movePath(path.join(localRoot, 'harness-root.json'), path.join(dst, 'harness-root.json'));
  movePath(legacyHarnessRootFile(), path.join(dst, 'harness-root.json'));
  if (!fs.existsSync(path.join(dst, 'harness-root.json'))) {
    try { fs.writeFileSync(path.join(dst, 'harness-root.json'), JSON.stringify({ root: harnessRoot }), 'utf8'); } catch (_) {}
  }
  const guestWs = path.join(localRoot, 'workspace');
  try { fs.mkdirSync(guestWs, { recursive: true }); } catch (_) {}
  try { fs.writeFileSync(path.join(localRoot, 'harness-root.json'), JSON.stringify({ root: guestWs }), 'utf8'); } catch (_) {}
  return true;
}
function reloadAccountScope() {
  loadHarnessRoot();
  try { lanceStore.close(); } catch (_) {}
}

/* Windows 控制台（dir/卷标/中文目录名）默认 GBK(CP936) 输出，按 UTF-8 解码会出现  乱码。
   先以 fatal UTF-8 试解（纯 ASCII / 真 UTF-8 输出直接命中），失败再回退 GBK，保证观察文本可读。 */
function decodeConsole(buf) {
  if (!buf || !buf.length) return '';
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch (_) {}
  try { return new TextDecoder('gbk').decode(b); } catch (_) {}
  return b.toString('utf8');
}

function safePath(p) {
  if (typeof p !== 'string' || !p.trim()) throw new Error('路径为空');
  const abs = path.resolve(harnessRoot, p.trim());
  if (abs !== harnessRoot && !abs.startsWith(harnessRoot + path.sep)) throw new Error('沙箱拒绝：路径越出工作区 ' + harnessRoot);
  return abs;
}
// FileStore（003 L1）：附件/站点产物/工具输出统一登记；getRoot 闭包跟随工作区切换
const fileStore = createFileStore({ getRoot: () => harnessRoot });
ipcMain.handle('file-put', (e, a) => fileStore.put(a));
ipcMain.handle('file-list', (e, q) => fileStore.list(q));
ipcMain.handle('file-link', (e, id) => fileStore.link(id));
ipcMain.handle('file-read', (e, p) => fileStore.read(p && p.id, p && p.maxBytes));
const trunc = (s, n) => (s.length > n ? s.slice(0, n) + '\n…[截断 ' + (s.length - n) + ' 字]' : s);

ipcMain.handle('harness-root', () => ({ root: harnessRoot }));
ipcMain.handle('harness-set-root', (e, r) => {
  if (typeof r === 'string' && fs.existsSync(r) && fs.statSync(r).isDirectory()) { harnessRoot = path.resolve(r); saveHarnessRoot(); return { ok: true, root: harnessRoot }; }
  return { ok: false, error: '目录不存在' };
});
ipcMain.handle('harness-pick-root', async () => {
  const r = await dialog.showOpenDialog(win, { title: '选择 Harness 工作区（可切到其它盘/目录）', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  harnessRoot = r.filePaths[0];
  saveHarnessRoot();
  return { ok: true, root: harnessRoot };
});
ipcMain.handle('harness-sysinfo', () => ({
  ok: true,
  info: {
    platform: process.platform, release: require('os').release(), arch: process.arch,
    cpus: require('os').cpus().length, memGB: Math.round(require('os').totalmem() / 1073741824),
    node: process.versions.node, electron: process.versions.electron,
    workspace: harnessRoot, time: new Date().toLocaleString('zh-CN')
  }
}));
ipcMain.handle('harness-list', (e, args) => {
  try {
    const dir = safePath((args && args.path) || '.');
    const ents = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 200).map((d) => {
      let size = null;
      try { if (d.isFile()) size = fs.statSync(path.join(dir, d.name)).size; } catch (_) {}
      return { name: d.name, dir: d.isDirectory(), size };
    });
    return { ok: true, path: dir, entries: ents };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('harness-read', (e, args) => {
  try {
    const f = safePath(args && args.path);
    const st = fs.statSync(f);
    if (st.isDirectory()) return { ok: false, error: '目标是目录，请用 fs.list' };
    const cap = Math.min(parseInt((args && args.maxBytes) || 65536, 10) || 65536, 262144);
    if (st.size > cap) return { ok: false, error: '文件过大（' + st.size + 'B > ' + cap + 'B），请提高 maxBytes 或换文件' };
    const buf = fs.readFileSync(f);
    if (buf.includes(0)) return { ok: false, error: '二进制文件，拒绝读取' };
    return { ok: true, path: f, bytes: st.size, content: trunc(buf.toString('utf8'), 20000) };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('harness-write', (e, args) => {
  try {
    const f = safePath(args && args.path);
    const content = String((args && args.content) == null ? '' : args.content);
    if (content.length > 524288) return { ok: false, error: '内容超过 512KB 上限' };
    let undoId = null;
    if (fs.existsSync(f)) {
      undoId = 'u' + Date.now() + Math.random().toString(36).slice(2, 6);
      undoBin.set(undoId, { path: f, prev: fs.readFileSync(f) });
      if (undoBin.size > 40) undoBin.delete(undoBin.keys().next().value);
    } else {
      undoId = 'u' + Date.now() + Math.random().toString(36).slice(2, 6);
      undoBin.set(undoId, { path: f, prev: null });
    }
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content, 'utf8');
    // 工具输出登记为资源（038 P0-T3）：观察/终答带 pcfile:// 引用而非裸路径
    const reg = fileStore.put({ srcPath: path.relative(harnessRoot, f), name: path.basename(f), origin: 'tool-output' });
    return { ok: true, path: f, bytes: Buffer.byteLength(content), undoId, created: undoBin.get(undoId).prev === null, fileId: reg.ok ? reg.file.id : undefined, uri: reg.ok ? reg.uri : undefined, relPath: reg.ok ? reg.file.relPath : undefined };
  } catch (err) { return { ok: false, error: err.message }; }
});
// 附件落 FileStore（038 P0-T1 收编）：二进制附件登记为资源，模型拿 pcfile:// 引用 + 工作区相对路径
ipcMain.handle('harness-save-atts', (e, list) => {
  try {
    const out = [];
    for (const a of (Array.isArray(list) ? list : [])) {
      const r = fileStore.put({ name: a && a.name, dataUrl: a && a.dataUrl, mime: a && a.mime, origin: 'upload', session: a && a.session });
      if (r.ok) out.push({ name: r.file.name, path: r.file.relPath, uri: r.uri, bytes: r.file.size });
    }
    return { ok: true, files: out };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('harness-undo', (e, id) => {
  const rec = undoBin.get(id);
  if (!rec) return { ok: false, error: '无可撤销记录' };
  try {
    if (rec.prev === null) fs.unlinkSync(rec.path);
    else fs.writeFileSync(rec.path, rec.prev);
    undoBin.delete(id);
    return { ok: true, path: rec.path };
  } catch (err) { return { ok: false, error: err.message }; }
});
/* 本机文件定位（只读）：Harness/Agent 终答与观察里的绝对路径可点击定位。
   与 Harness 沙箱不同，这里不限于工作区（模型可能写到别处），但只做存在性校验 +
   资源管理器定位/受限打开，没有任何写入通道；脚本/可执行文件一律只定位不启动。 */
function resolveShownPath(p) {
  const raw = String(p || '').trim();
  if (!raw) throw new Error('路径为空');
  let f = raw;
  if (/^file:/i.test(raw)) { try { f = require('url').fileURLToPath(raw); } catch (_) {} }
  if (!path.isAbsolute(f)) f = path.resolve(harnessRoot, f);
  return f;
}
ipcMain.handle('path-info', (e, p) => {
  try {
    const f = resolveShownPath(p);
    if (!fs.existsSync(f)) return { ok: false, error: '路径不存在', path: f };
    const st = fs.statSync(f);
    return { ok: true, path: f, dir: st.isDirectory(), size: st.size, mtime: st.mtimeMs };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('path-reveal', (e, p) => {
  try {
    const f = resolveShownPath(p);
    if (!fs.existsSync(f)) return { ok: false, error: '路径不存在', path: f };
    if (fs.statSync(f).isDirectory()) shell.openPath(f); else shell.showItemInFolder(f);
    return { ok: true, path: f };
  } catch (err) { return { ok: false, error: err.message }; }
});
// 打开白名单：只放文档/图片/媒体，脚本（.js/.bat/.ps1 等）与可执行文件禁止启动，只能定位
const SHOW_OPEN_EXT = new Set(['.txt', '.md', '.markdown', '.json', '.csv', '.log', '.pdf',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico',
  '.mp4', '.webm', '.mp3', '.wav', '.mov']);
ipcMain.handle('path-open', async (e, p) => {
  try {
    const f = resolveShownPath(p);
    if (!fs.existsSync(f)) return { ok: false, error: '路径不存在', path: f };
    const st = fs.statSync(f);
    if (!st.isDirectory() && !SHOW_OPEN_EXT.has(path.extname(f).toLowerCase())) {
      return { ok: false, error: '该类型不走「打开」（脚本/可执行文件不允许启动），请用「在资源管理器中显示」', path: f };
    }
    const err = await shell.openPath(f);
    return err ? { ok: false, error: err, path: f } : { ok: true, path: f };
  } catch (err) { return { ok: false, error: err.message }; }
});
const EXEC_BIN = new Set(['node', 'npm', 'npx', 'git', 'python', 'pip', 'dir', 'ls', 'pwd']);
ipcMain.handle('harness-exec', (e, args) => {
  const cmd = String((args && args.cmd) || '').trim();
  if (!cmd) return Promise.resolve({ ok: false, error: '命令为空' });
  if (/[;|&><`$\n]/.test(cmd)) return Promise.resolve({ ok: false, error: '白名单拒绝：禁止管道/重定向/串联符' });
  const bin = cmd.split(/\s+/)[0].replace(/\.exe$/i, '');
  if (!EXEC_BIN.has(bin)) return Promise.resolve({ ok: false, error: '白名单拒绝：' + bin + '（允许 ' + [...EXEC_BIN].join('/') + '）' });
  return new Promise((res) => {
    exec(cmd, { cwd: harnessRoot, timeout: 15000, maxBuffer: 1048576, windowsHide: true, encoding: 'buffer' }, (err, stdout, stderr) => {
      const out = decodeConsole(stdout), errOut = decodeConsole(stderr);
      res({
        ok: !err || err.code === 0, code: err ? (err.code || 1) : 0,
        stdout: trunc(out, 8000), stderr: trunc(errOut, 4000),
        error: err && err.code !== 0 ? trunc(errOut || String(err.message), 300) : undefined
      });
    });
  });
});

function createWindow() {
  win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: '#0a0d16',
    title: '聚言 PolyChat · 免费 Web 端 AI 聚合对话台',
    icon: APP_ICON,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      webviewTag: true,
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });

  try { win.setIcon(APP_ICON); } catch (_) {}
  win.webContents.setUserAgent(CLEAN_UA);
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  if (devReload) devReload.installWindow(win);

  // Every embedded <webview> guest: clean UA, popup login windows share the same session.
  win.webContents.on('did-attach-webview', (event, guest) => {
    guest.setUserAgent(CLEAN_UA);
    guest.setBackgroundThrottling(false);
    // OpenCode 是外部应用视图：弹窗/外链交给系统浏览器，不套站点登录窗口逻辑。
    let part = '';
    try { part = guest.session.getPartition() || ''; } catch (_) {}
    if (part === 'persist:opencode') {
      try {
        guest.session.setPermissionRequestHandler((wc, permission, cb) => {
          cb(['clipboard-read', 'clipboard-sanitized-write', 'clipboard-write', 'fullscreen'].includes(permission));
        });
      } catch (_) {}
      guest.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//i.test(url)) { try { shell.openExternal(url); } catch (_) {} }
        return { action: 'deny' };
      });
      return;
    }
    try { netCapture.attach(guest); } catch (_) {}
    guest.on('destroyed', () => netCapture.detach(guest));
    guest.setWindowOpenHandler(({ url }) => {
      const child = new BrowserWindow({
        width: 980,
        height: 820,
        parent: win,
        title: '登录 / 验证',
        icon: APP_ICON,
        autoHideMenuBar: true,
        backgroundColor: '#0a0d16',
        webPreferences: {
          session: guest.session,
          backgroundThrottling: false,
          contextIsolation: true,
          nodeIntegration: false
        }
      });
      try { child.setIcon(APP_ICON); } catch (_) {}
      child.webContents.setUserAgent(CLEAN_UA);
      child.loadURL(url);
      // When the login popup finishes and closes itself, nothing else needed —
      // cookies live in the shared persist session.
      return { action: 'deny' };
    });
    guest.on('render-process-gone', () => {
      try { win.webContents.send('guest-crashed', guest.getWebContentsId()); } catch (_) {}
    });
  });

  win.on('closed', () => { win = null; });
}

/* ================= MCP 生态接入（FR-1 / todo-001） =================
   手写 Streamable HTTP（JSON-RPC 2.0）MCP 服务：零新增依赖，只监听 127.0.0.1，
   Bearer 令牌存 mcp.vault（safeStorage 加密），UI 可显示/复制/轮换。
   工具的真正执行在渲染进程（只有它能触达 webview）；主进程负责协议、鉴权、
   callId→渲染进程的 pending 映射与超时。日额度只记账不封顶（#36 决议）。 */
const brainFile = () => path.join(app.getPath('userData'), 'brain.vault');   // FR-3：大脑后端 Key 保险箱
/* 011 S6：MCP 令牌与向量按账号落位；profile 也已在 S2 迁入同一命名空间。 */
const accountRoot = () => accountRootOf(currentAccountId());
function ensureAccountDir() { const d = accountRoot(); fs.mkdirSync(d, { recursive: true }); return d; }
const mcpFileFor = (accountId) => path.join(accountRootOf(accountId), 'mcp.vault');
const legacyMcpFile = () => path.join(app.getPath('userData'), 'mcp.vault');
const legacyMemoryVecFile = () => path.join(app.getPath('userData'), 'memory-vectors.json');
const memoryVecFile = () => path.join(accountRoot(), 'memory-vectors.json');   // S4：记忆向量派生索引（不进 profile / localStorage）
const memoryLanceDir = () => path.join(accountRoot(), 'private.lance');
const memorySharedLanceDir = (tenantId) => path.join(accountRoot(), 'tenants', String(tenantId || 'local'), 'shared.lance');
function migrateLegacyVectorFile() {
  try {
    // 旧根目录向量没有 accountId，不能安全判断归属；只迁给匿名 local，登录账号从 pc.memory 重建。
    if (currentAccountId() !== 'local') return false;
    const dst = memoryVecFile();
    if (fs.existsSync(dst) || !fs.existsSync(legacyMemoryVecFile())) return false;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(legacyMemoryVecFile(), dst);
    return true;
  } catch (_) { return false; }
}
const MCP_PORTS = [17322, 17323, 17324, 17325, 17326];   // 17321 已被 OAuth 回调占用
const MCP_SERVER_INFO = { name: 'polychat', title: '聚言 PolyChat', version: '1.0.2' };
const MCP_INSTRUCTIONS = '聚言 PolyChat：免费网页端 AI 聚合台。site_status 查站点池 → aggregate_ask 多站对照问答 / site_image_gen 站点生图。发送与人工交互互斥，请容忍排队；禁言站点会被硬拦截。';
const MCP_BODY_MAX = 2 * 1024 * 1024;
let mcpSdkHandler = null;   // 2026-07-28 现代协议入口（官方 SDK）
let mcpNodeHandler = null;  // web-standard handler → node:http 适配
const MCP_TOOLS = [
  {
    name: 'site_status',
    description: '查询 PolyChat 各免费网页端站点的接入状态：是否参与聚合、webview 是否就绪、禁言/限制、今日剩余自动额度（只记账不封顶）。调用任何问答/生图工具前先查一次。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    timeout: 15000
  },
  {
    name: 'aggregate_ask',
    description: '向一个或多个免费网页端站点并发/串行提问并回收全部回复（多模型对照）。返回 primary 主回复、逐站文本、回复中的图片外链与治理信息（排队毫秒数等）。与人工交互发送互斥，繁忙时最多排队 120s。',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '要发给站点的问题文本（≤4000 字）' },
        sites: { type: 'array', items: { type: 'string' }, description: '站点 id 列表（见 site_status）；缺省 = 当前参与聚合的全部站点' },
        timeout_ms: { type: 'number', description: '单站等待回复的上限毫秒（15000–600000，默认 180000）' }
      },
      required: ['question'],
      additionalProperties: false
    },
    timeout: 300000
  },
  {
    name: 'site_image_gen',
    description: '让指定网页端站点生成一张图片，返回可下载的图片外链（image_urls）与内联图计数。多数站点需要 prompt 明确「生成图片」意图；未命中时 note 会给出提示。',
    inputSchema: {
      type: 'object',
      properties: {
        site: { type: 'string', description: '站点 id（见 site_status，如 doubao / qianwen / demo）' },
        prompt: { type: 'string', description: '生图提示词' },
        timeout_ms: { type: 'number', description: '等待上限毫秒（15000–600000，默认 240000）' }
      },
      required: ['site', 'prompt'],
      additionalProperties: false
    },
    timeout: 300000
  },
  {
    name: 'memory_search',
    description: '检索 PolyChat 本地记忆库（关键词 + 可选向量语义混合，最多返回 20 条、正文截 800 字）。向量不可用时自动回退关键词。记忆仅存本机，经此工具对外提供调用。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索词（大小写不敏感；空串＝最近记忆）' },
        limit: { type: 'number', description: '返回条数上限（1–20，默认 10）' }
      },
      required: [],
      additionalProperties: false
    },
    timeout: 15000
  },
  {
    name: 'memory_write',
    description: '向 PolyChat 本地记忆库写入一条记忆（标题缺省取正文前 30 字，tags 可选）。与「记忆库」UI 同源，本地存储不上云。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '记忆正文（≤8000 字）' },
        title: { type: 'string', description: '标题（可选）' },
        tags: { type: 'array', items: { type: 'string' }, description: '标签列表（可选）' }
      },
      required: ['text'],
      additionalProperties: false
    },
    timeout: 15000
  }
];
let mcpCfg = null;                    // 本机游客账户的 { enabled, supply, token, tokenId, accountId, scopes, port }
let mcpServer = null;
let mcpSeq = 0;
const mcpPending = new Map();         // callId -> {resolve,reject}
const mcpStats = { calls: 0, errors: 0, lastAt: null, perTool: {} };

function mcpTokenId(token) {
  return 't_' + crypto.createHash('sha256').update(String(token || '')).digest('hex').slice(0, 16);
}
/* 旧版本把令牌放在 userData 根目录；升级后归并到 accounts/local/mcp.vault。
   单机游客模型下没有 A/B 账号令牌，旧全局令牌只迁移一次。 */
function mcpMigrateLegacy(accountId) {
  try {
    const dst = mcpFileFor(accountId), src = legacyMcpFile();
    if (fs.existsSync(dst) || !fs.existsSync(src)) return false;
    const cfg = vaultRead(src);
    if (!cfg) return false;
    cfg.accountId = 'local';
    cfg.tenantId = 'local';
    cfg.scopes = Array.isArray(cfg.scopes) ? cfg.scopes : ['memory:read', 'memory:write', 'supply'];
    cfg.tokenId = cfg.token ? mcpTokenId(cfg.token) : '';
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    vaultWrite(dst, cfg);
    try { fs.renameSync(src, src + '.migrated'); } catch (_) { try { fs.unlinkSync(src); } catch (_) {} }
    return true;
  } catch (_) { return false; }
}
function mcpSave(cfg) {
  const file = mcpFileFor((cfg && cfg.accountId) || currentAccountId());
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); vaultWrite(file, cfg); } catch (_) {}
}
function mcpEnsureCfg() {
  const aid = currentAccountId();
  if (mcpCfg && mcpCfg.accountId === aid && mcpCfg.token) return mcpCfg;
  const prev = mcpCfg && mcpCfg.accountId !== aid ? mcpCfg : null;
  if (aid === 'local') mcpMigrateLegacy('local');
  const file = mcpFileFor(aid);
  const cfg = vaultRead(file) || {};
  let dirty = false;
  if (cfg.accountId !== aid) { cfg.accountId = aid; dirty = true; }
  if (cfg.tenantId !== 'local') { cfg.tenantId = 'local'; dirty = true; }
  if (!Array.isArray(cfg.scopes) || !cfg.scopes.length) {
    cfg.scopes = ['memory:read', 'memory:write', 'supply']; dirty = true;
  }
  if (!cfg.token) { cfg.token = crypto.randomBytes(24).toString('hex'); dirty = true; }
  const tid = mcpTokenId(cfg.token);
  if (cfg.tokenId !== tid) { cfg.tokenId = tid; dirty = true; }
  // 新工作区还没自己的开关时，沿用正在跑的服务，避免一登录就把本机 MCP 关掉。
  if (cfg.enabled == null && cfg.supply == null && prev && mcpServer && (prev.enabled || prev.supply)) {
    cfg.enabled = !!prev.enabled;
    cfg.supply = !!prev.supply;
    const live = mcpServerPort();
    if (live) cfg.port = live;
    dirty = true;
  }
  if (dirty) mcpSave(cfg);
  mcpCfg = cfg;
  return cfg;
}
function mcpAuthorize(req) {
  const cfg = mcpEnsureCfg();
  const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
  if (!m) return { ok: false, status: 401, reason: 'missing' };
  const tok = m[1].trim();
  if (tok === cfg.token) {
    return { ok: true, cfg, ctx: accessContext('mcp', { tenantId: cfg.tenantId || 'local', accountId: cfg.accountId, tokenId: cfg.tokenId, scopes: cfg.scopes }) };
  }
  return { ok: false, status: 401, reason: 'invalid_token' };
}

function mcpJson(res, code, obj, extraHeaders) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...(extraHeaders || {}) });
  res.end(obj === undefined ? '' : JSON.stringify(obj));
}

function mcpToolResult(ok, data, error) {
  const text = ok ? JSON.stringify(data, null, 2) : JSON.stringify({ error: String(error || '工具执行失败') });
  return { content: [{ type: 'text', text }], isError: !ok };
}

/* 渲染进程应答超时 = 工具 timeout + 站点自身等待余量；聚合最坏 600s + 排队 120s。
 * resolve 的是渲染进程完整应答 payload {ok,data,error,status?,retry_after?}（业务失败不 reject，
 * 由调用方按语义映射：MCP→isError，供给端点→HTTP 状态码）；仅传输级失败（超时/窗口没了）reject。
 * onEvent：供给流式回调（mcp-stream 事件：{text, site, context}），用于 SSE 真流式；调用方可通过返回的
 * promise.callId 在客户端断开时发送 mcp-abort 取消该轮。 */
const mcpStreamHooks = new Map();     // callId -> (ev) => void
function mcpCallRenderer(tool, args, timeoutMs, ctx, onEvent) {
  const callId = 'c' + (++mcpSeq);
  const promise = new Promise((resolve, reject) => {
    if (!win || win.isDestroyed()) { reject(new Error('应用窗口未就绪，无法执行 MCP 工具')); return; }
    const done = (fn, arg) => { clearTimeout(timer); mcpPending.delete(callId); mcpStreamHooks.delete(callId); fn(arg); };
    const fail = (e) => done(reject, e);
    const timer = setTimeout(() => fail(new Error('渲染进程应答超时（' + Math.round(timeoutMs / 1000) + 's）')), timeoutMs + 20000);
    mcpPending.set(callId, { resolve: (v) => done(resolve, v), reject: fail });
    if (typeof onEvent === 'function') mcpStreamHooks.set(callId, onEvent);
    try { win.webContents.send('mcp-task', { callId, tool, args, accessContext: ctx ? { ...ctx } : null }); } catch (e) { fail(e); }
  });
  promise.callId = callId;
  return promise;
}
function mcpAbortCall(callId) {
  if (!callId) return;
  try { if (win && !win.isDestroyed()) win.webContents.send('mcp-abort', { callId }); } catch (_) {}
}
ipcMain.on('mcp-stream', (event, msg) => {
  const h = msg && mcpStreamHooks.get(msg.callId);
  if (h) { try { h({ text: String(msg.text || ''), site: String(msg.site || ''), context: String(msg.context || ''), meta: msg.meta || null }); } catch (_) {} }
});

async function mcpRunTool(name, args, ctx) {
  const def = MCP_TOOLS.find((t) => t.name === name);
  if (!def) return mcpToolResult(false, null, '未知工具：' + name);
  const a = args && typeof args === 'object' ? args : {};
  const tms = Math.min(Math.max(Number(a.timeout_ms) || def.timeout, 15000), 660000);
  mcpStats.calls++; mcpStats.lastAt = Date.now();
  mcpStats.perTool[name] = (mcpStats.perTool[name] || 0) + 1;
  try {
    const pl = await mcpCallRenderer(name, a, tms, ctx);
    if (pl && pl.ok) return mcpToolResult(true, pl.data);
    mcpStats.errors++;
    return mcpToolResult(false, null, (pl && pl.error) || '渲染进程返回未知错误');
  } catch (e) {
    mcpStats.errors++;
    return mcpToolResult(false, null, e.message);
  }
}

/* 低层 Server 由官方 SDK 负责 JSON-RPC / 协议版本 / 错误码；这里只注册工具面。 */
function mcpBuildServer(ctx) {
  const srv = new McpSdkServer(MCP_SERVER_INFO, { capabilities: { tools: {} }, instructions: MCP_INSTRUCTIONS });
  srv.setRequestHandler('tools/list', async () => ({
    tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))
  }));
  srv.setRequestHandler('tools/call', async (request) => {
    const p = (request && request.params) || {};
    return mcpRunTool(String(p.name || ''), p.arguments || {}, ctx);
  });
  return srv;
}

/* 现代 2026-07-28 入口：无状态、每请求一个 Server；legacy 由下面的 Node 传输单独兼容，
   避免 SDK 默认 legacy SSE 改变旧客户端的 JSON 响应形态。 */
function mcpCreateSdkHandler() {
  mcpSdkHandler = createMcpHandler(({ authInfo }) => {
    const ctx = (authInfo && authInfo.polychatCtx) || accessContext('mcp');
    return mcpBuildServer(ctx);
  }, {
    legacy: 'reject',
    maxRequestBodySize: MCP_BODY_MAX,
    onerror: (e) => console.warn('[mcp] ' + (e && e.message))
  });
  mcpNodeHandler = toNodeHandler(mcpSdkHandler, {
    maxRequestBodySize: MCP_BODY_MAX,
    onerror: (e) => console.warn('[mcp] adapter ' + (e && e.message))
  });
}

/* ---- 供给端点（FR-2）：OpenAI 兼容 /v1，与 MCP 同端口同令牌 ---- */
const oaCache = new Map();            // sha256(accountId+model+prompt) -> {ts, body, site}
function oaCacheTtl(cfg) { return Number((cfg || mcpCfg) && (cfg || mcpCfg).cacheTtlMs) || 24 * 3600 * 1000; }
/* FR-5 治理可视化：供给运行期统计（内存累计，重启清零，与 oaCache 同生命周期） */
const oaStats = {
  hit: 0, miss: 0, queue_sum: 0, queue_n: 0, queue_max: 0,
  // 031：供给上下文追踪的聚合指标（traceId 明细落 docs/supply-traces）
  ctx: { total: 0, reuse: 0, fresh: 0, cache: 0, header: 0, no_header: 0, prompt_trunc: 0, timeout_partial: 0, late_growth: 0, cid_missing: 0, cid_changed: 0, gap: 0, suspect: 0, failover: 0, reasons: {}, recent: [] }
};
/* ---------------- 031 供给 trace 账本（会话 ID / Web cid / 截断证据） ----------------
   设计见 docs/todo/031-thread-trace.md。默认不记录正文与令牌；开发版写项目 docs/supply-traces，
   安装版写 userData；测试可用 POLYCHAT_SUPPLY_TRACE_DIR 覆盖。 */
let supplyTraceCleaned = false;
function supplyTraceDir() {
  if (process.env.POLYCHAT_SUPPLY_TRACE_DIR) return path.resolve(process.env.POLYCHAT_SUPPLY_TRACE_DIR);
  if (!app.isPackaged) return path.join(__dirname, 'docs', 'supply-traces');
  return path.join(app.getPath('userData'), 'supply-traces');
}
function supplyTraceDay(ts) {
  const d = new Date(ts || Date.now());
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function supplyNewId(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
function supplyTraceCleanup(dir) {
  if (supplyTraceCleaned) return;
  supplyTraceCleaned = true;
  try {
    const now = Date.now();
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const fp = path.join(dir, ent.name);
      let st; try { st = fs.statSync(fp); } catch (_) { continue; }
      if (ent.isDirectory() && ent.name === 'anomalies') continue;
      if (ent.isFile() && /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(ent.name) && now - st.mtimeMs > 7 * 86400000) fs.rmSync(fp, { force: true });
    }
    const ad = path.join(dir, 'anomalies');
    if (fs.existsSync(ad)) for (const n of fs.readdirSync(ad)) {
      const fp = path.join(ad, n); let st; try { st = fs.statSync(fp); } catch (_) { continue; }
      if (now - st.mtimeMs > 30 * 86400000) fs.rmSync(fp, { force: true });
    }
  } catch (_) {}
}
function supplyTraceAppend(rec, anomaly, replyTail) {
  try {
    const dir = supplyTraceDir();
    fs.mkdirSync(dir, { recursive: true });
    supplyTraceCleanup(dir);
    const file = path.join(dir, supplyTraceDay(rec.ts) + '.jsonl');
    try { if (fs.existsSync(file) && fs.statSync(file).size > 5 * 1024 * 1024) return; } catch (_) {}
    fs.appendFileSync(file, JSON.stringify(rec) + '\n');
    if (anomaly) {
      const ad = path.join(dir, 'anomalies');
      fs.mkdirSync(ad, { recursive: true });
      fs.writeFileSync(path.join(ad, rec.trace + '.json'), JSON.stringify(Object.assign({}, rec, { reply_tail: String(replyTail || '').slice(-200) }), null, 2));
    }
  } catch (_) {}
}
function supplyTraceFlags(rec) {
  const f = [];
  const s = rec.session || {}, d = rec.decision || {}, req = rec.req || {}, run = rec.run || {}, web = rec.web || {}, reply = rec.reply || {};
  if (!s.header) f.push('no_session_header');
  if (s.source === 'header_new') f.push('header_new');
  if (s.source === 'genesis_diverged') f.push('genesis_diverged');
  if (s.diverged) f.push('session_diverged');
  if (req.prompt_truncated) f.push('prompt_truncated');
  if (run.timeout_partial) f.push('timeout_partial');
  if (Number(run.late_growth_chars) > 0) f.push('late_growth');
  if (web.cid_missing) f.push('cid_missing');
  if (web.cid_changed) f.push('cid_changed');
  if (Number(web.gap) > 1) f.push('acked_gap');
  if (reply.tail_suspect) f.push('reply_suspect');
  if (run.failovers && run.failovers.length) f.push('failover');
  return f;
}
function supplyTraceAnomaly(flags) {
  return ['genesis_diverged', 'session_diverged', 'prompt_truncated', 'timeout_partial', 'late_growth', 'cid_missing', 'cid_changed', 'acked_gap', 'reply_suspect'].some((x) => flags.includes(x));
}
function supplyCtxBump(rec) {
  const c = oaStats.ctx;
  c.total++;
  if (rec.cache && rec.cache.hit) c.cache++;
  if (rec.session && rec.session.header) c.header++; else c.no_header++;
  const mode = (rec.decision && rec.decision.mode) || '';
  const reason = (rec.decision && rec.decision.reason) || '';
  if (mode === 'reuse') c.reuse++; else if (mode === 'fresh') c.fresh++;
  const rk = (mode || '?') + ':' + (reason || '?');
  c.reasons[rk] = (c.reasons[rk] || 0) + 1;
  const flags = rec.flags || [];
  if (flags.includes('prompt_truncated')) c.prompt_trunc++;
  if (flags.includes('timeout_partial')) c.timeout_partial++;
  if (flags.includes('late_growth')) c.late_growth++;
  if (flags.includes('cid_missing')) c.cid_missing++;
  if (flags.includes('cid_changed')) c.cid_changed++;
  if (flags.includes('acked_gap')) c.gap++;
  if (flags.includes('reply_suspect')) c.suspect++;
  if (flags.includes('failover')) c.failover++;
  c.recent.unshift({
    trace: rec.trace, ts: rec.ts, site: rec.site || '', session: rec.thread || '',
    cid: (rec.web && rec.web.cid_after) || '',
    header: !!(rec.session && rec.session.header), source: (rec.session && rec.session.source) || '',
    mode, reason, flags: flags.filter((f) => f !== 'no_session_header').slice(0, 6), ms: (rec.run && rec.run.total_ms) || 0
  });
  if (c.recent.length > 12) c.recent.length = 12;
}
function supplyTraceHeaders(rec) {
  const t = rec && rec.trace ? { 'X-Polychat-Trace-Id': rec.trace } : {};
  const s = rec && rec.session;
  if (s) {
    t['X-Polychat-Session'] = rec.thread || '';
    t['X-Polychat-Session-Source'] = s.source || '';
  }
  const d = rec && rec.decision;
  if (d && d.mode) t['X-Polychat-Context'] = d.mode;
  const w = rec && rec.web;
  if (w && w.cid_after) {
    t['X-Polychat-Web-Session'] = String(w.cid_after);
    if (w.cid_source) t['X-Polychat-Web-Session-Source'] = String(w.cid_source);
  }
  if (rec && rec.req && rec.req.prompt_truncated) t['X-Polychat-Prompt-Truncated'] = '1';
  if (rec && rec.run && rec.run.timeout_partial) t['X-Polychat-Truncated'] = '1';
  if (rec && rec.reply && rec.reply.tail_suspect) t['X-Polychat-Reply-Suspect'] = '1';
  return t;
}
function oaCacheGet(key, cfg) {
  const e = oaCache.get(key);
  if (!e) return null;
  if (Date.now() - e.ts > oaCacheTtl(cfg)) { oaCache.delete(key); return null; }
  return e;
}
function oaError(res, code, message, type, extraHeaders) {
  mcpJson(res, code, { error: { message, type, param: null, code: null } }, extraHeaders || {});
}
function lastUserText(messages) {
  const m = [...messages].reverse().find((x) => x && x.role === 'user');
  if (!m) return '';
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.content)) return m.content.filter((p) => p && p.type === 'text').map((p) => p.text || '').join('\n');
  return '';
}
/* SSE 回放：仅用于缓存命中（答案已在手，按 24 码点/片快速回放，≤2.5s）。
   真实供给走 mcpCallRenderer 的 onEvent 增量直写，首 token 实时下发。 */
function oaStream(res, out, headers, includeUsage) {
  res.writeHead(200, Object.assign({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' }, headers || {}));
  const base = { id: out.id, object: 'chat.completion.chunk', created: out.created, model: out.model };
  const send = (o) => { try { res.write('data: ' + JSON.stringify(o) + '\n\n'); } catch (_) {} };
  send(Object.assign({}, base, { choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }));
  const cps = Array.from(out.choices[0].message.content || '');
  const cachedFinish = out.choices[0].finish_reason || 'stop';
  const CH = 24;
  const n = Math.max(1, Math.ceil(cps.length / CH));
  const delay = n > 1 ? Math.max(5, Math.floor(Math.min(2500, cps.length * 8) / n)) : 0;
  let i = 0;
  const tick = () => {
    if (res.writableEnded) return;
    if (i >= cps.length) {
      send(Object.assign({}, base, { choices: [{ index: 0, delta: {}, finish_reason: cachedFinish }] }));
      if (includeUsage && out.usage) send(Object.assign({}, base, { choices: [], usage: out.usage }));
      try { res.write('data: [DONE]\n\n'); res.end(); } catch (_) {}
      return;
    }
    send(Object.assign({}, base, { choices: [{ index: 0, delta: { content: cps.slice(i, i + CH).join('') }, finish_reason: null }] }));
    i += CH;
    setTimeout(tick, delay);
  };
  tick();
}
async function mcpSupplyHttp(res, u, body, cfg, ctx, req) {
  const c = cfg || mcpEnsureCfg();
  const actx = ctx || accessContext('ui');
  if (!c.supply) { oaError(res, 503, 'OpenAI 供给端点未启用：请在 PolyChat「账号与同步 → 生态接入」开启', 'service_unavailable'); return; }
  if (u === '/v1/models') {
    mcpJson(res, 200, {
      object: 'list',
      data: [{
        id: 'polychat-web', object: 'model', created: Math.floor(Date.now() / 1000), owned_by: 'polychat-web-pool',
        // 032：工具调用由 PolyChat 做「OpenAI tool_calls ↔ 网页文本决策」翻译，客户端执行工具
        context_length: 12000, max_output_tokens: 4096,
        capabilities: { text: true, vision: false, tools: true, streaming: true },
        supports_tools: true
      }]
    });
    return;
  }
  if (u !== '/v1/chat/completions') { oaError(res, 404, '未知路径：' + u, 'invalid_request_error'); return; }
  const model = String(body.model || 'polychat-web');
  if (model !== 'polychat-web') { oaError(res, 400, '仅支持模型 polychat-web（收到：' + model + '；按站模型 id 列 P1）', 'invalid_request_error'); return; }
  const wantStream = body.stream === true;
  const wantUsage = !!(body.stream_options && body.stream_options.include_usage);
  if (!Array.isArray(body.messages)) { oaError(res, 400, '缺少 messages 数组', 'invalid_request_error'); return; }
  // messages 整包下发（渲染层负责 system/历史截断）；这里只做基本体积防护
  const msgs = body.messages.filter((m) => m && typeof m === 'object').slice(-60);
  const promptText = String(lastUserText(msgs) || '').trim();
  if (!promptText) { oaError(res, 400, 'messages 中没有 user 文本内容', 'invalid_request_error'); return; }
  if (promptText.length > 20000) { oaError(res, 400, '最后一条 user 消息过长（' + promptText.length + ' > 20000 字）', 'invalid_request_error'); return; }
  // 032：OpenAI tool calling 翻译层。tool_choice:"none" 时按文本处理；工具请求绕过文本缓存。
  const toolsReq = (Array.isArray(body.tools) ? body.tools : [])
    .filter((t) => t && t.type === 'function' && t.function && t.function.name)
    .slice(0, 24);
  const toolChoice = body.tool_choice === undefined ? 'auto' : body.tool_choice;
  const pcExt = body.polychat && typeof body.polychat === 'object' ? body.polychat : {};
  const rawProfile = String((req && req.headers && req.headers['x-polychat-prompt-profile']) || pcExt.prompt_profile || '').trim().toLowerCase();
  let promptProfile = ['auto', 'chat', 'tools-auto', 'tools-strict'].includes(rawProfile) ? rawProfile : 'auto';
  const toolWanted = toolsReq.length > 0 && toolChoice !== 'none';
  if (!toolWanted) promptProfile = 'chat';
  else if (promptProfile === 'auto') promptProfile = toolChoice === 'required' ? 'tools-strict' : 'tools-auto';
  const toolMode = toolWanted && promptProfile !== 'chat';
  const toolBypass = toolMode || msgs.some((m) => m && (m.role === 'tool' || (Array.isArray(m.tool_calls) && m.tool_calls.length)));
  const traceId = supplyNewId('tr_');
  const clientSession = String((req && req.headers && req.headers['x-polychat-session']) || '').trim();
  const provisionalSession = clientSession || supplyNewId('ps_');
  const extraH = Object.assign({ 'X-Polychat-Trace-Id': traceId },
    toolsReq.length ? { 'X-Polychat-Tools': toolMode ? 'emulated' : 'off', 'X-Polychat-Prompt-Profile': promptProfile } : {});
  const reqMeta = {
    messages: msgs.length,
    user_turns: msgs.filter((m) => m && m.role === 'user').length,
    chars: msgs.reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : Array.isArray(m.content) ? JSON.stringify(m.content).length : 0), 0),
    last_user_chars: promptText.length,
    prompt_truncated: false,
    dropped_turns: 0,
    tool_mode: toolMode,
    prompt_profile: promptProfile,
    tools_offered: toolsReq.length,
    tool_choice: typeof toolChoice === 'string' ? toolChoice : (toolChoice && toolChoice.function && toolChoice.function.name) || 'auto'
  };
  const traceBase = (over) => Object.assign({
    v: 1, trace: traceId, ts: Date.now(), account: actx.accountId, model: String(model), stream: wantStream,
    client: { header: !!clientSession, ua: String((req && req.headers && req.headers['user-agent']) || '').slice(0, 160) },
    site: '', thread: '', session: { header: !!clientSession, source: clientSession ? 'header' : 'provisional' },
    decision: {}, web: {}, req: Object.assign({}, reqMeta), cache: { hit: false },
    run: {}, reply: {}, flags: []
  }, over || {});
  // 缓存按「完整 messages」哈希：不同历史/系统提示不再互相污染（v2 构造器）
  const key = crypto.createHash('sha256')
    .update(actx.accountId + '\n' + model + '\n' + 'v2-messages' + '\n' + JSON.stringify(msgs))
    .digest('hex');
  const hit = toolBypass ? null : oaCacheGet(key, c);
  if (hit) {
    oaStats.hit++;
    const hContent = String((((hit.body || {}).choices || [])[0] || {}).message ? hit.body.choices[0].message.content : '');
    const hPartial = !!(hit.body && hit.body.choices && hit.body.choices[0] && hit.body.choices[0].finish_reason === 'length');
    const hrec = traceBase({
      thread: provisionalSession, site: hit.site || '',
      session: { header: !!clientSession, source: 'cache' },
      decision: { mode: 'cache', reason: 'cache_hit' },
      cache: { hit: true },
      run: { status: 'cache', queued_ms: 0, total_ms: 0, timeout_partial: hPartial },
      reply: { chars: hContent.length, sha: crypto.createHash('sha256').update(hContent).digest('hex').slice(0, 12), tail_suspect: '', timeout_partial: hPartial, late_growth_chars: 0 }
    });
    hrec.flags = supplyTraceFlags(hrec);
    supplyCtxBump(hrec);
    supplyTraceAppend(hrec, false, '');
    const hh = Object.assign({ 'X-Polychat-Cache': 'HIT', 'X-Polychat-Site': hit.site || '' }, extraH, supplyTraceHeaders(hrec));
    if (wantStream) oaStream(res, hit.body, hh, wantUsage);
    else mcpJson(res, 200, hit.body, hh);
    return;
  }
  mcpStats.calls++; mcpStats.lastAt = Date.now();
  mcpStats.perTool['supply'] = (mcpStats.perTool['supply'] || 0) + 1;

  const tStart = Date.now();
  const created = Math.floor(tStart / 1000);
  const outId = 'chatcmpl-polychat-' + created + '-' + key.slice(0, 8);
  const base = { id: outId, object: 'chat.completion.chunk', created, model: 'polychat-web' };
  let started = false, lastText = '', firstTokenMs = 0, aborted = false, callId = null, ctxMode = '';
  const streamMeta = {};
  const resSend = (o) => { try { if (!res.writableEnded) res.write('data: ' + JSON.stringify(o) + '\n\n'); } catch (_) {} };
  const startSSE = (site) => {
    if (started) return;
    started = true;
    const srec = {
      trace: traceId,
      thread: streamMeta.session || provisionalSession,
      session: { source: streamMeta.session_source || (clientSession ? 'header' : 'provisional') },
      decision: { mode: streamMeta.context || ctxMode || '' },
      req: { prompt_truncated: !!streamMeta.prompt_truncated },
      run: {}, reply: {}
    };
    res.writeHead(200, Object.assign({
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive', 'X-Accel-Buffering': 'no',
      'X-Polychat-Cache': 'MISS', 'X-Polychat-Site': site || '', 'X-Polychat-First-Token-Ms': String(firstTokenMs || 0)
    }, supplyTraceHeaders(srec), extraH));
    resSend(Object.assign({}, base, { choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }));
  };
  const writeDelta = (text, site) => {
    if (!wantStream || aborted || !text || text.length <= lastText.length) return;
    if (!started) startSSE(site);
    resSend(Object.assign({}, base, { choices: [{ index: 0, delta: { content: text.slice(lastText.length) }, finish_reason: null }] }));
    lastText = text;
  };
  const finishSSE = (usage, finishReason) => {
    resSend(Object.assign({}, base, { choices: [{ index: 0, delta: {}, finish_reason: finishReason || 'stop' }] }));
    if (wantUsage && usage) resSend(Object.assign({}, base, { choices: [], usage }));
    try { if (!res.writableEnded) { res.write('data: [DONE]\n\n'); res.end(); } } catch (_) {}
  };
  // 客户端断开 → 通知渲染进程取消（停止轮询、尝试点站点停止、释放站点预约）
  res.on('close', () => {
    if (res.writableEnded) return;
    aborted = true;
    mcpAbortCall(callId);
  });
  let pl;
  try {
    const call = mcpCallRenderer('openai_completion', {
      messages: msgs, timeout_ms: Number(body.timeout_ms) || undefined,
      tools: toolsReq, tool_choice: toolChoice, tool_mode: toolMode, prompt_profile: promptProfile,
      client_session: clientSession, client_ua: String((req && req.headers && req.headers['user-agent']) || '').slice(0, 160), account_id: actx.accountId, trace_id: traceId
    }, 660000, actx, (wantStream && !toolMode) ? (ev) => {
      if (ev.meta) {
        Object.assign(streamMeta, ev.meta);
        if (ev.meta.context) ctxMode = ev.meta.context;
        return;
      }
      if (ev.context) ctxMode = ev.context;
      if (!firstTokenMs) firstTokenMs = Date.now() - tStart;
      writeDelta(ev.text, ev.site);
    } : undefined);
    callId = call.callId;
    if (res.destroyed) mcpAbortCall(callId);
    pl = await call;
  } catch (e) {
    if (aborted) return;
    mcpStats.errors++;
    const erec = traceBase({
      thread: provisionalSession,
      session: { header: !!clientSession, source: clientSession ? 'header' : 'provisional' },
      decision: { mode: 'failed', reason: 'renderer_timeout' },
      run: { status: 'failed', error: String(e.message || e), total_ms: Date.now() - tStart },
      reply: { chars: 0, tail_suspect: '', timeout_partial: false, late_growth_chars: 0 }
    });
    erec.flags = supplyTraceFlags(erec);
    supplyCtxBump(erec);
    supplyTraceAppend(erec, false, '');
    oaError(res, 504, '聚合台应答超时：' + e.message, 'timeout_error', Object.assign({}, extraH, supplyTraceHeaders(erec)));
    return;
  }
  if (aborted) {
    const arec = traceBase({
      thread: provisionalSession,
      session: { header: !!clientSession, source: clientSession ? 'header' : 'provisional' },
      decision: { mode: 'aborted', reason: 'client_abort' },
      run: { status: 'aborted', total_ms: Date.now() - tStart, timeout_partial: !!lastText },
      reply: { chars: lastText.length, timeout_partial: !!lastText, tail_suspect: '', late_growth_chars: 0 }
    });
    arec.flags = supplyTraceFlags(arec);
    supplyCtxBump(arec);
    supplyTraceAppend(arec, supplyTraceAnomaly(arec.flags), lastText);
    return;
  }
  if (pl && pl.ok && pl.data) {
    const tr = pl.data.trace || {};
    ctxMode = (tr.decision && tr.decision.mode) || pl.data.context || ctxMode;
    const nowSec = Math.floor(Date.now() / 1000);
    const content = String(pl.data.content || '');
    const toolCalls = Array.isArray(pl.data.tool_calls) ? pl.data.tool_calls : [];
    const toolUsed = toolCalls.length > 0;
    const toolParse = String(pl.data.tool_parse || (toolUsed ? 'ok' : ''));
    const toolRepair = Number(pl.data.tool_repair) || 0;
    oaStats.miss++;
    const qms = Number(pl.data.queued_ms) || 0;
    if (qms >= 0) { oaStats.queue_sum += qms; oaStats.queue_n++; if (qms > oaStats.queue_max) oaStats.queue_max = qms; }
    if (firstTokenMs) { oaStats.ft_sum = (oaStats.ft_sum || 0) + firstTokenMs; oaStats.ft_n = (oaStats.ft_n || 0) + 1; if (firstTokenMs > (oaStats.ft_max || 0)) oaStats.ft_max = firstTokenMs; }
    const trRun = tr.run || {};
    const finishReason = toolUsed ? 'tool_calls' : (trRun.timeout_partial ? 'length' : 'stop');
    const completionChars = toolUsed ? JSON.stringify(toolCalls).length : content.length;
    const out = {
      id: outId, object: 'chat.completion', created: nowSec, model: 'polychat-web',
      choices: [{ index: 0, message: toolUsed
        ? { role: 'assistant', content: null, tool_calls: toolCalls }
        : { role: 'assistant', content }, finish_reason: finishReason }],
      usage: { prompt_tokens: Math.ceil(promptText.length / 4), completion_tokens: Math.ceil(completionChars / 4), total_tokens: Math.ceil((promptText.length + completionChars) / 4) }
    };
    if (!toolBypass && !toolUsed) {
      if (oaCache.size > 200) oaCache.delete(oaCache.keys().next().value);
      oaCache.set(key, { ts: Date.now(), body: out, site: pl.data.site });
    }
    const rec = traceBase({
      thread: tr.session || provisionalSession,
      site: pl.data.site || '',
      session: { header: !!clientSession, source: tr.session_source || (clientSession ? 'header' : 'provisional'), diverged: !!tr.diverged },
      decision: tr.decision || { mode: ctxMode || 'fresh', reason: '' },
      web: tr.web || {},
      req: Object.assign({}, reqMeta, tr.req || {}),
      cache: { hit: false, bypass: toolBypass },
      tool: { mode: toolMode, profile: pl.data.tool_profile || promptProfile, offered: toolsReq.length, calls: toolCalls.length, parse: toolParse, repair: toolRepair, choice: reqMeta.tool_choice },
      run: Object.assign({ queued_ms: qms, total_ms: Date.now() - tStart, first_token_ms: firstTokenMs, status: 'done' }, trRun),
      reply: {
        chars: content.length,
        sha: crypto.createHash('sha256').update(content).digest('hex').slice(0, 12),
        tail_suspect: (tr.reply && tr.reply.tail_suspect) || '',
        timeout_partial: !!trRun.timeout_partial,
        late_growth_chars: Number(trRun.late_growth_chars) || 0,
        tool_calls: toolCalls.length
      }
    });
    rec.flags = supplyTraceFlags(rec);
    supplyCtxBump(rec);
    supplyTraceAppend(rec, supplyTraceAnomaly(rec.flags), toolUsed ? '' : content);
    const toolH = Object.assign(
      toolBypass ? { 'X-Polychat-Cache': 'BYPASS' } : { 'X-Polychat-Cache': 'MISS' },
      toolsReq.length ? { 'X-Polychat-Tools': toolMode ? 'emulated' : 'off', 'X-Polychat-Prompt-Profile': promptProfile, 'X-Polychat-Tool-Calls': String(toolCalls.length), 'X-Polychat-Tool-Repair': String(toolRepair) } : {},
      toolParse ? { 'X-Polychat-Tool-Parse': toolParse } : {}
    );
    if (wantStream) {
      if (!started) {
        Object.assign(streamMeta, {
          session: rec.thread, session_source: rec.session.source, context: rec.decision.mode,
          prompt_truncated: !!(rec.req && rec.req.prompt_truncated)
        });
        if (!firstTokenMs) firstTokenMs = Date.now() - tStart;
        startSSE(pl.data.site);
      }
      if (toolUsed) {
        toolCalls.forEach((c, idx) => {
          resSend(Object.assign({}, base, { choices: [{ index: 0, delta: { tool_calls: [{ index: idx, id: c.id, type: 'function', function: { name: c.function.name, arguments: '' } }] }, finish_reason: null }] }));
          resSend(Object.assign({}, base, { choices: [{ index: 0, delta: { tool_calls: [{ index: idx, function: { arguments: c.function.arguments } }] }, finish_reason: null }] }));
        });
        finishSSE(out.usage, 'tool_calls');
      } else {
        writeDelta(content, pl.data.site);
        finishSSE(out.usage, finishReason);
      }
    } else {
      mcpJson(res, 200, out, Object.assign({ 'X-Polychat-Site': pl.data.site || '' }, toolH, extraH, supplyTraceHeaders(rec)));
    }
    return;
  }
  mcpStats.errors++;
  const trF = (pl && pl.data && pl.data.trace) || {};
  const frec = traceBase({
    thread: trF.session || provisionalSession,
    site: (pl && pl.data && pl.data.site) || '',
    session: { header: !!clientSession, source: trF.session_source || (clientSession ? 'header' : 'provisional'), diverged: !!trF.diverged },
    decision: trF.decision || { mode: 'failed', reason: (pl && pl.error) ? String(pl.error).slice(0, 60) : 'unknown' },
    web: trF.web || {},
    req: Object.assign({}, reqMeta, trF.req || {}),
    run: Object.assign({ status: (pl && pl.status === 499) ? 'aborted' : 'failed', error: String((pl && pl.error) || ''), total_ms: Date.now() - tStart }, trF.run || {}),
    reply: { chars: lastText.length, timeout_partial: !!lastText, tail_suspect: '', late_growth_chars: Number(trF.run && trF.run.late_growth_chars) || 0 }
  });
  frec.flags = supplyTraceFlags(frec);
  supplyCtxBump(frec);
  supplyTraceAppend(frec, supplyTraceAnomaly(frec.flags), lastText);
  if (wantStream && started) {
    // 已经进入流式：把错误折成一段提示内容再收尾（无法再改 HTTP 状态码）
    writeDelta(lastText + (lastText ? '\n\n' : '') + '[供给中断：' + ((pl && pl.error) || '未知错误') + ']', pl && pl.data && pl.data.site);
    finishSSE(null, lastText ? 'length' : 'stop');
    return;
  }
  const code = [400, 429, 502, 503, 504].includes(pl && pl.status) ? pl.status : 502;
  const type = code === 429 ? 'rate_limit_error' : code === 504 ? 'timeout_error' : code === 503 ? 'service_unavailable' : 'server_error';
  const headers = Object.assign({}, extraH, supplyTraceHeaders(frec));
  if (code === 429) headers['Retry-After'] = String(Math.max(1, Math.ceil(Number(pl.retry_after) || 60)));
  oaError(res, code, (pl && pl.error) || '供给失败', type, headers);
}

function mcpHttp(req, res) {
  const u = String(req.url || '').split('?')[0];
  if (u !== '/mcp' && u !== '/v1/models' && u !== '/v1/chat/completions') {
    mcpJson(res, 404, { jsonrpc: '2.0', id: null, error: { code: -32600, message: '已知路由：/mcp（MCP JSON-RPC）、/v1/models、/v1/chat/completions（OpenAI 供给）' } });
    return;
  }
  const auth = mcpAuthorize(req);
  if (!auth.ok) {
    res.writeHead(401, { 'WWW-Authenticate': 'Bearer error="invalid_token"', 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: { message: '缺少或错误的 Bearer 令牌（PolyChat「生态接入」面板可复制/轮换）', type: 'authentication_error', param: null, code: 'invalid_api_key' } }));
    return;
  }
  const cfg = auth.cfg, ctx = auth.ctx;
  const isV1 = u.startsWith('/v1');
  if (!isV1 && req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', 'Allow': 'POST' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed.' } }));
    return;
  }
  if (isV1 && req.method !== 'GET' && req.method !== 'POST') {
    mcpJson(res, 405, { jsonrpc: '2.0', id: null, error: { code: -32600, message: '方法不允许（/v1/models GET、/v1/chat/completions POST，支持 stream:true 的 SSE）' } });
    return;
  }
  let buf = '';
  let over = false;
  req.on('data', (c) => {
    if (over) return;
    buf += c;
    if (buf.length > 2 * 1024 * 1024) { over = true; mcpJson(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: '请求体过大（>2MB）' } }); }
  });
  req.on('end', async () => {
    if (over) return;
    let body;
    try { body = buf ? JSON.parse(buf) : {}; }
    catch (_) { mcpJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON 解析失败' } }); return; }
    if (isV1) {
      try { await mcpSupplyHttp(res, u, req.method === 'GET' ? {} : body, cfg, ctx, req); }
      catch (e) {
        // 兜底：异步 handler 的异常不能变成 unhandled rejection（会连带中断连接/进程）
        try { if (!res.headersSent) oaError(res, 500, '供给处理异常：' + ((e && e.message) || e), 'server_error'); else if (!res.writableEnded) res.end(); } catch (_) {}
      }
      return;
    }
    if (u === '/mcp' && !cfg.enabled) { mcpJson(res, 503, { jsonrpc: '2.0', id: body.id ?? null, error: { code: -32000, message: 'MCP 工具未启用：请在「生态接入」面板开启 MCP 服务' } }); return; }
    if (u === '/mcp') {
      try {
        // 官方 SDK 的 Node 适配器把 req.auth 透传给工具工厂；polychatCtx 只在进程内使用。
        req.auth = {
          token: String(cfg.token || ''),
          clientId: String(ctx.accountId || 'local'),
          scopes: Array.isArray(ctx.scopes) ? ctx.scopes.slice() : [],
          polychatCtx: ctx
        };
        // 本机旧客户端/测试常省略 Accept；Streamable HTTP 两种响应都需要，缺失会 406。
        const accept = String(req.headers.accept || '');
        if (!/application\/json/i.test(accept) || !/text\/event-stream/i.test(accept)) {
          req.headers.accept = 'application/json, text/event-stream';
        }
        const webReq = await toWebRequest(req, body);
        const legacy = await isLegacyRequest(webReq, body);
        if (legacy) {
          const srv = mcpBuildServer(ctx);
          const transport = new NodeStreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
            enableJsonResponse: true,
            maxRequestBodySize: MCP_BODY_MAX
          });
          let closed = false;
          const cleanup = () => {
            if (closed) return;
            closed = true;
            try { transport.close(); } catch (_) {}
            try { srv.close(); } catch (_) {}
          };
          await srv.connect(transport);
          res.once('close', cleanup);
          await transport.handleRequest(req, res, body);
          if (res.writableEnded) cleanup();
        } else {
          if (!mcpNodeHandler) throw new Error('MCP 服务尚未初始化');
          await mcpNodeHandler(req, res, body);
        }
      } catch (e) {
        try {
          if (!res.headersSent) mcpJson(res, 500, { jsonrpc: '2.0', id: body && body.id !== undefined ? body.id : null, error: { code: -32603, message: 'MCP 协议处理异常：' + ((e && e.message) || e) } });
          else if (!res.writableEnded) res.end();
        } catch (_) {}
      }
      return;
    }
  });
}

function mcpStop() {
  if (mcpServer) { try { mcpServer.close(); } catch (_) {} mcpServer = null; }
  if (mcpSdkHandler) { try { mcpSdkHandler.close(); } catch (_) {} mcpSdkHandler = null; }
  mcpNodeHandler = null;
  for (const [, p] of [...mcpPending]) p.reject(new Error('MCP 服务已停止'));
  if (mcpCfg && mcpCfg.port) {
    mcpCfg.port = 0;
    mcpSave(mcpCfg);
  }
}
function mcpServerPort() {
  try { const a = mcpServer && mcpServer.address(); return a && a.port ? a.port : 0; } catch (_) { return 0; }
}

function mcpStart() {
  mcpStop();
  mcpCreateSdkHandler();
  const cfg = mcpEnsureCfg();
  return new Promise((resolve) => {
    let i = 0;
    const attempt = () => {
      if (i >= MCP_PORTS.length) {
        cfg.port = 0; mcpSave(cfg);
        resolve({ ok: false, error: '候选端口均被占用：' + MCP_PORTS.join(', ') });
        return;
      }
      const port = MCP_PORTS[i++];
      const srv = http.createServer(mcpHttp);
      srv.once('error', () => { try { srv.close(); } catch (_) {} attempt(); });
      srv.listen(port, '127.0.0.1', () => {
        srv.removeAllListeners('error');
        srv.on('error', () => {});          // 运行期 socket 错误不引发进程崩溃
        mcpServer = srv; cfg.port = port;
        mcpSave(cfg);
        resolve({ ok: true, port });
      });
    };
    attempt();
  });
}

ipcMain.handle('mcp-status', async () => {
  const cfg = mcpEnsureCfg();
  // 单机游客账户：服务端口随本机配置恢复；开关都关则释放。
  if (mcpServer) {
    const p = mcpServerPort();
    if (p) { if (cfg.port !== p) { cfg.port = p; mcpSave(cfg); } }
    else mcpStop();
    if (!cfg.enabled && !cfg.supply) mcpStop();
  } else if (cfg.enabled || cfg.supply) {
    await mcpStart();
  } else if (cfg.port) {
    cfg.port = 0; mcpSave(cfg);
  }
  return {
    enabled: !!cfg.enabled, supply: !!cfg.supply, running: !!mcpServer, port: cfg.port || 0, token: cfg.token,
    accountId: cfg.accountId || currentAccountId(), tenantId: cfg.tenantId || 'local', tokenId: cfg.tokenId || '', scopes: cfg.scopes || [],
    url: cfg.port ? 'http://127.0.0.1:' + cfg.port + '/mcp' : '',
    v1_url: cfg.port ? 'http://127.0.0.1:' + cfg.port + '/v1' : '',
    supply_stats: {
      hit: oaStats.hit, miss: oaStats.miss,
      queue_avg_ms: oaStats.queue_n ? Math.round(oaStats.queue_sum / oaStats.queue_n) : 0,
      queue_max_ms: oaStats.queue_max, cache_size: oaCache.size, cache_ttl_ms: oaCacheTtl(cfg),
      ctx: JSON.parse(JSON.stringify(oaStats.ctx))
    },
    stats: { calls: mcpStats.calls, errors: mcpStats.errors, lastAt: mcpStats.lastAt, perTool: { ...mcpStats.perTool } }
  };
});
/* 两开关任一开启即持有监听；都关闭才释放端口 */
function mcpApplySwitches() {
  const cfg = mcpEnsureCfg();
  mcpSave(cfg);
  if (cfg.enabled || cfg.supply) return mcpStart().then((r) => r.ok ? { ok: true, running: true, port: cfg.port, accountId: cfg.accountId, tokenId: cfg.tokenId } : { ok: false, running: false, error: r.error });
  mcpStop();
  return Promise.resolve({ ok: true, running: false, port: 0, accountId: cfg.accountId, tokenId: cfg.tokenId });
}
ipcMain.handle('mcp-enable', async (event, on) => {
  const cfg = mcpEnsureCfg();
  cfg.enabled = !!on;
  return mcpApplySwitches();
});
ipcMain.handle('mcp-supply', async (event, on) => {
  const cfg = mcpEnsureCfg();
  cfg.supply = !!on;
  return mcpApplySwitches();
});
ipcMain.handle('mcp-rotate', () => {
  const cfg = mcpEnsureCfg();
  cfg.token = crypto.randomBytes(24).toString('hex');
  cfg.tokenId = mcpTokenId(cfg.token);
  mcpSave(cfg);
  return { ok: true, token: cfg.token, tokenId: cfg.tokenId, accountId: cfg.accountId };   // 鉴权按请求头逐次比对，无需重启服务
});
ipcMain.handle('mcp-reply', (event, msg) => {
  const p = msg && mcpPending.get(msg.callId);
  if (!p) return false;
  p.resolve(msg.payload && typeof msg.payload === 'object' ? msg.payload : { ok: false, error: '渲染进程应答格式非法' });
  return true;
});
/* FR-3 大脑后端 Key：只进主进程 safeStorage 保险箱，渲染进程按需取用（本地可信边界，同 MCP token） */
ipcMain.handle('brain-key-set', (event, key) => {
  const k = String(key || '');
  if (!k) return { ok: false, error: 'Key 为空' };
  try { vaultWrite(brainFile(), { key: k }); return { ok: true, len: k.length, masked: k.slice(0, 4) + '…' + k.slice(-4) }; }
  catch (e) { return { ok: false, error: e.message || String(e) }; }
});
ipcMain.handle('brain-key-get', () => {
  try { const rec = vaultRead(brainFile()); return { ok: true, key: (rec && rec.key) || '' }; }
  catch (_) { return { ok: true, key: '' }; }
});
ipcMain.handle('brain-key-clear', () => {
  try { fs.existsSync(brainFile()) && fs.unlinkSync(brainFile()); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
});
/* FR-3：主进程代理模型后端请求——渲染进程（file://）直连 127.0.0.1 会被 Chromium 私网访问策略拦截，
 * 代理同时确保 Key 只在主进程使用（渲染进程只做增删改管理，不参与请求）。 */
async function brainHttp(baseURL, p, opts) {
  const t0 = Date.now();
  let key = '';
  try { const rec = vaultRead(brainFile()); key = (rec && rec.key) || ''; } catch (_) {}
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Number(opts && opts.timeoutMs) || 30000);
  try {
    const r = await fetch(baseURL + p, {
      method: opts && opts.body ? 'POST' : 'GET', signal: ctrl.signal,
      headers: Object.assign({ 'Content-Type': 'application/json' }, key ? { Authorization: 'Bearer ' + key } : {}),
      body: opts && opts.body ? JSON.stringify(opts.body) : undefined
    });
    const j = await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, json: j, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? '超时' : (e.message || String(e)), ms: Date.now() - t0 };
  } finally { clearTimeout(timer); }
}
function brainBaseOf(p) { return String((p && p.baseURL) || '').trim().replace(/\/+$/, ''); }
function brainModelIds(json) {
  const data = json && json.data;
  const fromData = Array.isArray(data) ? data.map((m) => m && (m.id || m.name)).filter(Boolean) : [];
  if (fromData.length) return fromData;
  const tags = json && Array.isArray(json.models) ? json.models : [];
  return tags.map((m) => m && (m.name || m.model || m.id)).filter(Boolean);
}
ipcMain.handle('brain-probe', async (event, p) => {
  const base = brainBaseOf(p);
  if (!base) return { ok: false, error: '未配置地址', ms: 0 };
  const r = await brainHttp(base, '/models', { timeoutMs: Number(p && p.ms) || 2500 });
  if (r.error) return { ok: false, error: r.error, ms: r.ms };
  if (!r.ok) return { ok: false, status: r.status, error: ((r.json || {}).error || {}).message || ('HTTP ' + r.status), ms: r.ms };
  let models = brainModelIds(r.json);
  // 有的 Ollama 在没有读到模型目录时把 data 设成 null；原生 /api/tags 才是安装列表。
  if (!models.length) {
    const origin = base.replace(/\/v1$/i, '');
    const tags = await brainHttp(origin, '/api/tags', { timeoutMs: Number(p && p.ms) || 2500 });
    if (tags.ok) models = brainModelIds(tags.json);
  }
  return { ok: true, status: r.status, models, ms: r.ms };
});
ipcMain.handle('brain-chat', async (event, p) => {
  const base = brainBaseOf(p);
  if (!base) return { ok: false, error: '未配置基地址（账号与同步 → Harness 大脑后端）', ms: 0 };
  const body = { model: String((p && p.model) || 'default'), messages: (p && p.messages) || [], stream: false };
  if (p && Array.isArray(p.tools) && p.tools.length) { body.tools = p.tools; body.tool_choice = 'auto'; }
  const r = await brainHttp(base, '/chat/completions', { body, timeoutMs: p && p.timeoutMs });
  if (r.error) return { ok: false, error: r.error, ms: r.ms };
  if (!r.ok) return { ok: false, status: r.status, error: ((r.json || {}).error || {}).message || ('HTTP ' + r.status), ms: r.ms };
  const msg = ((((r.json || {}).choices) || [])[0] || {}).message || {};
  const calls = (msg.tool_calls || []).map((tc, i) => {
    let args = {};
    try { args = JSON.parse(((tc.function || {}).arguments) || '{}'); } catch (_) {}
    return { id: tc.id || ('call_' + Date.now() + '_' + i), name: ((tc.function || {}).name) || '', args };
  });
  return { ok: true, text: String(msg.content || ''), toolCalls: calls, ms: r.ms };
});
/* S4：JSON 向量文件保留为回退；011 新增 LanceDB（主进程原生加载）。 */
ipcMain.handle('memory-vector-load', () => {
  try {
    migrateLegacyVectorFile();
    if (!fs.existsSync(memoryVecFile())) return { ok: true, data: null };
    return { ok: true, data: JSON.parse(fs.readFileSync(memoryVecFile(), 'utf8')) };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('memory-vector-save', (event, data) => {
  try { ensureAccountDir(); fs.writeFileSync(memoryVecFile(), JSON.stringify(data || {}), 'utf8'); return { ok: true, path: memoryVecFile() }; }
  catch (e) { return { ok: false, error: e.message }; }
});

/* 主进程代理 embedding：渲染进程 file:// 不能直连 127.0.0.1；返回 OpenAI/ Ollama 两种形状。 */
async function embedTexts(p) {
  const base = brainBaseOf(p);
  if (!base) return { ok: false, error: '未配置 embedding 基地址', ms: 0 };
  const input = Array.isArray(p && p.input) ? p.input.map(String) : [String((p && p.input) || '')];
  if (!input.length || input.some((x) => !x.trim())) return { ok: false, error: 'embedding 输入为空', ms: 0 };
  const model = String((p && p.model) || 'nomic-embed-text');
  const r = await brainHttp(base, '/embeddings', { body: { model, input }, timeoutMs: Number(p && p.timeoutMs) || 60000 });
  if (r.error) return { ok: false, error: r.error, ms: r.ms };
  if (!r.ok) return { ok: false, status: r.status, error: ((r.json || {}).error || {}).message || ('HTTP ' + r.status), ms: r.ms };
  const data = (r.json && (r.json.data || r.json.embeddings)) || [];
  const vectors = data.map((x) => Array.isArray(x) ? x : (x && x.embedding)).filter((v) => Array.isArray(v));
  if (vectors.length !== input.length) return { ok: false, error: 'embedding 返回数量不匹配（' + vectors.length + '/' + input.length + '）', ms: r.ms };
  return { ok: true, model, vectors, ms: r.ms };
}
ipcMain.handle('memory-embed', (event, p) => embedTexts(p));

/* ---------------- 011：LanceDB 适配器（主进程） ----------------
   不把原生模块暴露给渲染进程；账号目录由主进程决定，渲染进程只传记录和查询。
   tags/sharedWith 用 JSON 字符串存，避免 LanceDB 对空 list 推断失败。 */
let lanceLib = null, lanceLoadError = '';
function loadLanceLib() {
  if (lanceLib) return lanceLib;
  if (process.env.POLYCHAT_DISABLE_LANCEDB === '1') { lanceLoadError = 'LanceDB 已通过 POLYCHAT_DISABLE_LANCEDB=1 禁用（故障注入）'; lanceLib = null; return null; }
  try { lanceLib = require('@lancedb/lancedb'); }
  catch (e) { lanceLoadError = e.message || String(e); lanceLib = null; }
  return lanceLib;
}
function vecSqlLit(v) { return String(v == null ? '' : v).replace(/'/g, "''"); }
function vecParseList(s) { try { const v = JSON.parse(String(s || '[]')); return Array.isArray(v) ? v : []; } catch (_) { return []; } }
function vecRowOf(r, vec, meta) {
  const tags = Array.isArray(r.tags) ? r.tags.map(String).filter(Boolean) : [];
  const sharedWith = Array.isArray(r.sharedWith) ? r.sharedWith.map(String).filter(Boolean) : [];
  return {
    id: String(r.id || ''), hash: String(r.hash || ''), tenantId: String(r.tenantId || 'local'),
    accountId: String(r.accountId || currentAccountId()), ownerId: String(r.ownerId || currentAccountId()),
    scope: r.sid ? 'session' : 'global', sid: String(r.sid || ''), visibility: String(r.visibility || 'private'),
    sharedWith: JSON.stringify(sharedWith), tags: JSON.stringify(tags),
    title: String(r.title || ''), model: String(meta.model || ''), dim: vec.length,
    updatedAt: Number(r.updatedAt || r.ts || Date.now()), vector: vec.map(Number)
  };
}
class LanceVectorStore {
  constructor() { this.db = null; this.table = null; this.dir = ''; this.accountId = ''; this.meta = {}; }
  async open() {
    const dir = memoryLanceDir(), aid = currentAccountId();
    if (this.db && this.dir === dir && this.accountId === aid) return this;
    await this.close();
    const lance = loadLanceLib();
    if (!lance) throw new Error(lanceLoadError || 'LanceDB 原生模块未安装');
    ensureAccountDir();
    fs.mkdirSync(dir, { recursive: true });
    this.db = await lance.connect(dir);
    this.dir = dir; this.accountId = aid;
    try { this.meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) || {}; } catch (_) { this.meta = {}; }
    try { this.table = await this.db.openTable('memories'); } catch (_) { this.table = null; }
    return this;
  }
  async close() {
    if (this.db) { try { await this.db.close(); } catch (_) {} }
    this.db = null; this.table = null; this.dir = ''; this.accountId = '';
  }
  async saveMeta() { try { fs.writeFileSync(path.join(this.dir, 'meta.json'), JSON.stringify(this.meta || {}), 'utf8'); } catch (_) {} }
  async hashes(accountId) {
    await this.open();
    if (!this.table) return new Set();
    const rows = await this.table.query().select(['hash', 'accountId']).toArray();
    const aid = String(accountId || '');
    return new Set(rows.filter((r) => !aid || String(r.accountId || '') === aid).map((r) => String(r.hash || '')));
  }
  async upsert(rows, meta) {
    if (!rows.length) return;
    await this.open();
    if (!this.table) this.table = await this.db.createTable('memories', rows);
    else await this.table.add(rows);
    this.meta = { model: String(meta && meta.model || ''), dim: Number(meta && meta.dim || 0) };
    await this.saveMeta();
  }
  async remove(hashes) {
    if (!hashes.length) return;
    await this.open();
    if (!this.table) return;
    const where = hashes.map((h) => "hash = '" + vecSqlLit(h) + "'").join(' OR ');
    await this.table.delete(where);
  }
  async purgeOtherAccounts(accountId) {
    await this.open();
    if (!this.table) return;
    try { await this.table.delete("accountId <> '" + vecSqlLit(accountId) + "'"); } catch (_) {}
  }
  async clearTable() {
    await this.open();
    if (this.table) { try { await this.db.dropTable('memories'); } catch (_) {} }
    this.table = null; this.meta = {}; await this.saveMeta();
  }
  async search(qvec, filter, opts) {
    await this.open();
    if (!this.table) return { total: 0, items: [] };
    const o = opts || {};
    const limit = Math.max(1, Math.min(20, Number(o.limit) || 8));
    const rows = await this.table.vectorSearch(qvec).distanceType('cosine').where(filter).limit(Math.max(limit * 4, 24)).toArray();
    const wantTags = Array.isArray(o.tags) ? o.tags.map((t) => String(t).toLowerCase()) : [];
    const pctx = o.context ? memoryPolicyCtx(o.context) : null;
    const hits = [];
    for (const r of rows) {
      if (pctx && !canReadMemory({
        tenantId: String(r.tenantId || 'local'), accountId: String(r.accountId || 'local'),
        ownerId: String(r.ownerId || r.accountId || 'local'), visibility: String(r.visibility || 'private'),
        sharedWith: vecParseList(r.sharedWith)
      }, pctx)) continue;
      const tags = vecParseList(r.tags);
      if (wantTags.length && !wantTags.every((t) => tags.some((x) => String(x).toLowerCase() === t))) continue;
      if (o.since && Number(r.updatedAt || 0) < Number(o.since)) continue;
      if (o.until && Number(r.updatedAt || 0) > Number(o.until)) continue;
      const score = Math.max(0, 1 - Number(r._distance || 0));
      if (score > 0) hits.push({ hash: String(r.hash || ''), id: String(r.id || ''), score, title: String(r.title || ''), updatedAt: Number(r.updatedAt || 0) });
    }
    return { total: hits.length, items: hits.slice(0, limit) };
  }
  async stats() {
    await this.open();
    const count = this.table ? await this.table.countRows() : 0;
    return { backend: 'lancedb', ready: true, count, model: String(this.meta.model || ''), dim: Number(this.meta.dim || 0), path: this.dir, sharedPath: memorySharedLanceDir('local') };
  }
}
const lanceStore = new LanceVectorStore();
function vecFilter(accountId, opts) {
  const o = opts || {};
  const c = ["tenantId = 'local'", "(accountId = '" + vecSqlLit(accountId) + "' OR visibility = 'tenant' OR visibility = 'shared')"];
  if (o.scope === 'global') c.push("scope = 'global'");
  else if (o.scope === 'session') {
    if (o.sid) c.push("(scope = 'global' OR (scope = 'session' AND sid = '" + vecSqlLit(o.sid) + "'))");
    else c.push("scope = 'session'");
  }
  return c.join(' AND ');
}
async function lanceSync(payload) {
  const p = payload || {}, cfg = p.cfg || {}, ctx = accessContext('ui');
  const records = (Array.isArray(p.records) ? p.records : [])
    .filter((r) => r && r.hash && !r.draft)
    .map((r) => Object.assign({}, r, { accountId: ctx.accountId, tenantId: ctx.tenantId, ownerId: r.ownerId || ctx.accountId, visibility: r.visibility || 'private' }))
    .filter((r) => canWriteMemory(r, ctx));
  try {
    await lanceStore.open();
    if (cfg.model && lanceStore.meta.model && lanceStore.meta.model !== String(cfg.model)) await lanceStore.clearTable();
    await lanceStore.purgeOtherAccounts(ctx.accountId);
    const existing = await lanceStore.hashes(ctx.accountId);
    const wanted = new Set(records.map((r) => r.hash));
    const stale = [...existing].filter((h) => !wanted.has(h));
    if (stale.length) await lanceStore.remove(stale);
    const missing = records.filter((r) => !existing.has(r.hash));
    if (missing.length) {
      const texts = missing.map((r) => [r.title, (r.tags || []).join(' '), String(r.body || '').slice(0, 1200)].filter(Boolean).join('\n'));
      const emb = await embedTexts({ baseURL: cfg.baseURL, model: cfg.model, input: texts, timeoutMs: 60000 });
      if (!emb.ok) return { ok: false, reason: 'embedding-failed', error: emb.error || 'embedding 失败', stats: await lanceStore.stats() };
      const rows = missing.map((r, i) => vecRowOf(r, emb.vectors[i], { model: cfg.model }));
      await lanceStore.upsert(rows, { model: cfg.model, dim: emb.vectors[0] ? emb.vectors[0].length : 0 });
    }
    return { ok: true, stats: await lanceStore.stats() };
  } catch (e) {
    return { ok: false, reason: 'lancedb-unavailable', error: e.message || String(e) };
  }
}
async function lanceSearch(payload) {
  const p = payload || {}, cfg = p.cfg || {}, o = p.opts || {}, ctx = accessContext('ui');
  try {
    await lanceStore.open();
    if (!lanceStore.table) return { ok: true, total: 0, items: [], stats: await lanceStore.stats() };
    const emb = await embedTexts({ baseURL: cfg.baseURL, model: cfg.model, input: [String(p.query || '')], timeoutMs: 60000 });
    if (!emb.ok) return { ok: false, reason: 'embedding-failed', error: emb.error || 'embedding 失败' };
    const res = await lanceStore.search(emb.vectors[0], vecFilter(ctx.accountId, o), Object.assign({}, o, { context: ctx }));
    return { ok: true, total: res.total, items: res.items, stats: await lanceStore.stats() };
  } catch (e) {
    return { ok: false, reason: 'lancedb-unavailable', error: e.message || String(e) };
  }
}
ipcMain.handle('memory-vector-sync', (event, payload) => lanceSync(payload));
ipcMain.handle('memory-vector-search', (event, payload) => lanceSearch(payload));
ipcMain.handle('memory-vector-stats', async () => {
  try { return { ok: true, stats: await lanceStore.stats() }; }
  catch (e) { return { ok: false, reason: 'lancedb-unavailable', error: e.message || String(e) }; }
});
ipcMain.handle('memory-vector-clear', async () => {
  try { await lanceStore.clearTable(); return { ok: true }; }
  catch (e) { return { ok: false, reason: 'lancedb-unavailable', error: e.message || String(e) }; }
});
ipcMain.on('account-id-sync', (event) => { event.returnValue = currentAccountId(); });

// Permissions inside provider sessions (clipboard paste of images, media, notifications).
app.whenReady().then(async () => {
  // 移除默认菜单：避免用户版仍能用 Ctrl+R / Ctrl+Shift+I 等菜单快捷键。
  // 开发版的快捷键由 dev-reload.js 按开发视图状态自行注册。
  try { Menu.setApplicationMenu(null); } catch (_) {}
  const allow = new Set(['clipboard-read', 'clipboard-sanitized-write', 'clipboard-write', 'media', 'notifications', 'fullscreen']);
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    callback(allow.has(permission));
  });

  // 本机生态服务（Ollama / OpenCode / Hermes / Open WebUI）：独立进程启停，不随 PolyChat 退出。
  createLocalServices({ app, ipcMain, getToken: () => mcpEnsureCfg().token, getWorkdir: () => harnessRoot });

  ipcMain.handle('export-chat', async (event, { defaultName, content, title, filters } = {}) => {
    const ext = path.extname(String(defaultName || '')).slice(1).toLowerCase();
    const fs2 = Array.isArray(filters) && filters.length ? filters : (ext === 'json'
      ? [{ name: 'JSON', extensions: ['json'] }]
      : [{ name: 'Markdown', extensions: ['md'] }, { name: '纯文本', extensions: ['txt'] }]);
    const r = await dialog.showSaveDialog(win, {
      title: title || (ext === 'json' ? '导出 JSON' : '导出 Markdown'),
      defaultPath: defaultName || 'polychat-对话.md',
      filters: fs2
    });
    if (r.canceled || !r.filePath) return { ok: false };
    fs.writeFileSync(r.filePath, content, 'utf8');
    return { ok: true, path: r.filePath };
  });

  /* ---------------- 关于 / 在线更新 ---------------- */
  const updateState = { status: 'idle', currentVersion: app.getVersion(), available: null, progress: null, error: '', feed: '', devProbe: false };
  function updateEmit(patch) {
    Object.assign(updateState, patch || {});
    try { if (win && !win.isDestroyed()) win.webContents.send('update-state', updateState); } catch (_) {}
    return updateState;
  }
  if (autoUpdater) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowPrerelease = false;
    autoUpdater.on('checking-for-update', () => updateEmit({ status: 'checking', error: '', progress: null }));
    autoUpdater.on('update-available', (info) => updateEmit({ status: 'available', available: { version: info.version, releaseDate: info.releaseDate || '' }, error: '', progress: null }));
    autoUpdater.on('update-not-available', () => updateEmit({ status: 'none', available: null, error: '', progress: null }));
    autoUpdater.on('error', (err) => updateEmit({ status: 'error', error: (err && (err.message || String(err))) || '更新检查失败', progress: null }));
    autoUpdater.on('download-progress', (p) => updateEmit({ status: 'downloading', progress: { percent: Math.max(0, Math.min(100, Number(p.percent) || 0)), transferred: p.transferred, total: p.total, bytesPerSecond: p.bytesPerSecond } }));
    autoUpdater.on('update-downloaded', (info) => updateEmit({ status: 'downloaded', available: { version: info.version, releaseDate: info.releaseDate || '' }, progress: { percent: 100 } }));
  }
  ipcMain.handle('app-info', () => {
    const updateCfg = path.join(process.resourcesPath || '', 'app-update.yml');
    let embeddedUpdate = false, updateProvider = '';
    try {
      embeddedUpdate = fs.existsSync(updateCfg);
      if (embeddedUpdate) {
        const y = fs.readFileSync(updateCfg, 'utf8');
        if (/^provider:\s*github/m.test(y)) updateProvider = 'github';
        else if (/^provider:\s*generic/m.test(y)) updateProvider = 'generic';
        else updateProvider = 'custom';
      }
    } catch (_) {}
    return {
      name: '聚言 PolyChat', productName: PKG.productName || '聚言 PolyChat', version: app.getVersion(),
      appId: (PKG.build && PKG.build.appId) || 'com.polychat.desktop',
      electron: process.versions.electron || '', chrome: process.versions.chrome || '', node: process.versions.node || '',
      platform: process.platform, arch: process.arch, packaged: app.isPackaged,
      devEdition: DEV_BUILD, hotReload: !!devReload && process.env.POLYCHAT_DEV_WATCH !== '0',
      userData: app.getPath('userData'),
      embeddedUpdate, updateProvider, buildCommit: process.env.POLYCHAT_BUILD_COMMIT || ''
    };
  });
  ipcMain.handle('open-user-data', () => shell.openPath(app.getPath('userData')));
  ipcMain.handle('update-status', () => updateState);
  ipcMain.handle('update-check', async (event, payload) => {
    if (!autoUpdater) return { ok: false, error: '更新组件不可用（electron-updater 未加载）', state: updateEmit({ status: 'error', error: '更新组件不可用' }) };
    const feed = String((payload && payload.feedUrl) || (app.isPackaged ? process.env.POLYCHAT_UPDATE_URL : '') || '').trim();
    const devProbe = !app.isPackaged && !!feed;
    updateState.devProbe = devProbe;
    if (feed) {
      if (!/^https?:\/\//i.test(feed)) return { ok: false, error: '更新源必须是 http(s) URL', state: updateEmit({ status: 'error', error: '更新源必须是 http(s) URL' }) };
      try { autoUpdater.setFeedURL({ provider: 'generic', url: feed.replace(/\/+$/, '') }); } catch (e) { return { ok: false, error: e.message, state: updateEmit({ status: 'error', error: e.message }) }; }
      updateEmit({ feed, status: 'checking', error: '', progress: null });
    } else {
      const embedded = path.join(process.resourcesPath || '', 'app-update.yml');
      if (!fs.existsSync(embedded)) return { ok: false, error: app.isPackaged ? '未配置更新源：请在关于页填写自定义源' : '源码运行未设置更新源：请填写自定义源；下载与安装请使用安装包', state: updateEmit({ status: 'error', error: '未配置更新源' }) };
      // 清除手动源后丢弃已缓存的 provider，重新读取内置 app-update.yml。
      try { autoUpdater.clientPromise = null; } catch (_) {}
    }
    if (devProbe) {
      // 开发目录不做升级替换；仅允许手动填写源做版本检查（dev-app-update 模式）。
      autoUpdater.forceDevUpdateConfig = true;
    }
    try {
      await autoUpdater.checkForUpdates();
      return { ok: true, state: updateState };
    } catch (e) {
      return { ok: false, error: e.message || String(e), state: updateEmit({ status: 'error', error: e.message || String(e) }) };
    }
  });
  ipcMain.handle('update-download', async () => {
    if (!autoUpdater) return { ok: false, error: '更新组件不可用' };
    if (updateState.devProbe) return { ok: false, error: '源码运行仅支持检查版本；请使用安装包下载安装' };
    if (updateState.status !== 'available') return { ok: false, error: '当前没有可下载的更新' };
    try { await autoUpdater.downloadUpdate(); return { ok: true, state: updateState }; }
    catch (e) { return { ok: false, error: e.message || String(e), state: updateEmit({ status: 'error', error: e.message || String(e) }) }; }
  });
  ipcMain.handle('update-install', () => {
    if (!autoUpdater || updateState.status !== 'downloaded') return { ok: false, error: '更新尚未下载完成' };
    if (updateState.devProbe) return { ok: false, error: '源码运行不执行安装；请使用安装包' };
    setImmediate(() => { try { autoUpdater.quitAndInstall(false, true); } catch (_) {} });
    return { ok: true };
  });

  // 回复高保真 PNG：离屏 Chromium 用同一套 styles.css 渲染分享卡，capturePage 出图 → 原生剪贴板
  const PNG_CSS = `
    html,body{margin:0;padding:0;background:#0a0d16;height:auto;}
    .png-body{display:block;height:auto;flex:none;padding:32px 28px;background:
      radial-gradient(900px 420px at 12% -6%, rgba(109,139,255,.16), transparent 60%),
      radial-gradient(760px 380px at 92% 4%, rgba(94,234,212,.10), transparent 62%),
      radial-gradient(600px 300px at 70% 108%, rgba(232,121,249,.08), transparent 60%),
      #0a0d16;}
    .png-card{flex:none;max-width:760px;margin:0 auto;border:1px solid #232b40;border-radius:16px;background:#10141f;overflow:hidden;box-shadow:0 18px 50px rgba(0,0,0,.45);}
    .png-card::before{content:"";display:block;height:3px;background:linear-gradient(120deg,#5eead4,#6d8bff 55%,#e879f9);}
    .png-head{display:flex;align-items:center;gap:10px;padding:14px 20px;border-bottom:1px solid #1b2234;background:color-mix(in srgb, var(--hue) 7%, #10141f);}
    .png-head .pavatar{display:flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:8px;font-size:11px;font-weight:800;color:#0a0d16;}
    .png-head .png-name{font-weight:800;font-size:15px;color:#e9edf7;letter-spacing:.3px;}
    .png-head .png-meta{margin-left:auto;font-family:var(--mono);font-size:11px;color:#97a0b8;}
    .png-card .rcard-body{max-height:none;overflow:visible;padding:18px 22px;font-size:14px;}
    .png-card .rcard-body.rich pre{overflow:visible;}
    .png-card .rcard-body.rich pre code{white-space:pre-wrap;overflow-wrap:anywhere;}
    .png-card .tablewrap{overflow:visible;}
    .png-card .cb-head button{display:none;}
    .png-foot{display:flex;align-items:center;gap:10px;padding:12px 20px;border-top:1px solid #1b2234;background:#0d1120;}
    .png-foot .png-logo{font-weight:800;font-size:12.5px;background:linear-gradient(120deg,#5eead4,#6d8bff 55%,#e879f9);-webkit-background-clip:text;background-clip:text;color:transparent;}
    .png-foot .png-tag{margin-left:auto;font-family:var(--mono);font-size:10.5px;color:#5c6580;}
  `;
  let pngBusy = false;
  ipcMain.handle('render-html-png', async (event, payload) => {
    if (pngBusy) return { ok: false, error: '上一张图片仍在渲染' };
    pngBusy = true;
    const { html = '', hue = '#6d8bff', name = 'AI', short = 'AI', logo = '', logoBg = '', ts = '', status = 'done' } = payload || {};
    const width = 820;
    let w = null;
    try {
      const css = fs.readFileSync(path.join(__dirname, 'src', 'styles.css'), 'utf8');
      const escs = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      let avatar = '<span class="pavatar" style="background:' + escs(hue) + '">' + escs(short) + '</span>';
      if (/^logos\/[a-z0-9_-]+\.(svg|png)$/i.test(logo)) {
        try {
          const buf = fs.readFileSync(path.join(__dirname, 'src', logo));
          const mime = /\.svg$/i.test(logo) ? 'image/svg+xml' : 'image/png';
          avatar = '<span class="pavatar pavatar-logo" style="background:' + escs(logoBg || hue) + ';overflow:hidden">' +
            '<img src="data:' + mime + ';base64,' + buf.toString('base64') + '" alt="" style="width:100%;height:100%;object-fit:contain;display:block"></span>';
        } catch (_) { /* Logo 缺失时退回首字头像 */ }
      }
      const doc = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><style>' + css + PNG_CSS + '</style></head>' +
        '<body class="png-body"><div class="png-card" style="--hue:' + escs(hue) + '">' +
        '<div class="png-head">' + avatar +
        '<span class="png-name">' + escs(name) + '</span>' +
        '<span class="png-meta">' + (status === 'done' ? '✓ 完成' : escs(status)) + (ts ? ' · ' + escs(ts) : '') + '</span></div>' +
        '<div class="rcard-body rich">' + html + '</div>' +
        '<div class="png-foot"><span class="png-logo">聚言 PolyChat</span>' +
        '<span class="png-tag">免费 Web 端聚合 · 零 API · ' + escs(new Date().toLocaleString('zh-CN')) + '</span></div>' +
        '</div>' +
        // 离屏窗口内图片加载失败（防盗链/离线）→ 占位 chip，PNG 不露破图图标
        '<script>document.addEventListener("error",function(e){var t=e.target;if(t&&t.tagName==="IMG"&&t.parentNode){var s=document.createElement("span");s.className="img-fallback";s.innerHTML=\'<span class="img-fallback-ico"></span>\'+(t.alt||"图片");t.parentNode.replaceChild(s,t);}},true);window.addEventListener("load",function(){Array.prototype.forEach.call(document.images,function(i){if(i.complete&&i.naturalWidth===0&&i.parentNode){var s=document.createElement("span");s.className="img-fallback";s.innerHTML=\'<span class="img-fallback-ico"></span>\'+(i.alt||"图片");i.parentNode.replaceChild(s,i);}});});</script>' +
        '</body></html>';
      w = new BrowserWindow({
        show: false, width: width * 2, height: 1800, backgroundColor: '#0a0d16',
        webPreferences: { offscreen: true, deviceScaleFactor: 2, backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false }
      });
      await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(doc));
      // zoom=2 → 离屏 1x 捕获等效 2x 像素密度；zoom 下 scrollHeight 失真，用卡片 rect（已含 zoom 的视觉像素）+ 外边距定窗
      const m = await w.webContents.executeJavaScript('(async()=>{document.body.style.zoom="2";try{await document.fonts.ready;}catch(_){} await Promise.all(Array.from(document.images).map(i=>i.decode().catch(()=>{}))); await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))); const r=document.querySelector(".png-card").getBoundingClientRect();return {w:Math.ceil(r.width)+56,h:Math.ceil(r.height)+64};})()');
      const h = Math.min(Math.max(m.h, 200), 16000);
      w.setSize(Math.min(Math.max(m.w, 400), 4000), h);
      await new Promise((r) => setTimeout(r, 220));
      let img = await w.webContents.capturePage();
      if (img.isEmpty()) { await new Promise((r) => setTimeout(r, 350)); img = await w.webContents.capturePage(); }
      const size = img.getSize();
      if (img.isEmpty() || !size.width || !size.height) throw new Error('离屏渲染未产出画面');
      /* Electron 45 改为 W3C 风格 clipboard.write(ClipboardItem[])；旧版 writeImage 已移除 */
      const e45 = require('electron');
      if (typeof e45.clipboard.write === 'function' && typeof e45.ClipboardItem === 'function') {
        const blob = new Blob([img.toPNG()], { type: 'image/png' });
        await e45.clipboard.write([new e45.ClipboardItem({ 'image/png': blob })]);
      } else if (typeof e45.clipboard.writeImage === 'function') {
        e45.clipboard.writeImage(img);
      } else {
        throw new Error('当前 Electron 不支持复制图片到剪贴板');
      }
      return { ok: true, dataUrl: img.toDataURL(), width: size.width, height: size.height };
    } catch (e) {
      return { ok: false, error: e.message };
    } finally {
      pngBusy = false;
      if (w) { try { w.destroy(); } catch (_) {} }
    }
  });
  ipcMain.handle('save-png', async (event, { defaultName, dataUrl }) => {
    const r = await dialog.showSaveDialog(win, {
      title: '保存回复图片',
      defaultPath: defaultName || 'polychat-回复.png',
      filters: [{ name: 'PNG 图片', extensions: ['png'] }]
    });
    if (r.canceled || !r.filePath) return { ok: false };
    fs.writeFileSync(r.filePath, Buffer.from(String(dataUrl || '').split(',')[1] || '', 'base64'));
    try { fileStore.put({ name: defaultName || 'polychat-回复.png', dataUrl, origin: 'site-artifact' }); } catch (_) {}
    return { ok: true, path: r.filePath };
  });
  ipcMain.handle('clipboard-image-size', () => require('electron').clipboard.readImage().getSize());

  ipcMain.handle('open-external', (event, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) require('electron').shell.openExternal(url);
    return true;
  });

  // 主进程剪贴板兜底：窗口未聚焦时渲染进程 navigator.clipboard 会拒绝
  ipcMain.handle('clipboard-write', (event, text) => {
    require('electron').clipboard.writeText(String(text == null ? '' : text));
    return true;
  });

  ipcMain.handle('open-devtools-guest', (event, id) => {
    const { webContents } = require('electron');
    const wc = webContents.fromId(id);
    if (wc) {
      try { if (wc.debugger.isAttached()) wc.debugger.detach(); } catch (_) {}
      wc.openDevTools({ mode: 'detach' });
    }
    return true;
  });
  ipcMain.handle('netcapture-list', (e, opts) => netCapture.list(opts || {}));
  ipcMain.handle('netcapture-get', (e, id) => netCapture.get(id));
  ipcMain.handle('netcapture-clear', (e, pid) => netCapture.clear(pid));
  ipcMain.handle('netcapture-stats', () => netCapture.stats());

  /* ---- 持久化档案 IPC ---- */
  // 测试隔离：POLYCHAT_TEST_NO_VAULT=1 时不从加密档案回填，避免 CDP 还原被 vault 覆盖
  ipcMain.on('profile-load-sync', (event) => { event.returnValue = process.env.POLYCHAT_TEST_NO_VAULT === '1' ? null : vaultRead(profileFile()); });
  ipcMain.handle('profile-save', (event, payload) => {
    try {
      if (payload && payload.accountId && payload.accountId !== currentAccountId()) return { ok: false, error: '账号已切换，已丢弃过期保存' };
      const stamped = { ...payload, account: currentStamp() };
      vaultWrite(profileFile(), stamped);
      return { ok: true, path: profileFile(), savedAt: payload && payload.savedAt };
    }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('profile-path', () => ({ path: profileFile(), encrypted: (() => { try { return safeStorage.isEncryptionAvailable(); } catch (_) { return false; } })() }));
  ipcMain.handle('profile-export', async (event, payload) => {
    const r = await dialog.showSaveDialog(win, {
      title: '导出聚言档案（配置 + 历史 + 偏好）',
      defaultPath: 'polychat-档案-' + new Date().toISOString().slice(0, 10) + '.json',
      filters: [{ name: '聚言档案', extensions: ['json'] }]
    });
    if (r.canceled || !r.filePath) return { ok: false };
    fs.writeFileSync(r.filePath, JSON.stringify({ ...payload, account: currentStamp() }, null, 2), 'utf8');
    return { ok: true, path: r.filePath };
  });
  ipcMain.handle('profile-import', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '导入聚言档案',
      filters: [{ name: '聚言档案', extensions: ['json'] }],
      properties: ['openFile']
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false };
    try {
      const data = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
      if (!data || typeof data !== 'object' || !data.data) return { ok: false, error: '档案格式不正确' };
      const aid = currentAccountId();
      const identity = identityAccountId();
      const srcAid = data.account && data.account.accountId;
      if (srcAid && srcAid !== aid && srcAid !== identity) return { ok: false, error: '档案不属于当前绑定身份；请先登录对应账号再导入' };
      vaultWrite(profileFile(), { ...data, account: currentStamp() });
      return { ok: true, data };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('restart-app', () => { app.relaunch(); app.exit(0); });
  // 仅自动化测试用：把按键送进窗口，走与真实键盘相同的 before-input-event 链路。
  if (devReload && process.env.POLYCHAT_DEV_TEST === '1') {
    ipcMain.handle('dev-test-key', (e, key, modifiers) => devReload.sendTestKey(String(key || ''), Array.isArray(modifiers) ? modifiers : []));
  }

  // 011 S2：先把旧根 profile.vault / profile-<sub>.vault 迁入账号目录，再创建窗口。
  migrateLegacyProfile();
  if (identityAccountId() !== 'local') await claimGuestWorkspace(identityAccountId());
  loadHarnessRoot();
  createWindow();
  if (devReload) devReload.start();
  // MCP/供给任一处于开启态，启动即恢复监听（端口候选重探）
  mcpEnsureCfg();
  if (mcpCfg.enabled || mcpCfg.supply) mcpStart().then((r) => { if (!r.ok) console.log('[mcp] 启动失败：' + r.error); });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('will-quit', () => { if (devReload) devReload.dispose(); });