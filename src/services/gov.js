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
  /* 本地聚合/Harness 的会话上下文摘要：身份是左侧会话 s...，站点侧是 bindings 里的 cid。
     只读派生，不新增账本；/v1 的 ps... 账本仍由主进程 supply_stats 提供。 */
  function govLocalSummary() {
    const list = Array.isArray(sessions) ? sessions : [];
    const cur = list.find((x) => x.id === activeSid) || list[0] || {};
    const rounds = (cur && cur.id === activeSid) ? history : ((cur && cur.rounds) || []);
    const binds = (cur.bindings || []).filter((b) => b && b.pid)
      .map((b) => ({ pid: b.pid, cid: b.cid || '', bad: !!b.bad }));
    const recent = rounds.slice(-6).reverse().map((r) => ({
      ts: r.ts || '', ctx: !!r.ctx, hx: !!r.hx,
      hxSteps: r.hx ? Object.keys(r.hx).reduce((n, pid) => n + ((r.hx[pid] || []).length), 0) : 0,
      sites: Object.keys(r.replies || {}).map((pid) => ({
        pid, local: govIsLocalCall(pid), cid: pid === 'brain' ? '' : (((binds.find((b) => b.pid === pid) || {}).cid) || '')
      }))
    }));
    return {
      sid: cur.id || '', name: cur.name || '', rounds: rounds.length, sessions: list.length,
      bindings: binds, share: rounds.filter((r) => r && r.ctx).length, recent
    };
  }
  function govRounds() {
    const list = Array.isArray(sessions) ? sessions : [];
    if (!list.length) return Array.isArray(history) ? history : [];
    const out = [];
    list.forEach((s) => out.push(...((s.id === activeSid ? history : s.rounds) || [])));
    return out;
  }
  async function govSnapshot() {
    const st = await window.polychat.mcpStatus().catch(() => ({}));
    const sites = (typeof mcpSiteStatus === 'function') ? mcpSiteStatus() : { sites: [] };
    return {
      buckets: govBuckets(),
      bill: govBillOf(govRounds(), govRange),
      paceCap: paceCap(),
      local: govLocalSummary(),
      supplyStats: st.supply_stats || null,
      supplyDaily: store.get('supplyDaily', null),
      mcp: { enabled: !!st.enabled, supply: !!st.supply, running: !!st.running, port: st.port || 0 },
      sites: sites.sites || [],
      banLog: (store.get('banLog', []) || []).slice().reverse()
    };
  }
  function govPct(hit, miss) { const n = hit + miss; return n ? Math.round(hit * 100 / n) : 0; }
  const GOVI = {
    check: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M3.2 8.4 6.3 11.4 12.8 4.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    cross: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    gauge: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M2.6 11.8a6 6 0 1 1 10.8 0" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M8 11.5 10.6 6.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    clock: '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.8V8l2.2 1.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
    db: '<svg viewBox="0 0 16 16" width="14" height="14"><ellipse cx="8" cy="4" rx="5" ry="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M3 4v4c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8v4c0 1.1 2.2 2 5 2s5-.9 5-2V8" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
    cal: '<svg viewBox="0 0 16 16" width="14" height="14"><rect x="2.4" y="3.2" width="11.2" height="10.2" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2.4 6.4h11.2M5.4 2v2.4M10.6 2v2.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
    reuse: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M3 6.5A5.2 5.2 0 0 1 12.7 5M13 9.5A5.2 5.2 0 0 1 3.3 11" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M12.9 2.6v2.9h-2.9M3.1 13.4v-2.9h2.9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    link: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M6.6 9.4 9.4 6.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M7.5 4.9 8.9 3.5a2.4 2.4 0 0 1 3.4 3.4L10.9 8.3M8.5 11.1 7.1 12.5a2.4 2.4 0 0 1-3.4-3.4L5.1 7.7" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
    alert: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M8 2.2 14 13H2L8 2.2Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6v3.2M8 11.4v.1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    users: '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="6" cy="5.6" r="2.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2.4 12.8c.4-2.2 1.9-3.3 3.6-3.3s3.2 1.1 3.6 3.3M11 4.4a1.8 1.8 0 0 1 0 3.5M12.2 12.8c-.2-1.7-1-2.7-2.2-3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
    shield: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M8 1.8 13 4v4c0 3-2 4.9-5 5.9-3-1-5-2.9-5-5.9V4L8 1.8Z" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>'
  };
  function govMetric(o) {
    const cls = o.warn ? ' warn' : (o.bad ? ' bad' : '');
    return '<div class="gov-metric' + cls + '" title="' + esc(o.tip || o.label) + '">' +
      '<span class="gov-mico">' + (o.icon || GOVI.gauge) + '</span>' +
      '<span class="gov-mk">' + esc(o.label) + '</span>' +
      '<b class="gov-mv">' + esc(String(o.value)) + '</b>' +
      (o.sub ? '<span class="gov-msub">' + esc(o.sub) + '</span>' : '') + '</div>';
  }
  function paintGov(snap) {
    const b = snap.buckets;
    const set = (id, v) => { const el = $(id); if (el) el.textContent = String(v); };
    set('#govUi', b.ui); set('#govExt', b.ext); set('#govPlan', b.plan); set('#govTotal', b.total);
    const bill = snap.bill || { web: 0, local: 0, saved: 0, localTokens: 0, bySite: [] };
    const billEl = $('#govBill');
    if (billEl) {
      const rows = (bill.bySite || []).map((s) => { const p = provOf(s.pid); return Object.assign({}, s, { name: p ? p.name : s.pid, mark: p ? pavatarHtml(p, 'sm') : '' }); });
      billEl.innerHTML = '<div class="gov-metrics">' + [
        govMetric({ icon: GOVI.users, label: '网页', value: bill.web }),
        govMetric({ icon: GOVI.db, label: '本地', value: bill.local }),
        govMetric({ icon: GOVI.check, label: '节省', value: govYuan(bill.fee) })
      ].join('') + '</div>' + (govChart(rows) || '<p class="gov-trace-empty">无记录</p>');
    }
    $$('#govRange button').forEach((btn) => btn.classList.toggle('on', btn.dataset.govrange === govRange));
    const sup = snap.supplyStats || { hit: 0, miss: 0, cache_size: 0, queue_avg_ms: 0, queue_max_ms: 0 };
    const daily = snap.supplyDaily && snap.supplyDaily.n != null ? snap.supplyDaily.n : 0;
    const capTxt = snap.paceCap == null ? '不封顶' : ('上限 ' + snap.paceCap);
    const sdCap = (() => { const c = store.get('supplyCap', null); return (typeof c === 'number' && c >= 0) ? ('上限 ' + c) : '不封顶'; })();
    const supEl = $('#govSupply');
    if (supEl) {
      supEl.innerHTML = !snap.mcp.supply
        ? '<div class="gov-empty">' + GOVI.db + '<div><b>未开启</b></div><span class="flex-sp"></span><button class="btn ghost small" data-govgo="svc">开启</button></div>'
        : [
          govMetric({ icon: GOVI.check, label: 'HIT', value: sup.hit, tip: '同一完整请求在缓存有效期内直接返回的次数，不占用站点。' }),
          govMetric({ icon: GOVI.cross, label: 'MISS', value: sup.miss, tip: '缓存未命中、需要实际调用站点的次数。' }),
          govMetric({ icon: GOVI.gauge, label: '命中率', value: govPct(sup.hit, sup.miss) + '%', tip: 'HIT / (HIT + MISS)。命中越高，站点占用越少。' }),
          govMetric({ icon: GOVI.clock, label: '排队均值', value: sup.queue_avg_ms + 'ms', sub: '峰值 ' + sup.queue_max_ms + 'ms', tip: '等准入的时长：并发上限、站点占用或人工让行都会排队。' }),
          govMetric({ icon: GOVI.db, label: '缓存', value: sup.cache_size + ' 条', sub: 'TTL ' + Math.round((sup.cache_ttl_ms || 0) / 3600000) + 'h', tip: '当前内存缓存条数；重启主进程后清零。' }),
          govMetric({ icon: GOVI.cal, label: '今日供给', value: daily + ' 次', sub: sdCap, tip: '今日 /v1 实际供给次数；受 pc.supplyCap 约束，默认不封顶。' })
        ].join('');
    }
    // 本地聚合 / Harness：左侧会话 + 站点 cid（只读派生）
    const lc = snap.local || { recent: [] };
    const lcEl = $('#govCtxLocal');
    if (lcEl) {
      if (!lc.sid) {
        lcEl.innerHTML = '<div class="gov-empty">' + GOVI.users + '<div><b>暂无会话</b></div></div>';
      } else {
        const binds = (lc.bindings || []).map((bb) => {
          const p = provOf(bb.pid);
          return '<span class="gov-bind-chip' + (bb.bad ? ' stale' : '') + '" title="' + esc(bb.cid || '') + '">' +
            '<i></i><b>' + esc(p ? p.name : bb.pid) + '</b><span class="mono">' + esc(String(bb.cid || '').slice(0, 8) || '未关联') + '</span>' +
            (bb.bad ? '<span class="pill warn">失效</span>' : '') + '</span>';
        }).join('') || '<span class="gov-trace-empty">未关联</span>';
        lcEl.innerHTML =
          '<div class="gov-local-head"><span class="gov-local-avatar">会</span>' +
          '<div class="gov-local-id"><b>' + esc(lc.name || lc.sid) + '</b><code class="mono">' + esc(lc.sid) + '</code></div>' +
          '<span class="pill info">当前会话</span></div>' +
          '<div class="gov-metrics">' +
          govMetric({ icon: GOVI.gauge, label: '轮数', value: lc.rounds + ' 轮', tip: '当前左侧会话的本地轮数。' }) +
          govMetric({ icon: GOVI.users, label: '会话', value: '共 ' + lc.sessions + ' 条', tip: '左侧会话栏的本地会话总数。' }) +
          govMetric({ icon: GOVI.reuse, label: '共享上下文', value: (lc.rounds ? lc.share + '/' + lc.rounds : '尚无发送'), tip: '开启「共享上下文」的轮次 / 总轮次。' }) +
          govMetric({ icon: GOVI.link, label: '站点关联', value: (lc.bindings || []).length + ' 条', tip: '当前会话已关联的网页侧会话数，每站可多条。' }) +
          '</div><div class="gov-bind-chips">' + binds + '</div>';
      }
    }
    const lrec = $('#govLocalRecent');
    if (lrec) {
      const rows = lc.recent || [];
      lrec.innerHTML = rows.length
        ? '<div class="gov-lrow local gov-lhead"><span>时间</span><span>站点 / cid</span><span>上下文</span><span>Harness</span></div>' +
          rows.map((r) => {
            const sites = (r.sites || []).map((s) => {
              const p = provOf(s.pid);
              return esc(p ? p.name : s.pid) + (s.local ? ' 本地' : ' 网页') + (s.cid ? ' ' + esc(String(s.cid).slice(0, 7)) : (s.local ? '' : ' 未关联'));
            }).join(' · ') || '—';
            return '<div class="gov-lrow local" title="' + esc((r.ts || '') + ' · ' + (lc.name || lc.sid)) + '">' +
              '<span class="mono">' + esc(r.ts || '') + '</span><span>' + sites + '</span>' +
              '<span>' + (r.ctx ? '共享' : '<span class="dim">不共享</span>') + '</span>' +
              '<span>' + (r.hx ? 'Harness ' + r.hxSteps + ' 步' : '<span class="dim">—</span>') + '</span></div>';
          }).join('')
        : '<div class="gov-trace-empty">无记录</div>';
    }
    // 031：/v1 供给的会话身份与截断监测
    const ctx = (sup && sup.ctx) || {};
    const ctxEl = $('#govCtx');
    if (ctxEl) {
      const noHdrPct = ctx.total ? Math.round((ctx.no_header || 0) * 100 / ctx.total) : 0;
      ctxEl.innerHTML = !snap.mcp.supply
        ? '<div class="gov-empty">' + GOVI.reuse + '<div><b>未开启</b></div><span class="flex-sp"></span><button class="btn ghost small" data-govgo="svc">开启</button></div>'
        : !ctx.total
          ? '<div class="gov-empty">' + GOVI.reuse + '<div><b>无记录</b></div></div>'
          : [
            govMetric({ icon: GOVI.reuse, label: '复用会话', value: ctx.reuse || 0, tip: '沿用同一站点会话，仅增量发送新 user。' }),
            govMetric({ icon: GOVI.cross, label: '新建会话', value: ctx.fresh || 0, tip: '因新会话、话术分叉、cid 变化或 Web 侧落后而重开站点会话，并重发上下文。' }),
            govMetric({ icon: GOVI.db, label: '缓存命中', value: ctx.cache || 0, tip: '供给缓存直接返回，不占用站点。' }),
            govMetric({ icon: GOVI.link, label: '无会话头', value: noHdrPct + '%', sub: (ctx.no_header || 0) + '/' + (ctx.total || 0), tip: '未回传 X-Polychat-Session 的请求占比；靠指纹/话术前缀归并。', warn: noHdrPct >= 50 }),
            govMetric({ icon: GOVI.alert, label: '提示词截断', value: ctx.prompt_trunc || 0, tip: '为控制预算而截断请求的次数。', warn: (ctx.prompt_trunc || 0) > 0 }),
            govMetric({ icon: GOVI.clock, label: '回复不完整', value: ctx.timeout_partial || 0, tip: '超时后只拿到部分回复的次数。', warn: (ctx.timeout_partial || 0) > 0 }),
            govMetric({ icon: GOVI.link, label: 'cid 缺失/变化', value: (ctx.cid_missing || 0) + ' / ' + (ctx.cid_changed || 0), tip: '站点侧会话 ID 缺失或中途变化的次数；变化会触发重建。', warn: (ctx.cid_missing || 0) + (ctx.cid_changed || 0) > 0 }),
            govMetric({ icon: GOVI.alert, label: 'gap 重建', value: ctx.gap || 0, tip: '缓存或换站导致 Web 侧落后多轮，需要重发上下文的次数。', warn: (ctx.gap || 0) > 0 }),
            govMetric({ icon: GOVI.cal, label: '收尾后增长', value: ctx.late_growth || 0, tip: '判定完成后 800ms 复核仍在变长的次数。' })
          ].join('');
    }
    const recentEl = $('#govCtxRecent');
    if (recentEl) {
      const rec = (ctx.recent || []);
      recentEl.innerHTML = rec.length
        ? '<div class="gov-lrow supply gov-lhead"><span>时间</span><span>站点</span><span>决策 / 标记</span><span>ps / cid</span><span>耗时</span></div>' +
          rec.map((r) => {
            const flags = (r.flags || []).map((ff) => '<span class="ctx-flag">' + esc(ff) + '</span>').join(' ');
            const sess = (r.session ? esc(r.session) : '—') + (r.cid ? ' · ' + esc(String(r.cid).slice(0, 7)) : '');
            return '<div class="gov-lrow supply" title="trace ' + esc(r.trace || '') + ' · ' + esc(r.header ? 'header' : (r.source || '')) + '">' +
              '<span class="mono">' + fmtTime(r.ts) + '</span><span>' + esc(r.site || '') + '</span>' +
              '<span>' + esc((r.mode || '') + '/' + (r.reason || '')) + (flags ? ' ' + flags : '') + '</span>' +
              '<span class="mono">' + sess + '</span><span class="mono">' + Math.round(Number(r.ms) || 0) + 'ms</span></div>';
          }).join('')
        : '<div class="gov-trace-empty">无记录</div>';
    }
    const note = $('#govPaceNote');
    if (note) note.textContent = '节奏闸：' + capTxt;
    // 站点健康表
    const box = $('#govHealth');
    if (box) {
      box.innerHTML = '<div class="gov-thead"><span>站点</span><span>连接 / 健康</span><span>今日自动轮</span></div>' + snap.sites.map((s) => {
        const h = s.health || { fail: 0 };
        const chips = [];
        chips.push(s.joined ? '<span class="pill info">参与</span>' : '<span class="pill idle">未参与</span>');
        chips.push(s.ready ? '<span class="pill ok">就绪</span>' : (s.connected ? '<span class="pill warn">连接中</span>' : '<span class="pill idle">未连接</span>'));
        if (s.restricted) chips.push('<span class="pill warn" data-tip="' + esc(s.restricted.hit || '受限') + '">受限</span>');
        if (h.down_until) chips.push('<span class="pill warn" data-tip="连续失败 ' + (h.fail || 0) + ' 次，降权至 ' + fmtTime(h.down_until) + '">降权</span>');
        else if (h.fail) chips.push('<span class="pill warn" data-tip="连续失败 ' + h.fail + ' 次">失败 ' + h.fail + '</span>');
        if (h.last_error) {
          const short = h.last_error.indexOf('未登录') === 0 ? '未登录' : '异常';
          chips.push('<span class="pill warn" data-tip="' + esc(h.last_error) + '">' + short + '</span>');
        }
        const p = provOf(s.pid);
        const paceTxt = (s.pace_used || 0) + (snap.paceCap == null ? ' / 不封顶' : ' / ' + snap.paceCap);
        return '<div class="gov-site"><span class="gov-brand">' + (p ? pavatarHtml(p, 'sm') : '') + '<b>' + esc(s.name) + '</b></span><span class="mono">' + esc(s.pid) + '</span>' +
          '<span class="gov-chips">' + chips.join('') + '</span><span class="gov-pace mono">' + paceTxt + '</span></div>';
      }).join('');
    }
    // 封禁复盘（FR-2a）
    const bans = $('#govBans');
    const bn = $('#govBanNote');
    if (bn) bn.textContent = snap.banLog.length + ' 起';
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
          '调用 ' + (pf.total_all || 0) + '（本站 ' + (pf.total_site || 0) + '）\n' +
          '来源桶：' + srcTxt + '\n站点：' + siteTxt + '\n' +
          '间隔：' + (pf.gap_med_s != null ? pf.gap_med_s + 's' : '—') + ' / ' + (pf.gap_min_s != null ? pf.gap_min_s + 's' : '—') + '\n' +
          '请求指纹：\n' + esc(fps) + '</pre>' +
          (ev.file ? '<div class="gov-ban-acts"><button class="btn ghost small" data-govcopy="' + esc(ev.file || '') + '">复制</button></div>' : '') +
          '</details>';
      }).join('') : '<p class="sess-none">无记录</p>';
    }
  }
  let govRange = 'all';
  async function refreshGov() { const s = await govSnapshot(); paintGov(s); return s; }
  $('#govRange').addEventListener('click', (e) => {
    const b = e.target.closest('[data-govrange]');
    if (!b || b.dataset.govrange === govRange) return;
    govRange = b.dataset.govrange;
    refreshGov();
  });
  $('#govBtn').addEventListener('click', () => { $('#govScrim').hidden = false; refreshGov(); });
  $('#govClose').addEventListener('click', () => { $('#govScrim').hidden = true; });
  $('#govScrim').addEventListener('click', (e) => { if (e.target === e.currentTarget) $('#govScrim').hidden = true; });
  $('#govRefresh').addEventListener('click', refreshGov);
  /* 供给未开启时的引导：直接打开账号与同步的本机服务卡 */
  $('#govSupply').addEventListener('click', (e) => {
    const b = e.target.closest('[data-govgo]'); if (!b) return;
    $('#govScrim').hidden = true;
    $('#acctScrim').hidden = false;
    if (typeof openAcctCard === 'function') openAcctCard(b.dataset.govgo);
  });
  $('#govCtx').addEventListener('click', (e) => {
    const b = e.target.closest('[data-govgo]'); if (!b) return;
    $('#govScrim').hidden = true;
    $('#acctScrim').hidden = false;
    if (typeof openAcctCard === 'function') openAcctCard(b.dataset.govgo);
  });
  /* 关联面板与左侧会话同级：先收起看板，再在同屏布局中打开 */
  $('#govBind').addEventListener('click', () => { $('#govScrim').hidden = true; openBind(activeSid); });
  $('#govOpenBinds').addEventListener('click', () => { $('#govScrim').hidden = true; openBoundWindows(activeSid); });
  $('#govBans').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-govcopy]');
    if (!b || !b.dataset.govcopy) return;
    try { await window.polychat.clipboardWrite(b.dataset.govcopy); toast('画像路径已复制', 'ok'); }
    catch (_) { toast('复制失败：系统剪贴板被占用', 'warn'); }
  });
  /* 迟到补挂调试面（轮询兜底，同 mcp-bridge/backend：app.js 的 PolyChatDebug 可能晚于本文件宏任务） */
  const GOV_DEBUG = { govBuckets, govBucketOf, govBillOf, govEstTokens, govSnapshot, refreshGov };
  let govAugN = 0;
  const govAugIv = setInterval(() => {
    if (window.PolyChatDebug) { Object.assign(window.PolyChatDebug, GOV_DEBUG); clearInterval(govAugIv); }
    else if (++govAugN > 60) clearInterval(govAugIv);
  }, 100);
