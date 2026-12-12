/* 聚言 PolyChat — 记忆库：草稿/保存/注入/会话作用域 *
 * classic script：与其余 src/*.js 共享全局词法作用域，加载顺序见 index.html（拼接序＝原 app.js 执行序）。 */
'use strict';
  /* ---------------- 记忆库：本机记忆条目 存储 / 检索 / 关联会话 / 注入 Agent ---------------- */
  let memories = store.get('memory', []);
  /* 单机游客模型：每个安装只有 accounts/local 一份数据；历史版本可能留下 OAuth hash
     的 accountId，这里一次性归一到 local，避免 MCP/AccessContext 过滤后“记忆消失”。 */
  (function migrateLocalGuestMemories() {
    let changed = false;
    memories.forEach((m) => {
      if (!m || m.draft) return;
      if (m.tenantId !== 'local' || m.accountId !== 'local' || m.ownerId !== 'local') {
        m.tenantId = 'local'; m.accountId = 'local'; m.ownerId = 'local'; m.schemaVersion = 2;
        changed = true;
      }
    });
    if (changed) store.set('memory', memories.filter((m) => !m.draft).map((m) => memStamp(m, { tenantId: 'local', accountId: 'local' })));
  })();
  let memEditing = null;
  let memoryIndex = (typeof MemoryIndex === 'function') ? new MemoryIndex(memories.filter((m) => !m.draft)) : null;
  let memoryVector = (typeof MemoryVectorIndex === 'function') ? new MemoryVectorIndex({ getRecords: () => memories, getCfg: memoryVecCfg }) : null;
  let lastMemVecSync = Promise.resolve(null);
  let memVecDropTimer = null;
  /* 向量活动统一出口：同步/检索都写入监控轨，完成后短暂展示再自动收起，避免状态栏永远不空闲。 */
  function memVecAct(state, detail) {
    if (typeof setActivity !== 'function') return;
    if (memVecDropTimer) { clearTimeout(memVecDropTimer); memVecDropTimer = null; }
    const icon = (typeof ICONS !== 'undefined' && ICONS.memory) ? ICONS.memory : ((typeof ICONS !== 'undefined' && ICONS.agent) ? ICONS.agent : '');
    setActivity('memory-vector', { icon, label: '记忆向量', detail, state, target: { tab: 'aggregate' } });
    if (state !== 'run' && typeof dropActivity === 'function') {
      memVecDropTimer = setTimeout(() => { memVecDropTimer = null; dropActivity('memory-vector'); }, 3000);
    }
  }
  function syncMemVec(reason) {
    const why = String(reason || 'memory-sync');
    if (!memoryVector) { lastMemVecSync = Promise.resolve(null); return lastMemVecSync; }
    memVecAct('run', why + ' · 同步中');
    lastMemVecSync = memoryVector.sync(why).then((st) => {
      paintMemVec();
      memVecAct(st && st.last_error ? 'bad' : 'ok', why + ' · ' + (st ? st.count : 0) + ' 条 · ' + (st ? st.backend : 'unknown') + (st && st.last_error ? ' · 回退' : ''));
      return st;
    }).catch((e) => {
      paintMemVec();
      memVecAct('bad', why + ' · ' + ((e && e.message) || String(e)));
      return memoryVector ? memoryVector.stats() : null;
    });
    return lastMemVecSync;
  }
  async function searchMemVec(query, opts, reason) {
    if (!memoryVector) return null;
    try {
      return await memoryVector.search(query, opts);
    } catch (e) {
      const msg = (e && e.message) || String(e);
      return { ok: false, reason: 'vector-search-failed', error: msg, total: 0, items: [] };
    }
  }
  async function awaitMemVec(timeoutMs) {
    const p = lastMemVecSync;
    if (!p) return null;
    let timer = null;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), Number(timeoutMs) || 12000); });
    const st = await Promise.race([p, timeout]);
    if (timer) clearTimeout(timer);
    return st;
  }
  function memVecSummary(st) {
    if (!st) return { pending: true, enabled: !!(memoryVector && memoryVector.stats().enabled), synced: false, backend: memoryVector ? memoryVector.backend : '', count: 0, model: '', error: '', reason: '' };
    return { pending: false, enabled: !!st.enabled, synced: !!st.enabled && !!st.ready && !st.last_error, backend: st.backend || '', count: Number(st.count || 0), model: st.model || '', error: st.last_error || '', reason: st.last_reason || '' };
  }
  if (memoryVector) Promise.resolve().then(() => memoryVector.init('startup')).then(() => paintMemVec()).catch(() => {});
  const persistMemory = (reason) => {
    const saved = memories.filter((m) => !m.draft).map((m) => memStamp(m));
    const ok = store.set('memory', saved);
    if (ok && memoryIndex) memoryIndex.rebuild(saved);
    if (ok && memoryVector) syncMemVec(reason || 'memory-save');
    return ok;
  };
  /* 自动关联开关只改元数据：落库并重建关键词索引，不需要重写向量。 */
  const persistMemoryMeta = () => {
    const saved = memories.filter((m) => !m.draft).map((m) => memStamp(m));
    const ok = store.set('memory', saved);
    if (ok && memoryIndex) memoryIndex.rebuild(saved);
    return ok;
  };
  function setMemAuto(ids, value) {
    const set = ids === true ? null : new Set(ids || []);
    let n = 0;
    memories.forEach((m) => {
      if (!m || m.draft) return;
      if (set && !set.has(m.id)) return;
      m.autoInject = !!value;
      n++;
    });
    if (!n) return;
    if (!persistMemoryMeta()) { toast('自动关联设置未保存：本机存储写入失败', 'err'); return; }
    loadMemEditor(); paintMemoryList();
    toast(value ? '已设置 ' + n + ' 条参与自动关联' : '已设置 ' + n + ' 条仅手动使用', 'ok');
  }
  const pruneMemDrafts = () => {
    const before = memories.length;
    memories = memories.filter((m) => !m.draft || (m.title || '').trim() || (m.body || '').trim());
    if (memories.length !== before) {
      if (!memories.some((m) => m.id === memEditing)) memEditing = memories.length ? memories[memories.length - 1].id : null;
      persistMemory('draft-prune'); loadMemEditor(); paintMemoryList();
    }
  };
  const memSessionName = (sid) => (sessions.find((s) => s.id === sid) || {}).name || '';
  const memIsOrphan = (m) => !!(m && m.sid && !sessions.some((s) => s.id === m.sid));
  const memContentKey = (m) => String((m && m.title) || '').trim().toLowerCase() + '\n' + String((m && m.body) || '').trim().toLowerCase();
  const memDupKey = (m) => memContentKey(m) + '\n' + String((m && m.sid) || '');
  function buildMemoryExport(kind) {
    const saved = memories.filter((m) => !m.draft).slice().sort((a, b) => memUpdatedAt(b) - memUpdatedAt(a));
    if (kind === 'json') {
      return JSON.stringify({
        app: 'PolyChat', kind: 'memory', version: 1, exportedAt: new Date().toISOString(), count: saved.length,
        memories: saved.map((m) => ({
          title: m.title || '', body: m.body || '', tags: m.tags || [], sid: m.sid || '',
          sessionName: m.sid ? (memSessionName(m.sid) || '(已删除会话)') : '',
          autoInject: m.autoInject !== false, source: m.source || 'manual', ts: m.ts || 0, updatedAt: m.updatedAt || m.ts || 0
        }))
      }, null, 2);
    }
    const lines = ['# 聚言记忆库导出', '', '> 导出时间：' + new Date().toLocaleString('zh-CN') + ' · ' + saved.length + ' 条', ''];
    saved.forEach((m, i) => {
      lines.push('## ' + (i + 1) + '. ' + (m.title || '(无标题)'), '');
      const meta = [];
      if ((m.tags || []).length) meta.push('标签：' + m.tags.join('、'));
      meta.push('关联：' + (m.sid ? (memSessionName(m.sid) || '会话已删除') : '全局'));
      meta.push('自动关联：' + (m.autoInject !== false ? '是' : '否'));
      if (m.updatedAt || m.ts) meta.push('更新：' + fmtTime(m.updatedAt || m.ts));
      lines.push(meta.join(' · '), '', String(m.body || '').trim(), '', '---', '');
    });
    return lines.join('\n');
  }
  async function memExport(kind) {
    const n = memories.filter((m) => !m.draft).length;
    if (!n) { toast('记忆库为空，没有可导出的条目', 'warn'); return { ok: false, reason: 'empty' }; }
    const content = buildMemoryExport(kind);
    const ext = kind === 'json' ? 'json' : 'md';
    const name = 'polychat-记忆库-' + new Date().toISOString().slice(0, 10) + '.' + ext;
    try {
      const res = await window.polychat.exportChat(name, content, {
        title: kind === 'json' ? '导出记忆库 JSON' : '导出记忆库 Markdown',
        filters: kind === 'json' ? [{ name: 'JSON', extensions: ['json'] }] : [{ name: 'Markdown', extensions: ['md'] }]
      });
      if (res && res.ok) toast('已导出 ' + n + ' 条记忆：' + res.path, 'ok');
      return res || { ok: false };
    } catch (e) { toast('导出失败：' + ((e && e.message) || String(e)), 'err'); return { ok: false, error: String(e) }; }
  }
  function importMemoryText(text) {
    let data;
    try { data = JSON.parse(String(text || '')); } catch (_) { throw new Error('不是有效的 JSON'); }
    const arr = Array.isArray(data) ? data : (data && Array.isArray(data.memories) ? data.memories : null);
    if (!arr) throw new Error('缺少 memories 数组');
    if (arr.length > 5000) throw new Error('单次导入超过 5000 条，请拆分文件');
    const existing = new Set(memories.filter((m) => !m.draft).map(memContentKey));
    let added = 0, skipped = 0, invalid = 0;
    const ids = [];
    arr.forEach((raw) => {
      const title = String((raw && raw.title) || '').trim();
      const body = String((raw && raw.body) || '').trim();
      if (!title && !body) { invalid++; return; }
      const key = memContentKey({ title, body });
      if (existing.has(key)) { skipped++; return; }
      const ts = Date.now();
      const sid = raw && raw.sid && sessions.some((s) => s.id === raw.sid) ? String(raw.sid) : '';
      const m = memStamp({
        id: 'm' + ts + Math.random().toString(36).slice(2, 6),
        title: title || '(无标题)', body,
        tags: Array.isArray(raw.tags) ? raw.tags.map(String).filter(Boolean).slice(0, 20) : [],
        sid, ts, updatedAt: ts, source: 'import', autoInject: raw.autoInject !== false
      });
      m.hash = memHash(m);
      memories.push(m); existing.add(key); added++; ids.push(m.id);
    });
    if (added) { persistMemory('import'); fillMemSessionSel(); memEditing = ids[0]; loadMemEditor(); paintMemoryList(); }
    return { added, skipped, invalid, ids, total: memories.filter((m) => !m.draft).length };
  }
  function memImportFile(file) {
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) { toast('导入文件超过 4MB，请拆分后再试', 'err'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const r = importMemoryText(reader.result);
        const extra = (r.skipped ? ' · 跳过重复 ' + r.skipped : '') + (r.invalid ? ' · 无效 ' + r.invalid : '');
        toast('已导入 ' + r.added + ' 条记忆' + extra, r.added ? 'ok' : 'warn');
      } catch (e) { toast('导入失败：' + ((e && e.message) || String(e)), 'err'); }
    };
    reader.onerror = () => toast('读取导入文件失败', 'err');
    reader.readAsText(file);
  }
  function tidyMemories() {
    const saved = memories.filter((m) => !m.draft);
    const groups = new Map();
    saved.forEach((m) => { const k = memDupKey(m); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(m); });
    let removed = 0, mergedGroups = 0;
    groups.forEach((list) => {
      if (list.length < 2) return;
      list.sort((a, b) => memUpdatedAt(b) - memUpdatedAt(a));
      const keep = list[0];
      const tags = new Set(keep.tags || []);
      list.slice(1).forEach((dup) => { (dup.tags || []).forEach((t) => tags.add(t)); keep.autoInject = keep.autoInject !== false || dup.autoInject !== false; });
      keep.tags = [...tags];
      keep.updatedAt = Date.now();
      list.slice(1).forEach((dup) => { const i = memories.indexOf(dup); if (i >= 0) { memories.splice(i, 1); removed++; } });
      mergedGroups++;
    });
    const orphans = memories.filter(memIsOrphan).length;
    if (!removed) {
      toast(orphans ? '没有重复条目；发现 ' + orphans + ' 条记忆的关联会话已删除' : '没有发现重复条目', orphans ? 'warn' : 'ok');
      paintMemoryList();
      return { removed: 0, mergedGroups: 0, orphans };
    }
    if (!persistMemory('memory-tidy')) { toast('整理未保存：本机存储写入失败', 'err'); return { removed: 0, error: 'persist' }; }
    if (memEditing && !memories.some((m) => m.id === memEditing)) memEditing = memories.length ? memories[0].id : null;
    loadMemEditor(); paintMemoryList();
    toast('已合并 ' + removed + ' 条重复记忆' + (orphans ? '；另有 ' + orphans + ' 条关联会话已删除' : ''), 'ok');
    return { removed, mergedGroups, orphans };
  }
  function fillMemSessionSel() {
    $('#memSession').innerHTML = '<option value="">不关联会话</option>' + sessions.map((s) => '<option value="' + s.id + '">' + esc(s.name) + '</option>').join('');
  }
  function paintMemoryList() {
    const q = ($('#memSearch').value || '').trim().toLowerCase();
    let list;
    if (memoryIndex) {
      // 索引只含已保存条目；草稿单独补齐，保持“新建即可见”。
      const saved = memoryIndex.search(q, { limit: Math.max(memories.length, 1), scope: 'all' }).items;
      const drafts = memories.filter((m) => m.draft && (!q || ((m.title || '') + ' ' + (m.body || '') + ' ' + (m.tags || []).join(' ')).toLowerCase().includes(q)));
      list = drafts.concat(saved);
    } else {
      list = memories.slice().reverse().filter((m) => !q || ((m.title || '') + ' ' + (m.body || '') + ' ' + (m.tags || []).join(' ')).toLowerCase().includes(q));
    }
    $('#memCount').textContent = memories.length;
    $('#memList').innerHTML = list.length ? list.map((m) => {
      const auto = m.autoInject !== false, orphan = memIsOrphan(m);
      return '<button class="mem-item' + (m.id === memEditing ? ' on' : '') + (auto ? '' : ' auto-off') + (orphan ? ' orphan' : '') + '" data-mem="' + m.id + '">' +
      '<b>' + esc(m.title || (m.draft ? '新记忆 · 未保存' : '(无标题)')) + '</b>' +
      '<span class="mem-item-meta">' + (m.draft ? '草稿 · ' : '') + (m.sid ? esc(memSessionName(m.sid) || '会话已删除') : '未关联') + ' · ' + fmtTime(m.updatedAt || m.ts) + '</span>' +
      (m.draft ? '' : '<span class="mem-auto' + (auto ? ' on' : '') + '" data-memauto="' + m.id + '" role="switch" aria-checked="' + (auto ? 'true' : 'false') + '" title="' + (auto ? '参与聚合/Agent 自动关联；点击改为仅手动' : '仅手动：不进入自动关联；点击改为自动') + '">' + (auto ? '自动' : '手动') + '</span>') +
      ((m.tags || []).length ? '<span class="mem-tags">' + m.tags.map((t) => '<i>' + esc(t) + '</i>').join('') + '</span>' : '') +
      '</button>';
    }).join('') : '<p class="sess-none">没有匹配的记忆</p>';
    paintMemAutoBulk();
  }
  function paintMemAutoBulk() {
    const el = $('#memAutoAllToggle'), sum = $('#memAutoSummary');
    if (!el) return;
    const saved = memories.filter((m) => !m.draft);
    const on = saved.filter((m) => m.autoInject !== false).length;
    el.disabled = !saved.length;
    el.checked = saved.length > 0 && on === saved.length;
    el.indeterminate = on > 0 && on < saved.length;
    if (sum) sum.textContent = saved.length ? on + '/' + saved.length + ' 自动' : '—';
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
    if ($('#memAutoInject')) $('#memAutoInject').checked = m.autoInject !== false;
    if ($('#memOrphanNote')) $('#memOrphanNote').hidden = !memIsOrphan(m);
  }
  function openMemory() {
    pruneMemDrafts();
    fillMemSessionSel();
    if (!memEditing || !memories.some((m) => m.id === memEditing)) memEditing = memories.length ? memories[memories.length - 1].id : null;
    loadMemEditor(); paintMemoryList(); paintMemVec();
    $('#memoryScrim').hidden = false;
  }
  function memNew() {
    const m = { id: 'm' + Date.now() + Math.random().toString(36).slice(2, 6), title: '', body: '', tags: [], sid: activeSid, ts: Date.now(), updatedAt: Date.now(), source: 'manual', autoInject: true, draft: true };
    memories.push(m); memEditing = m.id;
    persistMemory('draft'); fillMemSessionSel(); loadMemEditor(); paintMemoryList();
    $('#memTitle').focus();
  }
  function memSave() {
    const m = memories.find((x) => x.id === memEditing);
    if (!m) { toast('先选择或新建一条记忆', 'warn'); return; }
    const title = $('#memTitle').value.trim(), body = $('#memBody').value.trim();
    if (!title && !body) { toast('标题与正文至少填一项', 'warn'); return; }
    const wasDraft = !!m.draft;
    const prev = { ...m, tags: (m.tags || []).slice() };
    m.title = title || '(无标题)'; m.body = body; delete m.draft;
    m.tags = $('#memTags').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    m.sid = $('#memSession').value || ''; if (m.sid && !memSessionName(m.sid)) m.sid = ''; m.ts = Date.now(); m.updatedAt = m.ts; m.source = m.source || 'manual';
    m.autoInject = $('#memAutoInject') ? !!$('#memAutoInject').checked : (m.autoInject !== false);
    memStamp(m); m.hash = memHash(m);
    if (!persistMemory('memory-edit')) {
      // 写入失败：草稿保留新内容；已保存条目回滚，避免界面显示“已保存”的假象。
      if (wasDraft) m.draft = true; else Object.assign(m, prev);
      loadMemEditor(); paintMemoryList();
      toast('记忆未保存：本机存储写入失败（可能空间不足）', 'err');
      return;
    }
    paintMemoryList();
    toast('记忆已保存：' + m.title, 'ok');
  }
  function memDelete() {
    const idx = memories.findIndex((x) => x.id === memEditing);
    if (idx < 0) return;
    const removed = memories[idx];
    memories.splice(idx, 1);
    memEditing = memories.length ? memories[memories.length - 1].id : null;
    if (!persistMemory('memory-delete')) {
      memories.splice(Math.min(idx, memories.length), 0, removed);
      memEditing = removed.id; loadMemEditor(); paintMemoryList();
      toast('删除未保存：本机存储写入失败', 'err');
      return;
    }
    loadMemEditor(); paintMemoryList();
    toast('已删除记忆：' + removed.title, 'warn', {
      label: '撤销', fn: () => { memories.splice(Math.min(idx, memories.length), 0, removed); memEditing = removed.id; if (!persistMemory('memory-restore')) { toast('撤销未保存：本机存储写入失败', 'err'); loadMemEditor(); paintMemoryList(); return; } loadMemEditor(); paintMemoryList(); toast('已恢复记忆', 'ok'); }
    });
  }
  function agentMemLine(goal) {
    const g = String(goal || '');
    // 手动「注入 Agent 目标」会写入【记忆 · 标题】；自动注入跳过同一条，并把手动条目计入 6 条总预算。
    const manualCount = (g.match(/【记忆 · /g) || []).length;
    const limit = Math.max(0, 6 - manualCount);
    const rel = memories
      .filter((m) => !m.draft && m.body && m.autoInject !== false && (m.sid === activeSid || !m.sid))
      .filter((m) => !g || !g.includes('【记忆 · ' + (m.title || '') + '】'))
      .sort((a, b) => memUpdatedAt(b) - memUpdatedAt(a));   // 最近保存优先，避免旧条目占满 6 个名额
    return rel.length && limit ? '【记忆库 · 关联记忆】\n' + rel.slice(0, limit).map((m) => '- ' + m.title + '：' + truncStr(m.body, 600)).join('\n') + '\n' : '';
  }
  function agentMemTitles(goal) {
    const line = agentMemLine(goal);
    return line ? line.split('\n').slice(1).map((l) => l.replace(/^- /, '').split('：')[0].trim()).filter(Boolean) : [];
  }
  const memAutoOn = () => {
    const el = $('#memToggle');
    return el ? el.checked : store.get('memAuto', true);
  };
  function memVecReasonLabel(r) {
    const s = String(r || '');
    if (!s) return '';
    if (s === 'startup') return '启动';
    if (s === 'config') return '配置';
    if (s === 'memory-edit') return '编辑';
    if (s === 'memory-delete') return '删除';
    if (s === 'memory-restore') return '恢复';
    if (s.startsWith('write:')) return '写入';
    return s;
  }
  function paintMemVec() {
    const el = $('#memVecToggle'), mi = $('#memVecModel'), stEl = $('#memVecStatus');
    if (!el || !stEl) return;
    const cfg = memoryVecCfg();
    el.checked = cfg.enabled;
    if (mi && document.activeElement !== mi) mi.value = cfg.model;
    const st = memoryVector ? memoryVector.stats() : null;
    const when = st && st.last_sync_at ? ' · 最近 ' + new Date(st.last_sync_at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + (st.last_reason ? '（' + memVecReasonLabel(st.last_reason) + '）' : '') : '';
    stEl.textContent = !cfg.enabled ? '未启用' : (!st || !st.ready ? '索引加载中' : (st.count + ' 条 · ' + (st.backend === 'lancedb' ? 'LanceDB' : 'JSON') + ' · ' + st.model + when + (st.last_error ? ' · 回退关键词' : '')));
  }
  function applyMemVecCfg() {
    const enabled = !!($('#memVecToggle') && $('#memVecToggle').checked);
    const model = String(($('#memVecModel') && $('#memVecModel').value) || '').trim() || 'nomic-embed-text';
    store.set('memoryEmbed', Object.assign(memoryVecCfg(), { enabled, model }));
    if (memoryVector) memoryVector.reset('config').then(() => paintMemVec()).catch(() => paintMemVec());
    paintMemVec();
  }
  /* 按当前提问检索记忆：优先命中当前会话 + 全局；无命中时按 opts.fallback 决定是否回退到最近记忆。 */
  function memoryQueryLine(prompt, opts) {
    const o = opts || {};
    const g = String(prompt || '');
    const manualCount = (g.match(/【记忆 · /g) || []).length;
    const limit = Math.max(0, 6 - manualCount);
    if (!memoryIndex) {
      const line = agentMemLine(g);
      return { line, titles: agentMemTitles(g), mode: 'fallback' };
    }
    let res = memoryIndex.search(g, { limit: 24, scope: 'session', sid: activeSid, includeGlobal: true });
    let items = res.items.filter((m) => m.autoInject !== false && !g.includes('【记忆 · ' + (m.title || '') + '】'));
    let mode = 'search';
    if (!items.length && o.fallback) {
      res = memoryIndex.search('', { limit: 24, scope: 'session', sid: activeSid, includeGlobal: true });
      items = res.items.filter((m) => m.autoInject !== false && !g.includes('【记忆 · ' + (m.title || '') + '】'));
      mode = 'recent';
    }
    const use = limit ? items.slice(0, limit) : [];
    const line = use.length ? '【记忆库 · 关联记忆】\n' + use.map((m) => '- ' + m.title + '：' + truncStr(m.body, 600)).join('\n') + '\n' : '';
    return { line, titles: use.map((m) => m.title), mode };
  }
  async function memorySemanticLine(prompt, opts) {
    const o = opts || {}, g = String(prompt || '');
    const cfg = memoryVecCfg();
    if (!memoryVector || !memoryVector.ready || !cfg.enabled || !g.trim()) return memoryQueryLine(g, o);
    const manualCount = (g.match(/【记忆 · /g) || []).length;
    const limit = Math.max(0, 6 - manualCount);
    const scopeOpts = { limit: 24, scope: 'session', sid: activeSid, includeGlobal: true };
    const kw = memoryIndex ? memoryIndex.search(g, scopeOpts) : { items: [] };
    let vr = null;
    try { vr = await searchMemVec(g, scopeOpts, 'round-query'); } catch (_) { vr = null; }
    if (!vr || !vr.ok || !vr.items.length) return memoryQueryLine(g, o);
    const score = new Map(), recs = new Map();
    kw.items.forEach((m, i) => {
      recs.set(m.id, m);
      score.set(m.id, 0.5 * (1 - (i / Math.max(1, kw.items.length))));
    });
    vr.items.forEach((h) => {
      const m = h.record;
      recs.set(m.id, m);
      score.set(m.id, (score.get(m.id) || 0) + 0.5 * Math.max(0, h.score));
    });
    const list = [...recs.values()]
      .filter((m) => m.autoInject !== false && !g.includes('【记忆 · ' + (m.title || '') + '】'))
      .sort((a, b) => (score.get(b.id) - score.get(a.id)) || (memUpdatedAt(b) - memUpdatedAt(a)));
    const use = limit ? list.slice(0, limit) : [];
    if (!use.length) return memoryQueryLine(g, o);
    const line = '【记忆库 · 关联记忆】\n' + use.map((m) => '- ' + m.title + '：' + truncStr(m.body, 600)).join('\n') + '\n';
    return { line, titles: use.map((m) => m.title), mode: 'hybrid', total: list.length };
  }
  /* Agent/MCP 共用的记忆工具实现：关键词 + 可选向量混合；写入由调用方走批准闸门。
     ctx 来自主进程（单机游客恒 local）。向量不可用时自动退回关键词，不阻塞工具调用。 */
  async function memorySearchResult(args, defaults, ctx) {
    const a = args || {}, d = defaults || {};
    if (ctx && Array.isArray(ctx.scopes) && !ctx.scopes.includes('memory:read')) return { ok: false, code: 'forbidden', error: '当前令牌无 memory:read 权限' };
    const q = String(a.query == null ? '' : a.query).trim();
    const lim = Math.max(1, Math.min(20, Number(a.limit || d.limit || 8) || 8));
    const scope = String(a.scope || d.scope || 'current');
    const sid = a.sid != null ? String(a.sid) : (d.sid != null ? String(d.sid) : activeSid);
    const opts = { limit: lim, tags: Array.isArray(a.tags) ? a.tags : undefined };
    if (scope === 'all') { opts.scope = 'all'; }
    else if (scope === 'global') { opts.scope = 'global'; }
    else if (scope === 'session') { opts.scope = 'session'; opts.sid = sid; }
    else { opts.scope = 'session'; opts.sid = sid; opts.includeGlobal = true; } // current
    const aid = ctx && ctx.accountId ? String(ctx.accountId) : '';
    const pctx = memoryPolicyCtx(ctx || { tenantId: TENANT_ID, accountId: ACCOUNT_ID });
    const allowed = (m) => (typeof canReadMemory === 'function' ? canReadMemory(m, pctx) : (!aid || String((m && m.accountId) || 'local') === aid));
    const pool = memories.filter((m) => !m.draft && allowed(m));
    // 关键词候选：有 ctx 时只用当前账号的池，避免其他记录占 topK。
    const idx = aid ? new MemoryIndex(pool) : memoryIndex;
    const kw = idx ? idx.search(q, opts) : { total: 0, items: [] };
    const kwIds = new Set(), vecIds = new Set();
    const recs = new Map(), score = new Map();
    kw.items.filter(allowed).forEach((m, i) => {
      recs.set(m.id, m); kwIds.add(m.id);
      score.set(m.id, 0.5 * (1 - (i / Math.max(1, kw.items.length))));
    });
    const cfg = memoryVecCfg();
    let vector = { enabled: !!cfg.enabled, ready: !!(memoryVector && memoryVector.ready), used: false, backend: memoryVector ? memoryVector.backend : '', total: 0 };
    if (q && cfg.enabled && memoryVector && memoryVector.ready) {
      let vr = null;
      try { vr = await searchMemVec(q, Object.assign({}, opts, { limit: 20 }), 'memory-search'); } catch (e) { vector.error = (e && e.message) || String(e); }
      if (vr && vr.ok) {
        vector.total = vr.total || 0;
        vr.items.forEach((h) => {
          const m = h.record;
          if (!m || !allowed(m)) return;
          vector.used = true;
          recs.set(m.id, m); vecIds.add(m.id);
          score.set(m.id, (score.get(m.id) || 0) + 0.5 * Math.max(0, Number(h.score) || 0));
        });
      } else if (vr) vector.error = vr.error || vr.reason || '向量检索不可用';
    }
    const list = [...recs.values()]
      .sort((x, y) => (score.get(y.id) - score.get(x.id)) || (memUpdatedAt(y) - memUpdatedAt(x)))
      .slice(0, lim);
    const items = list.map((m) => ({
      id: m.id, title: m.title || '', body: String(m.body || '').slice(0, 800),
      tags: m.tags || [], sid: m.sid || '', ts: m.ts, updated_at: m.updatedAt,
      source: m.source, score: Number((score.get(m.id) || 0).toFixed(4)),
      match: (vecIds.has(m.id) ? (kwIds.has(m.id) ? 'hybrid' : 'vector') : 'keyword'),
      tenantId: m.tenantId || 'local', accountId: m.accountId || 'local', ownerId: m.ownerId || m.accountId || 'local',
      visibility: m.visibility || 'private', sharedWith: m.sharedWith || [], autoInject: m.autoInject !== false
    }));
    return {
      ok: true,
      context: ctx ? { tenantId: ctx.tenantId, accountId: ctx.accountId, tokenId: ctx.tokenId || null, source: ctx.source || 'ui' } : undefined,
      query: q, scope, mode: vector.used ? 'hybrid' : (q ? 'keyword' : 'recent'), vector,
      total: recs.size, returned: items.length, items
    };
  }
  async function memoryWriteResult(args, source, ctx) {
    const a = args || {};
    if (ctx && Array.isArray(ctx.scopes) && !ctx.scopes.includes('memory:write')) return { ok: false, code: 'forbidden', error: '当前令牌无 memory:write 权限' };
    const text = String(a.text == null ? '' : a.text).trim();
    if (!text) return { ok: false, error: '缺少 text 参数' };
    if (text.length > 8000) return { ok: false, error: 'text 过长（' + text.length + ' > 8000 字）' };
    const title = String(a.title == null ? '' : a.title).trim() || text.replace(/\s+/g, ' ').slice(0, 30);
    const tags = Array.isArray(a.tags) ? a.tags.map(String).filter(Boolean).slice(0, 10) : [];
    const scope = a.scope === 'session' ? 'session' : 'global';
    const sid = scope === 'session' ? String(a.sid || activeSid || '') : '';
    const now = Date.now();
    const m = memStamp({ id: 'm' + now + Math.random().toString(36).slice(2, 6), title, body: text, tags, sid, ts: now, updatedAt: now, source: source || 'agent' }, ctx);
    m.hash = memHash(m);
    if (typeof canWriteMemory === 'function' && !canWriteMemory(m, ctx || { tenantId: TENANT_ID, accountId: ACCOUNT_ID })) {
      return { ok: false, code: 'forbidden', error: '当前身份无权写入该记忆作用域' };
    }
    memories.push(m);
    if (!persistMemory('write:' + (source || 'agent'))) {
      memories.pop();
      return { ok: false, error: '本机存储写入失败（可能空间不足）' };
    }
    try { if (document.querySelector('#memList') && !document.querySelector('#memoryScrim').hidden) paintMemoryList(); } catch (_) {}
    // 写入已落库；向量同步最多等待 12s，超时仍返回成功并标记 pending，不阻塞 MCP/Agent。
    const vector = memVecSummary(await awaitMemVec(12000));
    return { ok: true, id: m.id, title: m.title, tags: m.tags, sid: m.sid, scope, tenantId: m.tenantId, accountId: m.accountId, ownerId: m.ownerId, total: memories.filter((x) => !x.draft).length, vector };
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
  (function initMemAuto() {
    const el = $('#memToggle');
    if (!el) return;
    el.checked = store.get('memAuto', true);
    el.addEventListener('change', () => store.set('memAuto', el.checked));
  })();
  (function initMemVec() {
    const t = $('#memVecToggle'), m = $('#memVecModel');
    if (t) t.addEventListener('change', applyMemVecCfg);
    if (m) m.addEventListener('change', applyMemVecCfg);
    paintMemVec();
  })();
  $('#memoryBtn').addEventListener('click', openMemory);
  $('#agMemory').addEventListener('click', openMemory);
  $('#memoryClose').addEventListener('click', () => { $('#memoryScrim').hidden = true; pruneMemDrafts(); });
  $('#memoryScrim').addEventListener('click', (e) => { if (e.target === e.currentTarget) { $('#memoryScrim').hidden = true; pruneMemDrafts(); } });
  $('#memSearch').addEventListener('input', paintMemoryList);
  $('#memNew').addEventListener('click', memNew);
  $('#memAutoAllToggle').addEventListener('change', (e) => { setMemAuto(true, e.target.checked); paintMemAutoBulk(); });
  $('#memSave').addEventListener('click', memSave);
  $('#memDelete').addEventListener('click', memDelete);
  $('#memInject').addEventListener('click', memInject);
  $('#memExportJson').addEventListener('click', () => memExport('json'));
  $('#memExportMd').addEventListener('click', () => memExport('md'));
  $('#memImportBtn').addEventListener('click', () => $('#memImportFile').click());
  $('#memImportFile').addEventListener('change', (e) => { memImportFile(e.target.files && e.target.files[0]); e.target.value = ''; });
  $('#memTidy').addEventListener('click', () => tidyMemories());
  $('#memCopy').addEventListener('click', async () => {
    const m = memories.find((x) => x.id === memEditing);
    if (!m) return;
    try { await navigator.clipboard.writeText((m.title ? m.title + '\n' : '') + m.body); toast('记忆已复制', 'ok'); }
    catch (_) { toast('复制失败：系统剪贴板被占用', 'warn'); }
  });
  $('#memList').addEventListener('click', (e) => {
    const auto = e.target.closest('[data-memauto]');
    if (auto) {
      e.preventDefault(); e.stopPropagation();
      const m = memories.find((x) => x.id === auto.dataset.memauto);
      if (m) setMemAuto([m.id], m.autoInject === false);
      return;
    }
    const it = e.target.closest('[data-mem]');
    if (it) { memEditing = it.dataset.mem; loadMemEditor(); paintMemoryList(); }
  });

  /* ---------------- 会话关联二级界面事件 ---------------- */
  (function bindInit() {
    $('#sessBindBtn').addEventListener('click', () => openBind(activeSid));
    $('#agBind').addEventListener('click', () => openBind(activeSid, $('#agBrain').value));
    $('#bindClose').addEventListener('click', () => bindDockShow(false));
    /* 边界条：收起时点箭头展开；展开后点箭头收起，左右拖动调宽（与鼠标同向） */
    (function bindDockResize() {
      const dock = $('#bindScrim'), edge = $('#bindEdge');
      const saved = Number(store.get('bindDockW', 0));
      if (saved >= 340) dock.style.setProperty('--bind-w', saved + 'px');
      let dragging = false, moved = false, suppress = false, sx = 0, sw = 0;
      const clamp = (w) => Math.min(Math.max(w, 340), Math.min(760, Math.round(innerWidth * .62)));
      edge.addEventListener('pointerdown', (e) => {
        if (dock.hidden) return;
        dragging = true; moved = false; sx = e.clientX; sw = dock.getBoundingClientRect().width;
        edge.setPointerCapture(e.pointerId); document.body.classList.add('bind-resizing');
      });
      edge.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const dx = e.clientX - sx;
        if (Math.abs(dx) > 2) moved = true;
        if (moved) dock.style.setProperty('--bind-w', clamp(sw + dx) + 'px');
      });
      const stop = () => {
        if (!dragging) return;
        dragging = false; document.body.classList.remove('bind-resizing');
        if (moved) { suppress = true; store.set('bindDockW', Math.round(dock.getBoundingClientRect().width)); }
      };
      edge.addEventListener('pointerup', stop);
      edge.addEventListener('pointercancel', stop);
      edge.addEventListener('click', () => {
        if (suppress) { suppress = false; return; }
        if (dock.hidden) openBind(activeSid); else bindDockShow(false);
      });
    })();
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
    $('#bindAllBtn').addEventListener('click', () => bindAllCurrent(bindState.sid));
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
        bindDockShow(false);
        openRelay(); await relayScrape();
      }
    });
  })();

  /* Esc 关闭最上层弹窗（记忆库关闭时清理空草稿） */
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    for (const id of ['#bindScrim', '#memoryScrim', '#sessionScrim', '#relayScrim', '#linkScrim', '#clearScrim', '#govScrim']) {
      const s = $(id);
      if (s && !s.hidden) { if (id === '#bindScrim') bindDockShow(false); else s.hidden = true; if (id === '#memoryScrim') pruneMemDrafts(); return; }
    }
  });

