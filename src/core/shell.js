/* 聚言 PolyChat — 外壳：toast/侧栏/标签/连接/附件/输入栏/滚动/链接窗口/调校/发送接线 *
 * classic script：与其余 src/*.js 共享全局词法作用域，加载顺序见 index.html（拼接序＝原 app.js 执行序）。 */
'use strict';
  /* ---------------- toast ---------------- */
  function toast(msg, kind, action) {
    const zone = $('#toastZone');
    const el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.innerHTML = '<span>' + esc(msg) + '</span>';
    let timer;
    if (action) {
      const b = document.createElement('button');
      b.textContent = action.label;
      b.onclick = () => { clearTimeout(timer); dismiss(); action.fn(); };
      el.appendChild(b);
    }
    const dismiss = () => { el.classList.add('out'); setTimeout(() => el.remove(), 260); };
    el._dismiss = dismiss;
    // 堆叠上限 4 条：连续操作时旧 toast 让位，优先保留带撤销按钮的 toast
    const live = [...zone.children].filter((t) => !t.classList.contains('out'));
    while (live.length >= 4) {
      const victim = live.find((t) => !t.querySelector('button')) || live[0];
      live.splice(live.indexOf(victim), 1);
      victim._dismiss ? victim._dismiss() : victim.remove();
    }
    zone.appendChild(el);
    timer = setTimeout(dismiss, action ? 8000 : 4200);
    return dismiss;
  }

  /* ---------------- 通用右键菜单 ----------------
     高频操作不再只能「左键找按钮」：回复卡 / 会话 chip / 站点标签 / 本地大脑
     均可右键唤出动作菜单。菜单是单例，点击外部、滚动、缩放或 Esc 关闭。 */
  let ctxMenuItems = [];
  function closeCtxMenu() {
    const el = $('#ctxMenu');
    if (!el || el.hidden) return;
    el.hidden = true;
    el.innerHTML = '';
    ctxMenuItems = [];
    document.removeEventListener('pointerdown', ctxOutside, true);
    window.removeEventListener('resize', closeCtxMenu);
    window.removeEventListener('blur', closeCtxMenu);
    document.removeEventListener('scroll', closeCtxMenu, true);
  }
  const ctxOutside = (e) => { if (!e.target.closest || !e.target.closest('#ctxMenu')) closeCtxMenu(); };
  function openCtxMenu(x, y, items) {
    const el = $('#ctxMenu');
    if (!el || !items || !items.length) return;
    closeCtxMenu();
    ctxMenuItems = items;
    el.innerHTML = items.map((it, i) => it.sep
      ? '<div class="ctx-sep" role="separator"></div>'
      : '<button class="ctx-item' + (it.danger ? ' danger' : '') + '" role="menuitem" data-ci="' + i + '"' + (it.disabled ? ' disabled' : '') + '>' +
          (it.icon ? '<span class="ctx-ico">' + it.icon + '</span>' : '') + '<span class="ctx-label">' + esc(it.label) + '</span>' +
          (it.hint ? '<span class="ctx-hint mono">' + esc(it.hint) + '</span>' : '') + '</button>').join('');
    el.hidden = false;
    // 先渲染再量尺寸，保证贴边时向内翻转
    const r = el.getBoundingClientRect();
    const pad = 8;
    el.style.left = Math.max(pad, Math.min(x, window.innerWidth - r.width - pad)) + 'px';
    el.style.top = Math.max(pad, Math.min(y, window.innerHeight - r.height - pad)) + 'px';
    el.querySelectorAll('[data-ci]').forEach((b) => {
      b.addEventListener('click', () => {
        const it = ctxMenuItems[Number(b.dataset.ci)];
        closeCtxMenu();
        if (it && !it.disabled && typeof it.fn === 'function') it.fn();
      });
    });
    const first = el.querySelector('[data-ci]:not([disabled])');
    if (first) first.focus({ preventScroll: true });
    // 单例菜单复用同一节点：用 onkeydown 覆盖而不是 addEventListener，避免多次打开后监听器叠加
    el.onkeydown = (e) => {
      const itemsEl = [...el.querySelectorAll('[data-ci]:not([disabled])')];
      if (!itemsEl.length) return;
      const idx = itemsEl.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); itemsEl[(idx + 1) % itemsEl.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); itemsEl[(idx - 1 + itemsEl.length) % itemsEl.length].focus(); }
      else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeCtxMenu(); }
      else if (e.key === 'Enter' && idx >= 0) { e.preventDefault(); itemsEl[idx].click(); }
    };
    setTimeout(() => {
      document.addEventListener('pointerdown', ctxOutside, true);
      window.addEventListener('resize', closeCtxMenu);
      window.addEventListener('blur', closeCtxMenu);
      document.addEventListener('scroll', closeCtxMenu, true);
    }, 0);
  }

  /* ---------------- 侧栏卡片 ---------------- */
  const STATE_LABEL = { off: '未连接', loading: '连接中', login: '待登录', ready: '就绪', busy: '生成中', error: '受限/错误' };
  function renderSidebar() {
    const list = $('#providerList');
    list.innerHTML = '';
    PROVIDERS.forEach((p) => {
      const rt = RT[p.id];
      const card = document.createElement('div');
      card.className = 'pcard' + (rt.wv ? ' connected' : '') + (rt.busy ? ' busy' : '');
      card.style.setProperty('--hue', p.hue);
      card.dataset.pid = p.id;
      const st = rt.busy ? 'busy' : rt.state;
      card.innerHTML =
        '<div class="pcard-top">' +
          pavatarHtml(p) +
          '<span class="pname">' + esc(p.name) + (p.local ? ' <small style="color:var(--faint);font-weight:400">本地</small>' : '') + '</span>' +
          capStripHtml(p) +
          '<span class="pstate s-' + st + '" data-role="state"><i></i>' + STATE_LABEL[st] + '</span>' +
          '<label class="pjoin" data-tip="参与聚合发送"><input type="checkbox" data-act="join" aria-label="参与聚合发送"' + (joined.has(p.id) ? ' checked' : '') + '><i></i><span>参与聚合</span></label>' +
          '<button class="ibtn star pstar' + (defaultPrimary === p.id ? ' on' : '') + '" data-act="defprimary" data-tip="' + (defaultPrimary === p.id ? '取消默认采用' : '默认采用该站回复为主回复') + '" aria-label="' + (defaultPrimary === p.id ? '取消默认采用' : '默认采用该站回复为主回复') + '">' + isvg(ICONS.star, 13) + '</button>' +
        '</div>' +
        '<div class="pcard-detail">' +
          '<span class="focus-tag">当前聚焦</span>' +
          (rt.wv
            ? '<button class="pbtn accent" data-act="open">窗口</button>' +
              '<button class="pbtn" data-act="capture" title="抓取该站点最新一条回复到聚合对话">抓取</button>' +
              '<button class="pbtn" data-act="newsession" title="在该站点开启新对话，切断站点侧旧上下文">新会话</button>'
            : '<button class="pbtn accent" data-act="connect">连接</button>') +
        '</div>';
      card.addEventListener('click', (e) => {
        if (e.target.closest('.pjoin')) return; // join 开关独立，不触发聚焦
        if (e.target.closest('.pcaps')) return; // 能力图标只做说明，不触发打开站点
        const actBtn = e.target.closest('[data-act]');
        const act = actBtn && actBtn.dataset.act;
        if (act === 'defprimary') { setDefaultPrimary(p.id); return; }
        if (act === 'connect') { connect(p); setFocus(p.id, true); closeLink(); return; }
        if (act === 'open') { connect(p); switchTab(p.id); closeLink(); return; }
        else if (act === 'capture') { captureLatest(p); return; }
        else if (act === 'newsession') { newSession(p); return; }
        else if (act === 'tune') { openTuner(p); return; }
        // 点击卡片本体：聚焦置顶 + 打开该站点窗口（离开二级页）
        setFocus(p.id, true); connect(p); switchTab(p.id); closeLink();
      });
      card.querySelector('[data-act="join"]').addEventListener('change', (e) => {
        if (e.target.checked) { joined.add(p.id); if (!RT[p.id].wv) connect(p); }
        else joined.delete(p.id);
        store.set('joined', [...joined]);
        updateSelSummary();
      });
      list.appendChild(card);
    });
    // 本地大脑虚拟卡（无需登录/连接；零站点也能直接回答）
    if (typeof renderBrainCard === 'function') renderBrainCard(list);
    layoutSidebar(false);
    updateTopCounts();
    updateSelSummary();
  }
  // 聚焦堆叠：focused 置顶展开，其余压缩为紧凑行；FLIP 平滑过渡
  function setFocus(pid, animate) {
    focusedPid = pid;
    store.set('focused', pid);
    layoutSidebar(animate);
  }
  function layoutSidebar(animate) {
    const list = $('#providerList');
    const cards = [...list.children];
    if (!cards.length) return;
    const first = animate ? new Map(cards.map((c) => [c, c.getBoundingClientRect()])) : null;
    cards.forEach((c) => {
      const foc = c.dataset.pid === focusedPid;
      c.classList.toggle('focused', foc);
      const oi = PROVIDERS.findIndex((p) => p.id === c.dataset.pid);
      c.style.order = foc ? '-1' : String(oi >= 0 ? oi + 1 : 999);
    });
    if (!animate) return;
    list.classList.add('flip-measure');
    const last = new Map(cards.map((c) => [c, c.getBoundingClientRect()]));
    list.classList.remove('flip-measure');
    cards.forEach((c) => {
      const dy = first.get(c).top - last.get(c).top;
      if (Math.abs(dy) > 0.5) { c.style.transition = 'none'; c.style.transform = 'translateY(' + dy + 'px)'; }
    });
    void list.offsetHeight;
    requestAnimationFrame(() => cards.forEach((c) => { c.style.transition = ''; c.style.transform = ''; }));
  }
  function patchCard(pid) {
    const card = $('.pcard[data-pid="' + pid + '"]');
    if (!card) return;
    const rt = RT[pid];
    const st = rt.busy ? 'busy' : rt.state;
    const s = $('[data-role="state"]', card);
    s.className = 'pstate s-' + st;
    s.innerHTML = '<i></i>' + STATE_LABEL[st];
    card.classList.toggle('connected', !!rt.wv);
    card.classList.toggle('busy', rt.busy);
    if (typeof applyCapAuth === 'function') applyCapAuth(card, rt.auth || '');
    const dot = $('.tab[data-tab="' + pid + '"] .tdot');
    if (dot) dot.className = 'tdot s-' + st;
    updateTopCounts();
  }
  function updateTopCounts() {
    let ready = 0, login = 0, off = 0;
    PROVIDERS.forEach((p) => {
      const s = RT[p.id].state;
      if (s === 'ready' || s === 'busy') ready++;
      else if (s === 'login') login++;
      else off++;
    });
    $('#readyCount').textContent = ready;
    $('#loginCount').textContent = login;
    $('#offCount').textContent = off;
  }
  function updateSelSummary() {
    const n = [...joined].filter((id) => RT[id] && RT[id].wv).length;
    const brainOn = typeof brainWantsAI === 'function' && brainWantsAI();
    const bc = brainOn ? brainCfg() : null;
    const brainTxt = brainOn
      ? ' · <span class="sel-brain" title="本地大脑' + (bc && bc.model ? '：' + esc(bc.model) : '') + '；未勾选任何站点时自动接管">大脑 ' + esc((bc && bc.model) || '已配置') + (typeof brainJoinOn === 'function' && brainJoinOn() ? ' · 参与' : '') + '</span>'
      : '';
    $('#selSummary').innerHTML = '已选 <b>' + joined.size + '</b> 个站点' + brainTxt + ' · 在线 ' + n;
    const lw = $('#linkWinCount');
    if (lw) { lw.textContent = joined.size; lw.title = '已勾选参与聚合的站点数（本地大脑不占站点名额）'; }
  }

  /* ---------------- webview 连接 ---------------- */
  /* 网页侧导航来源标记：非发送中、非本应用主动导航的跳转视为「用户在网页里自己换了会话」。
     下一轮发送据此跟随当前会话并补发上一轮问答（见 lifecycle.prepareSiteSend）。 */
  function noteGuestNav(pid, url) {
    const rt = RT[pid];
    if (!rt) return;
    if (rt.busy || Date.now() < (rt.selfNavUntil || 0)) return;
    rt.manualNav = { url: String(url || ''), ts: Date.now() };
  }
  function connect(p) {
    const rt = RT[p.id];
    if (rt.wv) return rt.wv;
    rt.state = 'loading';
    rt.selfNavUntil = Date.now() + 6000;   // 首次加载是本应用主动导航，不算用户手动换会话
    const wrap = document.createElement('div');
    wrap.className = 'wv-wrap';
    wrap.dataset.pid = p.id;
    wrap.innerHTML =
      '<div class="wv-banner" data-role="banner"></div>' +
      '<div class="wv-toolbar">' +
        pavatarHtml(p, 'sm') +
        '<b style="color:var(--text)">' + esc(p.name) + '</b>' +
        capStripHtml(p, { side: true }) +
        '<span class="wv-url" data-role="url">' + esc(p.url) + '</span>' +
        '<button class="pbtn" data-wv="capture">抓取最新回复</button>' +
        '<button class="pbtn" data-wv="newsession" title="在该站点开启新对话，切断站点侧旧上下文">新会话</button>' +
        '<button class="pbtn" data-wv="reload">刷新</button>' +
        '<button class="pbtn" data-wv="tune">调校</button>' +
        '<button class="pbtn" data-wv="back">← 聚合</button>' +
      '</div>';
    const wv = document.createElement('webview');
    wv.setAttribute('partition', 'persist:' + p.id);
    wv.setAttribute('allowpopups', '');
    // Electron 45：隐藏的 webview 仍会节流定时器；必须在元素层也声明，主进程 setBackgroundThrottling 不够。
    wv.setAttribute('webpreferences', 'backgroundThrottling=no');
    wv.setAttribute('src', p.url);
    wrap.appendChild(wv);
    $('#webviewStack').appendChild(wrap);
    rt.wv = wv; rt.ready = false; rt.failCode = 0;

    wv.addEventListener('dom-ready', () => {
      rt.ready = true;
      pollOne(p);
    });
    wv.addEventListener('did-navigate', (e) => { rt.url = e.url; const u = $('[data-role="url"]', wrap); if (u) u.textContent = e.url; noteGuestNav(p.id, e.url); pollOne(p); });
    wv.addEventListener('did-navigate-in-page', (e) => { rt.url = e.url; const u = $('[data-role="url"]', wrap); if (u) u.textContent = e.url; noteGuestNav(p.id, e.url); });
    wv.addEventListener('did-fail-load', (e) => {
      if (e.errorCode === -3) return; // aborted
      rt.ready = false; rt.state = 'error'; rt.failCode = e.errorCode;
      banner(wrap, '加载失败（' + e.errorCode + ' ' + (e.errorDescription || '') + '）。可能是网络/地区限制，点「刷新」重试，或改用其他站点。', true);
      patchCard(p.id);
    });
    wv.addEventListener('destroyed', () => { rt.wv = null; rt.ready = false; });
    wrap.addEventListener('click', (e) => {
      const act = e.target.dataset && e.target.dataset.wv;
      if (act === 'reload') { banner(wrap, '', false); wv.reload(); }
      else if (act === 'capture') captureLatest(p);
      else if (act === 'newsession') newSession(p);
      else if (act === 'tune') openTuner(p);
      else if (act === 'back') switchTab('aggregate');
    });

    addTab(p);
    renderSidebar();
    return wv;
  }
  function banner(wrap, msg, isErr) {
    const b = $('[data-role="banner"]', wrap);
    b.textContent = msg;
    b.classList.toggle('show', !!msg);
    b.classList.toggle('err', !!isErr);
  }
  /* ---------------- Agent 隐藏 webview（035 P1） ----------------
     /v1 供给、MCP 聚合/生图不再复用用户可见站点会话；隐藏 webview 与可见 webview 使用
     同一个 persist:<pid> 分区，共享登录 Cookie，但 DOM/会话/滚动位置完全独立。 */
  function agentRuntimeFor(pid) {
    const p = PROVIDERS.find((x) => x.id === pid);
    if (!ART[pid]) {
      ART[pid] = {
        wv: null, ready: false, busy: false, state: 'off', url: p ? p.url : '',
        lastText: '', lastSendTs: 0, lastCid: '', manualNav: null, holdBind: false,
        selfNavUntil: 0, agent: true
      };
    }
    return ART[pid];
  }
  function connectAgent(p) {
    const rt = agentRuntimeFor(p.id);
    if (rt.wv) return rt.wv;
    let host = document.getElementById('agentWebviewHost');
    if (!host) {
      host = document.createElement('div');
      host.id = 'agentWebviewHost';
      host.setAttribute('aria-hidden', 'true');
      host.style.cssText = 'position:fixed;left:-12000px;top:0;width:1280px;height:900px;overflow:hidden;pointer-events:none;';
      document.body.appendChild(host);
    }
    const wv = document.createElement('webview');
    wv.setAttribute('partition', 'persist:' + p.id);
    wv.setAttribute('allowpopups', '');
    wv.setAttribute('webpreferences', 'backgroundThrottling=no');
    wv.setAttribute('src', p.url);
    host.appendChild(wv);
    rt.wv = wv; rt.ready = false; rt.state = 'loading'; rt.url = p.url;
    wv.addEventListener('dom-ready', () => { rt.ready = true; rt.state = 'ready'; });
    wv.addEventListener('did-navigate', (e) => { rt.url = e.url || rt.url; });
    wv.addEventListener('did-navigate-in-page', (e) => { rt.url = e.url || rt.url; });
    wv.addEventListener('did-fail-load', (e) => {
      if (e.errorCode === -3) return;
      rt.ready = false; rt.state = 'error';
    });
    wv.addEventListener('destroyed', () => { rt.wv = null; rt.ready = false; rt.state = 'off'; });
    return wv;
  }
  function disconnect(p) {
    const rt = RT[p.id];
    if (rt.wv) { rt.wv.remove(); rt.wv = null; }
    const wrap = $('.wv-wrap[data-pid="' + p.id + '"]');
    if (wrap) wrap.remove();
    const tab = $('.tab[data-tab="' + p.id + '"]');
    if (tab) tab.remove();
    rt.ready = false; rt.state = 'off'; rt.busy = false;
    if (activeTab === p.id) switchTab('aggregate');
    renderSidebar();
  }

  /* ---------------- tabs ---------------- */
  function addTab(p) {
    if ($('.tab[data-tab="' + p.id + '"]')) return;
    const tab = document.createElement('button');
    tab.className = 'tab';
    tab.dataset.tab = p.id;
    tab.style.setProperty('--hue', p.hue);
    tab.innerHTML = '<span class="tdot"></span>' + esc(p.name) + '<span class="tclose" title="断开连接">×</span>';
    tab.addEventListener('click', (e) => {
      if (e.target.classList.contains('tclose')) { disconnect(p); return; }
      switchTab(p.id);
    });
    tab.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const rt = RT[p.id] || {};
      openCtxMenu(e.clientX, e.clientY, [
        { label: '打开该站点窗口', fn: () => switchTab(p.id) },
        { label: '刷新页面', disabled: !rt.wv, fn: () => { if (rt.wv) { rt.wv.reload(); toast(p.name + ' 已刷新', 'ok'); } } },
        { label: '抓取最新回复', disabled: !rt.wv, fn: () => captureLatest(p) },
        { label: '开启新会话（切断站点上下文）', disabled: !rt.wv, fn: () => newSession(p) },
        { sep: true },
        { label: '断开连接', danger: true, fn: () => disconnect(p) }
      ]);
    });
    ($('#siteTabs') || $('#tabs')).appendChild(tab);
  }
  /* ---------------- OpenCode 外部应用视图 ----------------
     只承载 OpenCode 自己的 Web UI；不跑站点适配器、不参与 joined 聚合。 */
  const OPENCODE_URL = 'http://127.0.0.1:41730';
  let openCodeBooted = false;
  function setOpenCodeState(kind, text) {
    const st = $('#openCodeStatus');
    if (st) { st.textContent = text; st.className = 'opencode-status' + (kind ? ' ' + kind : ''); }
    const bn = $('#openCodeBanner');
    if (bn) bn.hidden = kind !== 'err';
  }
  function loadOpenCode(force) {
    const wv = $('#openCodeWv');
    if (!wv) return;
    if (!openCodeBooted) {
      openCodeBooted = true;
      setOpenCodeState('', '连接中…');
      wv.setAttribute('src', OPENCODE_URL);
    } else if (force) {
      setOpenCodeState('', '连接中…');
      wv.reload();
    }
  }
  (() => {
    const wv = $('#openCodeWv');
    if (!wv) return;
    const syncOpenCodeState = () => {
      let u = '';
      try { u = wv.getURL(); } catch (_) {}
      if (/^https?:\/\/(127\.0\.0\.1|localhost):41730(\/|$)/.test(u)) setOpenCodeState('ok', '已连接');
      else setOpenCodeState('err', '不可达');
    };
    wv.addEventListener('did-start-loading', () => { if (openCodeBooted) setOpenCodeState('', '连接中…'); });
    wv.addEventListener('dom-ready', syncOpenCodeState);
    wv.addEventListener('did-stop-loading', syncOpenCodeState);
    wv.addEventListener('did-navigate-in-page', syncOpenCodeState);
    wv.addEventListener('did-fail-load', (e) => {
      if (e.errorCode === -3) return;
      setOpenCodeState('err', '不可达');
    });
    const reload = () => loadOpenCode(true);
    const ext = $('#openCodeExternal');
    const retry = $('#openCodeRetry');
    const copy = $('#openCodeCopyCmd');
    if ($('#openCodeReload')) $('#openCodeReload').addEventListener('click', reload);
    if (retry) retry.addEventListener('click', reload);
    if (ext) ext.addEventListener('click', () => window.polychat.openExternal(OPENCODE_URL));
    if (copy) copy.addEventListener('click', () => window.polychat.clipboardWrite('opencode web --port 41730 --hostname 127.0.0.1'));
  })();
  function switchTab(id) {
    activeTab = id;
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === id));
    $('#aggregateView').classList.toggle('active', id === 'aggregate');
    $('#agentView').classList.toggle('active', id === 'agent');
    const mv = $('#multiView'); if (mv) mv.classList.toggle('active', id === 'multi');
    const bv = $('#brainView'); if (bv) bv.classList.toggle('active', id === 'brain');
    const ov = $('#opencodeView'); if (ov) ov.classList.toggle('active', id === 'opencode');
    document.body.classList.toggle('opencode-active', id === 'opencode');
    $$('.wv-wrap').forEach((w) => w.classList.toggle('active', w.dataset.pid === id));
    if (id === 'opencode') loadOpenCode(false);
    if (id === 'multi' && typeof maOnShow === 'function') maOnShow();
    if (id !== 'aggregate' && id !== 'agent' && id !== 'multi' && id !== 'brain' && id !== 'opencode' && focusedPid !== id) setFocus(id, true);
    revealTab(id);
  }
  $('.tab[data-tab="aggregate"]').addEventListener('click', () => switchTab('aggregate'));
  $('.tab[data-tab="agent"]').addEventListener('click', () => switchTab('agent'));
  const mtab = $('.tab[data-tab="multi"]'); if (mtab) mtab.addEventListener('click', () => switchTab('multi'));
  $('.tab[data-tab="opencode"]').addEventListener('click', () => switchTab('opencode'));

  /* ---- 标签条横向滚动：滚轮映射 / 两侧按钮 / 边缘渐隐 / 激活标签自动入视 ---- */
  const tabsEl = $('#tabs'), tabbarEl = $('#tabbar');
  function updateTabScroll() {
    const max = tabsEl.scrollWidth - tabsEl.clientWidth;
    const sl = tabsEl.scrollLeft;
    tabbarEl.classList.toggle('can-left', sl > 2);
    tabbarEl.classList.toggle('can-right', sl < max - 2);
    $('#tabScrollL').disabled = sl <= 2;
    $('#tabScrollR').disabled = sl >= max - 2;
  }
  function revealTab(id) {
    const t = $('.tab[data-tab="' + id + '"]');
    if (t) t.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
  }
  tabsEl.addEventListener('scroll', updateTabScroll, { passive: true });
  window.addEventListener('resize', updateTabScroll);
  new MutationObserver(updateTabScroll).observe(tabsEl, { childList: true, subtree: true });
  tabsEl.addEventListener('wheel', (e) => {
    if (tabsEl.scrollWidth <= tabsEl.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); tabsEl.scrollLeft += e.deltaY; }
  }, { passive: false });
  $('#tabScrollL').addEventListener('click', () => tabsEl.scrollBy({ left: -260, behavior: 'smooth' }));
  $('#tabScrollR').addEventListener('click', () => tabsEl.scrollBy({ left: 260, behavior: 'smooth' }));
  updateTabScroll();

  /* ---------------- 状态轮询 ---------------- */
  async function execGuest(wv, code, ms) {
    return Promise.race([
      wv.executeJavaScript(code, true),
      sleep(ms || 12000).then(() => { throw new Error('EXEC_TIMEOUT'); })
    ]);
  }
  async function pollOne(p) {
    const rt = RT[p.id];
    if (!rt.wv || !rt.ready || rt.busy) return;
    try {
      const r = await execGuest(rt.wv, guestInvoke(guestPoll, cfgOf(p)), 8000);
      rt.url = r.url; rt.lastText = r.text; rt.auth = r.auth || '';
      // auth === 'in'（已见账号头像）时，即使找不到输入框也不当登录页——多半是登录后整页重载中；
      // 仅正文出现「登录」字样也不算登录页（需同时是未登录入口 auth==='out'）
      const onLoginPage = isLoginUrl(r.url, p.loginHosts) || (!r.loggedIn && r.loginHint && r.auth === 'out');
      // 游客可聊的站点（输入框还在）只要检测到可见「登录」按钮就提示未登录，但不当成登录页、不拦发送
      const guest = !!r.loggedIn && r.auth === 'out';
      rt.state = (onLoginPage || guest) ? 'login' : (r.loggedIn ? 'ready' : (r.loginHint ? 'login' : 'loading'));
      const wrap = $('.wv-wrap[data-pid="' + p.id + '"]');
      if (wrap) {
        if (typeof applyCapAuth === 'function') applyCapAuth(wrap, r.auth || '');
        if (rt.state === 'login') banner(wrap, guest
          ? '未登录：可先游客使用；登录后解锁图片 / 视频生成等完整能力。'
          : '检测到登录页：请在此窗口完成登录，登录后状态会自动变为「就绪」。', false);
        else if (rt.state === 'ready') banner(wrap, '', false);
        else if (r.auth === 'in' && /[?&]from_login=1/.test(r.url)) banner(wrap, '登录成功，页面正在恢复…', false);
      }
    } catch (_) { /* 页面跳转中，忽略 */ }
    patchCard(p.id);
    if (rt.state === 'ready' && !rt.busy && !rt.staleTried) { rt.staleTried = true; repairStaleFor(p); }
  }
  setInterval(() => { PROVIDERS.forEach((p) => pollOne(p)); }, 4000);

  /* ---------------- 附件 ---------------- */
  const TEXT_EXT = /\.(txt|md|markdown|json|csv|log|js|ts|jsx|tsx|py|java|c|cpp|h|html|css|xml|yaml|yml|ini|sh|bat|sql)$/i;
  function fmtSize(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB'; }
  function addFiles(files) {
    Array.from(files).forEach((f) => {
      if (attachments.length >= 8) { toast('最多同时附加 8 个文件', 'warn'); return; }
      const isImg = f.type.startsWith('image/');
      const isText = TEXT_EXT.test(f.name) && f.size <= 300 * 1024;
      if (!isImg && !isText && f.size > 8 * 1048576) { toast('文件过大（>8MB）：' + f.name, 'warn'); return; }
      const reader = new FileReader();
      reader.onload = () => {
        const att = { name: f.name, type: f.type, size: f.size, kind: isImg ? 'image' : (isText ? 'text' : 'file') };
        if (isText) att.text = reader.result;
        else att.dataUrl = reader.result;
        attachments.push(att);
        renderAtts();
      };
      if (isText) reader.readAsText(f);
      else reader.readAsDataURL(f);
    });
  }
  function renderAtts() {
    const row = $('#attRow');
    row.hidden = attachments.length === 0;
    row.innerHTML = '';
    attachments.forEach((a, i) => {
      const chip = document.createElement('span');
      chip.className = 'att-chip';
      chip.innerHTML =
        (a.kind === 'image' ? '<img src="' + a.dataUrl + '" alt="">' : '<span class="aicon">' + esc((a.name.split('.').pop() || 'FILE').slice(0, 4).toUpperCase()) + '</span>') +
        '<span class="aname">' + esc(a.name) + '</span><span class="asize">' + fmtSize(a.size) + (a.kind === 'text' ? ' · 并入正文' : a.kind === 'file' ? ' · 粘贴投递' : '') + '</span>' +
        '<button title="移除">×</button>';
      chip.querySelector('button').onclick = () => { attachments.splice(i, 1); renderAtts(); };
      row.appendChild(chip);
    });
  }
  $('#attachBtn').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  const promptInput = $('#promptInput');
  promptInput.addEventListener('paste', (e) => {
    const files = Array.from((e.clipboardData || {}).files || []);
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  promptInput.addEventListener('input', () => {
    promptInput.style.height = 'auto';
    promptInput.style.height = Math.min(168, promptInput.scrollHeight) + 'px';
  });
  const composerEl = $('.composer');
  ['dragover', 'drop'].forEach((ev) => composerEl.addEventListener(ev, (e) => {
    e.preventDefault();
    if (ev === 'drop' && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  }));

  /* ---------------- 发送 ---------------- */
  function buildPayload(prompt, atts, prevRound, forPid) {
    let text = prompt;
    const inline = atts.filter((a) => a.kind === 'text');
    if (inline.length) {
      text += '\n\n' + inline.map((a) => '【附件文件：' + a.name + '】\n```\n' + a.text + '\n```').join('\n\n');
    }
    let ctxSrc = '';
    if ($('#ctxToggle').checked && prevRound) {
      // 只采纳一条主回复作为上一轮回答，避免多模型对照参考稀释站点回复权重；
      // 未选定主回复时仅携带上一轮问题，保持会话连续而不引入他站内容
      const src = ctxSourceOf(prevRound, forPid);
      if (src) {
        ctxSrc = src;
        const rep = prevRound.replies[src];
        const t0 = String(rep.answerText || rep.text || '');
        const cap = prevRound.hx ? 4000 : 1600;
        const t = t0.length > cap ? t0.slice(0, cap) + '…(截断)' : t0;
        text = '【上下文 · 上一轮已采纳的回答】\n' + t + '\n\n【我的问题】\n' + text;
      } else {
        text = '【上下文 · 上一轮我的问题】\n' + prevRound.prompt + '\n\n【我的问题】\n' + text;
      }
    }
    const pasteFiles = atts.filter((a) => a.kind !== 'text').map((a) => ({ name: a.name, type: a.type, dataUrl: a.dataUrl }));
    return { text, files: pasteFiles, ctxSrc };
  }
  /* 站点侧已新开会话时补发上一轮问答：网页侧没有历史，只带上一轮问题会让模型答非所问。
     回答优先取该站上一轮自己的回复，其次主回复，再次任一已完成回复。 */
  function buildReseedPayload(prompt, atts, prevRound, pid) {
    let text = prompt;
    const inline = atts.filter((a) => a.kind === 'text');
    if (inline.length) text += '\n\n' + inline.map((a) => '【附件文件：' + a.name + '】\n```\n' + a.text + '\n```').join('\n\n');
    const rep = prevRound.replies || {};
    const own = rep[pid];
    let src = own && own.status === 'done' && own.text ? pid : (ctxSourceOf(prevRound, pid) || '');
    if (!src) src = Object.keys(rep).find((k) => rep[k] && rep[k].status === 'done' && rep[k].text) || '';
    let body = '上一轮我的问题：\n' + prevRound.prompt;
    const ans = src ? String(rep[src].answerText || rep[src].text || '') : '';
    if (ans) {
      const cap = prevRound.hx ? 4000 : 1600;
      body += '\n\n上一轮回答（' + ((provOf(src) || {}).name || src) + '）：\n' + (ans.length > cap ? ans.slice(0, cap) + '…(截断)' : ans);
    }
    text = '【上下文 · 上一轮问答（网页侧已新开会话，这里补发以便衔接）】\n' + body + '\n\n【我的问题】\n' + text;
    const pasteFiles = atts.filter((a) => a.kind !== 'text').map((a) => ({ name: a.name, type: a.type, dataUrl: a.dataUrl }));
    return { text, files: pasteFiles, ctxSrc: src };
  }

  function nearBottom(el) { return el.scrollHeight - el.scrollTop - el.clientHeight < 140; }
  function scrollThread(force) {
    const t = $('#thread');
    if (!(force || nearBottom(t))) return;
    if (force) { t.scrollTop = t.scrollHeight; return; }
    // 跟随流式输出用瞬时滚动：smooth 动画会被下一次刷新打断，视觉上整屏抖动
    const sb = t.style.scrollBehavior;
    t.style.scrollBehavior = 'auto';
    t.scrollTop = t.scrollHeight;
    t.style.scrollBehavior = sb;
  }

  /* ---- 链接窗口二级页接线：站点卡片移入弹层，左侧常驻会话 ---- */
  function openLink() { $('#linkScrim').hidden = false; }
  function closeLink() { $('#linkScrim').hidden = true; }
  $('#linkWinBtn').addEventListener('click', openLink);
  $('#linkClose').addEventListener('click', closeLink);
  $('#linkScrim').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeLink(); });
  $('#topStatus').addEventListener('click', openLink);
  $('#topStatus').style.cursor = 'pointer';
  $('#topStatus').title = '各站点登录状态汇总 · 点击打开链接窗口';

  function cardRefsClear() { Object.keys(cardRefs).forEach((k) => delete cardRefs[k]); }
  /* 对话空态/会话态切换：空态把品牌 Icon 放在欢迎卡上方，会话态收回顶栏并播放进入动画。
     history 是当前会话轮次数组；所有切换会话/清空/发送路径最终都会经过 renderRound 或 restoreHero。 */
  function syncConversationChrome() {
    const active = !!(typeof history !== 'undefined' && history && history.length);
    document.documentElement.dataset.conv = active ? 'active' : 'empty';
  }
  function restoreHero() {
    syncConversationChrome();
    if ($('#hero') || history.length) return;
    const hero = document.createElement('div');
    hero.className = 'hero'; hero.id = 'hero';
    hero.innerHTML =
      '<div class="hero-glyph"><img src="assets/brand-icon.png" alt="" width="84" height="84" draggable="false"></div>' +
      '<h3>开始新的对话</h3><p class="hero-sub">输入问题开始对话；已勾选站点会一起回答。登录与站点选择在左下角「链接窗口」。</p>';
    $('#thread').appendChild(hero);
  }

  /* ---------------- 调校弹层 ---------------- */
  let tuningPid = null;
  function openTuner(p) {
    tuningPid = p.id;
    const o = overrides[p.id] || {};
    $('#tunerTitle').textContent = '站点调校 · ' + p.name;
    $('#tComposer').value = o.composer || '';
    $('#tSend').value = o.send || '';
    $('#tStop').value = o.stop || '';
    $('#tResponse').value = o.response || '';
    $('#tunerScrim').hidden = false;
  }
  $('#tunerCancel').addEventListener('click', () => { $('#tunerScrim').hidden = true; });
  $('#tunerScrim').addEventListener('click', (e) => { if (e.target === e.currentTarget) $('#tunerScrim').hidden = true; });
  $('#tunerSave').addEventListener('click', () => {
    overrides[tuningPid] = {
      composer: $('#tComposer').value.trim(), send: $('#tSend').value.trim(),
      stop: $('#tStop').value.trim(), response: $('#tResponse').value.trim()
    };
    store.set('overrides', overrides);
    $('#tunerScrim').hidden = true;
    toast('选择器已保存，立即生效', 'ok');
    pollOne(PROVIDERS.find((p) => p.id === tuningPid));
  });
  $('#tunerReset').addEventListener('click', () => {
    delete overrides[tuningPid];
    store.set('overrides', overrides);
    $('#tComposer').value = $('#tSend').value = $('#tStop').value = $('#tResponse').value = '';
    toast('已恢复内置默认选择器', 'ok');
  });
  $('#tunerDevtools').addEventListener('click', () => {
    const rt = RT[tuningPid];
    if (rt.wv && rt.ready) {
      try { window.polychat.openGuestDevTools(rt.wv.getWebContentsId()); } catch (_) { toast('无法打开 DevTools', 'err'); }
    } else toast('请先连接该站点', 'warn');
  });

  /* ---------------- 发送入口 ---------------- */
  function doSend() {
    const v = promptInput.value;
    const atts = attachments.slice();
    promptInput.value = ''; promptInput.style.height = 'auto';
    attachments = []; renderAtts();
    sendPrompt(v, atts);
  }
  $('#sendBtn').addEventListener('click', doSend);
  promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); doSend(); }
  });
  const saveSettings = () => store.set('settings', { ctx: $('#ctxToggle').checked, timeout: $('#timeoutSel').value, mode: $('#modeSel').value, hx: $('#hxToggle').checked });
  $('#ctxToggle').addEventListener('change', () => { saveSettings(); updateCtxSource(); });
  $('#timeoutSel').addEventListener('change', saveSettings);
  $('#modeSel').addEventListener('change', saveSettings);
  $('#hxToggle').addEventListener('change', () => {
    saveSettings();
    toast($('#hxToggle').checked ? 'Harness 执行已开启：环境感知 + 工具协议，命令回卡内执行；违约自动提醒，步数用尽自动拆解续跑（3 阶段 / 12 步）' : 'Harness 执行已关闭：恢复普通聚合问答', 'ok');
  });

  $('#connectAllBtn').addEventListener('click', () => {
    PROVIDERS.forEach((p, i) => setTimeout(() => connect(p), i * 700));
    toast('正在依次连接全部站点…', 'ok');
  });
  $('#refreshAllBtn').addEventListener('click', () => {
    PROVIDERS.forEach((p) => { if (RT[p.id].wv && RT[p.id].ready) pollOne(p); });
    toast('状态已刷新', 'ok');
  });

  window.polychat.onGuestCrashed((id) => {
    PROVIDERS.forEach((p) => {
      const rt = RT[p.id];
      if (rt.wv && rt.ready) {
        try { if (rt.wv.getWebContentsId() === id) { rt.state = 'error'; rt.ready = false; patchCard(p.id); } } catch (_) {}
      }
    });
  });

