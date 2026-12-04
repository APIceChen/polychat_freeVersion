/* 聚言 PolyChat — 治理看板（FR-5）：三桶账本（只记账不封顶）+ 供给缓存/排队 + 站点健康/降权 + 封禁复盘（FR-2a 展示层）
 * classic script：与其余 src/*.js 共享全局词法作用域；数据全部来自本机 store / 主进程 status，零网络。 */
'use strict';
  const GOV_BUCKETS = { manual: 'ui', supply: 'ext', 'mcp:aggregate': 'ext', 'mcp:image': 'ext', hx: 'plan', agent: 'plan' };
  function govBucketOf(src) { return GOV_BUCKETS[src] || 'plan'; }
  function govBuckets() {
    const calls = store.get('banCalls', []) || [];
    const out = { ui: 0, ext: 0, plan: 0, total: calls.length, by_src: {} };
    for (const c of calls) { out[govBucketOf(c.src)]++; out.by_src[c.src] = (out.by_src[c.src] || 0) + 1; }
    return out;
  }
  async function govSnapshot() {
    const st = await window.polychat.mcpStatus().catch(() => ({}));
    const sites = (typeof mcpSiteStatus === 'function') ? mcpSiteStatus() : { sites: [] };
    return {
      buckets: govBuckets(),
      paceCap: paceCap(),
      supplyStats: st.supply_stats || null,
      supplyDaily: store.get('supplyDaily', null),
      mcp: { enabled: !!st.enabled, supply: !!st.supply, running: !!st.running, port: st.port || 0 },
      sites: sites.sites || [],
      banLog: (store.get('banLog', []) || []).slice().reverse()
    };
  }
  function govPct(hit, miss) { const n = hit + miss; return n ? Math.round(hit * 100 / n) : 0; }
  function paintGov(snap) {
    const b = snap.buckets;
    const set = (id, v) => { const el = $(id); if (el) el.textContent = String(v); };
    set('#govUi', b.ui); set('#govExt', b.ext); set('#govPlan', b.plan); set('#govTotal', b.total);
    const sup = snap.supplyStats;
    const daily = snap.supplyDaily && snap.supplyDaily.n != null ? snap.supplyDaily.n : 0;
    const capTxt = snap.paceCap == null ? '不封顶' : ('上限 ' + snap.paceCap);
    const sdCap = (() => { const c = store.get('supplyCap', null); return (typeof c === 'number' && c >= 0) ? ('上限 ' + c) : '不封顶'; })();
    const supEl = $('#govSupply');
    if (supEl) {
      supEl.textContent = !snap.mcp.supply
        ? '供给端点未开启（开启后此处显示命中率/排队/缓存）'
        : ('MISS ' + sup.miss + ' · HIT ' + sup.hit + ' · 命中率 ' + govPct(sup.hit, sup.miss) + '%' +
          ' · 排队均值 ' + sup.queue_avg_ms + 'ms / 峰值 ' + sup.queue_max_ms + 'ms' +
          ' · 缓存 ' + sup.cache_size + ' 条（TTL ' + Math.round((sup.cache_ttl_ms || 0) / 3600000) + 'h）' +
          ' · 今日供给 ' + daily + ' 次（' + sdCap + '）');
    }
    const note = $('#govPaceNote');
    if (note) note.textContent = '节奏闸：' + capTxt + '（pc.paceDailyCap，默认不封死）· 三桶只记账不设硬上限（#36 决议）';
    // 站点健康表
    const box = $('#govHealth');
    if (box) {
      box.innerHTML = snap.sites.map((s) => {
        const h = s.health || { fail: 0 };
        const chips = [];
        chips.push(s.joined ? '<span class="pill info">参与</span>' : '<span class="pill idle">未参与</span>');
        chips.push(s.ready ? '<span class="pill ok">就绪</span>' : (s.connected ? '<span class="pill warn">连接中</span>' : '<span class="pill idle">未连接</span>'));
        if (s.restricted) chips.push('<span class="pill warn" title="' + esc(s.restricted.hit || '') + '">受限至 ' + fmtTime(s.restricted.until || 0) + '</span>');
        if (h.down_until) chips.push('<span class="pill warn">降权至 ' + fmtTime(h.down_until) + '</span>');
        else if (h.fail) chips.push('<span class="pill warn">连续失败 ' + h.fail + '</span>');
        const paceTxt = '今日自动轮 ' + (s.pace_used || 0) + (snap.paceCap == null ? ' / 不封顶' : ' / ' + snap.paceCap);
        return '<div class="gov-site"><b>' + esc(s.name) + '</b><span class="mono">' + esc(s.pid) + '</span>' +
          '<span class="gov-chips">' + chips.join('') + '</span><span class="gov-pace mono">' + paceTxt + '</span>' +
          (h.last_error ? '<span class="gov-err mono" title="' + esc(h.last_error) + '">' + esc(truncStr(h.last_error, 60)) + '</span>' : '') +
          '</div>';
      }).join('');
    }
    // 封禁复盘（FR-2a）
    const bans = $('#govBans');
    const bn = $('#govBanNote');
    if (bn) bn.textContent = '共 ' + snap.banLog.length + ' 起 · 命中即自动落盘前 24h 调用画像';
    if (bans) {
      bans.innerHTML = snap.banLog.length ? snap.banLog.map((ev, i) => {
        const pf = ev.profile || {};
        const srcTxt = Object.entries(pf.by_src || {}).map(([k, v]) => k + '×' + v).join('、') || '—';
        const siteTxt = Object.entries(pf.by_site || {}).map(([k, v]) => k + '×' + v).join('、') || '—';
        const fps = (pf.fingerprints || []).slice(-5).join('\n') || '—';
        return '<details class="gov-ban" style="--i:' + i + '">' +
          '<summary><span class="mono">' + fmtTime(ev.ts) + '</span><b>' + esc(ev.pid) + '</b>' +
          '<span>' + esc(truncStr(ev.hit || '禁言命中', 60)) + '</span>' +
          (ev.until ? '<span class="pill warn">解禁 ' + fmtTime(ev.until) + '</span>' : '') + '</summary>' +
          '<pre class="mono gov-ban-pre">' +
          '24h 调用 ' + (pf.total_all || 0) + ' 次（本站 ' + (pf.total_site || 0) + '）\n' +
          '来源桶：' + srcTxt + '\n站点分布：' + siteTxt + '\n' +
          '相邻间隔：中位 ' + (pf.gap_med_s != null ? pf.gap_med_s + 's' : '—') + ' / 最小 ' + (pf.gap_min_s != null ? pf.gap_min_s + 's' : '—') + '\n' +
          '请求指纹（末 5）：\n' + esc(fps) + '\n' +
          '画像文件：' + esc(ev.file || '（未落盘）') + '</pre>' +
          '<div class="gov-ban-acts"><button class="btn ghost small" data-govcopy="' + esc(ev.file || '') + '">复制画像路径</button></div>' +
          '</details>';
      }).join('') : '<p class="sess-none">暂无封禁记录（真正命中禁言横幅时自动生成画像并落盘 docs/ban-forensics/）</p>';
    }
  }
  async function refreshGov() { const s = await govSnapshot(); paintGov(s); return s; }
  $('#govBtn').addEventListener('click', () => { $('#govScrim').hidden = false; refreshGov(); });
  $('#govClose').addEventListener('click', () => { $('#govScrim').hidden = true; });
  $('#govScrim').addEventListener('click', (e) => { if (e.target === e.currentTarget) $('#govScrim').hidden = true; });
  $('#govRefresh').addEventListener('click', refreshGov);
  $('#govBans').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-govcopy]');
    if (!b || !b.dataset.govcopy) return;
    try { await window.polychat.clipboardWrite(b.dataset.govcopy); toast('画像路径已复制', 'ok'); }
    catch (_) { toast('复制失败：系统剪贴板被占用', 'warn'); }
  });
  /* 迟到补挂调试面（轮询兜底，同 mcp-bridge/backend：app.js 的 PolyChatDebug 可能晚于本文件宏任务） */
  const GOV_DEBUG = { govBuckets, govBucketOf, govSnapshot, refreshGov };
  let govAugN = 0;
  const govAugIv = setInterval(() => {
    if (window.PolyChatDebug) { Object.assign(window.PolyChatDebug, GOV_DEBUG); clearInterval(govAugIv); }
    else if (++govAugN > 60) clearInterval(govAugIv);
  }, 100);
