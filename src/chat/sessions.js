/* 聚言 PolyChat — 多会话历史 + 会话关联层（本地会话 ID ↔ 网页侧会话 ID） *
 * classic script：与其余 src/*.js 共享全局词法作用域，加载顺序见 index.html（拼接序＝原 app.js 执行序）。 */
'use strict';
  /* ---------------- 多会话历史 ----------------
     聚合区不再只有一条「清空才能重建」的记录：sessions 保存多条独立会话，
     history 始终指向当前会话的 rounds（其余代码路径不变）。切换/新建/删除都在会话历史二级页完成。 */
  function slimRounds(rounds) {
    const all = (rounds || []).slice(-40);
    return all.map((r, i) => ({
      ...r,
      hx: r.hx ? Object.fromEntries(Object.entries(r.hx).map(([pid, steps]) => [pid, (steps || []).map((s) => ({
        ...s,
        args: s.args ? { ...s.args, content: s.args.content !== undefined ? String(s.args.content).slice(0, 2000) : undefined } : undefined,
        obs: s.obs ? { ...s.obs, preview: String(s.obs.preview || '').slice(0, 1600) } : undefined,
        text: s.text !== undefined ? String(s.text).slice(0, 4000) : undefined
      }))])) : undefined,
      replies: Object.fromEntries(Object.entries(r.replies || {}).map(([pid, x]) => [pid, {
        status: x.status === 'streaming' || x.status === 'queued' ? 'failed' : x.status,
        text: (x.text || '').slice(0, 20000),
        answerText: x.answerText !== undefined ? String(x.answerText).slice(0, 20000) : undefined,
        source: x.source || undefined,
        finishSignal: x.finishSignal || undefined,
        complete: x.complete !== undefined ? !!x.complete : undefined,
        cutKind: x.cutKind !== undefined ? String(x.cutKind) : undefined,
        thinkText: x.thinkText ? String(x.thinkText).slice(0, 20000) : undefined,
        html: i >= all.length - 12 ? (x.html || '').slice(0, 40000) : '',
        error: x.error
      }]))
    }));
  }
  let sessions = store.get('sessions', null);
  if (!Array.isArray(sessions) || !sessions.length) {
    sessions = [{ id: 's' + Date.now(), name: '会话 1', ts: Date.now(), rounds: history }];
    store.set('sessions', [{ id: sessions[0].id, name: sessions[0].name, ts: sessions[0].ts, rounds: slimRounds(history) }]);
  }
  let activeSid = store.get('activeSession', sessions[0].id);
  if (!sessions.some((s) => s.id === activeSid)) activeSid = sessions[0].id;
  store.set('activeSession', activeSid);
  let sessionNavSeq = 0;
  sessions.forEach((s) => { if (!Array.isArray(s.bindings)) s.bindings = []; });
  const activeSession = () => sessions.find((s) => s.id === activeSid) || sessions[0];
  history = activeSession().rounds || (activeSession().rounds = []);
  function sessLogoHtml(x, cls) {
    const name = String((x && x.name) || '会').trim() || '会';
    const ch = Array.from(name)[0];
    let h = 0;
    for (const c of String((x && x.id) || name)) h = (h * 31 + c.charCodeAt(0)) % 360;
    return '<span class="sess-logo' + (cls ? ' ' + cls : '') + '" style="--lh:' + h + '" aria-hidden="true">' + esc(ch) + '</span>';
  }
  function paintSessionBar() {
    const s = activeSession();
    $('#sessCurName').textContent = s.name;
    const curLogo = $('#sessCurLogo');
    if (curLogo) {
      const tmp = document.createElement('span');
      tmp.innerHTML = sessLogoHtml(s);
      const logo = tmp.firstElementChild;
      curLogo.textContent = logo ? logo.textContent : '会';
      curLogo.style.setProperty('--lh', logo ? logo.style.getPropertyValue('--lh') : '0');
    }
    $('#sessCurCount').textContent = history.length + ' 轮';
    const be = $('#sessCurBinds');
    if (be) {
      const list = bindingsOf();
      be.innerHTML = list.length
        ? list.slice(0, 4).map((b) => {
            const p = PROVIDERS.find((x) => x.id === b.pid);
            return '<button class="sess-cid' + (b.bad ? ' stale' : '') + '" data-curbind="' + esc(b.id) + '" style="--hue:' + (p ? p.hue : '#888') + '" title="' + esc((p ? p.name : b.pid) + ' · ' + (b.title || b.cid)) + '">' +
              '<span class="sess-cid-site"><i></i>' + esc(p ? p.name : b.pid) + '</span>' +
              '<span class="mono">' + esc(String(b.cid || '').slice(0, 7)) + '</span></button>';
          }).join('') + '<button class="sess-cid add" data-curbind="add" title="管理本会话关联">' +
            '<span>管理关联</span><span class="mono">' + list.length + '</span></button>'
        : '<button class="sess-cid add" data-curbind="all" title="把已连接站点的当前会话一次性关联到本会话">+ 关联当前窗口</button>';
      /* cid 明细默认收起，只留「关联 N」入口；展开状态存本机 */
      const open = !!store.get('sessBindsOpen', false);
      const bar = $('#sessBindsBar'), cnt = $('#sessBindsCount'), tog = $('#sessBindsToggle');
      if (bar) bar.hidden = !list.length;
      if (cnt) cnt.textContent = list.length;
      if (tog) tog.classList.toggle('open', open);
      be.hidden = list.length ? !open : false;
    }
    const total = $('#sessTotal');
    if (total) total.textContent = sessions.length + ' 条会话';
    $('#sessChips').innerHTML = sessions.slice().reverse().filter((x) => x.id !== activeSid).map((x) => {
      const rn = (x.rounds || []).length;
      const bn = (x.bindings || []).length;
      return '<button class="sess-chip" data-sess="' + x.id + '" title="' + esc(x.name) + ' · ' + rn + ' 轮' + (bn ? ' · ' + bn + ' 条关联' : '') + '">' +
        sessLogoHtml(x, 'sess-chip-logo') +
        '<span class="sess-chip-name">' + esc(x.name) + '</span>' +
        '<span class="sess-chip-meta mono">' + rn + ' 轮' + (bn ? '<b class="sess-chip-bind">' + bn + ' 关联</b>' : '') + '</span></button>';
    }).join('');
    /* 当前会话由上方 sessCur 卡承担；chips 只列其它会话，避免同名同轮重复出现 */
    $('#sessChips').hidden = sessions.length <= 1;
    const bn = bindingsOf().length;
    const bc = $('#sessBindCount');
    bc.hidden = !bn; bc.textContent = bn;
  }
  function paintSessionList() {
    const q = ($('#sessSearch').value || '').trim().toLowerCase();
    const list = sessions.slice().reverse().filter((s) => !q || s.name.toLowerCase().includes(q));
    $('#sessList').innerHTML = list.length ? list.map((s) => {
      const on = s.id === activeSid;
      return '<div class="sess-row' + (on ? ' on' : '') + '" data-srow="' + s.id + '">' +
        sessLogoHtml(s, 'sess-row-logo') +
        '<div class="sess-row-main"><b>' + esc(s.name) + '</b>' + (on ? '<span class="pill ok">当前</span>' : '') +
        '<span class="sess-row-meta mono">' + (s.rounds || []).length + ' 轮 · ' + fmtTime(s.ts) + ((s.bindings || []).length ? ' · ' + s.bindings.length + ' 关联' : '') + '</span></div>' +
        '<div class="sess-row-acts">' + (on ? '' : '<button class="btn ghost small" data-sact="switch">切换</button>') +
        '<button class="btn ghost small" data-sact="bind">关联</button>' +
        '<button class="btn ghost small" data-sact="rename">重命名</button>' +
        '<button class="btn ghost small danger" data-sact="del">删除</button></div></div>';
    }).join('') : '<p class="sess-none">没有匹配的会话</p>';
  }
  function openSessionMgr() { paintSessionList(); $('#sessionScrim').hidden = false; }
  function reloadThread() {
    cardRefsClear(); runResults.clear();
    $('#thread').innerHTML = '';
    restoreHistory();
    if (!history.length) restoreHero();
    updateCtxSource(); scrollThread(true);
  }
  function switchSession(sid) {
    if (sid === activeSid) return;
    if (sending) { toast('上一轮仍在生成中，请稍候再切换会话', 'warn'); return; }
    const target = sessions.find((s) => s.id === sid);
    if (!target) return;
    activeSession().rounds = history;
    activeSid = sid; store.set('activeSession', sid);
    history = target.rounds || (target.rounds = []);
    reloadThread(); paintSessionBar(); paintSessionList(); paintAgBind(); paintBind();
    persistHistory(); // 写穿历史镜像：pc.history 必须始终与当前会话同源，否则重载/档案回灌会拿到旧会话的镜像
    syncSessionBindings();
    toast('已切换到会话：' + target.name, 'ok');
  }
  /* 切换会话时只导航“已经打开”的关联站点；未打开的站点不自动连接，未关联的站点保持当前页。
     sessionNavSeq 保证连续快速切换时旧导航不会继续循环。 */
  function syncSessionBindings() {
    const seq = ++sessionNavSeq;
    if (sending) return;
    const list = bindingsOf().filter((b) => b && b.url);
    if (!list.length) return;
    const open = list.filter((b) => RT[b.pid] && RT[b.pid].wv);
    const closed = list.filter((b) => !(RT[b.pid] && RT[b.pid].wv));
    if (!open.length) {
      if (closed.length) toast('已切换会话；' + closed.length + ' 个关联站点尚未打开', 'warn', { label: '打开关联', fn: () => openBind(activeSid) });
      return;
    }
    (async () => {
      for (const b of open) {
        if (seq !== sessionNavSeq || sending) return;
        try { await ensureBindingNav(b.pid, b); } catch (_) { /* 单个站点导航失败不阻塞其它站点 */ }
      }
      if (seq !== sessionNavSeq || sending) return;
      if (closed.length) toast('已切换会话；' + closed.length + ' 个关联站点尚未打开', 'warn', { label: '打开关联', fn: () => openBind(activeSid) });
    })();
  }
  function newSessionAgg(name) {
    if (sending) { toast('上一轮仍在生成中，请稍候再新建会话', 'warn'); return; }
    const s = { id: 's' + Date.now() + Math.random().toString(36).slice(2, 6), name: name || ('会话 ' + (sessions.length + 1)), ts: Date.now(), rounds: [], bindings: [] };
    activeSession().rounds = history;
    sessions.push(s); activeSid = s.id; history = s.rounds;
    store.set('activeSession', activeSid);
    reloadThread(); persistHistory(); paintSessionList();
    toast('已新建会话：' + s.name, 'ok');
    return s;
  }
  function renameSession(sid, name) {
    const s = sessions.find((x) => x.id === sid);
    if (s && name) { s.name = name; persistHistory(); paintSessionList(); toast('已重命名为：' + name, 'ok'); }
    else paintSessionList();
  }
  // 行内重命名（会话管理器列表与右键菜单共用）：把名称替换为输入框，Enter 提交、Esc 取消
  function beginRename(sid) {
    const row = $('#sessList [data-srow="' + sid + '"]');
    const s = sessions.find((x) => x.id === sid);
    const b = row && row.querySelector('.sess-row-main b');
    if (!s || !b) return false;
    const inp = document.createElement('input');
    inp.className = 'sess-rename'; inp.value = s.name;
    b.replaceWith(inp); inp.focus(); inp.select();
    const commit = () => renameSession(sid, inp.value.trim());
    inp.addEventListener('blur', commit);
    inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') inp.blur(); else if (ev.key === 'Escape') { inp.removeEventListener('blur', commit); paintSessionList(); } });
    return true;
  }
  function deleteSession(sid) {
    if (sessions.length <= 1) { toast('至少保留一条会话', 'warn'); return; }
    const idx = sessions.findIndex((s) => s.id === sid);
    if (idx < 0) return;
    const removed = sessions[idx];
    sessions.splice(idx, 1);
    if (activeSid === sid) {
      activeSid = sessions[Math.max(0, idx - 1)].id;
      store.set('activeSession', activeSid);
      history = activeSession().rounds || (activeSession().rounds = []);
      reloadThread();
    }
    persistHistory(); paintSessionList();
    toast('已删除会话：' + removed.name, 'warn', {
      label: '撤销', fn: () => { sessions.splice(Math.min(idx, sessions.length), 0, removed); persistHistory(); paintSessionList(); toast('已恢复会话：' + removed.name, 'ok'); }
    });
  }

  /* ---------------- 会话关联：本地会话 ID ↔ 多个网页侧会话 ID ----------------
     网页侧抓取/发送只认「窗口当前加载的会话 DOM」，历史侧栏只是一列链接——
     关联绑定给每条本地会话一个可确定性导航的网页侧会话身份（每站可多条，首条为默认）：
     聚合发送、抓取、接力抓取与 Agent 循环都优先进入已关联会话，不再依赖窗口恰好停在哪个页面。 */
  const bindTrace = [];
  function bindingsOf(sid) {
    const s = sessions.find((x) => x.id === (sid || activeSid));
    if (!s) return [];
    return s.bindings || (s.bindings = []);
  }
  function bindingFor(pid, sid) {
    const l = bindingsOf(sid).filter((b) => b && b.pid === pid);
    // bad：账号切换后已失效的旧游客会话，跳过，避免每次发送都导航到一个不存在的对话
    return l.find((b) => !b.bad) || l[0] || null;
  }
  function bindConversation(pid, info, sid, silent) {
    const p = PROVIDERS.find((x) => x.id === pid);
    if (!p) { if (!silent) toast('未知站点：' + pid, 'warn'); return null; }
    if (!info || !info.cid) { if (!silent) toast('未读取到网页侧会话 ID：请先在站点窗口打开具体会话，或手动粘贴链接', 'warn'); return null; }
    const list = bindingsOf(sid);
    const exist = list.find((b) => b.pid === pid && b.cid === info.cid);
    if (exist) { if (!silent) toast('已关联过：' + p.name + ' · ' + (exist.title || exist.cid), 'warn'); return exist; }
    const b = { id: 'b' + Date.now() + Math.random().toString(36).slice(2, 5), pid, cid: info.cid, url: info.url || '', title: info.title || '', ts: Date.now() };
    list.push(b);
    persistHistory(); paintBind(); paintSessionBar(); paintAgBind();
    if (!silent) toast('已关联 ' + p.name + ' 会话：' + (b.title || b.cid), 'ok');
    return b;
  }
  /* 一键把已连接站点当前窗口会话关联到本地会话：减少「逐站打开关联页再点关联」的步骤。 */
  async function bindAllCurrent(sid) {
    const target = sid || activeSid;
    let n = 0, skip = 0;
    for (const p of PROVIDERS) {
      const rt = RT[p.id];
      if (!rt || !rt.wv || !rt.ready) continue;
      let info = null;
      try { info = await convInfoOf(p.id); } catch (_) {}
      if (!info || !info.cid) { skip++; continue; }
      bindConversation(p.id, info, target, true);
      n++;
    }
    paintBind(); paintSessionBar();
    if (n) toast('已关联 ' + n + ' 个站点当前窗口到本会话' + (skip ? '；' + skip + ' 个未拿到会话 ID' : ''), 'ok');
    else toast(skip ? '没有可关联的当前窗口会话（站点未打开具体会话）' : '没有已连接的站点窗口', 'warn');
    return n;
  }
  /* 直接打开当前会话已关联的站点窗口（不经过关联管理弹层）。 */
  async function openBoundWindows(sid) {
    const list = bindingsOf(sid).filter((b) => b && !b.bad);
    if (!list.length) { toast('当前会话没有有效关联站点，已打开关联管理', 'warn'); openBind(sid); return; }
    for (const b of list) {
      const p = PROVIDERS.find((x) => x.id === b.pid);
      if (!p) continue;
      if (!RT[b.pid].wv) connect(p);
      await ensureBindingNav(b.pid, b);
    }
    switchTab(list[0].pid);
    toast('已打开 ' + list.length + ' 个关联站点', 'ok');
  }
  function unbindConversation(bid, sid) {
    const list = bindingsOf(sid);
    const idx = list.findIndex((b) => b.id === bid);
    if (idx < 0) return;
    const removed = list.splice(idx, 1)[0];
    persistHistory(); paintBind(); paintSessionBar(); paintAgBind();
    toast('已解绑：' + relayName(removed.pid) + ' · ' + (removed.title || removed.cid), 'warn', {
      label: '撤销', fn: () => {
        const l = bindingsOf(sid);
        l.splice(Math.min(idx, l.length), 0, removed);
        persistHistory(); paintBind(); paintSessionBar(); paintAgBind();
        toast('已恢复关联：' + (removed.title || removed.cid), 'ok');
      }
    });
  }
  function defaultBindingFirst(bid, sid) {
    const list = bindingsOf(sid);
    const idx = list.findIndex((b) => b.id === bid);
    if (idx < 0) return;
    const b = list[idx];
    const first = list.findIndex((x) => x.pid === b.pid);
    list.splice(idx, 1); list.splice(first, 0, b);
    persistHistory(); paintBind(); paintAgBind();
    toast('已设为 ' + relayName(b.pid) + ' 的默认关联会话', 'ok');
  }
  /* 跟随网页侧当前会话：用户在站点里自己新开/切换了会话时，把它设为该站默认关联，
     避免下一轮发送又被导航回旧会话（长对话换新会话以省额度是允许的）。 */
  function followBinding(pid, info, sid) {
    if (!info || !info.cid) return null;
    const list = bindingsOf(sid);
    let b = list.find((x) => x.pid === pid && x.cid === info.cid);
    if (!b) {
      b = { id: 'b' + Date.now() + Math.random().toString(36).slice(2, 5), pid, cid: info.cid, url: info.url || '', title: info.title || '', ts: Date.now() };
      list.push(b);
    }
    const idx = list.indexOf(b);
    let first = list.findIndex((x) => x.pid === pid);
    if (idx !== first) {
      list.splice(idx, 1);
      first = list.findIndex((x) => x.pid === pid);
      list.splice(first < 0 ? list.length : first, 0, b);
    }
    persistHistory(); paintBind(); paintSessionBar(); paintAgBind();
    return b;
  }
  async function convInfoOf(pid, siteRt) {
    const p = PROVIDERS.find((x) => x.id === pid); const rt = siteRt || RT[pid];
    if (!p || !rt.wv || !rt.ready) return null;
    try { return await execGuest(rt.wv, '(' + guestConvInfo.toString() + ')(' + JSON.stringify(cfgOf(p)) + ')', 8000); } catch (_) { return null; }
  }
  async function historyOf(pid) {
    const p = PROVIDERS.find((x) => x.id === pid); const rt = RT[pid];
    if (!p || !rt.wv || !rt.ready) return [];
    try { return (await execGuest(rt.wv, '(' + guestHistory.toString() + ')(' + JSON.stringify(cfgOf(p)) + ')', 8000)) || []; } catch (_) { return []; }
  }
  // 确定性导航：窗口不在已关联会话上时先 loadURL 并等就绪；无绑定返回 null（保持旧行为）
  async function ensureBindingNav(pid, binding) {
    const b = binding || bindingFor(pid);
    const p = PROVIDERS.find((x) => x.id === pid); const rt = RT[pid];
    if (!b || !b.url || !p) return null;
    if (!rt.wv) connect(p);
    if (rt.wv.getURL().split('#')[0] === b.url.split('#')[0]) return b;
    rt.ready = false; rt.state = 'loading';
    rt.selfNavUntil = Date.now() + 6000;   // 本应用主动导航，不算用户手动换会话
    rt.wv.loadURL(b.url);
    bindTrace.push(pid + ' -> ' + b.url);
    if (bindTrace.length > 60) bindTrace.shift();
    for (let i = 0; i < 40 && !rt.ready; i++) await sleep(500);
    for (let i = 0; i < 12 && rt.wv.getURL().split('#')[0] !== b.url.split('#')[0]; i++) await sleep(400);
    patchCard(pid);
    // 账号切换后旧游客会话对站点已不存在：导航过去会被重定向走、页面丢失输入框与历史。
    // 这时把该关联标记失效（不再反复导航），跟随当前页面继续，发送后 afterSiteSend 会关联新会话。
    try {
      const info = await convInfoOf(pid);
      const curCid = (info && info.cid) || '';
      if (!curCid || curCid !== b.cid) {
        b.bad = true;
        toast(p.name + '：关联会话已不可用（账号切换后旧游客会话失效），已跟随当前页面，发送后会关联新会话', 'warn');
        patchCard(pid);
        return null;
      }
    } catch (_) {}
    return b;
  }
  const bindState = { sid: null, pid: 'deepseek', hist: [], histQ: '', cur: null, busy: false };
  let bindHistSeq = 0;
  /* 关联面板开关：收起后只留边界上的展开箭头，状态同步到按钮 */
  function bindDockShow(show) {
    const d = $('#bindScrim'); if (!d) return;
    d.hidden = !show;
    const e = $('#bindEdge');
    if (e) {
      e.classList.toggle('open', !!show);
      e.setAttribute('aria-expanded', String(!!show));
      e.setAttribute('aria-label', show ? '收起会话关联' : '展开会话关联');
      e.title = show ? '点击收起；左右拖动调宽' : '展开会话关联';
    }
  }
  function openBind(sid, pid) {
    bindState.sid = sid || activeSid;
    if (pid) bindState.pid = pid;
    bindState.hist = []; bindState.histQ = ''; bindState.cur = null;
    $('#bindHistSearch').value = '';
    bindDockShow(true);
    paintBind(); refreshBindCur(); readBindHist(true);
  }
  function paintBind() {
    if ($('#bindScrim').hidden) return;
    const list = bindingsOf(bindState.sid);
    $('#bindSid').textContent = bindState.sid;
    const sel = $('#bindSession');
    sel.innerHTML = sessions.map((s) => '<option value="' + s.id + '">' + esc(s.name) + ' · ' + (s.bindings || []).length + ' 关联</option>').join('');
    sel.value = bindState.sid;
    $('#bindProviders').innerHTML = PROVIDERS.map((p) => {
      const n = list.filter((b) => b.pid === p.id).length;
      return '<button class="bind-p' + (p.id === bindState.pid ? ' on' : '') + '" data-bp="' + p.id + '" style="--hue:' + p.hue + '"><i></i><span>' + esc(p.name) + '</span>' + (n ? '<b class="mono">' + n + '</b>' : '') + '</button>';
    }).join('');
    const cur = bindState.cur;
    $('#bindCurInfo').innerHTML = cur && cur.cid
      ? '<b>' + esc(cur.title || cur.cid) + '</b><code class="mono">' + esc(cur.cid) + '</code><span class="bind-url mono">' + esc(cur.url) + '</span>'
      : '<span class="bind-none">' + (RT[bindState.pid].wv ? '当前窗口不在具体会话上：在站点窗口打开一个会话，或从下方历史列表选择。' : '站点未连接：连接后自动读取当前窗口会话与历史列表。') + '</span>';
    $('#bindCurBtn').disabled = !cur || !cur.cid;
    const hq = bindState.histQ.trim().toLowerCase();
    const hist = bindState.hist.filter((h) => !hq || (h.title || '').toLowerCase().includes(hq) || h.cid.includes(hq));
    $('#bindHistList').innerHTML = bindState.busy ? '<p class="bind-none">正在读取站点历史…</p>'
      : hist.length ? hist.map((h) => '<div class="bind-hrow"><div class="bind-hmain"><b>' + esc(h.title || h.cid) + '</b><code class="mono">' + esc(h.cid) + '</code></div><button class="btn ghost small" data-hbind="' + esc(h.cid) + '">关联</button></div>').join('')
      : '<p class="bind-none">' + (bindState.hist.length ? '没有匹配的历史会话' : (RT[bindState.pid].wv ? '未读取到历史会话：站点可能未登录或侧栏未展开。可点「重新读取」，或在下方手动粘贴链接。' : '站点未连接：连接后自动读取历史会话列表。')) + '</p>';
    const mine = list.filter((b) => b.pid === bindState.pid);
    const defId = ((mine.find((b) => !b.bad) || mine[0]) || {}).id;   // 默认＝首条未失效关联
    $('#bindCount').textContent = mine.length ? mine.length + ' 条' : '';
    $('#bindList').innerHTML = mine.length ? mine.map((b) =>
      '<div class="bind-row' + (b.id === defId ? ' def' : '') + (b.bad ? ' stale' : '') + '" data-brow="' + b.id + '">' +
      '<div class="bind-row-main"><b>' + esc(b.title || b.cid) + (b.id === defId ? '<span class="pill ok">默认</span>' : '') +
      (b.bad ? '<span class="pill warn">已失效</span>' : '') + '</b>' +
      '<code class="mono">' + esc(b.cid) + '</code><span class="bind-url mono">' + esc(b.url || '(无链接：仅记录身份)') + '</span></div>' +
      '<div class="bind-row-acts">' + (b.id === defId ? '' : '<button class="btn ghost small" data-bact="def">设默认</button>') +
      '<button class="btn ghost small" data-bact="open">打开</button>' +
      '<button class="btn ghost small" data-bact="scrape">抓取</button>' +
      '<button class="btn ghost small danger" data-bact="unbind">解绑</button></div></div>').join('')
      : '<p class="bind-none">该站点还没有关联会话：从当前窗口 / 历史列表 / 手动链接关联。可关联多条，首条为默认。</p>';
  }
  async function refreshBindCur() {
    bindState.cur = await convInfoOf(bindState.pid);
    paintBind();
  }
  async function readBindHist(auto) {
    const seq = ++bindHistSeq;
    const pid = bindState.pid;
    bindState.busy = true; paintBind();
    const hist = await historyOf(pid);
    if (seq !== bindHistSeq) return; // 已发起更新的读取（切站点 / 切会话），丢弃过期结果
    bindState.hist = hist;
    bindState.busy = false; paintBind();
    if (!auto && !bindState.hist.length) toast('未读取到历史会话：站点可能未登录或侧栏未展开', 'warn');
  }
  function manualBind() {
    const raw = ($('#bindManual').value || '').trim();
    if (!raw) { toast('先粘贴网页侧会话链接或会话 ID', 'warn'); return; }
    const p = PROVIDERS.find((x) => x.id === bindState.pid);
    let cid = '', url = '';
    if (/^https?:\/\//i.test(raw)) {
      url = raw;
      if (p && p.convRe) { const m = raw.match(new RegExp(p.convRe)); if (m) cid = m[1]; }
      if (!cid) { toast('链接中没有可识别的 ' + (p ? p.name : '') + ' 会话 ID', 'warn'); return; }
    } else {
      cid = raw;
      if (p && p.convPath) url = new URL(p.convPath + cid, p.url).toString();
      else if (p && p.id === 'yuanbao') { toast('元宝会话需要完整链接（含 agent ID）：请从站点窗口地址栏复制', 'warn'); return; }
    }
    const b = bindConversation(bindState.pid, { cid, url, title: '手动关联 · ' + cid.slice(0, 12) }, bindState.sid);
    if (b) $('#bindManual').value = '';
  }
  function paintAgBind() {
    const el = $('#agBindBar');
    if (!el) return;
    const brain = $('#agBrain').value;
    const b = bindingFor(brain);
    const p = PROVIDERS.find((x) => x.id === brain);
    el.hidden = false;
    el.innerHTML = '<span class="ag-bind-ico">' + isvg(ICONS.link, 13) + '</span>' +
      (b ? '<span class="ag-bind-txt">已关联网页侧会话 · <b>' + esc(p ? p.name : brain) + '</b> · ' + esc(b.title || b.cid) + ' <code class="mono ag-bind-cid">' + esc(b.cid) + '</code></span>'
        : '<span class="ag-bind-txt dim">大脑 ' + esc(p ? p.name : brain) + ' 未关联网页侧会话：发送 / 循环将使用窗口当前会话</span>') +
      '<button class="btn ghost small bind-wide" id="agBindManage">' + (b ? '管理关联' : '关联会话') + '</button>';
    $('#agBindManage').addEventListener('click', () => openBind(activeSid, brain));
  }

  PROVIDERS.forEach((p) => {
    RT[p.id] = { wv: null, ready: false, state: 'off', busy: false, url: '', lastText: '', failCode: 0 };
  });

  /* ---- 会话历史接线 ---- */
  $('#sessCur').addEventListener('click', openSessionMgr);
  $('#sessHistBtn').addEventListener('click', openSessionMgr);
  $('#sessNewBtn').addEventListener('click', () => newSessionAgg());
  $('#sessNewBtn2').addEventListener('click', () => { newSessionAgg(); paintSessionList(); });
  $('#sessClose').addEventListener('click', () => { $('#sessionScrim').hidden = true; });
  $('#sessionScrim').addEventListener('click', (e) => { if (e.target === e.currentTarget) $('#sessionScrim').hidden = true; });
  $('#sessSearch').addEventListener('input', paintSessionList);
  $('#sessChips').addEventListener('click', (e) => { const c = e.target.closest('[data-sess]'); if (c) switchSession(c.dataset.sess); });
  $('#sessBindsToggle').addEventListener('click', () => {
    store.set('sessBindsOpen', !store.get('sessBindsOpen', false));
    paintSessionBar();
  });
  $('#sessBindsManage').addEventListener('click', () => openBind(activeSid));
  $('#sessCurBinds').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-curbind]'); if (!b) return;
    const v = b.dataset.curbind;
    if (v === 'all') { bindAllCurrent(activeSid); return; }
    if (v === 'add') { openBind(activeSid); return; }
    const bind = bindingsOf().find((x) => x.id === v);
    if (!bind) return;
    const p = PROVIDERS.find((x) => x.id === bind.pid);
    if (!p) return;
    if (!RT[bind.pid].wv) connect(p);
    await ensureBindingNav(bind.pid, bind);
    switchTab(bind.pid);
  });
  $('#sessList').addEventListener('click', (e) => {
    const row = e.target.closest('[data-srow]');
    if (!row) return;
    const sid = row.dataset.srow;
    const act = e.target.closest('[data-sact]');
    if (!act) { switchSession(sid); return; }
    if (act.dataset.sact === 'switch') switchSession(sid);
    else if (act.dataset.sact === 'bind') openBind(sid);
    else if (act.dataset.sact === 'del') deleteSession(sid);
    else if (act.dataset.sact === 'rename') beginRename(sid);
  });
  // 右键会话 chip：高频的切换 / 重命名 / 删除，不再必须先打开「会话历史」
  $('#sessChips').addEventListener('contextmenu', (e) => {
    const c = e.target.closest('[data-sess]');
    if (!c) return;
    e.preventDefault();
    const sid = c.dataset.sess;
    openCtxMenu(e.clientX, e.clientY, [
      { label: '切换到此会话', disabled: sid === activeSid, fn: () => switchSession(sid) },
      { label: '重命名…', fn: () => { openSessionMgr(); setTimeout(() => beginRename(sid), 30); } },
      { label: '会话关联…', fn: () => openBind(sid) },
      { sep: true },
      { label: '删除该会话', danger: true, disabled: sessions.length <= 1, fn: () => deleteSession(sid) }
    ]);
  });
  $('#sessCur').addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openCtxMenu(e.clientX, e.clientY, [
      { label: '新建会话', fn: () => newSessionAgg() },
      { label: '打开会话历史', fn: openSessionMgr },
      { label: '重命名当前会话…', fn: () => { openSessionMgr(); setTimeout(() => beginRename(activeSid), 30); } }
    ]);
  });

