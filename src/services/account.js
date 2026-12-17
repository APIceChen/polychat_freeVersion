/* 聚言 PolyChat — 账号与同步中心：Gitea OAuth/档案/存档 *
 * classic script：与其余 src/*.js 共享全局词法作用域，加载顺序见 index.html（拼接序＝原 app.js 执行序）。 */
'use strict';
  /* ---------------- 账号与同步中心 ---------------- */
  let accountLinked = false;
  function paintSaveBadge() {
    const el = $('#saveBadge');
    if (el) el.textContent = vaultMeta.savedAt ? '已自动保存 ' + fmtTime(vaultMeta.savedAt) : '尚未保存';
    const dot = $('#acctDot');
    if (dot) { dot.classList.toggle('on', accountLinked); dot.classList.toggle('guest', !accountLinked); }
  }
  function profileCounts() {
    return {
      joined: store.get('joined', []).length,
      history: store.get('history', []).length,
      overrides: Object.keys(store.get('overrides', {})).length,
      focused: store.get('focused', 'demo')
    };
  }
  function paintIdentity(st) {
    const linked = !!(st && st.linked);
    const box = $('#acctIdentity');
    if (!box) return;
    box.classList.toggle('guest', !linked);
    const avatar = $('#acctIdAvatar');
    if (avatar) {
      avatar.innerHTML = linked
        ? (st.avatar ? '<img src="' + esc(st.avatar) + '" alt="">' : esc((st.name || st.sub || '?').slice(0, 1).toUpperCase()))
        : '客';
    }
    if ($('#acctIdName')) $('#acctIdName').textContent = linked ? (st.name || st.sub || '已登录用户') : '游客模式';
    if ($('#acctIdSub')) $('#acctIdSub').textContent = linked
      ? (st.issuer || '') + (st.sub ? ' · ' + st.sub : '') + (st.expiresAt ? ' · 令牌至 ' + fmtTime(st.expiresAt) : '')
      : '未登录 · 游客工作区；登录后进入该账号自己的工作区';
    const pill = $('#acctIdPill');
    if (pill) { pill.textContent = linked ? '已登录' : '游客'; pill.className = 'pill ' + (linked ? 'ok' : 'idle'); }
    if ($('#acctLogin')) $('#acctLogin').hidden = linked;
    if ($('#acctLogout')) $('#acctLogout').hidden = !linked;
    if ($('#acctGuestNote')) $('#acctGuestNote').hidden = linked;
    const scr = $('#acctScrim');
    if (scr) scr.dataset.auth = linked ? 'in' : 'guest';
    if ($('#acctAcctBrief')) $('#acctAcctBrief').textContent = linked ? ('已登录 · ' + ((st.userKind || 'gitea') === 'github' ? 'GitHub' : ((st.userKind || 'gitea') === 'gitea' ? 'Gitea' : (st.userKind || '账号'))) + ' 工作区') : '游客工作区 · 可登录 GitHub / GitLab / Gitea';
    const acctBtn = $('#acctBtn');
    if (acctBtn) acctBtn.title = linked ? '账号与同步：已登录 ' + (st.name || st.sub || '') : '账号与同步：游客模式（点击登录/设置）';
  }
  async function paintAccount() {
    const meta = await window.polychat.profilePath();
    vaultMeta.encrypted = meta.encrypted; vaultMeta.path = meta.path;
    $('#acctPath').textContent = meta.path;
    $('#acctEnc').textContent = meta.encrypted ? 'DPAPI 加密' : '明文（系统不支持加密）';
    $('#acctEnc').className = 'pill ' + (meta.encrypted ? 'ok' : 'warn');
    const c = profileCounts();
    $('#acctCounts').innerHTML =
      '<span>参与站点 <b>' + c.joined + '</b></span><span>对话轮次 <b>' + c.history + '</b></span>' +
      '<span>调校覆盖 <b>' + c.overrides + '</b></span><span>聚焦 <b>' + esc(c.focused) + '</b></span>';
    paintSaveBadge();
    const st = await window.polychat.oauthStatus();
    accountLinked = !!st.linked;
    paintIdentity(st);
    paintSaveBadge();
    // 登录/退出会改变开发视图可用性：立即回收或恢复开发视图，并同步给主进程。
    applyAcctMode();
    const box = $('#oauthState');
    if (st.linked) {
      box.innerHTML = '<div class="oauth-id">' +
        (st.avatar ? '<img class="oauth-avatar" src="' + st.avatar + '" alt="">' : '<span class="oauth-avatar fallback">' + esc((st.name || st.sub || '?').slice(0, 1).toUpperCase()) + '</span>') +
        '<div class="oauth-id-text"><b>' + esc(st.name || st.sub || '已关联用户') + '</b>' +
        '<span class="mono">' + esc(st.sub || '') + (st.email ? ' · ' + esc(st.email) : '') + '</span>' +
        '<span class="mono dim">' + esc(st.issuer) + (st.expiresAt ? ' · 令牌至 ' + fmtTime(st.expiresAt) : '') + '</span></div>' +
        '<span class="pill ok">已关联</span></div>';
      $('#oauthLink').textContent = '重新关联';
      $('#oauthUnlink').hidden = false;
      $('#oauthRefresh').hidden = !st.hasRefresh;
    } else {
      box.innerHTML = '<span class="pill warn">未关联</span> 当前是游客工作区。登录后换成该账号自己的配置、历史和记忆；GitHub 与 Gitea 还能备份到私有仓库。';
      $('#oauthLink').textContent = '关联账号';
      $('#oauthUnlink').hidden = true;
      $('#oauthRefresh').hidden = true;
    }
  }
  /* ---- 个人配置记录：归属署名 / 分账号存档 / Gitea 云记录 ---- */
  async function paintRecord() {
    const p = window.polychat.profileLoadSync();
    const acc = p && p.account;
    $('#recStampPill').textContent = acc ? '已署名' : '匿名';
    $('#recStampPill').className = 'pill ' + (acc ? 'ok' : 'idle');
    $('#recOwner').innerHTML = acc
      ? '<span class="rec-dot"></span><div class="rec-owner-text"><b>' + esc(acc.name || acc.sub) + '</b>' +
        '<span class="mono">' + esc(acc.sub) + ' · ' + esc(acc.issuer) + '</span></div>'
      : '<span class="rec-dot off"></span><div class="rec-owner-text"><b>游客工作区</b>' +
        '<span>登录后进入该账号自己的配置、历史和记忆。退出后回到游客工作区。</span></div>';
    const arcs = await window.polychat.profileArchives();
    $('#recArchives').innerHTML = arcs.length
      ? '<div class="rec-arc-head">本机旧档案 · ' + arcs.length + '</div><p class="rec-arc-note">切换账号时留在这台电脑的副本，不会上传。</p>' + arcs.map((a) =>
        '<div class="rec-arc"><div class="rec-arc-text"><b>' + esc(a.name) + '</b><span class="mono">' + esc(a.sub) + '</span>' +
        '<span class="rec-arc-meta">' + fmtTime(a.savedAt) + ' · 站点 ' + a.joined + ' · 轮次 ' + a.history + '</span></div>' +
        '<button class="btn ghost small" data-restore="' + esc(a.sub) + '">恢复</button>' +
        '<button class="btn ghost small danger" data-delarc="' + esc(a.sub) + '">删除</button></div>').join('')
      : '';
    const sy = await window.polychat.giteaSyncStatus();
    const cloudName = sy.provider === 'github' ? 'GitHub' : (sy.provider === 'gitea' ? 'Gitea' : '云端');
    $('#giteaBackup').disabled = !sy.linked;
    $('#giteaRestore').disabled = !sy.linked;
    $('#giteaBackup').textContent = '备份到 ' + cloudName;
    $('#giteaRestore').textContent = '从 ' + cloudName + ' 恢复';
    $('#recSyncOpen').hidden = !sy.url;
    $('#recSyncState').innerHTML = !sy.identity
      ? '<span class="pill idle">云记录未启用</span> 用 GitHub 或 Gitea 登录后，可把这个工作区备份到你自己的私有仓库。'
      : (!sy.linked
        ? '<span class="pill idle">暂不能云备份</span> 当前是 ' + esc(sy.provider || '其他') + ' 身份。GitHub 与 Gitea 可以写入私有仓库。'
      : (sy.lastBackupAt
        ? '<div class="rec-sync-line"><span class="pill ok">' + (sy.encrypted ? '已加密' : '已备份') + '</span><span>' + fmtTime(sy.lastBackupAt) + '</span></div>' +
          '<span class="rec-sync-detail">仓库里 1 个文件 <span class="mono">profile.json</span> · ' + esc((sy.owner || '') + '/' + (sy.repo || '')) + '</span>' +
          (sy.encrypted && sy.kid ? '<span class="rec-sync-detail">解密密钥在本机 · <span class="mono">' + esc(sy.kid) + '</span></span>' : '') +
          (sy.lastRestoreAt ? '<span class="rec-sync-detail">上次恢复 ' + fmtTime(sy.lastRestoreAt) + '</span>' : '')
        : '<span class="pill warn">尚未备份</span> 本机工作区已就绪。备份前会先在本机加密并自己解开一次，通过后才上传。'));
  }
  function clearLocalAndReload(msg) {
    clearTimeout(vaultTimer);
    if (msg) toast(msg, 'ok');
    Object.keys(localStorage).filter((k) => k.startsWith('pc.')).forEach((k) => localStorage.removeItem(k));
    setTimeout(() => location.reload(), 700);
  }
  let pendingBackupRetry = false;
  $('#recArchives').addEventListener('click', async (e) => {
    const r = e.target.closest('[data-restore]');
    const d = e.target.closest('[data-delarc]');
    if (r) {
      const res = await window.polychat.profileArchiveRestore(r.getAttribute('data-restore'));
      if (res.ok) clearLocalAndReload('已恢复该账号的个人配置记录');
      else toast('恢复失败：' + res.error, 'err');
    } else if (d) {
      const res = await window.polychat.profileArchiveDelete(d.getAttribute('data-delarc'));
      if (res.ok) { toast('存档已删除', 'ok'); paintRecord(); }
      else toast('删除失败：' + res.error, 'err');
    }
  });
  $('#giteaBackup').addEventListener('click', async () => {
    const b = $('#giteaBackup');
    b.disabled = true; b.textContent = '备份中…';
    $('#recScopeWarn').hidden = true;
    const r = await window.polychat.giteaBackup(collectProfile());
    b.disabled = false;
    if (r.ok) { vaultMeta.savedAt = r.savedAt || Date.now(); paintSaveBadge(); toast((r.encrypted ? '已加密写入：' : '云记录已写入：') + r.owner + '/' + r.repo, 'ok'); }
    else if (r.status === 403 || /scope/i.test(r.error || '')) {
      $('#recScopeWarn').hidden = false;
      toast('令牌权限不足：需 repository 读写授权', 'warn');
    } else toast('备份失败：' + r.error, 'err');
    paintRecord();
  });
  $('#oauthScopeUpgrade').addEventListener('click', async () => {
    pendingBackupRetry = true;
    const st = await window.polychat.oauthStatus();
    if ((st && st.userKind) === 'github') {
      const s = $('#loginScrim');
      if (s) s.hidden = false;
      $('#loginGithub').click();
      return;
    }
    if ($('#oauthPreset').value !== 'gitea' && (st && st.userKind) !== 'gitea') {
      pendingBackupRetry = false;
      toast('仓库备份目前支持 GitHub 与 Gitea', 'warn');
      return;
    }
    $('#oauthScope').value = 'openid profile email read:repository write:repository';
    $('#oauthLink').click();
  });
  $('#giteaRestore').addEventListener('click', async () => {
    const b = $('#giteaRestore');
    b.disabled = true; b.textContent = '恢复中…';
    const r = await window.polychat.giteaRestore();
    b.disabled = false;
    if (r.ok) clearLocalAndReload(r.legacyPlain ? '已恢复旧的明文云记录。请再备份一次，用密文覆盖仓库' : '已从加密云记录恢复这个账号的工作区');
    else { toast('恢复失败：' + r.error, 'err'); paintRecord(); }
  });
  $('#recSyncOpen').addEventListener('click', async () => {
    const sy = await window.polychat.giteaSyncStatus();
    if (sy.url) window.polychat.openExternal(sy.url);
  });
  function pushDevView() {
    try { window.polychat.devViewSet(devAvailable() && store.get('acctMode', 'user') === 'dev'); } catch (_) {}
  }
  function applyAcctMode(mode) {
    // 开发视图需要：开发版构建 + 已登录 + 用户主动切到开发版；游客/用户版一律强制 user。
    const allowed = devAvailable();
    const m = allowed ? (mode || store.get('acctMode', 'user')) : 'user';
    const scr = $('#acctScrim');
    if (!scr) return;
    const modeBox = $('#acctMode');
    if (modeBox) modeBox.hidden = !allowed;
    const devSelectors = ['#acctPath', '#mcpScope', '.mcp-details', '#recArchives', '#oauthRedirectVal', '#oauthRedirectCopy', '.acct-nested .adv', '#acctCardDevTools'];
    document.querySelectorAll(devSelectors.join(',')).forEach((el) => el.classList.add('dev-only'));
    const devCard = $('#acctCardDevTools');
    if (devCard) devCard.hidden = !(allowed && HOT_RELOAD);
    scr.dataset.acctMode = m === 'dev' ? 'dev' : 'user';
    document.querySelectorAll('#acctMode [data-acctmode]').forEach((b) => b.classList.toggle('on', b.dataset.acctmode === scr.dataset.acctMode));
    const hint = $('#acctModeHint');
    if (hint) {
      hint.hidden = !allowed;
      hint.textContent = scr.dataset.acctMode === 'dev'
        ? '开发版：显示端点作用域、本机路径、原始示例、开发工具与 OAuth 高级配置。'
        : '用户版隐藏路径、原始示例和高级设置；需要排障时切到开发版。';
    }
    /* 未解锁（游客/用户版）时不写回偏好：避免登录前把开发版偏好冲掉；
       解锁后仍按用户上次选择恢复（老用户重新登录可直接回到开发版）。 */
    if (allowed) store.set('acctMode', scr.dataset.acctMode);
    pushDevView();
  }
  document.querySelectorAll('#acctMode [data-acctmode]').forEach((b) => {
    b.addEventListener('click', () => applyAcctMode(b.dataset.acctmode));
  });
  applyAcctMode();
  $('#acctBtn').addEventListener('click', () => {
    applyAcctMode();
    $('#acctScrim').hidden = false;
    const panel = document.querySelector('.tuner.acct');
    panel.scrollTop = 0;
    Promise.all([paintAccount(), paintRecord()]).then(() => { panel.scrollTop = 0; });
  });
  $('#acctClose').addEventListener('click', () => { $('#acctScrim').hidden = true; });
  const acctX = $('#acctCloseTop');
  if (acctX) acctX.addEventListener('click', () => { $('#acctScrim').hidden = true; });
  $('#acctScrim').addEventListener('click', (e) => { if (e.target === e.currentTarget) $('#acctScrim').hidden = true; });
  $('#acctSaveNow').addEventListener('click', async () => {
    clearTimeout(vaultTimer);
    const r = await window.polychat.profileSave(collectProfile());
    if (r.ok) { vaultMeta.savedAt = r.savedAt; paintSaveBadge(); paintAccount(); paintRecord(); toast('档案已保存到本机保险箱', 'ok'); }
    else toast('保存失败：' + r.error, 'err');
  });
  $('#acctExport').addEventListener('click', async () => {
    const r = await window.polychat.profileExport(collectProfile());
    if (r.ok) toast('档案已导出：' + r.path, 'ok');
  });
  $('#acctImport').addEventListener('click', async () => {
    const r = await window.polychat.profileImport();
    if (!r.ok) { if (r.error) toast('导入失败：' + r.error, 'err'); return; }
    Object.entries(r.data.data).forEach(([k, v]) => { try { localStorage.setItem('pc.' + k, JSON.stringify(v)); } catch (_) {} });
    toast('档案已导入，正在重启以应用…', 'ok');
    setTimeout(() => window.polychat.restartApp(), 700);
  });
  $('#acctRestart').addEventListener('click', () => {
    clearTimeout(vaultTimer);
    window.polychat.profileSave(collectProfile()).then(() => window.polychat.restartApp());
  });
  function applyOAuthPreset(v) {
    const p = (typeof OAUTH_PROVIDERS !== 'undefined' && OAUTH_PROVIDERS.find((x) => x.id === v)) || { id: v, issuer: '', scope: 'openid profile email', needsSecret: false, hint: '' };
    const custom = v === 'custom';
    $('#oauthAuthPathWrap').hidden = !custom;
    $('#oauthTokenPathWrap').hidden = !custom;
    if ($('#oauthHint') && p.hint) $('#oauthHint').textContent = p.hint;
    $('#oauthSecret').placeholder = p.needsSecret ? '此平台需要 Client Secret' : '公开客户端 + PKCE 可留空';
    if (v !== 'custom') { $('#oauthIssuer').value = p.issuer || ''; $('#oauthScope').value = p.scope || 'openid profile email'; }
    else if (!$('#oauthScope').value) $('#oauthScope').value = p.scope || 'openid profile email';
  }
  function fillOAuthForm() {
    const cfg = store.get('oauthCfg', null);
    if (!cfg) { applyOAuthPreset($('#oauthPreset').value); return; }
    $('#oauthPreset').value = cfg.preset || 'gitea';
    $('#oauthIssuer').value = cfg.issuer || '';
    $('#oauthClient').value = cfg.clientId || '';
    $('#oauthScope').value = cfg.scope || 'openid profile email';
    $('#oauthAuthPath').value = cfg.authPath || '';
    $('#oauthTokenPath').value = cfg.tokenPath || '';
    applyOAuthPreset($('#oauthPreset').value);
    if (cfg.issuer) $('#oauthIssuer').value = cfg.issuer;
    if (cfg.scope) $('#oauthScope').value = cfg.scope;
  }
  window.polychat.oauthRedirect().then((r) => { $('#oauthRedirectVal').textContent = r.uri; });
  $('#oauthRedirectCopy').addEventListener('click', async () => {
    const uri = $('#oauthRedirectVal').textContent;
    try { await copyText(uri); toast('回调地址已复制：' + uri, 'ok'); }
    catch (_) { toast('复制失败，请手动选择文本复制', 'warn'); }
  });
  $('#oauthPreset').addEventListener('change', (e) => {
    const v = e.target.value;
    $('#oauthClient').value = '';
    if (v === 'custom') { $('#oauthIssuer').value = ''; $('#oauthScope').value = 'openid profile email'; }
    applyOAuthPreset(v);
  });
  $('#oauthLink').addEventListener('click', async () => {
    const preset = $('#oauthPreset').value;
    const spec = (typeof OAUTH_PROVIDERS !== 'undefined' && OAUTH_PROVIDERS.find((x) => x.id === preset)) || {};
    const cfg = {
      issuer: $('#oauthIssuer').value.trim(),
      clientId: $('#oauthClient').value.trim(),
      clientSecret: $('#oauthSecret').value.trim(),
      scope: $('#oauthScope').value.trim() || spec.scope || 'openid profile email',
      userKind: spec.userKind || 'gitea'
    };
    if (spec.authPath) cfg.authPath = spec.authPath;
    if (spec.tokenPath) cfg.tokenPath = spec.tokenPath;
    const ap = $('#oauthAuthPath').value.trim(), tp = $('#oauthTokenPath').value.trim();
    if (ap) cfg.authPath = ap;
    if (tp) cfg.tokenPath = tp;
    if (preset === 'github' && spec.clientId && !cfg.clientSecret) {
      $('#loginScrim').hidden = false;
      $('#loginGithub').click();
      return;
    }
    if (!cfg.issuer || !cfg.clientId) { toast('请填写 Issuer 与 Client ID', 'warn'); return; }
    if (spec.needsSecret && !cfg.clientSecret) { toast('此平台需要 Client Secret', 'warn'); return; }
    $('#oauthLink').disabled = true;
    $('#oauthState').innerHTML = '<span class="pill info">等待浏览器授权…</span> 已打开系统浏览器，完成授权后自动返回。';
    try { await window.polychat.profileSave(collectProfile()); } catch (_) {}
    const r = await window.polychat.oauthStart(cfg);
    $('#oauthLink').disabled = false;
    if (r.ok) {
      store.set('oauthCfg', {
        preset: $('#oauthPreset').value, issuer: cfg.issuer, clientId: cfg.clientId,
        scope: cfg.scope, authPath: cfg.authPath || '', tokenPath: cfg.tokenPath || ''
      });
      $('#oauthSecret').value = '';
      if (r.accountChanged) { enterAccount(); return; }
      toast('账号关联成功：' + (r.account.name || r.account.sub || cfg.issuer), 'ok');
      paintAccount(); paintRecord();
      if (pendingBackupRetry) { pendingBackupRetry = false; $('#giteaBackup').click(); }
    } else { pendingBackupRetry = false; toast('关联失败：' + r.error, 'err'); paintAccount(); }
  });
  function closeLogin() {
    const s = $('#loginScrim');
    if (s) s.hidden = true;
    const w = $('#loginWait');
    if (w) w.hidden = true;
    window.polychat.oauthDeviceCancel();
  }
  $('#loginClose').addEventListener('click', closeLogin);
  $('#loginScrim').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeLogin(); });
  window.polychat.onOAuthDeviceCode((info) => {
    const w = $('#loginWait');
    if (!w) return;
    w.hidden = false;
    w.innerHTML = '已打开 GitHub。若页面没有自动带上验证码，请输入 <b>' + esc(info.userCode || '') + '</b>';
  });
  $('#loginGithub').addEventListener('click', async () => {
    const b = $('#loginGithub');
    b.disabled = true;
    const w = $('#loginWait');
    if (w) { w.hidden = false; w.textContent = '正在打开 GitHub…'; }
    try { await window.polychat.profileSave(collectProfile()); } catch (_) {}
    const r = await window.polychat.oauthDeviceStart('github');
    b.disabled = false;
    if (r.ok) {
      closeLogin();
      if (r.accountChanged) { enterAccount(); return; }
      toast('账号关联成功：' + (r.account.name || r.account.sub || 'GitHub'), 'ok');
      paintAccount(); paintRecord();
      if (pendingBackupRetry) { pendingBackupRetry = false; $('#giteaBackup').click(); }
    } else if (r.error !== '已取消') {
      if (w) { w.hidden = false; w.textContent = r.error; }
      toast('登录失败：' + r.error, 'err');
    }
  });
  function loginSaved(id) {
    const saved = store.get('oauthCfg', null);
    const spec = (typeof OAUTH_PROVIDERS !== 'undefined' && OAUTH_PROVIDERS.find((p) => p.id === id)) || null;
    if (saved && saved.preset === id && saved.clientId) {
      $('#oauthPreset').value = id;
      applyOAuthPreset(id);
      if (saved.issuer) $('#oauthIssuer').value = saved.issuer;
      $('#oauthClient').value = saved.clientId;
      if (saved.scope) $('#oauthScope').value = saved.scope;
      closeLogin();
      $('#oauthLink').click();
      return;
    }
    const w = $('#loginWait');
    if (w) { w.hidden = false; w.textContent = (spec ? spec.label : '这个站点') + ' 还没有一键登录，请先用 GitHub。'; }
  }
  $('#loginGitlab').addEventListener('click', () => loginSaved('gitlab'));
  $('#loginGitea').addEventListener('click', () => loginSaved('gitea'));
  $('#acctLogin').addEventListener('click', () => {
    if (accountLinked) return;
    const s = $('#loginScrim');
    if (s) s.hidden = false;
  });
  function enterAccount() {
    clearTimeout(vaultTimer);
    Object.keys(localStorage).filter((k) => k.startsWith('pc.')).forEach((k) => localStorage.removeItem(k));
    location.reload();
  }
  async function logoutAccount() {
    try { await window.polychat.profileSave(collectProfile()); } catch (_) {}
    const r = await window.polychat.oauthSignout();
    if (r && r.accountChanged) { enterAccount(); return; }
    accountLinked = false;
    applyAcctMode();
    toast('已退出登录，回到游客工作区', 'ok');
    paintAccount(); paintRecord();
  }
  $('#acctLogout').addEventListener('click', logoutAccount);
  $('#oauthUnlink').addEventListener('click', logoutAccount);
  $('#oauthRefresh').addEventListener('click', async () => {
    const r = await window.polychat.oauthRefresh();
    if (r.ok) { toast('令牌已刷新', 'ok'); paintAccount(); } else toast('刷新失败：' + r.error, 'err');
  });


  /* 启动时刷新顶栏/身份卡：不打开账号弹层也能区分游客/登录 */
  window.polychat.oauthStatus().then((st) => {
    accountLinked = !!st.linked;
    paintIdentity(st);
    paintSaveBadge();
    applyAcctMode();
  }).catch(() => {});
