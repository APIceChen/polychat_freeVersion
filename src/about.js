/* 聚言 PolyChat — 关于聚言：应用身份、运行环境、登录状态与在线更新 */
'use strict';
  let aboutInfo = null;
  let aboutOauth = null;
  let aboutUpdateState = null;

  function aboutDev() { return store.get('acctMode', 'user') === 'dev'; }
  function aboutPill(st) {
    const s = st && st.status || 'idle';
    return {
      idle: ['未检查', 'idle'], checking: ['检查中', 'info'], available: ['有新版本', 'warn'],
      none: ['已是最新', 'ok'], downloading: ['下载中', 'info'], downloaded: ['待安装', 'warn'], error: ['检查失败', 'danger']
    }[s] || ['未检查', 'idle'];
  }
  function aboutVersionText(v) { return v ? 'v' + String(v).replace(/^v/i, '') : 'v—'; }

  function renderAboutIdentity() {
    const el = $('#aboutIdentity');
    if (!el) return;
    el.textContent = aboutOauth && aboutOauth.linked
      ? '已登录 Gitea：' + (aboutOauth.name || aboutOauth.sub || '用户') + (aboutOauth.issuer ? ' · ' + aboutOauth.issuer : '')
      : '游客模式 · 未登录（本机功能可用，云备份未启用）';
  }
  function renderAboutState(st) {
    aboutUpdateState = st || aboutUpdateState || {};
    const s = aboutUpdateState;
    const pill = $('#aboutUpdatePill');
    if (pill) {
      const [text, kind] = aboutPill(s);
      pill.textContent = text + (s.status === 'downloading' && s.progress ? ' ' + Math.round(s.progress.percent || 0) + '%' : '');
      pill.className = 'pill ' + kind;
    }
    const note = $('#aboutUpdateNote');
    if (note) {
      if (s.status === 'available') note.textContent = '发现新版本 ' + aboutVersionText(s.available && s.available.version) + ' · 当前 ' + aboutVersionText(aboutInfo && aboutInfo.version) + '；下载后可安装并重启。';
      else if (s.status === 'none') note.textContent = '当前已是最新版本（' + aboutVersionText(aboutInfo && aboutInfo.version) + '）。';
      else if (s.status === 'downloading') note.textContent = '正在下载更新… ' + Math.round((s.progress && s.progress.percent) || 0) + '%';
      else if (s.status === 'downloaded') note.textContent = '更新已下载：' + aboutVersionText(s.available && s.available.version) + '，点「安装并重启」完成更新。';
      else if (s.status === 'error') note.textContent = '更新检查失败：' + (s.error || '未知错误');
      else if (s.status === 'checking') note.textContent = '正在检查更新源…';
      else note.textContent = '检查更新需要配置更新源；开发版可在下方填写 generic feed，正式版由发布配置提供。';
    }
    const check = $('#aboutCheckUpdate'), dl = $('#aboutDownloadUpdate'), inst = $('#aboutInstallUpdate');
    if (check) check.disabled = s.status === 'checking' || s.status === 'downloading';
    if (dl) { dl.hidden = s.status !== 'available'; dl.disabled = s.status === 'downloading'; }
    if (inst) inst.hidden = s.status !== 'downloaded';
  }
  async function paintAbout() {
    try { aboutInfo = await window.polychat.appInfo(); } catch (_) { aboutInfo = null; }
    try { aboutOauth = await window.polychat.oauthStatus(); } catch (_) { aboutOauth = null; }
    try { aboutUpdateState = await window.polychat.updateStatus(); } catch (_) { aboutUpdateState = null; }
    const info = aboutInfo || {};
    if ($('#aboutVersion')) $('#aboutVersion').textContent = aboutVersionText(info.version);
    if ($('#aboutAppId')) $('#aboutAppId').textContent = info.appId || '—';
    if ($('#aboutElectron')) $('#aboutElectron').textContent = info.electron || '—';
    if ($('#aboutNode')) $('#aboutNode').textContent = info.node || '—';
    if ($('#aboutChrome')) $('#aboutChrome').textContent = info.chrome || '—';
    if ($('#aboutPlatform')) $('#aboutPlatform').textContent = (info.platform || '—') + (info.arch ? ' · ' + info.arch : '');
    if ($('#aboutPackaged')) $('#aboutPackaged').textContent = info.packaged ? '已打包（EXE）' : '开发模式';
    if ($('#aboutDataDir')) $('#aboutDataDir').textContent = info.userData || '—';
    if ($('#aboutCommit')) $('#aboutCommit').textContent = info.buildCommit || '未注入构建提交（可用 POLYCHAT_BUILD_COMMIT）';
    const dev = aboutDev();
    const hasFeed = !!String(info.updateFeed || store.get('updateFeed', '') || '').trim();
    $$('.about-dev').forEach((el) => {
      // 未内置更新源时，用户版也显示“管理员更新源”输入，否则检查更新永远无法配置
      el.hidden = el.id === 'aboutFeedRow' ? !(dev || !hasFeed) : !dev;
    });
    if ($('#aboutFeed')) {
      const saved = String(store.get('updateFeed', '') || '');
      $('#aboutFeed').value = saved || String(info.updateFeed || '');
    }
    renderAboutIdentity();
    renderAboutState(aboutUpdateState);
  }
  function openAbout() {
    const scr = $('#aboutScrim');
    if (!scr) return;
    scr.hidden = false;
    paintAbout();
  }
  function closeAbout() { const scr = $('#aboutScrim'); if (scr) scr.hidden = true; }

  $('#aboutBtn').addEventListener('click', openAbout);
  $('#aboutClose').addEventListener('click', closeAbout);
  $('#aboutCloseTop').addEventListener('click', closeAbout);
  $('#aboutScrim').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeAbout(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#aboutScrim').hidden) closeAbout(); });
  $('#aboutCheckUpdate').addEventListener('click', async () => {
    const feed = String(($('#aboutFeed') && $('#aboutFeed').value) || '').trim();
    if (feed) store.set('updateFeed', feed);
    const r = await window.polychat.updateCheck(feed || undefined);
    renderAboutState(r && r.state || aboutUpdateState);
    if (!r || !r.ok) toast('检查更新失败：' + ((r && r.error) || '未知错误'), 'warn');
    else toast('已发起更新检查', 'ok');
  });
  $('#aboutDownloadUpdate').addEventListener('click', async () => {
    const r = await window.polychat.updateDownload();
    if (r && r.state) renderAboutState(r.state);
    toast(r && r.ok ? '开始下载更新' : '下载失败：' + ((r && r.error) || '未知错误'), r && r.ok ? 'ok' : 'err');
  });
  $('#aboutInstallUpdate').addEventListener('click', async () => {
    const r = await window.polychat.updateInstall();
    if (!r || !r.ok) toast('安装失败：' + ((r && r.error) || '未知错误'), 'err');
  });
  $('#aboutOpenData').addEventListener('click', () => window.polychat.openUserData());
  $('#aboutCopyDiag').addEventListener('click', async () => {
    const i = aboutInfo || {};
    const text = ['聚言 PolyChat ' + (i.version || '—'), 'AppID: ' + (i.appId || '—'),
      'Electron: ' + (i.electron || '—'), 'Node: ' + (i.node || '—'), 'Chromium: ' + (i.chrome || '—'),
      'Platform: ' + (i.platform || '—') + ' · ' + (i.arch || '—'), 'Packaged: ' + (i.packaged ? 'yes' : 'no'),
      'Identity: ' + (aboutOauth && aboutOauth.linked ? 'Gitea ' + (aboutOauth.name || aboutOauth.sub || '') : 'guest'),
      'Update: ' + (aboutUpdateState && aboutUpdateState.status || 'idle')].join('\n');
    try { await navigator.clipboard.writeText(text); toast('诊断信息已复制（不含令牌/邮箱）', 'ok'); }
    catch (_) { toast('复制失败：剪贴板被占用', 'warn'); }
  });
  window.polychat.onUpdateState((st) => { aboutUpdateState = st; if (aboutInfo && !$('#aboutScrim').hidden) renderAboutState(st); });