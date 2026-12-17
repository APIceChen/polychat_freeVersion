/* 聚言 PolyChat — 关于聚言：应用身份、运行环境、登录状态与在线更新 */
'use strict';
  let aboutInfo = null;
  let aboutOauth = null;
  let aboutUpdateState = null;

  function aboutDev() { return devAvailable() && store.get('acctMode', 'user') === 'dev'; }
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
      ? '已登录：' + (aboutOauth.name || aboutOauth.sub || '用户') + (aboutOauth.issuer ? ' · ' + aboutOauth.issuer : '')
      : '游客工作区 · 未登录（本机功能可用；GitHub / Gitea 登录后可云备份）';
  }
  function renderAboutState(st) {
    aboutUpdateState = st || aboutUpdateState || {};
    const s = aboutUpdateState;
    const devProbe = !!s.devProbe;
    const manual = String(($('#aboutFeed') && $('#aboutFeed').value) || '').trim();
    const pill = $('#aboutUpdatePill');
    if (pill) {
      const [text, kind] = aboutPill(s);
      pill.textContent = text + (s.status === 'downloading' && s.progress ? ' ' + Math.round(s.progress.percent || 0) + '%' : '');
      pill.className = 'pill ' + kind;
    }
    const note = $('#aboutUpdateNote');
    if (note) {
      if (s.status === 'available') note.textContent = devProbe
        ? '发现新版本 ' + aboutVersionText(s.available && s.available.version) + '（源码运行仅检查版本，不下载安装）。'
        : '发现新版本 ' + aboutVersionText(s.available && s.available.version) + ' · 当前 ' + aboutVersionText(aboutInfo && aboutInfo.version) + '；下载后可安装并重启。';
      else if (s.status === 'none') note.textContent = '当前已是最新版本（' + aboutVersionText(aboutInfo && aboutInfo.version) + '）。';
      else if (s.status === 'downloading') note.textContent = '正在下载更新… ' + Math.round((s.progress && s.progress.percent) || 0) + '%';
      else if (s.status === 'downloaded') note.textContent = '更新已下载：' + aboutVersionText(s.available && s.available.version) + '，点「安装并重启」完成更新。';
      else if (s.status === 'error') note.textContent = '更新检查失败：' + (s.error || '未知错误');
      else if (s.status === 'checking') note.textContent = '正在检查更新源…';
      else if (manual) note.textContent = '将使用下方自定义源检查版本；地址仅保存在本机。';
      else if (aboutInfo && aboutInfo.embeddedUpdate) note.textContent = '内置更新源已配置（地址不展示），可直接检查更新。';
      else if (aboutInfo && !aboutInfo.packaged) note.textContent = '当前是源码运行，更新仅支持检查版本；请填写自定义源，或使用安装包下载安装。';
      else note.textContent = '未配置内置更新源；可填写自定义源后检查。';
    }
    const check = $('#aboutCheckUpdate'), dl = $('#aboutDownloadUpdate'), inst = $('#aboutInstallUpdate');
    if (check) check.disabled = s.status === 'checking' || s.status === 'downloading';
    if (dl) { dl.hidden = s.status !== 'available' || devProbe; dl.disabled = s.status === 'downloading'; }
    if (inst) inst.hidden = s.status !== 'downloaded' || devProbe;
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
    if ($('#aboutPackaged')) $('#aboutPackaged').textContent = info.devEdition ? '开发版（源码运行）' : '用户版（安装包）';
    if ($('#aboutDataDir')) $('#aboutDataDir').textContent = info.userData || '—';
    if ($('#aboutCommit')) $('#aboutCommit').textContent = info.buildCommit || '未注入构建提交（可用 POLYCHAT_BUILD_COMMIT）';
    const dev = aboutDev();
    $$('.about-dev').forEach((el) => { el.hidden = !dev; });
    if ($('#aboutFeed')) {
      const saved = String(store.get('updateFeed', '') || '');
      $('#aboutFeed').value = saved;
      $('#aboutFeed').placeholder = info.packaged
        ? (info.embeddedUpdate ? '留空使用内置更新源' : '填写自定义更新源（http/https）')
        : '填写自定义源（源码运行必填）';
      const clear = $('#aboutFeedClear');
      if (clear) clear.hidden = !saved;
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
    store.set('updateFeed', feed);
    const clear = $('#aboutFeedClear');
    if (clear) clear.hidden = !feed;
    const r = await window.polychat.updateCheck(feed || undefined);
    renderAboutState(r && r.state || aboutUpdateState);
    if (!r || !r.ok) toast('检查更新失败：' + ((r && r.error) || '未知错误'), 'warn');
    else toast('已发起更新检查', 'ok');
  });
  $('#aboutFeedClear').addEventListener('click', () => {
    store.set('updateFeed', '');
    const input = $('#aboutFeed');
    if (input) input.value = '';
    $('#aboutFeedClear').hidden = true;
    const hasBuiltin = !!(aboutInfo && aboutInfo.packaged && aboutInfo.embeddedUpdate);
    toast(hasBuiltin ? '已清除自定义源；下次检查将使用内置源' : '已清除自定义源', 'ok');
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