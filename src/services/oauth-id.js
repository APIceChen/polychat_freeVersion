/* 登录提供方：授权码 + PKCE 的端点与身份字段。纯函数，主进程与单测共用。 */
'use strict';

const OAUTH_PROVIDERS = [
  {
    id: 'gitea',
    label: 'Gitea / Forgejo',
    issuer: 'http://xxltech.pw:3000',
    authPath: '/login/oauth/authorize',
    tokenPath: '/login/oauth/access_token',
    scope: 'openid profile email',
    userKind: 'gitea',
    needsSecret: false,
    cloud: true,
    hint: '在 Gitea 或 Forgejo「设置 → 应用」创建 OAuth2 应用，重定向 URI 填上方回调。公开客户端可留空 Secret。Issuer 改成你的站点地址。登录后进入这个账号自己的工作区，云备份写入你的私有仓库。'
  },
  {
    id: 'github',
    label: 'GitHub',
    issuer: 'https://github.com',
    clientId: 'Ov23li53jzURVYtqhXk5',
    authPath: '/login/oauth/authorize',
    tokenPath: '/login/oauth/access_token',
    scope: 'read:user user:email repo',
    userKind: 'github',
    needsSecret: false,
    cloud: true,
    hint: '点「登录」后选择 GitHub，浏览器会打开 GitHub 授权页。该 OAuth App 需勾选 Enable Device Flow。登录后进入这个账号自己的工作区；云备份需要仓库权限，已包含在授权范围里。这里的 Client ID 是应用自带的，用户不用填。'
  },
  {
    id: 'gitlab',
    label: 'GitLab',
    issuer: 'https://gitlab.com',
    authPath: '/oauth/authorize',
    tokenPath: '/oauth/token',
    scope: 'read_user',
    userKind: 'gitlab',
    needsSecret: true,
    cloud: false,
    hint: 'GitLab → 偏好设置 → 应用。Redirect URI 填上方回调。自建实例把 Issuer 改成你的地址，Confidential 应用填写 Secret。登录只绑定身份。'
  },
  {
    id: 'custom',
    label: '自定义 OIDC',
    issuer: '',
    authPath: '',
    tokenPath: '',
    scope: 'openid profile email',
    userKind: 'oidc',
    needsSecret: false,
    cloud: false,
    hint: '填写 Issuer。授权与令牌路径留空时按 Gitea。用户信息依次尝试 /userinfo、/login/oauth/userinfo。'
  }
];

function oauthProvider(id) {
  return OAUTH_PROVIDERS.find((p) => p.id === id) || OAUTH_PROVIDERS[0];
}

function oauthReadToken(text, contentType) {
  const raw = String(text || '').trim();
  if (!raw) return {};
  if (String(contentType || '').includes('application/json') || raw.startsWith('{')) {
    try { return JSON.parse(raw); } catch (_) {}
  }
  const out = {};
  for (const [k, v] of new URLSearchParams(raw).entries()) out[k] = k === 'expires_in' ? Number(v) : v;
  return out;
}

function githubApi(issuer, tail) {
  const base = String(issuer || '').replace(/\/+$/, '');
  let host = '';
  try { host = new URL(base).host; } catch (_) { host = ''; }
  if (host === 'github.com') return 'https://api.github.com' + tail;
  return base + '/api/v3' + tail;
}

function oauthMapUser(kind, j) {
  if (!j || typeof j !== 'object') return null;
  if (kind === 'github') {
    if (!j.login && j.id == null) return null;
    return { id: j.id != null ? j.id : '', login: j.login || '', name: j.name || j.login || '', email: j.email || '', avatar: j.avatar_url || '' };
  }
  if (kind === 'gitlab') {
    if (!j.username && j.id == null) return null;
    return { id: j.id != null ? j.id : '', login: j.username || '', name: j.name || j.username || '', email: j.email || '', avatar: j.avatar_url || '' };
  }
  const login = j.preferred_username || j.login || j.sub || '';
  if (!login && j.id == null) return null;
  return {
    id: j.id != null ? j.id : (/^\d+$/.test(String(j.sub || '')) ? j.sub : ''),
    login, name: j.name || login, email: j.email || '', avatar: j.picture || j.avatar_url || ''
  };
}

/* 分区键：issuer + 稳定用户 id。本机目录 accounts/<id>/ 与以后的后端租户用同一把钥匙。 */
function oauthAccountId(rec) {
  if (!rec) return 'local';
  const issuer = String(rec.issuer || '').replace(/\/+$/, '');
  const uid = rec.user && rec.user.id != null ? String(rec.user.id) : '';
  const sub = uid || String((rec.user && (rec.user.login || rec.user.sub)) || '');
  if (!issuer || !sub) return 'local';
  const cryptoApi = typeof require === 'function' ? require('crypto') : null;
  if (!cryptoApi) return 'local';
  return 'a_' + cryptoApi.createHash('sha256').update(issuer + ':' + sub).digest('hex').slice(0, 24);
}

/* 云备份提供方。缺 userKind 的旧令牌按 Gitea，避免已有备份突然不可用。 */
function oauthCloudProvider(rec) {
  if (!rec) return '';
  const kind = rec.userKind || 'gitea';
  return kind === 'github' || kind === 'gitea' ? kind : '';
}

function oauthCloudPlan(rec, owner) {
  const kind = oauthCloudProvider(rec);
  if (!kind || !owner) return null;
  const who = encodeURIComponent(owner);
  const repo = 'polychat-profile';
  const file = 'profile.json';
  if (kind === 'github') {
    const api = githubApi(rec.issuer, '');
    return {
      kind, repo, owner, file,
      getRepo: api + '/repos/' + who + '/' + repo,
      createRepo: githubApi(rec.issuer, '/user/repos'),
      fileUrl: api + '/repos/' + who + '/' + repo + '/contents/' + file
    };
  }
  const base = String(rec.issuer || '').replace(/\/+$/, '');
  return {
    kind, repo, owner, file,
    getRepo: base + '/api/v1/repos/' + who + '/' + repo,
    createRepo: base + '/api/v1/user/repos',
    fileUrl: base + '/api/v1/repos/' + who + '/' + repo + '/contents/' + file
  };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { OAUTH_PROVIDERS, oauthProvider, oauthReadToken, oauthMapUser, githubApi, oauthAccountId, oauthCloudProvider, oauthCloudPlan };
