/* 聚言 PolyChat — 账号弹层「本地生态」：本机服务启停 UI（主进程 local-services.js 负责进程与端口） *
 * 只做状态呈现与按钮；服务独立运行，关闭 PolyChat 不结束它们。 */
'use strict';
  let svcList = [];
  let svcLogId = '';
  let svcRefreshing = false;
  let svcCfgId = '';
  const svcBusy = new Set();
  const SVC_LOGO = {
    ollama: ['OL', 'ollama', 'assets/logos/ollama.svg'],
    opencode: ['OC', 'opencode', 'assets/logos/opencode.svg'],
    hermes: ['HE', 'hermes', 'assets/logos/hermes.svg'],
    strata: ['ST', 'strata', 'assets/logos/strata.svg'],
    'open-webui': ['WU', 'webui', 'assets/logos/openwebui.png']
  };
  const SVC_ICON = {
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10-6.5z" fill="currentColor"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.4-5.7M20 4v5h-5"/></svg>',
    stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4.5" y="4.5" width="15" height="15" rx="2" fill="currentColor"/></svg>',
    gear: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.3"/><circle cx="9" cy="17" r="2.3"/></svg>',
    list: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4.5" cy="18" r="1" fill="currentColor" stroke="none"/></svg>',
    open: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 13v6H5V6h6"/></svg>',
    key: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="8" cy="15" r="3.5"/><path d="M10.5 12.5L19 4M15.5 4H19v3.5"/></svg>',
    help: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M9.4 9.2a2.7 2.7 0 1 1 4.2 2.2c-.9.6-1.6 1.2-1.6 2.4M12 17.2h.01"/></svg>'
  };
  function svcHasPort(id) { return id === 'ollama' || id === 'opencode' || id === 'open-webui' || id === 'strata'; }
  function svcLogoInner(id, name) {
    const l = SVC_LOGO[id];
    if (l && l[2]) return '<img src="' + l[2] + '" alt="">';
    return esc(String(name || id || '?').slice(0, 2).toUpperCase());
  }
  function svcLogo(st) {
    const l = SVC_LOGO[st.id];
    return '<span class="svc-logo ' + (l ? l[1] : 'default') + '">' + svcLogoInner(st.id, st.name) + '</span>';
  }
  function svcIBtn(act, id, title, icon, cls) {
    return '<button class="svc-ibtn ' + (cls || '') + '" data-svc-act="' + act + '" data-id="' + esc(id) +
      '" data-tip="' + esc(title) + '" aria-label="' + esc(title) + '">' + icon + '</button>';
  }
  function svcTipHide() { const t = $('#svcTip'); if (t) t.hidden = true; }
  function svcTipText(el) {
    if (!el) return '';
    return el.getAttribute('data-tip') || el.getAttribute('title') || el.dataset.pcTitle || '';
  }
  function svcTipShow(el) {
    const tip = $('#svcTip');
    const text = svcTipText(el);
    if (!tip || !text) return;
    if (!el.getAttribute('data-tip') && el.hasAttribute('title')) {
      el.dataset.pcTitle = el.getAttribute('title');
      el.removeAttribute('title');
    }
    tip.textContent = text;
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const margin = 8;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = r.left + r.width / 2 - tw / 2;
    left = Math.max(margin, Math.min(window.innerWidth - tw - margin, left));
    let top = r.top - th - margin;
    if (top < margin) top = r.bottom + margin;
    top = Math.max(margin, Math.min(window.innerHeight - th - margin, top));
    tip.style.left = Math.round(left) + 'px';
    tip.style.top = Math.round(top) + 'px';
  }
  function svcTipRestore(el) {
    if (el && el.dataset.pcTitle != null && !el.hasAttribute('title')) el.setAttribute('title', el.dataset.pcTitle);
    if (el) delete el.dataset.pcTitle;
  }

  function svcApiReady() {
    return !!(window.polychat && typeof window.polychat.svcStatus === 'function');
  }
  function svcTone(st) {
    if (st.running) return 'ok';
    if (st.starting || st.conflict || st.start_error) return 'warn';
    return st.installed ? 'idle' : 'warn';
  }
  function svcLabel(st) {
    if (st.running) return '运行中';
    if (st.starting) return '启动中 ' + (Math.round(Number(st.progress) || 0)) + '%';
    if (st.start_error) return '启动失败';
    if (st.conflict) return '端口被占用';
    return st.installed ? '未启动' : '未安装';
  }
  // 模型后端预设与本地引擎状态绑定：让「选哪个模型」和「引擎是否已启动」在同一张卡里可见。
  function paintBrainSvc(list) {
    const by = Object.fromEntries((Array.isArray(list) ? list : []).map((s) => [s.id, s]));
    document.querySelectorAll('.brain-preset[data-bsvc]').forEach((b) => {
      const el = b.querySelector('.brain-preset-svc');
      if (!el) return;
      const st = by[b.dataset.bsvc];
      if (!st) { el.textContent = '引擎未检测'; el.className = 'brain-preset-svc'; return; }
      el.textContent = st.running ? '● 引擎运行中' : (st.installed ? '○ 引擎未启动' : '○ 未安装');
      el.className = 'brain-preset-svc ' + (st.running ? 'ok' : (st.installed ? '' : 'warn'));
    });
  }
  function paintSvc(list) {
    svcTipHide();
    svcList = Array.isArray(list) ? list : [];
    paintBrainSvc(svcList);
    const box = $('#svcRows');
    if (!box) return;
    if (!svcApiReady()) {
      box.innerHTML = '<p class="acct-status-note">主进程尚未加载服务管理：请重启 PolyChat 后再试。</p>';
      return;
    }
    box.innerHTML = svcList.map((st) => {
      const running = !!st.running;
      const stopMode = running || !!st.starting;
      const p = Math.max(0, Math.min(100, Math.round(Number(st.progress) || 0)));
      const meta = esc(st.desc || ('端口 ' + st.port)) +
        (st.installed ? '' : ' · 未检测到') +
        (st.overrides && st.overrides.length ? ' · 已自定义' : '') +
        (st.preflight_error ? ' · 需配置模型目录' : '') +
        (st.conflict ? ' · ' + esc(st.image || '其他程序') + ' 占用' : '') +
        (st.token_state === 'missing' ? ' · 未找到配置' : '');
      const metaTitle = [
        st.desc || ('端口 ' + st.port),
        st.path ? '路径：' + st.path : '',
        st.id === 'ollama' ? ('模型目录：' + (st.models_dir || '跟随 Ollama 默认') + (st.models_source && st.models_source !== 'config' ? '（' + ({ env: '环境变量', ollama: '自动', dev: '开发目录', default: '默认' }[st.models_source] || st.models_source) + '）' : '')) : '',
        st.starting ? '状态：' + (st.phase || '启动中') : '',
        st.start_error ? '错误：' + st.start_error : '',
        st.preflight_error ? '需配置：' + st.preflight_error : '',
        st.conflict ? '占用：' + (st.image || '未知') + ' PID ' + st.pid : '',
        st.token_state === 'stale' ? '配置令牌过期，可点钥匙图标同步' : (st.token_state === 'missing' ? '未找到客户端配置' : ''),
        st.overrides && st.overrides.length ? '已自定义：' + st.overrides.join(' / ') : ''
      ].filter(Boolean).join('\n');
      return '<div class="svc-row" data-id="' + esc(st.id) + '">' +
        svcLogo(st) +
        '<div class="svc-main"><b>' + esc(st.name) + '</b>' +
        '<span class="svc-meta mono" data-tip="' + esc(metaTitle) + '">' + meta + '</span>' +
        '</div>' +
        '<span class="pill ' + svcTone(st) + '" data-tip="' + esc(svcLabel(st)) + '"><i></i>' + svcLabel(st) + '</span>' +
        '<div class="svc-btns">' +
          svcIBtn('toggle', st.id, st.starting ? '取消启动' : (stopMode ? '停止 ' + st.name : '启动 ' + st.name), stopMode ? SVC_ICON.stop : SVC_ICON.play, stopMode ? 'stop' : 'go') +
          (st.syncable && st.token_state === 'stale' ? svcIBtn('sync', st.id, '配置令牌已过期：点此同步（先备份）', SVC_ICON.key) : '') +
          svcIBtn('log', st.id, '查看日志', SVC_ICON.list) +
          (running && st.web ? svcIBtn('open', st.id, '在浏览器打开', SVC_ICON.open) : '') +
          svcIBtn('cfg', st.id, '配置程序路径' + (svcHasPort(st.id) ? '、端口' : '') + (st.id === 'ollama' || st.id === 'strata' ? '、模型目录、上下文' : ''), SVC_ICON.gear) +
          (st.installed ? '' : svcIBtn('help', st.id, '安装指引', SVC_ICON.help)) +
        '</div>' +
        (st.starting ? '<div class="svc-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + p + '"><i style="width:' + p + '%"></i></div>' : '') +
        '</div>';
    }).join('');
    const on = svcList.filter((s) => s.running).length;
    const installed = svcList.filter((s) => s.installed).length;
    const pill = $('#svcPill');
    if (pill) {
      pill.textContent = on ? on + ' 运行中' : '未启动';
      pill.className = 'pill ' + (on ? 'ok' : 'info');
    }
    const brief = $('#svcBrief');
    if (brief) brief.textContent = 'Ollama · OpenCode · Hermes · Strata · ' + installed + '/' + svcList.length + ' 已安装';
    const hint = $('#svcHint');
    if (hint) {
      const cf = svcList.filter((s) => s.conflict);
      const stale = svcList.filter((s) => s.token_state === 'stale');
      const ce = (svcList.find((s) => s.config_error) || {}).config_error || '';
      hint.textContent = svcList.some((s) => s.starting)
        ? svcList.filter((s) => s.starting).map((s) => s.name + ' ' + Math.round(Number(s.progress) || 0) + '%').join('，') + ' · 后台静默启动中'
        : (cf.length ? cf.map((s) => s.name + ':' + (s.image || '未知') + ' 占用 ' + s.port).join('；')
          : (ce || (stale.length ? stale.map((s) => s.name + ' 配置令牌过期，点「同步令牌」').join('；') : '')));
    }
    if (svcLogId) svcLoadLog(svcLogId, true);
  }
  async function svcRefresh() {
    if (!svcApiReady() || svcRefreshing) return;
    svcRefreshing = true;
    try {
      const r = await window.polychat.svcStatus();
      if (r && r.ok) paintSvc(r.data);
    } catch (_) {}
    svcRefreshing = false;
  }
  async function svcToggle(id) {
    const st = svcList.find((x) => x.id === id);
    if (!st || svcBusy.has(id)) return;
    svcBusy.add(id);
    const row = $('#svcRows .svc-row[data-id="' + id + '"]');
    const btn = row && row.querySelector('[data-svc-act="toggle"]');
    const stopMode = st.running || st.starting;
    if (btn) { btn.disabled = true; btn.setAttribute('data-tip', stopMode ? '停止中…' : '启动中…'); }
    try {
      const r = stopMode ? await window.polychat.svcStop(id) : await window.polychat.svcStart(id);
      if (!r || !r.ok || (stopMode && r.running)) toast(st.name + '：' + ((r && r.error) || (stopMode ? '没停住' : '操作失败')), 'err');
      else if (stopMode) toast(st.name + ' 已停止', 'ok');
      else toast(st.name + (r.running ? ' 已启动' : ' 已拉起，后台启动中'), r.running ? 'ok' : 'warn');
    } finally {
      svcBusy.delete(id);
      if (btn) btn.disabled = false;
    }
    await svcRefresh();
    if (typeof brainProbeAndPaint === 'function') brainProbeAndPaint();
  }
  async function svcSync(id) {
    const st = svcList.find((x) => x.id === id);
    if (!st) return;
    const r = await window.polychat.svcSyncToken(id);
    if (!r || !r.ok) { toast('同步令牌失败：' + ((r && r.error) || '未知错误'), 'err'); return; }
    toast(st.name + (r.already ? ' 令牌已是最新' : ' 令牌已同步') + (r.backup ? '（备份：' + r.backup + '）' : '') + '；如正在运行请重启客户端', 'ok');
    await svcRefresh();
  }
  function openSvcCfg(id) {
    const st = svcList.find((x) => x.id === id);
    if (!st) return;
    svcCfgId = id;
    const l = SVC_LOGO[id];
    const logo = $('#svcCfgLogo');
    if (logo) { logo.className = 'svc-logo ' + (l ? l[1] : 'default'); logo.innerHTML = svcLogoInner(id, st.name); }
    if ($('#svcCfgTitle')) $('#svcCfgTitle').textContent = st.name + ' 配置';
    const exe = $('#svcCfgExe');
    if (exe) {
      exe.value = (st.config && st.config.exe) || '';
      exe.placeholder = st.path ? '自动检测：' + st.path : '未检测到，点「浏览」选择程序';
      if (st.path) exe.setAttribute('data-tip', '自动检测：' + st.path); else exe.removeAttribute('data-tip');
    }
    const pw = $('#svcCfgPortWrap'), port = $('#svcCfgPort');
    if (pw) pw.hidden = !svcHasPort(id);
    if (port) { port.value = (st.config && st.config.port) || ''; port.placeholder = '留空使用默认 ' + st.port; }
    const cw = $('#svcCfgCtxWrap'), cs = $('#svcCfgCtx'), cl = $('#svcCfgCtxLabel');
    const ctxOn = id === 'ollama' || id === 'strata';
    if (cw) cw.hidden = !ctxOn;
    if (cs) {
      const auto = cs.querySelector('option[value=""]');
      if (auto) auto.hidden = id === 'strata';
      cs.value = String((st.config && st.config.context) || (id === 'strata' ? 8192 : ''));
    }
    if (cl) cl.textContent = id === 'ollama' ? 'Ollama 上下文（改后需重启 Ollama）' : '上下文窗口（越大越占内存）';
    const mdOn = id === 'ollama' || id === 'strata';
    const mw = $('#svcCfgMdWrap'), md = $('#svcCfgMd'), ml = $('#svcCfgMdLabel');
    if (mw) mw.hidden = !mdOn;
    if (md) {
      md.value = mdOn ? ((st.config && st.config.modelsDir) || '') : '';
      const srcName = { env: '环境变量', ollama: '已自动检测到 Ollama 目录', dev: '已自动检测到开发目录', default: 'Ollama 默认目录', config: '已自定义' }[st.models_source] || '';
      md.placeholder = id === 'strata' ? '必填：选择 Qwen4 模型目录' : (st.models_dir ? srcName + '：' + st.models_dir : '留空则跟随 Ollama 默认目录');
    }
    if (ml) ml.textContent = id === 'strata' ? 'Strata 模型目录（Qwen4，留空则不可启动）' : 'Ollama 模型目录（留空使用默认）';
    if ($('#svcCfgHint')) $('#svcCfgHint').textContent = st.preflight_error
      ? st.preflight_error
      : id === 'strata'
        ? '256K 为模型原生上限；128K 通常已够用，越大越吃内存，改完需重启 Strata。'
        : id === 'ollama'
          ? 'Ollama 默认按显存自动；改后需停止再启动 Ollama。模型自身 num_ctx 优先于这里。'
          : st.installed
            ? '不知道填什么就留空；需要换位置时点「浏览」选择程序。'
            : '当前未检测到程序：点「浏览」选择已安装的程序，或安装后再刷新。';
    const scrim = $('#svcCfgScrim');
    if (scrim) scrim.hidden = false;
    setTimeout(() => { try { exe && exe.focus(); } catch (_) {} }, 30);
  }
  function closeSvcCfg() {
    const s = $('#svcCfgScrim');
    if (s) s.hidden = true;
    svcCfgId = '';
  }
  async function svcCfgPickExe() {
    if (!svcCfgId) return;
    const r = await window.polychat.svcPickExe(svcCfgId);
    if (!r || !r.ok) { if ($('#svcCfgHint')) $('#svcCfgHint').textContent = (r && r.error) || '选择失败'; return; }
    if (r.path && $('#svcCfgExe')) $('#svcCfgExe').value = r.path;
  }
  async function svcCfgPickMd() {
    if (!svcCfgId) return;
    const r = await window.polychat.svcPickDir(svcCfgId);
    if (!r || !r.ok) { if ($('#svcCfgHint')) $('#svcCfgHint').textContent = (r && r.error) || '选择失败'; return; }
    if (r.path && $('#svcCfgMd')) $('#svcCfgMd').value = r.path;
  }
  async function svcCfgSave() {
    const st = svcList.find((x) => x.id === svcCfgId);
    if (!st) return;
    const patch = { id: st.id, exe: (($('#svcCfgExe') || {}).value || '').trim() || null };
    if (svcHasPort(st.id)) {
      const v = (($('#svcCfgPort') || {}).value || '').trim();
      patch.port = v ? Number(v) : null;
    }
    if (st.id === 'ollama' || st.id === 'strata') patch.modelsDir = (($('#svcCfgMd') || {}).value || '').trim() || null;
    const ctxVal = (($('#svcCfgCtx') || {}).value || '').trim();
    if (st.id === 'ollama') patch.context = ctxVal ? Number(ctxVal) : null;
    if (st.id === 'strata') patch.context = Number(ctxVal || 8192);
    const r = await window.polychat.svcSetConfig(patch);
    if (!r || !r.ok) { if ($('#svcCfgHint')) $('#svcCfgHint').textContent = (r && r.error) || '保存失败'; return; }
    closeSvcCfg();
    toast(st.name + ' 配置已保存', 'ok');
    await svcRefresh();
  }
  async function svcCfgReset() {
    const st = svcList.find((x) => x.id === svcCfgId);
    if (!st) return;
    const r = await window.polychat.svcResetConfig(st.id);
    if (!r || !r.ok) { if ($('#svcCfgHint')) $('#svcCfgHint').textContent = (r && r.error) || '重置失败'; return; }
    closeSvcCfg();
    toast(st.name + ' 已恢复默认配置', 'ok');
    await svcRefresh();
  }
  async function svcHelp(id) {
    const r = await window.polychat.svcHelp(id);
    if (!r || !r.ok) toast('无法打开安装指引：' + ((r && r.error) || '未知错误'), 'err');
  }
  async function svcOpenCfg() {
    const r = await window.polychat.svcOpenConfig();
    if (!r || !r.ok) { toast('打开配置失败：' + ((r && r.error) || '未知错误'), 'err'); return; }
    toast('已打开 ' + r.path, 'ok');
  }
  async function svcBulk(on) {
    const list = svcList.filter((s) => (on ? (!s.running && s.installed && !s.conflict && s.bulk !== false) : s.running));
    if (!list.length) { toast(on ? '没有可启动的服务（未安装或已在运行）' : '没有正在运行的服务', 'warn'); return; }
    let ok = 0, bad = 0, booting = 0;
    for (const s of list) {
      try {
        const r = on ? await window.polychat.svcStart(s.id) : await window.polychat.svcStop(s.id);
        if (r && r.ok && (on || !r.running)) { ok++; if (r.starting) booting++; } else bad++;
      } catch (_) { bad++; }
    }
    toast((on ? '已拉起 ' : '已停止 ') + ok + ' 个服务' +
      (booting ? '（' + booting + ' 个后台启动中）' : '') + (bad ? '，失败 ' + bad + ' 个' : ''), bad ? 'warn' : 'ok');
    await svcRefresh();
    if (typeof brainProbeAndPaint === 'function') brainProbeAndPaint();
  }
  async function svcLoadLog(id, quiet) {
    if (!svcApiReady()) return;
    const st = svcList.find((x) => x.id === id);
    const r = await window.polychat.svcLogs(id, 160);
    const box = $('#svcLogs');
    const pre = $('#svcLogText');
    if (!r || !r.ok) { if (!quiet) toast('读取日志失败：' + ((r && r.error) || '未知错误'), 'err'); return; }
    svcLogId = id;
    if (box) box.hidden = false;
    if ($('#svcLogTitle')) $('#svcLogTitle').textContent = (st ? st.name : id) + ' 日志';
    if (pre) {
      const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 12;
      pre.textContent = r.text || '（暂无日志）';
      if (atBottom) pre.scrollTop = pre.scrollHeight;
    }
    if (!quiet && box) box.open = true;
  }
  function bindLocalServices() {
    if (!$('#svcRows')) return;
    [['svcRefresh', SVC_ICON.refresh, '刷新状态', ''],
      ['svcStartAll', SVC_ICON.play, '全部启动', 'go'],
      ['svcStopAll', SVC_ICON.stop, '全部停止', 'stop']].forEach(([id, icon, tip, cls]) => {
      const b = $('#' + id);
      if (!b) return;
      b.className = 'svc-ibtn' + (cls ? ' ' + cls : '');
      b.innerHTML = icon;
      b.setAttribute('data-tip', tip);
      b.setAttribute('aria-label', tip);
    });
    if ($('#svcTip')) {
      let cur = null;
      const hide = () => { svcTipRestore(cur); cur = null; svcTipHide(); };
      const host = (e) => e.target.closest && e.target.closest('[data-tip], [title]');
      document.addEventListener('mouseover', (e) => {
        const el = host(e);
        if (el && svcTipText(el)) { if (el !== cur) { svcTipRestore(cur); cur = el; svcTipShow(el); } }
        else if (cur && (!e.relatedTarget || !cur.contains(e.relatedTarget))) hide();
      });
      document.addEventListener('mouseout', (e) => {
        if (!cur) return;
        const to = e.relatedTarget;
        if (to && (cur.contains(to) || (to.closest && to.closest('[data-tip], [title]')))) return;
        hide();
      });
      // 只在鼠标悬停时显示：弹层自动聚焦输入框时不应弹出提示遮挡标题。
      // 键盘/读屏用户仍可通过 aria-label 获得同样的说明。
      window.addEventListener('scroll', hide, true);
      window.addEventListener('resize', hide);
      document.addEventListener('mousedown', hide);
    }
    $('#svcRows').addEventListener('click', (e) => {
      const b = e.target.closest('[data-svc-act]');
      if (!b) return;
      const id = b.dataset.id;
      const act = b.dataset.svcAct;
      if (act === 'toggle') svcToggle(id);
      else if (act === 'log') svcLoadLog(id, false);
      else if (act === 'sync') svcSync(id);
      else if (act === 'cfg') openSvcCfg(id);
      else if (act === 'help') svcHelp(id);
      else if (act === 'open') {
        const st = svcList.find((x) => x.id === id);
        if (st && st.url) window.polychat.openExternal(st.url);
      }
    });
    $('#svcRefresh').addEventListener('click', () => svcRefresh());
    $('#svcStartAll').addEventListener('click', () => svcBulk(true));
    $('#svcStopAll').addEventListener('click', () => svcBulk(false));
    $('#svcLogRefresh').addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (svcLogId) svcLoadLog(svcLogId, false); });
    $('#acctBtn').addEventListener('click', () => { svcRefresh(); });
    const card = $('#acctCardLocal');
    if (card) card.addEventListener('toggle', () => { if (card.open) svcRefresh(); });
    const cfgScrim = $('#svcCfgScrim');
    if (cfgScrim) {
      ['svcCfgClose', 'svcCfgCancel'].forEach((id) => { const b = $('#' + id); if (b) b.addEventListener('click', closeSvcCfg); });
      const pickExe = $('#svcCfgPick'); if (pickExe) pickExe.addEventListener('click', svcCfgPickExe);
      const pickMd = $('#svcCfgPickMd'); if (pickMd) pickMd.addEventListener('click', svcCfgPickMd);
      const save = $('#svcCfgSave'); if (save) save.addEventListener('click', svcCfgSave);
      const reset = $('#svcCfgReset'); if (reset) reset.addEventListener('click', svcCfgReset);
      const file = $('#svcCfgFile'); if (file) file.addEventListener('click', svcOpenCfg);
      cfgScrim.addEventListener('click', (e) => { if (e.target === cfgScrim) closeSvcCfg(); });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !cfgScrim.hidden) {
          e.preventDefault(); e.stopImmediatePropagation(); closeSvcCfg();
        }
      }, true);
    }
    const statusRefresh = $('#acctStatusRefresh');
    if (statusRefresh) statusRefresh.addEventListener('click', () => svcRefresh());
    // 仅在账号弹层可见、本地生态卡展开时轮询；启动中 600ms 跟进进度，其余 5s。
    const svcPoll = async () => {
      const scrim = $('#acctScrim');
      const c = $('#acctCardLocal');
      const visible = !!scrim && !scrim.hidden && !!c && c.open && document.visibilityState === 'visible';
      if (visible) await svcRefresh();
      const wait = visible ? (svcList.some((s) => s.starting) ? 600 : 5000) : 2000;
      setTimeout(svcPoll, wait);
    };
    setTimeout(svcPoll, 800);
  }
  bindLocalServices();
