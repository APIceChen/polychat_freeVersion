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
  /* 取发送权：sending 是聚合台全局互斥位（人工轮与 MCP 轮共用）。拿到后置回 true。
     排队上限可经 pc.queueCapMs 调整（默认 120s；套件 30 用它验证 504 语义）。 */
  async function mcpAcquire() {
    const cap = Number(store.get('queueCapMs', MCP_QUEUE_MS)) || MCP_QUEUE_MS;
    const t0 = Date.now();
    while (sending && Date.now() - t0 < cap) await sleep(1000);
    if (sending) return { ok: false, error: '排队 ' + Math.round(cap / 1000) + 's 后聚合台发送权仍被占用（交互优先策略），请稍后重试' };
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
      const hh = siteHealthOf(p.id) || { fail: 0, lastError: '', downUntil: 0 };
      sites.push({
        pid: p.id, name: p.name,
        joined: joined.has(p.id),
        connected: !!rt.wv, ready,
        busy: !!rt.busy, state: rt.state || 'off',
        restricted: rst ? { until: rst.until || null, hit: rst.hit || '' } : null,
        daily_left: paceDailyLeft(p.id),
        pace_used: (paceState().counts[p.id] || 0),
        health: { fail: hh.fail || 0, last_error: hh.lastError || '', down_until: (hh.downUntil && hh.downUntil > Date.now()) ? hh.downUntil : 0 }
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
        paceCountRound(p.id, 'mcp:aggregate', question);  // 只记账不封顶（#36 决议）+ FR-2a 取证账本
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
        siteHealthMark(pid, r.status === 'done', r.error || '未成功');   // FR-5：聚合同步记账（不降权，用户显式点名）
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
      paceCountRound(pid, 'mcp:image', prompt);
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

  /* ---------------- 供给端点执行体（FR-2 /v1/chat/completions，主进程 HTTP 转发至此） ----------------
     治理语义：pc.supplyCap 日配额（默认 null＝不封顶，#36 决议「以数据换认知」）→ 429+到零点；
     候选全禁言 → 429+最早解禁 Retry-After；排队超 pc.queueCapMs → 504；全失败 → 502 摘要。
     择站：defaultPrimary 优先，其余 joined 串行尝试，首个 done 即返回（省额度）。 */
  function mcpSupplyDaily() {
    let s = store.get('supplyDaily', null);
    const day = paceDayKey();
    if (!s || s.day !== day) s = { day, n: 0 };
    return s;
  }
  async function mcpOpenAICompletion(args) {
    const prompt = String(args.prompt || '').trim();
    if (!prompt) return { ok: false, status: 400, error: '缺少 prompt' };
    const cap = store.get('supplyCap', null);
    if (typeof cap === 'number' && cap >= 0 && mcpSupplyDaily().n >= cap) {
      const d = new Date();
      const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0).getTime();
      return { ok: false, status: 429, retry_after: Math.max(1, Math.round((midnight - Date.now()) / 1000)), error: '今日供给配额已用尽（pc.supplyCap=' + cap + '/日；决议默认 null 不封顶，可在设置调整）' };
    }
    let cands = [...joined].filter((id) => PROVIDERS.some((p) => p.id === id));
    if (!cands.length) return { ok: false, status: 503, error: '没有参与聚合的站点：请在 PolyChat「链接窗口」勾选至少一个站点' };
    if (defaultPrimary && cands.includes(defaultPrimary)) cands = [defaultPrimary, ...cands.filter((x) => x !== defaultPrimary)];
    const avail0 = cands.filter((pid) => !restrictOf(pid));
    // FR-5 单站熔断降权：连续失败 ≥3 的站点临时跳过（仅降权该站；全被降权时照常尝试，不制造假 503）
    const avail = avail0.filter((pid) => !siteDown(pid)).length ? avail0.filter((pid) => !siteDown(pid)) : avail0;
    if (!avail.length) {
      const untils = cands.map((pid) => (restrictOf(pid) || {}).until || 0).filter((t) => t > Date.now());
      const ra = untils.length ? Math.max(1, Math.round((Math.min(...untils) - Date.now()) / 1000)) : 60;
      return { ok: false, status: 429, retry_after: ra, error: '候选站点全部处于禁言/受限冷却中（最早约 ' + ra + 's 后解禁）' };
    }
    const gate = await mcpAcquire();
    if (!gate.ok) return { ok: false, status: 504, error: gate.error };
    try {
      const round = mcpNewRound(prompt);
      avail.forEach((pid) => { round.replies[pid] = { status: 'pending', text: '' }; });
      const payload = buildPayload(prompt, [], null);
      const timeoutMs = mcpClampTimeout(args.timeout_ms, 180000);
      let chosen = null;
      for (const pid of avail) {
        const p = PROVIDERS.find((x) => x.id === pid);
        if (!p) continue;
        if (hxLiveSite(p)) await paceWait(pid);
        paceCountRound(pid, 'supply', prompt);
        await runProvider(p, round, payload, timeoutMs);
        if (round.replies[pid].status === 'done') { chosen = pid; siteHealthMark(pid, true); break; }
        siteHealthMark(pid, false, (round.replies[pid] || {}).error || '未成功');
      }
      if (!chosen) {
        const errsTxt = avail.map((pid) => pid + '：' + String(((round.replies[pid] || {}).error) || '未成功')).join('；');
        return { ok: false, status: 502, error: '候选站点全部失败 → ' + errsTxt.slice(0, 400) };
      }
      const s = mcpSupplyDaily(); s.n++; store.set('supplyDaily', s);
      const r = round.replies[chosen];
      return { ok: true, data: { content: r.text || '', site: chosen, imgs: hxImgsOf(r.html), elapsed_ms: Date.now() - round.ts, queued_ms: gate.queued_ms } };
    } finally { sending = false; }
  }

  /* ---------------- FR-6 记忆工具（与「记忆库」UI 同源：memory.js 的 memories/persistMemory） ---------------- */
  function mcpMemorySearch(args) {
    if (typeof memories === 'undefined') return { ok: false, error: '记忆模块未加载' };
    const q = String((args && args.query) || '').trim().toLowerCase();
    const lim = Math.max(1, Math.min(20, Number((args && args.limit) || 10) || 10));
    const hits = memories.filter((m) => !m.draft && (!q || ((m.title || '') + ' ' + (m.body || '') + ' ' + (m.tags || []).join(' ')).toLowerCase().includes(q)));
    const items = hits.slice(-lim).reverse().map((m) => ({ id: m.id, title: m.title || '', body: String(m.body || '').slice(0, 800), tags: m.tags || [], sid: m.sid || '', ts: m.ts }));
    return { ok: true, data: { query: q, total: hits.length, returned: items.length, items } };
  }
  function mcpMemoryWrite(args) {
    if (typeof memories === 'undefined' || typeof persistMemory !== 'function') return { ok: false, error: '记忆模块未加载' };
    const text = String((args && args.text) || '').trim();
    if (!text) return { ok: false, error: '缺少 text 参数' };
    if (text.length > 8000) return { ok: false, error: 'text 过长（' + text.length + ' > 8000 字）' };
    const title = String((args && args.title) || '').trim() || text.replace(/\s+/g, ' ').slice(0, 30);
    const tags = Array.isArray(args && args.tags) ? args.tags.map(String).filter(Boolean).slice(0, 10) : [];
    const m = { id: 'm' + Date.now() + Math.random().toString(36).slice(2, 6), title, body: text, tags, sid: '', ts: Date.now() };
    memories.push(m);
    persistMemory();
    try { if (document.querySelector('#memList') && !document.querySelector('#memoryScrim').hidden) paintMemoryList(); } catch (_) {}
    return { ok: true, data: { id: m.id, title: m.title, tags: m.tags, total: memories.filter((x) => !x.draft).length } };
  }

  /* ---------------- 任务分发（主进程 mcp-task → 执行 → mcp-reply） ---------------- */
  window.polychat.onMcpTask(async (task) => {
    if (!task || !task.callId) return;
    let out;
    try {
      if (task.tool === 'site_status') out = { ok: true, data: mcpSiteStatus() };
      else if (task.tool === 'aggregate_ask') out = await mcpAggregateAsk(task.args || {});
      else if (task.tool === 'site_image_gen') out = await mcpSiteImageGen(task.args || {});
      else if (task.tool === 'openai_completion') out = await mcpOpenAICompletion(task.args || {});
      else if (task.tool === 'memory_search') out = mcpMemorySearch(task.args || {});
      else if (task.tool === 'memory_write') out = mcpMemoryWrite(task.args || {});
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
    const scb = $('#mcpSupplyCb');
    if (scb) scb.checked = !!st.supply;
    const v1El = $('#mcpV1Url');
    if (v1El) v1El.textContent = (st.supply && st.v1_url) ? st.v1_url : '开启供给端点后使用 ' + (st.v1_url || '—');
    const v1ex = $('#mcpV1Example');
    if (v1ex) {
      v1ex.textContent = 'curl ' + (st.v1_url || 'http://127.0.0.1:17322/v1') + '/chat/completions \\\n'
        + '  -H "Authorization: Bearer ' + (st.token || '<令牌>') + '" \\\n'
        + '  -H "Content-Type: application/json" \\\n'
        + '  -d \'{"model":"polychat-web","messages":[{"role":"user","content":"你好"}]}\'';
    }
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
    if (typeof setAcctStat === 'function') {
      setAcctStat('acctStatMcp', st.running ? 'on' : (st.enabled ? 'warn' : 'off'),
        st.running ? '运行中 :' + st.port : (st.enabled ? '启动中' : '未启用'), '5 工具');
      setAcctStat('acctStatSupply', (st.supply && st.running) ? 'on' : (st.supply ? 'warn' : 'off'),
        st.supply ? (st.running ? '/v1 已开启' : '启动中') : '未开启', 'polychat-web');
    }
    const brief = $('#acctSvcBrief');
    if (brief) brief.textContent = st.running ? ('5 工具' + (st.supply ? ' · /v1 开' : '')) : 'MCP 未启动';
    if (typeof stampAcctStatus === 'function') stampAcctStatus();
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
  $('#mcpSupplyCb').addEventListener('change', async (e) => {
    const on = e.target.checked;
    e.target.disabled = true;
    try {
      const r = await window.polychat.mcpSupply(on);
      if (!on) toast('供给端点已关闭' + (r.running ? '（MCP 仍在运行，端口保留）' : '，端口已释放'), 'ok');
      else if (r.ok) toast('供给端点已开启：http://127.0.0.1:' + r.port + '/v1', 'ok');
      else { e.target.checked = false; toast('供给端点启动失败：' + r.error, 'err'); }
    } finally { e.target.disabled = false; }
    refreshMcp();
  });
  $('#mcpV1Copy').addEventListener('click', async () => {
    const st = await window.polychat.mcpStatus();
    if (!st.v1_url) { toast('服务未运行，暂无端点可复制', 'warn'); return; }
    window.polychat.clipboardWrite(st.v1_url);
    toast('已复制 /v1 基地址（补 /chat/completions 或 /models）', 'ok');
  });
  $('#mcpV1ExampleCopy').addEventListener('click', () => {
    const ex = $('#mcpV1Example');
    if (ex && ex.textContent) { window.polychat.clipboardWrite(ex.textContent); toast('已复制 curl 示例（含令牌，勿外传）', 'ok'); }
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

  // PolyChatDebug 由 app.js 整体赋值，且 app.js 尾部可能 await IPC 回包（宏任务）——setTimeout(0) 会抢跑。
  // 用轮询补挂兜底：赋值出现即挂上，6s 未出现则放弃（页面多半没起来）。
  const MCP_DEBUG = { mcpSiteStatus, mcpAggregateAsk, mcpSiteImageGen, mcpOpenAICompletion, refreshMcp, mcpSetBusy: (on) => { sending = !!on; } };
  let mcpAugN = 0;
  const mcpAugIv = setInterval(() => {
    if (window.PolyChatDebug) { Object.assign(window.PolyChatDebug, MCP_DEBUG); clearInterval(mcpAugIv); }
    else if (++mcpAugN > 60) clearInterval(mcpAugIv);
  }, 100);
