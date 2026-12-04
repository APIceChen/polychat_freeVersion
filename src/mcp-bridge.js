/* 聚言 PolyChat — MCP 生态桥接（FR-1 / todo-001）：主进程 MCP 服务的工具在渲染进程执行 *
 * webview 只活在渲染进程，故 HTTP/鉴权留在主进程、这里做「任务→站点池」的实际调度。
 * 复用 runProvider 的隐形轮次（round 不进 history、cardRefs 缺失时 UI 刷新自然 no-op），
 * 与人工发送共用全局 sending 闸门（交互优先：MCP 排队上限 120s）。
 * classic script：与 core/lifecycle/harness 共享全局词法作用域，加载序在 account.js 后、app.js 前。 */
'use strict';

  const MCP_QUEUE_MS = 120000;         // 排队等交互让路的上限（治理语义：交互优先）
  const MCP_QUESTION_MAX = 4000;

  function mcpClampTimeout(v, dflt) {
    const n = Number(v);
    return Math.min(Math.max(Number.isFinite(n) && n > 0 ? n : dflt, 15000), 600000);
  }
  function mcpNewRound(prompt) {
    return { id: 'mcp' + (++roundSeq), ts: Date.now(), prompt, atts: [], ctx: '', replies: {}, mcp: true };
  }
  /* 取发送权：sending 是聚合台全局互斥位（人工轮与 MCP 轮共用）。拿到后置回 true。 */
  async function mcpAcquire() {
    const t0 = Date.now();
    while (sending && Date.now() - t0 < MCP_QUEUE_MS) await sleep(1000);
    if (sending) return { ok: false, error: '排队 ' + Math.round(MCP_QUEUE_MS / 1000) + 's 后聚合台仍被人工发送占用（交互优先策略），请稍后重试' };
    sending = true;
    return { ok: true, queued_ms: Date.now() - t0 };
  }

  /* ---------------- 工具 1：site_status ---------------- */
  function mcpSiteStatus() {
    const sites = [];
    let readyCount = 0;
    for (const p of PROVIDERS) {
      const rt = RT[p.id] || {};
      const rst = restrictOf(p.id);
      const ready = !!rt.wv && !!rt.ready;
      if (ready) readyCount++;
      sites.push({
        pid: p.id, name: p.name,
        joined: joined.has(p.id),
        connected: !!rt.wv, ready,
        busy: !!rt.busy, state: rt.state || 'off',
        restricted: rst ? { until: rst.until || null, hit: rst.hit || '' } : null,
        daily_left: paceDailyLeft(p.id)
      });
    }
    return {
      ok_sites: sites.filter((s) => s.joined && s.ready && !s.restricted).map((s) => s.pid),
      connected_count: readyCount,
      pool_size: sites.length,
      aggregate_busy: !!sending,
      harness_on: !!($('#hxToggle') && $('#hxToggle').checked),
      mode: ($('#modeSel') || {}).value || 'parallel',
      sites
    };
  }

  /* ---------------- 工具 2：aggregate_ask ---------------- */
  async function mcpAggregateAsk(args) {
    const question = String(args.question || '').trim();
    if (!question) return { ok: false, error: '缺少 question 参数' };
    if (question.length > MCP_QUESTION_MAX) return { ok: false, error: 'question 过长（' + question.length + ' > ' + MCP_QUESTION_MAX + ' 字）' };
    let sites = Array.isArray(args.sites) && args.sites.length ? args.sites.map(String) : [...joined];
    sites = sites.filter((id) => PROVIDERS.some((p) => p.id === id));
    if (!sites.length) return { ok: false, error: '没有可用站点：请在「链接窗口」勾选参与聚合的站点，或显式传 sites（见 site_status）' };
    const timeoutMs = mcpClampTimeout(args.timeout_ms, 180000);
    const gate = await mcpAcquire();
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const round = mcpNewRound(question);
      sites.forEach((pid) => { round.replies[pid] = { status: 'pending', text: '' }; });
      const payload = buildPayload(question, [], null);   // prevRound=null：MCP 轮不进会话历史，无上一轮上下文
      const mode = ($('#modeSel') || {}).value === 'serial' ? 'serial' : 'parallel';
      const ps = sites.map((id) => PROVIDERS.find((p) => p.id === id)).filter(Boolean);
      const runOne = async (p) => {
        if (hxLiveSite(p)) await paceWait(p.id);          // live 站保留 6–12s 抖动（降风控）
        paceCountRound(p.id);                             // 只记账不封顶（#36 决议）
        await runProvider(p, round, payload, timeoutMs);
      };
      if (mode === 'serial') for (const p of ps) await runOne(p);
      else await Promise.all(ps.map(runOne));
      const replies = {};
      const imgs = [];
      let doneN = 0;
      for (const pid of sites) {
        const r = round.replies[pid] || {};
        const siteImgs = hxImgsOf(r.html);
        siteImgs.forEach((u) => { if (imgs.indexOf(u) < 0) imgs.push(u); });
        replies[pid] = { status: r.status || 'failed', text: r.text || '', error: r.error || null };
        if (siteImgs.length) replies[pid].imgs = siteImgs;
        if (r.status === 'done') doneN++;
      }
      let primary = defaultPrimary && replies[defaultPrimary] && replies[defaultPrimary].status === 'done' ? defaultPrimary : null;
      if (!primary) primary = sites.find((pid) => replies[pid].status === 'done') || null;
      return {
        ok: true,
        data: {
          primary, replies, imgs: imgs.slice(0, 6),
          governed: { queued_ms: gate.queued_ms, mode, sites_used: sites.length, done: doneN, failed: sites.length - doneN, per_site_timeout_ms: timeoutMs }
        }
      };
    } finally { sending = false; }
  }

  /* ---------------- 工具 3：site_image_gen ---------------- */
  async function mcpSiteImageGen(args) {
    const pid = String(args.site || '').trim();
    const p = PROVIDERS.find((x) => x.id === pid);
    if (!p) return { ok: false, error: '未知站点：' + pid + '（先用 site_status 查询可用站点 id）' };
    const prompt = String(args.prompt || '').trim();
    if (!prompt) return { ok: false, error: '缺少 prompt 参数' };
    const rst = restrictOf(pid);
    if (rst) return { ok: false, error: restrictMsg(rst) };
    const timeoutMs = mcpClampTimeout(args.timeout_ms, 240000);
    const gate = await mcpAcquire();
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const round = mcpNewRound(prompt);
      round.replies[pid] = { status: 'pending', text: '' };
      const payload = buildPayload(prompt, [], null);
      if (hxLiveSite(p)) await paceWait(pid);
      paceCountRound(pid);
      await runProvider(p, round, payload, timeoutMs);
      const r = round.replies[pid];
      if (r.status !== 'done') return { ok: false, error: r.error || ('站点未完成生图（状态 ' + r.status + '）') };
      const imageUrls = hxImgsOf(r.html);
      let inlineCount = 0;
      for (const m of String(r.html || '').matchAll(/<img[^>]+src=["']data:/gi)) inlineCount++;
      return {
        ok: true,
        data: {
          site: pid,
          image_urls: imageUrls,
          inline_data_count: inlineCount,
          text: String(r.text || '').slice(0, 800),
          note: imageUrls.length
            ? 'image_urls 为可直接 GET 的外链；时效由站点 CDN 决定，建议立即下载'
            : (inlineCount ? '站点仅返回内联 data: 图（' + inlineCount + ' 张），无可下载外链'
              : '本次回复未包含图片：该站点可能需要更明确的「生成图片」指令，或当前模型不支持生图，可换 prompt/站点重试'),
          governed: { queued_ms: gate.queued_ms, per_site_timeout_ms: timeoutMs }
        }
      };
    } finally { sending = false; }
  }

  /* ---------------- 任务分发（主进程 mcp-task → 执行 → mcp-reply） ---------------- */
  window.polychat.onMcpTask(async (task) => {
    if (!task || !task.callId) return;
    let out;
    try {
      if (task.tool === 'site_status') out = { ok: true, data: mcpSiteStatus() };
      else if (task.tool === 'aggregate_ask') out = await mcpAggregateAsk(task.args || {});
      else if (task.tool === 'site_image_gen') out = await mcpSiteImageGen(task.args || {});
      else out = { ok: false, error: '未知工具：' + task.tool };
    } catch (e) {
      out = { ok: false, error: (e && e.message) || String(e) };
    }
    try { await window.polychat.mcpReply(task.callId, out); } catch (_) {}
  });

  /* ---------------- 「账号与同步」UI 接线：生态接入（MCP 服务） ---------------- */
  let mcpTokenCache = '';
  let mcpTokenShown = false;

  function paintMcp(st) {
    const pill = $('#mcpPill');
    if (pill) {
      pill.textContent = st.running ? '运行中 :' + st.port : st.enabled ? '启动中…' : '未启用';
      pill.className = 'pill ' + (st.running ? 'ok' : 'info');
    }
    const cb = $('#mcpEnableCb');
    if (cb) cb.checked = !!st.enabled;
    const urlEl = $('#mcpUrl');
    if (urlEl) urlEl.textContent = st.url || '启用后自动绑定 127.0.0.1 端口';
    mcpTokenCache = st.token || '';
    mcpTokenShown = false;
    const tokEl = $('#mcpTokenVal');
    if (tokEl) tokEl.textContent = '••••••••••••';
    const ex = $('#mcpExample');
    if (ex) {
      ex.textContent = JSON.stringify({
        mcpServers: { polychat: { type: 'streamable_http', url: st.url || 'http://127.0.0.1:17322/mcp', headers: { Authorization: 'Bearer ' + (st.token || '<令牌>') } } }
      }, null, 2);
    }
    const s = st.stats || {};
    const statsEl = $('#mcpStats');
    if (statsEl) {
      statsEl.textContent = '本次运行调用 ' + (s.calls || 0) + ' 次 · 错误 ' + (s.errors || 0)
        + (s.lastAt ? ' · 最近 ' + fmtTime(s.lastAt) : '')
        + (Object.keys(s.perTool || {}).length ? ' · ' + Object.entries(s.perTool).map(([k, v]) => k + '×' + v).join('　') : '');
    }
  }
  async function refreshMcp() {
    try { paintMcp(await window.polychat.mcpStatus()); } catch (_) {}
  }

  $('#acctBtn').addEventListener('click', () => { refreshMcp(); });
  $('#mcpEnableCb').addEventListener('change', async (e) => {
    const on = e.target.checked;
    e.target.disabled = true;
    try {
      const r = await window.polychat.mcpEnable(on);
      if (!on) toast('MCP 服务已停止，端口已释放', 'ok');
      else if (r.ok) toast('MCP 服务已启动：http://127.0.0.1:' + r.port + '/mcp', 'ok');
      else { e.target.checked = false; toast('MCP 服务启动失败：' + r.error, 'err'); }
    } finally { e.target.disabled = false; }
    refreshMcp();
  });
  $('#mcpUrlCopy').addEventListener('click', async () => {
    if (!mcpTokenCache) return;
    const st = await window.polychat.mcpStatus();
    if (!st.url) { toast('服务未运行，暂无端点可复制', 'warn'); return; }
    window.polychat.clipboardWrite(st.url);
    toast('已复制 MCP 端点', 'ok');
  });
  $('#mcpTokenShow').addEventListener('click', (e) => {
    mcpTokenShown = !mcpTokenShown;
    $('#mcpTokenVal').textContent = mcpTokenShown ? mcpTokenCache : '••••••••••••';
    e.target.textContent = mcpTokenShown ? '隐藏' : '显示';
  });
  $('#mcpTokenCopy').addEventListener('click', () => {
    if (!mcpTokenCache) return;
    window.polychat.clipboardWrite(mcpTokenCache);
    toast('令牌已复制（泄露后请点「轮换」）', 'ok');
  });
  $('#mcpTokenRotate').addEventListener('click', async () => {
    const r = await window.polychat.mcpRotate();
    if (r.ok) { mcpTokenCache = r.token; mcpTokenShown = false; refreshMcp(); toast('令牌已轮换：客户端配置需同步更新', 'ok'); }
  });
  $('#mcpExampleCopy').addEventListener('click', () => {
    const ex = $('#mcpExample');
    if (ex && ex.textContent) { window.polychat.clipboardWrite(ex.textContent); toast('已复制 mcpServers 配置（含令牌，勿外传）', 'ok'); }
  });

  // app.js 在本文件之后同步执行并整体赋值 PolyChatDebug，这里挂一个迟到补充
  setTimeout(() => {
    if (window.PolyChatDebug) Object.assign(window.PolyChatDebug, { mcpSiteStatus, mcpAggregateAsk, mcpSiteImageGen, refreshMcp });
  }, 0);
