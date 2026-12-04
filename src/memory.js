/* 聚言 PolyChat — 记忆库：草稿/保存/注入/会话作用域 *
 * classic script：与其余 src/*.js 共享全局词法作用域，加载顺序见 index.html（拼接序＝原 app.js 执行序）。 */
'use strict';
  /* ---------------- 记忆库：本机记忆条目 存储 / 检索 / 关联会话 / 注入 Agent ---------------- */
  let memories = store.get('memory', []);
  let memEditing = null;
  const persistMemory = () => store.set('memory', memories.filter((m) => !m.draft));
  const pruneMemDrafts = () => {
    const before = memories.length;
    memories = memories.filter((m) => !m.draft || (m.title || '').trim() || (m.body || '').trim());
    if (memories.length !== before) {
      if (!memories.some((m) => m.id === memEditing)) memEditing = memories.length ? memories[memories.length - 1].id : null;
      persistMemory(); loadMemEditor(); paintMemoryList();
    }
  };
  const memSessionName = (sid) => (sessions.find((s) => s.id === sid) || {}).name || '';
  function fillMemSessionSel() {
    $('#memSession').innerHTML = '<option value="">不关联会话</option>' + sessions.map((s) => '<option value="' + s.id + '">' + esc(s.name) + '</option>').join('');
  }
  function paintMemoryList() {
    const q = ($('#memSearch').value || '').trim().toLowerCase();
    const list = memories.slice().reverse().filter((m) => !q || ((m.title || '') + ' ' + (m.body || '') + ' ' + (m.tags || []).join(' ')).toLowerCase().includes(q));
    $('#memCount').textContent = memories.length;
    $('#memList').innerHTML = list.length ? list.map((m) =>
      '<button class="mem-item' + (m.id === memEditing ? ' on' : '') + '" data-mem="' + m.id + '">' +
      '<b>' + esc(m.title || (m.draft ? '新记忆 · 未保存' : '(无标题)')) + '</b>' +
      '<span class="mem-item-meta">' + (m.draft ? '草稿 · ' : '') + (m.sid ? esc(memSessionName(m.sid)) : '未关联') + ' · ' + fmtTime(m.ts) + '</span>' +
      ((m.tags || []).length ? '<span class="mem-tags">' + m.tags.map((t) => '<i>' + esc(t) + '</i>').join('') + '</span>' : '') +
      '</button>').join('') : '<p class="sess-none">没有匹配的记忆</p>';
  }
  function loadMemEditor() {
    const m = memories.find((x) => x.id === memEditing);
    $('#memEmpty').hidden = !!m;
    $('#memEditor').hidden = !m;
    if (!m) return;
    $('#memTitle').value = m.title || '';
    $('#memBody').value = m.body || '';
    $('#memTags').value = (m.tags || []).join(', ');
    $('#memSession').value = m.sid || '';
  }
  function openMemory() {
    pruneMemDrafts();
    fillMemSessionSel();
    if (!memEditing || !memories.some((m) => m.id === memEditing)) memEditing = memories.length ? memories[memories.length - 1].id : null;
    loadMemEditor(); paintMemoryList();
    $('#memoryScrim').hidden = false;
  }
  function memNew() {
    const m = { id: 'm' + Date.now() + Math.random().toString(36).slice(2, 6), title: '', body: '', tags: [], sid: activeSid, ts: Date.now(), draft: true };
    memories.push(m); memEditing = m.id;
    persistMemory(); fillMemSessionSel(); loadMemEditor(); paintMemoryList();
    $('#memTitle').focus();
  }
  function memSave() {
    const m = memories.find((x) => x.id === memEditing);
    if (!m) { toast('先选择或新建一条记忆', 'warn'); return; }
    const title = $('#memTitle').value.trim(), body = $('#memBody').value.trim();
    if (!title && !body) { toast('标题与正文至少填一项', 'warn'); return; }
    m.title = title || '(无标题)'; m.body = body; delete m.draft;
    m.tags = $('#memTags').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    m.sid = $('#memSession').value || ''; m.ts = Date.now();
    persistMemory(); paintMemoryList();
    toast('记忆已保存：' + m.title, 'ok');
  }
  function memDelete() {
    const idx = memories.findIndex((x) => x.id === memEditing);
    if (idx < 0) return;
    const removed = memories[idx];
    memories.splice(idx, 1);
    memEditing = memories.length ? memories[memories.length - 1].id : null;
    persistMemory(); loadMemEditor(); paintMemoryList();
    toast('已删除记忆：' + removed.title, 'warn', {
      label: '撤销', fn: () => { memories.splice(Math.min(idx, memories.length), 0, removed); memEditing = removed.id; persistMemory(); loadMemEditor(); paintMemoryList(); toast('已恢复记忆', 'ok'); }
    });
  }
  function agentMemLine() {
    const rel = memories.filter((m) => !m.draft && m.body && (m.sid === activeSid || !m.sid));
    return rel.length ? '【记忆库 · 关联记忆】\n' + rel.slice(0, 6).map((m) => '- ' + m.title + '：' + truncStr(m.body, 600)).join('\n') + '\n' : '';
  }
  function memInject() {
    const m = memories.find((x) => x.id === memEditing);
    if (!m || !m.body) { toast('这条记忆没有正文可注入', 'warn'); return; }
    const g = $('#agGoal');
    g.value = (g.value ? g.value + '\n\n' : '') + '【记忆 · ' + m.title + '】\n' + m.body;
    g.dispatchEvent(new Event('input', { bubbles: true }));
    $('#memoryScrim').hidden = true;
    switchTab('agent'); g.focus();
    toast('已注入 Agent 目标：' + m.title, 'ok');
  }
  $('#memoryBtn').addEventListener('click', openMemory);
  $('#agMemory').addEventListener('click', openMemory);
  $('#memoryClose').addEventListener('click', () => { $('#memoryScrim').hidden = true; pruneMemDrafts(); });
  $('#memoryScrim').addEventListener('click', (e) => { if (e.target === e.currentTarget) { $('#memoryScrim').hidden = true; pruneMemDrafts(); } });
  $('#memSearch').addEventListener('input', paintMemoryList);
  $('#memNew').addEventListener('click', memNew);
  $('#memSave').addEventListener('click', memSave);
  $('#memDelete').addEventListener('click', memDelete);
  $('#memInject').addEventListener('click', memInject);
  $('#memCopy').addEventListener('click', async () => {
    const m = memories.find((x) => x.id === memEditing);
    if (!m) return;
    try { await navigator.clipboard.writeText((m.title ? m.title + '\n' : '') + m.body); toast('记忆已复制', 'ok'); }
    catch (_) { toast('复制失败：系统剪贴板被占用', 'warn'); }
  });
  $('#memList').addEventListener('click', (e) => {
    const it = e.target.closest('[data-mem]');
    if (it) { memEditing = it.dataset.mem; loadMemEditor(); paintMemoryList(); }
  });

  /* ---------------- 会话关联二级界面事件 ---------------- */
  (function bindInit() {
    $('#sessBindBtn').addEventListener('click', () => openBind(activeSid));
    $('#agBind').addEventListener('click', () => openBind(activeSid, $('#agBrain').value));
    $('#bindClose').addEventListener('click', () => { $('#bindScrim').hidden = true; });
    $('#bindScrim').addEventListener('click', (e) => { if (e.target === e.currentTarget) $('#bindScrim').hidden = true; });
    $('#bindSession').addEventListener('change', (e) => {
      bindState.sid = e.target.value; bindState.hist = []; bindState.cur = null;
      paintBind(); refreshBindCur(); readBindHist(true);
    });
    $('#bindSidCopy').addEventListener('click', () => {
      navigator.clipboard.writeText(bindState.sid).then(() => toast('本地会话 ID 已复制：' + bindState.sid, 'ok'));
    });
    $('#bindProviders').addEventListener('click', (e) => {
      const b = e.target.closest('[data-bp]'); if (!b) return;
      bindState.pid = b.dataset.bp; bindState.hist = []; bindState.cur = null;
      paintBind(); refreshBindCur(); readBindHist(true);
    });
    $('#bindCurBtn').addEventListener('click', async () => {
      const info = await convInfoOf(bindState.pid);
      bindConversation(bindState.pid, info, bindState.sid);
    });
    $('#bindHistBtn').addEventListener('click', () => readBindHist(false));
    $('#bindHistSearch').addEventListener('input', (e) => { bindState.histQ = e.target.value; paintBind(); });
    $('#bindHistList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-hbind]'); if (!btn) return;
      const h = bindState.hist.find((x) => x.cid === btn.dataset.hbind);
      if (h) bindConversation(bindState.pid, h, bindState.sid);
    });
    $('#bindManualBtn').addEventListener('click', manualBind);
    $('#bindManual').addEventListener('keydown', (e) => { if (e.key === 'Enter') manualBind(); });
    $('#bindList').addEventListener('click', async (e) => {
      const row = e.target.closest('[data-brow]'); if (!row) return;
      const act = e.target.closest('[data-bact]'); if (!act) return;
      const bid = row.dataset.brow;
      const b = bindingsOf(bindState.sid).find((x) => x.id === bid); if (!b) return;
      if (act.dataset.bact === 'unbind') unbindConversation(bid, bindState.sid);
      else if (act.dataset.bact === 'def') defaultBindingFirst(bid, bindState.sid);
      else if (act.dataset.bact === 'open') {
        const p = PROVIDERS.find((x) => x.id === b.pid);
        if (!RT[b.pid].wv) connect(p);
        await ensureBindingNav(b.pid, b);
        switchTab(b.pid);
        toast('已打开关联会话：' + (b.title || b.cid), 'ok');
      } else if (act.dataset.bact === 'scrape') {
        relayState.source = 'site'; relayState.site = b.pid; relayState.bindId = b.id;
        relayState.siteTexts = []; relayState.brainCapsule = ''; relayState.brainStatus = 'idle'; relayState.brainError = '';
        $('#bindScrim').hidden = true;
        openRelay(); await relayScrape();
      }
    });
  })();

  /* Esc 关闭最上层弹窗（记忆库关闭时清理空草稿） */
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    for (const id of ['#bindScrim', '#memoryScrim', '#sessionScrim', '#relayScrim', '#linkScrim', '#clearScrim', '#govScrim']) {
      const s = $(id);
      if (s && !s.hidden) { s.hidden = true; if (id === '#memoryScrim') pruneMemDrafts(); return; }
    }
  });

