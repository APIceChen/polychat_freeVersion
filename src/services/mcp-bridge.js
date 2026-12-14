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
    // transient：外部供给/MCP 轮不进 UI 历史、会话列表、回复卡与本地持久化（035 P1 数据隔离）
    return { id: 'mcp' + (++roundSeq), ts: Date.now(), prompt, atts: [], ctx: '', replies: {}, mcp: true, transient: true };
  }
  /* 取发送权：sending 是聚合台全局互斥位（人工轮与 MCP 轮共用）。拿到后置回 true。
     排队上限可经 pc.queueCapMs 调整（默认 120s；套件 30 用它验证 504 语义）。
     供给轮不再占用 sending，但聚合/生图仍要等供给让出站点（supplyReserved），避免同站冲突。 */
  async function mcpAcquire() {
    const cap = Number(store.get('queueCapMs', MCP_QUEUE_MS)) || MCP_QUEUE_MS;
    const t0 = Date.now();
    while ((sending || supplyReserved.size) && Date.now() - t0 < cap) await sleep(1000);
    if (sending || supplyReserved.size) return { ok: false, error: '排队 ' + Math.round(cap / 1000) + 's 后聚合台发送权仍被占用（人工/供给优先策略），请稍后重试' };
    sending = true;
    return { ok: true, queued_ms: Date.now() - t0 };
  }

  /* ---------------- 工具 1：site_status ---------------- */
  function mcpSiteStatus() {
    const sites = [];
    let readyCount = 0;
    for (const p of PROVIDERS) {
      const rt = RT[p.id] || {};
      const art = ART[p.id] || {};
      const rst = restrictOf(p.id);
      // 对外可用性：可见窗口或隐藏 Agent 任一就绪即视为可用（外部客户端通常不开可见站点窗口）
      const ready = !!((rt.wv && rt.ready) || (art.wv && art.ready));
      if (ready) readyCount++;
      const hh = siteHealthOf(p.id) || { fail: 0, lastError: '', downUntil: 0 };
      sites.push({
        pid: p.id, name: p.name,
        joined: joined.has(p.id),
        connected: !!rt.wv || !!art.wv, ready,
        agent: { connected: !!art.wv, ready: !!art.ready, busy: !!art.busy },
        busy: !!rt.busy || !!art.busy, state: rt.state || (art.state === 'ready' ? 'ready' : (art.state || 'off')),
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
        // 聚合提问是独立问题：隐藏 Agent 每次新会话，避免继承供给/上一次聚合的上下文（通道隔离）
        const art = agentRuntimeFor(p.id);
        if (!(await supplyPrepareFresh(p.id, art))) {
          round.replies[p.id] = { status: 'failed', error: '站点未就绪（可在站点窗口刷新后重试）' };
          return;
        }
        if (hxLiveSite(p)) await paceWait(p.id);          // live 站保留 6–12s 抖动（降风控）
        paceCountRound(p.id, 'mcp:aggregate', question);  // 只记账不封顶（#36 决议）+ FR-2a 取证账本
        await runProvider(p, round, payload, timeoutMs, art);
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
      // 生图同样是独立请求：隐藏 Agent 新会话，避免复用上一条对话的图片/上下文
      const art = agentRuntimeFor(pid);
      if (!(await supplyPrepareFresh(pid, art))) return { ok: false, error: '站点未就绪（可在站点窗口刷新后重试）' };
      if (hxLiveSite(p)) await paceWait(pid);
      paceCountRound(pid, 'mcp:image', prompt);
      await runProvider(p, round, payload, timeoutMs, art);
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
     治理语义：pc.supplyCap 日配额（默认 null＝不封顶）→ 429；排队超 pc.queueCapMs → 504；
     并发：每站同一时刻只跑一路（网页端单账号单对话），跨站并行；pc.supplyConcurrency 默认 2。
     人工轮（sending）优先：供给准入会等人工让路；供给在飞时人工发送会短暂等待该站释放。
     择站：defaultPrimary 优先，失败释放预约后换下一空闲站（串行故障转移）。 */
  const supplyReserved = new Map();     // pid -> callId（供给占用的站点；站点级互斥）
  const supplyAbortRounds = new Map();  // callId -> { round }（客户端断开取消）
  function supplySiteBusy(pid) { return supplyReserved.has(pid); }
  async function waitSupplySiteFree(pid, ms) {
    const t0 = Date.now();
    while (supplyReserved.has(pid) && Date.now() - t0 < (ms || 30000)) await sleep(300);
  }
  /* 供给会话身份（031）：站点自带会话记忆，外部客户端只认 messages。这里用
     「用户会话 S（ps_…）+ 每站 Web 会话 cid + ackedUserTurns」做确定性映射：
     - 同一 S、cid 有效、只新增 1 个 user 轮 → 复用站点会话，只发新 user；
     - 新 S / cid 失效 / 用户话术分叉 / 缓存或换站造成 acked 落后多轮 / 人工插队 / 超限
       → 新建站点会话并重发完整上下文。
     线程只持久化用户 turn 哈希与 cid 映射（不存正文）；细节见 docs/todo/031-thread-trace.md。 */
  const supplyThreads = new Map();
  const supplyToolSites = new Map();   // 工具轮站点会话复用：tid → {pid,cid,seen,ts,turns}
  const supplyToolStats = { fresh: 0, reuse: 0 };
  let supplyThreadsReady = false;
  function supplyNewId(prefix) { return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function supplyFp(s) {
    const str = String(s || '');
    let h1 = 2166136261 >>> 0, h2 = 2246822519 >>> 0;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = Math.imul(h2 ^ (c + i), 2654435761) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }
  function supplyPrefix(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length > b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function supplyLoadThreads() {
    if (supplyThreadsReady) return;
    supplyThreadsReady = true;
    try {
      const arr = store.get('supplyThreads', []);
      if (Array.isArray(arr)) arr.forEach((t) => { if (t && t.id && Array.isArray(t.userTurnHashes)) supplyThreads.set(t.id, t); });
    } catch (_) {}
    const cut = Date.now() - 24 * 3600 * 1000;
    for (const [k, t] of [...supplyThreads]) if (!t || (t.ts || 0) < cut) supplyThreads.delete(k);
  }
  function supplySaveThreads() {
    const cut = Date.now() - 24 * 3600 * 1000;
    const arr = [...supplyThreads.values()].filter((t) => t && (t.ts || 0) >= cut)
      .sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 100)
      .map((t) => ({
        id: t.id, account: t.account, genesis: t.genesis, userTurnHashes: t.userTurnHashes,
        sites: t.sites || {}, createdAt: t.createdAt, ts: t.ts
      }));
    try { store.set('supplyThreads', arr); } catch (_) {}
  }
  function supplyNormMessages(messages) {
    return (Array.isArray(messages) ? messages : []).map((m) => {
      let text = '';
      if (typeof m.content === 'string') text = m.content;
      else if (Array.isArray(m.content)) text = m.content.filter((p) => p && p.type === 'text').map((p) => p.text || '').join('\n');
      const role = String(m.role || 'user');
      const out = { role: role === 'developer' ? 'system' : role, text: String(text || '').trim() };
      if (m.tool_call_id) out.tool_call_id = String(m.tool_call_id);
      if (m.name) out.name = String(m.name);
      if (Array.isArray(m.tool_calls)) out.tool_calls = m.tool_calls;
      return out;
    }).filter((m) => m.text || (Array.isArray(m.tool_calls) && m.tool_calls.length));
  }
  function supplyUserHashes(norm) { return norm.filter((m) => m.role === 'user').map((m) => supplyFp(m.text)); }
  /* 解析/创建用户会话 S：请求头优先；否则 genesis + 用户话术前缀兜底。 */
  function supplyResolveThread(args, norm) {
    supplyLoadThreads();
    const account = String((args && args.account_id) || (typeof ACCOUNT_ID !== 'undefined' ? ACCOUNT_ID : 'local'));
    const header = String((args && args.client_session) || '').trim();
    const hashes = supplyUserHashes(norm);
    const firstUser = ((norm.find((m) => m.role === 'user') || {}).text) || '';
    const sysText = norm.filter((m) => m.role === 'system').map((m) => m.text).join('\n');
    const genesis = supplyFp(account + '\n' + String((args && args.client_ua) || '') + '\n' + sysText + '\n' + firstUser);
    let t = null, source = '';
    if (header) {
      t = supplyThreads.get(header) || null;
      source = t ? 'header' : 'header_new';
      if (!t) {
        t = { id: header, account, genesis, userTurnHashes: hashes.slice(), sites: {}, createdAt: Date.now(), ts: Date.now() };
        supplyThreads.set(header, t);
      }
    } else {
      let best = null;
      for (const c of supplyThreads.values()) {
        if (!c || c.account !== account || c.genesis !== genesis) continue;
        const ha = c.userTurnHashes || [];
        if (supplyPrefix(ha, hashes) || supplyPrefix(hashes, ha)) {
          if (!best || (c.ts || 0) > (best.ts || 0)) best = c;
        }
      }
      if (best) { t = best; source = 'genesis'; }
      else {
        const id = supplyNewId('ps_');
        t = { id, account, genesis, userTurnHashes: hashes.slice(), sites: {}, createdAt: Date.now(), ts: Date.now() };
        supplyThreads.set(id, t);
        source = 'new';
      }
    }
    const prev = t.userTurnHashes || [];
    const genesisChanged = !!t.genesis && t.genesis !== genesis;
    const diverged = genesisChanged || !supplyPrefix(prev, hashes) || hashes.length < prev.length;
    if (t.account !== account) { t.account = account; t.sites = {}; }
    if (diverged) {
      t.userTurnHashes = hashes.slice();
      t.sites = {};
      t.genesis = genesis;
      if (source === 'genesis') source = 'genesis_diverged';
    } else {
      t.userTurnHashes = hashes.slice();
      if (!t.genesis) t.genesis = genesis;
    }
    t.ts = Date.now();
    supplySaveThreads();
    return { thread: t, source, diverged, genesis, hashes };
  }
  function supplyCtxLimits() {
    return {
      chars: Math.max(200, Math.min(20000, Number(store.get('supplySessionChars', 8000)) || 8000)),
      turns: Math.max(1, Math.min(100, Number(store.get('supplySessionTurns', 20)) || 20)),
      ttl: Math.max(60000, Number(store.get('supplySessionTtlMs', 30 * 60 * 1000)) || 30 * 60 * 1000)
    };
  }
  async function supplyProbe(pid, siteRt) {
    const p = PROVIDERS.find((x) => x.id === pid); const rt = siteRt || RT[pid];
    if (!p || !rt || !rt.wv || !rt.ready) return null;
    try { return await execGuest(rt.wv, '(' + guestPoll.toString() + ')(' + JSON.stringify(cfgOf(p)) + ')', 8000); }
    catch (_) { return null; }
  }
  /* 判断本轮该复用站点会话（只发增量）还是新建（发完整上下文）。 */
  async function supplySitePlan(thread, pid, fullPrompt, lastUser, siteRt) {
    const rt = siteRt || RT[pid];
    const lim = supplyCtxLimits();
    const st = (thread.sites || {})[pid];
    const N = (thread.userTurnHashes || []).length;
    const baseWeb = { cid_before: st ? (st.cid || '') : '', acked_before: st ? (st.ackedUserTurns || 0) : 0, gap: st ? N - (st.ackedUserTurns || 0) : null };
    const fresh = (reason, extra) => Object.assign({ mode: 'fresh', reason, prompt: fullPrompt, web: baseWeb }, extra || {});
    if (!st) return fresh('first');
    if (!rt || !rt.wv || !lastUser) return fresh('webview');
    if (Date.now() - (st.ts || 0) > lim.ttl) return fresh('idle');
    if ((st.turns || 0) >= lim.turns) return fresh('turns');
    if ((st.chars || 0) + lastUser.text.length + 80 > lim.chars) return fresh('chars');
    if ((rt.lastSendTs || 0) > (st.stamp || 0)) return fresh('manual');
    const gap = N - (st.ackedUserTurns || 0);
    if (gap < 1) return fresh(gap === 0 ? 'replay' : 'rewound');
    if (gap > 1) return fresh('gap', { web: Object.assign({}, baseWeb, { gap }) });
    let info = null;
    try { info = await convInfoOf(pid, rt); } catch (_) {}
    if (!info) return fresh('no-info');
    const cidNow = (info && info.cid) || '';
    if (st.cid) {
      if (cidNow !== st.cid) return fresh('cid_changed', { web: Object.assign({}, baseWeb, { cid_after: cidNow, cid_changed: true }) });
    } else if (cidNow) {
      return fresh('cid_new', { web: Object.assign({}, baseWeb, { cid_after: cidNow, cid_changed: true }) });
    }
    const pre = await supplyProbe(pid, rt);
    if (!pre || !pre.text) return fresh('empty');
    if (st.lastReplySha && supplyFp(pre.text) !== st.lastReplySha) return fresh('reply');
    return {
      mode: 'reuse', reason: 'same_thread', prompt: lastUser.text, st,
      web: Object.assign({}, baseWeb, { cid_after: cidNow, cid_source: st.cidSource || (cidNow ? 'url' : 'synthetic'), acked_after: N })
    };
  }
  /* 新建站点会话（不改变用户人工会话的绑定，也不把这次导航当成“用户手动换会话”）。 */
  async function supplyPrepareFresh(pid, siteRt) {
    const p = PROVIDERS.find((x) => x.id === pid); const rt = siteRt || RT[pid];
    if (!p || !rt) return false;
    if (siteRt && !rt.wv) { try { connectAgent(p); } catch (_) { return false; } }
    if (!rt.wv) return false;
    // webview 必须已挂载且 dom-ready 后才能 loadURL/reload（否则 Electron 抛错）
    for (let i = 0; i < 80 && !rt.ready; i++) await sleep(500);
    if (!rt.ready) return false;
    if (rt.busy) return false;
    if (typeof newSession !== 'function') return false;
    try { if (!newSession(p, true, siteRt)) return false; } catch (_) { return false; }
    rt.manualNav = null;
    rt.holdBind = false;
    rt.lastCid = '';
    for (let i = 0; i < 80 && !rt.ready; i++) await sleep(500);
    return !!rt.ready;
  }
  function supplyRemember(thread, pid, plan, reply, hashes, siteRt) {
    const rt = siteRt || RT[pid] || {};
    const prev = plan.mode === 'reuse' ? plan.st : null;
    return Promise.resolve(convInfoOf(pid, rt)).then((info) => {
      const cid = (info && info.cid) || '';
      const source = cid ? 'url' : 'synthetic';
      const site = {
        cid, cidSource: source, url: (info && info.url) || rt.url || '',
        ackedUserTurns: hashes.length,
        chars: (prev ? (prev.chars || 0) : 0) + String(plan.prompt || '').length + String(reply || '').length,
        turns: (prev ? (prev.turns || 0) : 0) + 1,
        ts: Date.now(), stamp: rt.lastSendTs || 0,
        lastReplySha: supplyFp(reply), lastReplyLen: String(reply || '').length
      };
      thread.sites = thread.sites || {};
      thread.sites[pid] = site;
      thread.ts = Date.now();
      supplySaveThreads();
      return { cid, cidSource: source, acked: site.ackedUserTurns, chars: site.chars, turns: site.turns };
    }).catch(() => {
      try { delete thread.sites[pid]; supplySaveThreads(); } catch (_) {}
      return { cid: '', cidSource: 'synthetic', acked: hashes.length, chars: 0, turns: 0, failed: true };
    });
  }
  function supplyReplySuspect(text) {
    const s = String(text || '').trim();
    if (!s) return 'empty';
    if (((s.match(/```/g) || []).length % 2) === 1) return 'unclosed_code';
    const opens = (s.match(/[({[（【]/g) || []).length;
    const closes = (s.match(/[)}\]]|）|】/g) || []).length;
    if (opens > closes) return 'unbalanced';
    if (/[，、：:；;,（(【\[“"「]$/.test(s)) return 'mid_sentence';
    return '';
  }
  /* messages → 网页提示词（附截断元信息）：system（≤25% 预算）+ 由新到旧装入历史直到预算。 */
  function supplyPromptBuild(messages, budget) {
    const norm = supplyNormMessages(messages);
    const lastUser = [...norm].reverse().find((m) => m.role === 'user');
    const B = Math.max(1000, Math.min(20000, Number(budget) || 8000));
    const meta = {
      budget: B, total_messages: norm.length, picked_messages: 0, dropped_messages: 0,
      prompt_truncated: false, sys_clipped: false, last_user_clipped: false
    };
    if (!lastUser) return { prompt: '', meta };
    const sys = norm.filter((m) => m.role === 'system');
    const convo = norm.filter((m) => m.role !== 'system');
    if (!sys.length && convo.length <= 1) return { prompt: lastUser.text, meta: Object.assign(meta, { picked_messages: 1 }) };
    let left = B;
    let sysText = sys.map((m) => m.text).join('\n');
    if (sysText) {
      const cap = Math.max(200, Math.floor(B * 0.25));
      if (sysText.length > cap) { sysText = sysText.slice(0, cap) + '…'; meta.sys_clipped = true; meta.prompt_truncated = true; }
      left -= sysText.length + 20;
    }
    const picked = [];
    for (let i = convo.length - 1; i >= 0; i--) {
      const m = convo[i];
      const weight = m.text.length + 12;
      if (weight <= left) { picked.unshift(m); left -= weight; }
      else if (i === convo.length - 1) {
        picked.unshift({ role: m.role, text: m.text.slice(0, Math.max(0, left - 12)) });
        meta.last_user_clipped = true; meta.prompt_truncated = true; left = 0; break;
      }
      else break;
    }
    meta.picked_messages = picked.length;
    meta.dropped_messages = Math.max(0, convo.length - picked.length);
    meta.dropped_turns = meta.dropped_messages;
    if (meta.dropped_messages) meta.prompt_truncated = true;
    let p = '以下是一段对话上下文（按时间顺序）。请基于上下文继续回答最后一条用户消息，不要复述上下文。\n\n';
    if (sysText) p += '【系统指令】\n' + sysText + '\n\n';
    picked.forEach((m) => { p += (m.role === 'assistant' ? '【助手】\n' : '【用户】\n') + m.text + '\n\n'; });
    return { prompt: p.trim(), meta };
  }
  function supplyPromptOf(messages, budget) { return supplyPromptBuild(messages, budget).prompt; }

  /* ---------------- 032：OpenAI tool calling 翻译层 ----------------
     网页模型只输出文本决策；这里负责工具目录、历史格式、解析与修复。
     工具由客户端执行，PolyChat 不执行 fs/shell。 */
  function supplyToolCatalog(tools, cap) {
    const lines = [];
    let used = 0;
    for (const t of (Array.isArray(tools) ? tools : []).slice(0, 16)) {
      const f = (t && t.function) || t || {};
      const name = String(f.name || '').trim();
      if (!name) continue;
      const desc = String(f.description || '').replace(/\s+/g, ' ').slice(0, 180);
      let params = '';
      try { params = JSON.stringify(f.parameters || {}); } catch (_) { params = ''; }
      if (params.length > 800) params = params.slice(0, 800) + '…';
      const line = '- ' + name + (desc ? '：' + desc : '') + (params ? '\n  参数: ' + params : '');
      if (used + line.length > cap) break;
      lines.push(line);
      used += line.length;
    }
    return lines.join('\n');
  }
  function supplyCallText(c) {
    const f = (c && (c.function || c)) || {};
    const name = String(f.name || c.name || c.tool || '?');
    let args = f.arguments !== undefined ? f.arguments : (c.arguments !== undefined ? c.arguments : (c.args !== undefined ? c.args : {}));
    if (typeof args === 'string') { try { args = JSON.parse(args); } catch (_) {} }
    try { return name + '(' + JSON.stringify(args || {}) + ')'; } catch (_) { return name + '()'; }
  }
  /* 超长文本保留头尾，中段标注省略；目录列表/命令输出常是这种形态。 */
  function supplyClipBlock(text, cap) {
    const s = String(text || '');
    const n = Math.max(80, Math.floor(Number(cap) || 0));
    if (s.length <= n) return { text: s, clipped: false, omitted: 0 };
    const head = Math.floor(n * 0.55);
    const tail = Math.max(0, n - head - 48);
    const omitted = Math.max(0, s.length - head - tail);
    return { text: s.slice(0, head) + '\n…（中间省略 ' + omitted + ' 字）…\n' + (tail ? s.slice(-tail) : ''), clipped: true, omitted };
  }
  /* 外部契约清洗：内部协议标记不得进入 /v1 的 content / SSE delta / 错误兜底。 */
  const supplyInternalRe = /\[\[(?:POLYCHAT-TOOLS|POLYCHAT-AGENT|TOOL-REPAIR|PROTOCOL-REPAIR|OBSERVATION|CONTINUE)\]\][^\n]*(?:\n|$)/gi;
  function supplyStripInternal(text) {
    return String(text || '').replace(supplyInternalRe, '').trim();
  }
  /* /v1 的提示词档位：chat 完全不进入工具协议；auto 允许自然终答；strict 才强制 JSON。 */
  function supplyResolveProfile(args, tools, toolRequested) {
    const raw = String((args && args.prompt_profile) || '').trim().toLowerCase();
    if (raw === 'chat') return 'chat';
    if (raw === 'tools-strict') return toolRequested ? 'tools-strict' : 'chat';
    if (raw === 'tools-auto') return toolRequested ? 'tools-auto' : 'chat';
    if (!toolRequested) return 'chat';
    return (args && args.tool_choice === 'required') ? 'tools-strict' : 'tools-auto';
  }
  /* 判断散文是否仍在“准备调工具”，而不是已经给出终答；只在 tools-auto 下用于决定是否修复。 */
  function supplyLooksToolIntent(text, tools, hasToolResult) {
    const s = String(text || '').trim();
    if (!s) return false;
    if (/(?:工具决策|工具调用|输出契约|没有输出\s*JSON|JSON\s*对象|我先|稍等|让我先|接下来我|现在开始)/i.test(s)) return true;
    const names = (Array.isArray(tools) ? tools : []).map((t) => String((((t && t.function) || t || {}).name) || '')).filter(Boolean);
    if (names.length && !hasToolResult && names.some((n) => new RegExp('(?:^|[^A-Za-z0-9_])' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:[^A-Za-z0-9_]|$)', 'i').test(s))) return true;
    const intent = /(?:读取|读一下|查看|列出|列目录|搜索|查找|执行|运行|写入|创建文件|修改文件|read|list|search|grep|glob|exec|run|write|edit|browse|fetch)/i;
    if (!intent.test(s)) return false;
    if (!hasToolResult) return true;
    return /(?:将要|准备|需要|让我|我将|接下来|先).{0,16}(?:读取|搜索|执行|运行|列出|查看|写入|read|list|search|exec|run|write)/i.test(s);
  }
  /* 客户端（OpenCode）的会话标题请求：首条 user 固定以该句开头，不应进入网页池。 */
  const supplyTitleRe = /^Generate a title for this conversation:\s*/i;
  let supplyLastTask = { text: '', ts: 0, ua: '' };
  function supplyIsTitleRequest(norm) {
    const first = (norm || []).find((m) => m.role === 'user') || {};
    return supplyTitleRe.test(String(first.text || '').trim()) && !(norm || []).some((m) => m.role === 'tool');
  }
  function supplyCleanTitle(s) {
    let t = String(s || '');
    t = t.replace(/```[\s\S]*?```/g, ' ').replace(/<[^>\n]{0,80}>/g, ' ').replace(/\[\[[^\]]{0,40}\]\]/g, ' ');
    t = (t.split(/\r?\n/).map((x) => x.trim()).find(Boolean) || '')
      .replace(/^#{1,6}\s+|^[-*]\s+/, '')
      .replace(/^(?:user|用户|human|assistant|助手|system|系统|【[^】]{1,8}】)\s*[:：]\s*/i, '')
      .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '')
      .replace(/[。.!！?？；;，,、：:]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!t || supplyTitleRe.test(t) || /^(?:我们需要回答|需要生成标题|标题[:：]|title[:：]|the user|用户(?:想要|希望|要求)|conversation)/i.test(t)) return '';
    return t.length > 48 ? t.slice(0, 48).replace(/[\s，、；;:：-]+$/g, '') : t;
  }
  function supplyTitleFor(norm) {
    const idx = (norm || []).findIndex((m) => m.role === 'user' && supplyTitleRe.test(String(m.text || '').trim()));
    const first = norm && norm[idx >= 0 ? idx : 0] || {};
    const rest = (norm || []).slice(idx >= 0 ? idx + 1 : 1);
    const firstBody = String(first.text || '').replace(supplyTitleRe, '');
    const joined = [firstBody].concat(rest.map((m) => m.text || '')).join('\n');
    // 优先取带 user/用户 标签的最后一句；没有标签则取最后一条 user，再退回上一条真实任务。
    let lastLabel = '', m;
    const labelRe = /(?:^|\n)\s*(?:user|用户|human|【用户】)\s*[:：]\s*([^\n]{1,300})/gi;
    while ((m = labelRe.exec(joined))) lastLabel = m[1];
    const lastUser = [...rest].reverse().find((x) => x.role === 'user' && x.text);
    let title = supplyCleanTitle(lastUser && lastUser.text) || supplyCleanTitle(lastLabel);
    if (!title) title = supplyCleanTitle(supplyLastTask.text);
    return title || '新会话';
  }
  /* 工具轮线程键：同一 OpenCode 会话的多步请求共享 system + 首条 user + 工具名。 */
  function supplyToolThreadId(args, norm, tools) {
    const account = String((args && args.account_id) || 'local');
    const ua = String((args && args.client_ua) || '');
    const firstUser = (norm.find((m) => m.role === 'user') || {}).text || '';
    const sys = norm.filter((m) => m.role === 'system').map((m) => m.text).join('\n').slice(0, 400);
    const names = (tools || []).map((t) => String((((t && t.function) || t || {}).name) || '')).filter(Boolean).sort().join(',');
    return 'pt_' + supplyFp(account + '\n' + ua + '\n' + sys + '\n' + firstUser + '\n' + names).slice(0, 16);
  }
  function supplyToolMsgSig(m) {
    const calls = (m.tool_calls || []).map((c) => {
      const f = (c && c.function) || c || {};
      return String(c.id || '') + '|' + String(f.name || '') + '|' + String(f.arguments || '');
    }).join(',');
    return supplyFp(String(m.role || '') + '\n' + String(m.text || '') + '\n' + calls + '\n' + String(m.tool_call_id || ''));
  }
  function supplyCommonPrefix(a, b) {
    const n = Math.min(a.length, b.length);
    let i = 0;
    while (i < n && a[i] === b[i]) i++;
    return i;
  }
  /* 复用站点会话时只发新增消息，避免每步新建对话；工具目录与输出契约已在首次提示里。 */
  function supplyToolDeltaPrompt(delta, lastUser) {
    const parts = [];
    for (const m of delta) {
      if (m.role === 'tool') {
        const c = supplyClipBlock(m.text, 2400);
        parts.push('【工具结果' + (m.name ? ' ' + m.name : '') + (m.tool_call_id ? ' ' + m.tool_call_id : '') + '】\n' + c.text);
      } else if (m.role === 'assistant') {
        const calls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
        parts.push('【助手】\n' + (m.text ? m.text + '\n' : '') + (calls.length ? '调用工具：' + calls.map(supplyCallText).join('；') : ''));
      } else if (m.role === 'user') {
        parts.push('【用户】\n' + m.text);
      }
    }
    if (!parts.length) return '';
    return '[[POLYCHAT-TOOLS]] v1 继续同一任务。\n【本轮新增】\n' + parts.join('\n\n')
      + '\n\n【当前用户请求】\n' + String((lastUser && lastUser.text) || '')
      + '\n\n【输出契约】只输出一个 JSON 对象，块外不要有任何文字或代码围栏：\n'
      + '调工具：{"tool_calls":[{"name":"工具名","arguments":{...}}]}\n'
      + '终答：{"content":"给用户的最终文本"}\n'
      + '工具名与参数格式沿用首次提示中的【可用工具】；信息足够就输出 content，不要重复读取同一文件。';
  }
  async function supplyToolPlan(tid, pid, norm, sigs, fullPrompt, lastUser, siteRt) {
    const st = supplyToolSites.get(tid);
    const rt = siteRt || RT[pid];
    const web = { cid_before: st ? (st.cid || '') : '', acked_before: 0, gap: null };
    const fresh = (reason) => { supplyToolStats.fresh++; return { mode: 'fresh', reason, prompt: fullPrompt, web }; };
    if (!st || st.pid !== pid) return fresh('first');
    if (!rt || !rt.wv || !rt.ready) return fresh('webview');
    if (Date.now() - (st.ts || 0) > 30 * 60 * 1000) return fresh('idle');
    if ((st.turns || 0) >= 20) return fresh('turns');
    let info = null;
    try { info = await convInfoOf(pid, rt); } catch (_) {}
    const cidNow = (info && (info.cid || info.url)) || rt.url || '';
    if (st.cid && cidNow && st.cid !== cidNow) return fresh('cid_changed');
    const common = supplyCommonPrefix(st.seen || [], sigs);
    if (common >= sigs.length) return fresh('replay');
    if (sigs.length - common > 10) return fresh('gap');
    const prompt = supplyToolDeltaPrompt(norm.slice(common), lastUser);
    if (!prompt) return fresh('empty');
    supplyToolStats.reuse++;
    return { mode: 'reuse', reason: 'same_thread', prompt, web: Object.assign({}, web, { cid_after: cidNow, acked_after: sigs.length }) };
  }
  function supplyToolRemember(tid, pid, cid, sigs) {
    const prev = supplyToolSites.get(tid);
    if (supplyToolSites.size >= 30 && !prev) {
      let oldest = '';
      for (const [k, v] of supplyToolSites) if (!oldest || (v.ts || 0) < (supplyToolSites.get(oldest).ts || 0)) oldest = k;
      if (oldest) supplyToolSites.delete(oldest);
    }
    supplyToolSites.set(tid, { pid, cid: cid || '', seen: sigs.slice(), ts: Date.now(), turns: (prev ? prev.turns || 0 : 0) + 1 });
  }
  function supplyToolPromptBuild(messages, tools, budget, profile) {
    const norm = supplyNormMessages(messages);
    const strict = profile === 'tools-strict';
    const B = Math.max(2000, Math.min(24000, Number(budget) || 12000));
    const meta = {
      budget: B, total_messages: norm.length, picked_messages: 0, dropped_messages: 0,
      prompt_truncated: false, sys_clipped: false, last_user_clipped: false,
      tool_mode: true, tools: (tools || []).length, catalog_chars: 0,
      current_user_chars: 0, last_tool_chars: 0, tool_shown_chars: 0, tool_clipped: false
    };
    const sys = norm.filter((m) => m.role === 'system');
    const convo = norm.filter((m) => m.role !== 'system');
    let lastUserIdx = -1, lastToolIdx = -1;
    for (let i = 0; i < convo.length; i++) {
      if (convo[i].role === 'user') lastUserIdx = i;
      else if (convo[i].role === 'tool') lastToolIdx = i;
    }
    const lastUser = lastUserIdx >= 0 ? convo[lastUserIdx] : null;
    const lastTool = lastToolIdx >= 0 ? convo[lastToolIdx] : null;
    if (!lastUser && !convo.length) return { prompt: '', meta };
    let sysText = sys.map((m) => m.text).join('\n');
    const sysCap = Math.max(300, Math.floor(B * 0.35));
    if (sysText.length > sysCap) { sysText = sysText.slice(0, sysCap) + '…'; meta.sys_clipped = true; meta.prompt_truncated = true; }
    const catalog = supplyToolCatalog(tools, Math.min(4000, Math.max(800, Math.floor(B * 0.35))));
    meta.catalog_chars = catalog.length;
    let left = Math.max(240, B - sysText.length - catalog.length - 700);
    const chosen = new Map();
    // 1) 最后一条用户消息永远保留：它是本轮的“任务”，不能因后面的大段工具输出被挤掉。
    if (lastUser) {
      const c = supplyClipBlock(lastUser.text, Math.max(200, Math.floor(left * 0.45)));
      chosen.set(lastUserIdx, Object.assign({}, lastUser, { text: c.text }));
      left -= c.text.length;
      meta.current_user_chars = lastUser.text.length;
      if (c.clipped) { meta.last_user_clipped = true; meta.prompt_truncated = true; }
    }
    // 2) 最后一条工具结果保留头尾，避免 node_modules 之类的整页清单吃掉全部预算。
    if (lastTool) {
      const c = supplyClipBlock(lastTool.text, Math.min(2400, Math.max(160, left - 60)));
      chosen.set(lastToolIdx, Object.assign({}, lastTool, { text: c.text }));
      left -= c.text.length;
      meta.last_tool_chars = lastTool.text.length;
      meta.tool_shown_chars = c.text.length;
      meta.tool_clipped = c.clipped;
      if (c.clipped) meta.prompt_truncated = true;
    }
    // 3) 其余历史从新到旧装填；装不下就停，保证时间线连续。
    for (let i = convo.length - 1; i >= 0; i--) {
      if (chosen.has(i)) continue;
      const m = convo[i];
      const weight = m.text.length + 40;
      if (weight <= left) { chosen.set(i, m); left -= weight; }
      else break;
    }
    const picked = [...chosen.keys()].sort((a, b) => a - b).map((i) => chosen.get(i));
    meta.picked_messages = picked.length;
    meta.dropped_messages = Math.max(0, convo.length - picked.length);
    if (meta.dropped_messages) meta.prompt_truncated = true;
    let p = '[[POLYCHAT-TOOLS]] v1\n以下是一段 Agent 对话。你是推理大脑，工具由客户端真实执行；你只输出决策，不要臆造执行结果。\n\n';
    if (sysText) p += '【系统指令】\n' + sysText + '\n\n';
    p += '【可用工具】\n' + (catalog || '（无）') + '\n\n【对话】\n';
    for (const m of picked) {
      if (m.role === 'tool') p += '【工具结果' + (m.name ? ' ' + m.name : '') + (m.tool_call_id ? ' ' + m.tool_call_id : '') + '】\n' + m.text + '\n\n';
      else if (m.role === 'assistant') {
        const calls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
        p += '【助手】\n' + (m.text ? m.text + '\n' : '') + (calls.length ? '调用工具：' + calls.map(supplyCallText).join('；') + '\n' : '') + '\n';
      } else p += (m.role === 'user' ? '【用户】\n' : '【' + m.role + '】\n') + m.text + '\n\n';
    }
    // 工具轮之后，历史末尾很容易被工具结果占据；单独重申一次当前请求，防止模型误以为“没有用户问题”。
    if (lastUser && lastToolIdx > lastUserIdx) p += '【当前用户请求】\n' + chosen.get(lastUserIdx).text + '\n\n';
    if (strict) {
      p += '【输出契约】只输出一个 JSON 对象，块外不要有任何文字、代码围栏或第二个对象：\n'
        + '调工具：{"tool_calls":[{"name":"工具名","arguments":{...}}]}\n'
        + '终答：{"content":"给用户的最终文本"}\n'
        + '兼容写法：{"tool":"工具名","args":{...}} 视为单个调用；{"final":"..."} 视为终答。\n'
        + '工具名必须来自【可用工具】；参数必须是 JSON 对象；信息足够就输出 content/final，不要重复读取同一文件。\n'
        + '根据工具执行结果继续完成【当前用户请求】；工具结果不是新的用户请求，不要反问用户想要什么。';
    } else {
      p += '【输出契约】\n'
        + '1) 需要调用工具时，只输出一个 JSON 对象：{"tool_calls":[{"name":"工具名","arguments":{...}}]}；\n'
        + '2) 不需要工具时，直接输出自然语言终答，不要 JSON 包装、不要代码围栏、不要输出 {"content":"..."}。\n'
        + '兼容写法：{"tool":"工具名","args":{...}} 视为单个调用；{"final":"..."} 视为终答。\n'
        + '工具名必须来自【可用工具】；参数必须是 JSON 对象；信息足够就直接回答，不要重复读取同一文件。\n'
        + '如果用户只是普通提问，直接回答；如果任务确实需要工具，再输出工具调用 JSON。\n'
        + '根据工具执行结果继续完成【当前用户请求】；工具结果不是新的用户请求，不要反问用户想要什么。';
    }
    return { prompt: p.trim(), meta };
  }
  function supplyToolRepairPrompt(bad, tools, userText) {
    const catalog = supplyToolCatalog(tools, 1800);
    return '[[TOOL-REPAIR]] 你上一条回复不符合工具调用契约。\n'
      + '【可用工具】\n' + (catalog || '（无）') + '\n'
      + (userText ? '当前用户请求：' + String(userText).replace(/\s+/g, ' ').slice(0, 300) + '\n' : '')
      + '请立刻重新输出且仅输出一个 JSON 对象：{"tool_calls":[{"name":"工具名","arguments":{...}}]} 或 {"content":"..."}；不要代码围栏、不要解释、不要第二个对象。\n'
      + '工具名必须来自【可用工具】，参数必须是 JSON 对象；信息足够就输出 content，不要重复读取同一文件。\n'
      + '你上一条回复开头：' + String(bad || '').replace(/\s+/g, ' ').slice(0, 240);
  }
  function supplyJsonCandidates(src) {
    const s = String(src || '');
    const fences = Array.from(s.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)).map((m) => m[1]);
    const clean = (typeof cleanDecisionNoise === 'function') ? cleanDecisionNoise(s) : s;
    return fences.concat([s, clean]);
  }
  function supplyBraceObject(t) {
    const start = t.indexOf('{');
    if (start < 0) return '';
    let depth = 0, end = -1, inStr = false, esc = false;
    for (let i = start; i < t.length; i++) {
      const ch = t[i];
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (!depth) { end = i; break; } }
    }
    return end >= 0 ? t.slice(start, end + 1) : '';
  }
  function supplyNormalizeToolCall(c, toolSet) {
    const f = (c && c.function) || c || {};
    const name = String(f.name || c.name || c.tool || '').trim();
    let args = f.arguments !== undefined ? f.arguments : (c.arguments !== undefined ? c.arguments : (c.args !== undefined ? c.args : {}));
    if (typeof args === 'string') {
      if (!args.trim()) args = {};
      else { try { args = JSON.parse(args); } catch (_) { return { bad: 'args_json' }; } }
    }
    if (args == null) args = {};
    if (typeof args !== 'object' || Array.isArray(args)) return { bad: 'args' };
    if (!toolSet.has(name)) return { bad: 'unknown_tool' };
    return { name, args };
  }
  function supplyParseToolReply(text, tools) {
    const toolSet = new Set((Array.isArray(tools) ? tools : []).map((t) => String((((t && t.function) || t || {}).name) || '')).filter(Boolean));
    for (const raw of supplyJsonCandidates(text)) {
      const base = String(raw || '').trim();
      if (!base) continue;
      const variants = [base];
      if (typeof sanitizeJsonEscapes === 'function') { variants.push(sanitizeJsonEscapes(base, false), sanitizeJsonEscapes(base, true)); }
      if (typeof dropTrailingCommas === 'function') variants.push(dropTrailingCommas(base));
      for (const v of variants) {
        const objText = supplyBraceObject(v);
        if (!objText) continue;
        let o = null;
        try { o = JSON.parse(objText); } catch (_) { continue; }
        if (!o || typeof o !== 'object') continue;
        const list = Array.isArray(o.tool_calls) ? o.tool_calls : (o.tool ? [{ name: o.tool, arguments: o.args || {} }] : (!o.content && !o.final && o.name ? [o] : []));
        if (list.length) {
          const calls = [];
          let bad = '';
          for (const c of list.slice(0, 8)) {
            const n = supplyNormalizeToolCall(c, toolSet);
            if (n.bad) { bad = n.bad; continue; }
            calls.push(n);
          }
          if (calls.length) return { calls, content: '', bad: '' };
          if (bad) return { calls: [], content: '', bad };
        }
        if (o.content !== undefined || o.final !== undefined) return { calls: [], content: String(o.content !== undefined ? o.content : o.final), bad: '' };
      }
    }
    return { calls: [], content: '', bad: 'no_decision' };
  }
  async function supplyTryStop(pid, siteRt) {
    const p = PROVIDERS.find((x) => x.id === pid);
    const rt = siteRt || RT[pid];
    if (!p || !rt || !rt.wv) return;
    try {
      await execGuest(rt.wv, `(()=>{const sels=${JSON.stringify((cfgOf(p) || {}).stop || [])};for(const s of sels){try{const b=document.querySelector(s);if(b&&b.getClientRects().length){b.click();return true}}catch(_){}}return false})()`, 3000);
    } catch (_) {}
  }
  if (window.polychat.onMcpAbort) {
    window.polychat.onMcpAbort((msg) => {
      const rec = msg && supplyAbortRounds.get(msg.callId);
      if (!rec) return;
      rec.round.aborted = true;
      if (rec.round.supplyPid) supplyTryStop(rec.round.supplyPid, rec.round.supplyRt);
    });
  }
  function mcpSupplyDaily() {
    let s = store.get('supplyDaily', null);
    const day = paceDayKey();
    if (!s || s.day !== day) s = { day, n: 0 };
    return s;
  }
  async function mcpOpenAICompletion(args, callId) {
    const norm = supplyNormMessages(args.messages);
    const lim = supplyCtxLimits();
    const tools = Array.isArray(args.tools) ? args.tools : [];
    const toolRequested = !!args.tool_mode && tools.length > 0 && args.tool_choice !== 'none';
    const profile = supplyResolveProfile(args, tools, toolRequested);
    const toolMode = toolRequested && profile !== 'chat';
    // 会话标题是 OpenCode 的独立小请求：本地立即生成短标题，避免走网页池（慢、且会输出推理长句）。
    const titleReq = !toolMode && supplyIsTitleRequest(norm);
    if (titleReq) {
      const title = supplyTitleFor(norm);
      const meta = { budget: 0, total_messages: norm.length, picked_messages: norm.length, dropped_messages: 0, prompt_truncated: false };
      const tid = 'tt_' + supplyFp('title\n' + String(args.client_ua || '') + '\n' + norm.map((m) => m.text).join('\n')).slice(0, 16);
      return {
        ok: true,
        data: {
          content: title, site: 'local', imgs: [], elapsed_ms: 0, queued_ms: 0,
          context: 'title', session: tid,
          trace: {
            session: tid, session_source: 'title', diverged: false, genesis: 'title', user_turns: 0,
            tool_mode: false, tools: 0,
            decision: { mode: 'title', reason: 'local' }, web: {}, req: meta,
            run: { status: 'done' }, reply: { chars: title.length }
          },
          tool_mode: false, tool_calls: [], tool_parse: '', tool_repair: 0
        }
      };
    }
    const lastRealUser = [...norm].reverse().find((m) => m.role === 'user' && m.text);
    if (lastRealUser) supplyLastTask = { text: lastRealUser.text, ts: Date.now(), ua: String(args.client_ua || '') };
    const built = toolMode
      ? supplyToolPromptBuild(args.messages, tools, Number(store.get('supplyToolMaxChars', 12000)) || 12000, profile)
      : supplyPromptBuild(args.messages, Math.min(Number(store.get('supplyMaxChars', 8000)) || 8000, lim.chars));
    const fullPrompt = built.prompt;
    const promptMeta = built.meta;
    if (!fullPrompt) return { ok: false, status: 400, error: 'messages 中没有可用文本' };
    // 工具请求使用独立的工具线程：同一条 Agent 任务复用站点会话，只发新增消息；
    // 不写入 031 文本会话，避免 user 轮哈希误判。
    const toolTid = toolMode ? supplyToolThreadId(args || {}, norm, tools) : ('pt_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    const toolSigs = toolMode ? norm.map(supplyToolMsgSig) : [];
    const threadRes = toolMode
      ? { thread: { id: toolTid, account: String(args.account_id || 'local'), genesis: 'tools', userTurnHashes: [], sites: {}, ts: Date.now() }, source: 'tools', diverged: false, genesis: 'tools', hashes: [] }
      : supplyResolveThread(args || {}, norm);
    const thread = threadRes.thread;
    const hashes = threadRes.hashes;
    const lastUser = [...norm].reverse().find((m) => m.role === 'user' || m.role === 'tool');
    const lastUserMsg = [...norm].reverse().find((m) => m.role === 'user');
    const emitMeta = (m) => { try { if (callId) window.polychat.mcpStream(callId, { meta: m }); } catch (_) {} };
    emitMeta({
      session: thread.id, session_source: threadRes.source, diverged: threadRes.diverged,
      user_turns: hashes.length, genesis: String(threadRes.genesis).slice(0, 12), prompt_truncated: promptMeta.prompt_truncated,
      tool_mode: toolMode, tools: tools.length, profile
    });
    const baseTrace = {
      session: thread.id, session_source: threadRes.source, diverged: threadRes.diverged,
      genesis: threadRes.genesis, user_turns: hashes.length, tool_mode: toolMode, tools: tools.length, profile
    };
    const failData = (reason) => ({
      trace: Object.assign({}, baseTrace, {
        decision: { mode: 'failed', reason }, web: {}, req: promptMeta,
        run: { status: 'failed' }, reply: { chars: 0 }
      })
    });
    const cap = store.get('supplyCap', null);
    if (typeof cap === 'number' && cap >= 0 && mcpSupplyDaily().n >= cap) {
      const d = new Date();
      const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0).getTime();
      return { ok: false, status: 429, retry_after: Math.max(1, Math.round((midnight - Date.now()) / 1000)), error: '今日供给配额已用尽（pc.supplyCap=' + cap + '/日；决议默认 null 不封顶，可在设置调整）', data: failData('quota') };
    }
    let cands = [...joined].filter((id) => PROVIDERS.some((p) => p.id === id));
    if (!cands.length) return { ok: false, status: 503, error: '没有参与聚合的站点：请在 PolyChat「链接窗口」勾选至少一个站点', data: failData('no_site') };
    if (defaultPrimary && cands.includes(defaultPrimary)) cands = [defaultPrimary, ...cands.filter((x) => x !== defaultPrimary)];
    const avail0 = cands.filter((pid) => !restrictOf(pid));
    if (!avail0.length) {
      const untils = cands.map((pid) => (restrictOf(pid) || {}).until || 0).filter((t) => t > Date.now());
      const ra = untils.length ? Math.max(1, Math.round((Math.min(...untils) - Date.now()) / 1000)) : 60;
      return { ok: false, status: 429, retry_after: ra, error: '候选站点全部处于禁言/受限冷却中（最早约 ' + ra + 's 后解禁）', data: failData('restricted') };
    }
    const capN = Math.min(8, Math.max(1, Number(store.get('supplyConcurrency', 2)) || 2));
    const queueCap = Number(store.get('queueCapMs', MCP_QUEUE_MS)) || MCP_QUEUE_MS;
    const t0 = Date.now();
    const tried = new Set();   // 本次调用已失败的站点不再重试（防单站点无限故障转移）
    const pickFree = () => {
      const healthy = avail0.filter((pid) => !siteDown(pid));
      const list = healthy.length ? healthy : avail0;
      const readyNow = (x) => {
        if (tried.has(x)) return false;
        const v = RT[x];
        if (v && v.wv && v.ready && !v.busy && !supplyReserved.has(x)) return true;
        const a = ART[x];
        return !!(a && a.wv && a.ready && !a.busy && !supplyReserved.has(x));
      };
      const pid = list.find(readyNow);
      if (pid) return pid;
      // 可见站点尚未连接/就绪时，稍等 3s 后改由隐藏 Agent webview 启动（供给不必依赖用户先开站点窗口）
      if (Date.now() - t0 > 3000) return list.find((x) => !supplyReserved.has(x) && !tried.has(x)) || '';
      return '';
    };
    // 准入：人工优先（sending=人工轮/聚合工具）+ 并发上限 + 有空闲站点
    let pid = '';
    while (!pid) {
      if (Date.now() - t0 > queueCap) {
        return { ok: false, status: 504, error: '排队 ' + Math.round(queueCap / 1000) + 's 后仍无空闲站点（人工优先 + 并发上限 ' + capN + '），请稍后重试', data: failData('queue') };
      }
      if (!sending && supplyReserved.size < capN) {
        pid = pickFree();
        if (pid) { supplyReserved.set(pid, callId); break; }
      }
      await sleep(300);
    }
    const queuedMs = Date.now() - t0;
    const round = mcpNewRound(fullPrompt);
    round.supply = true;
    round.supplyPid = pid;
    round.onDelta = (text) => {
      try { window.polychat.mcpStream(callId, { text, site: round.supplyPid, context: round.supplyContext || '' }); } catch (_) {}
    };
    if (callId) supplyAbortRounds.set(callId, { round });
    const timeoutMs = mcpClampTimeout(args.timeout_ms, 180000);
    let chosen = '', chosenTrace = null;
    const toolOut = { calls: [], parse: '', repair: 0, content: '', profile };
    const errs = [];
    try {
      let cur = pid;
      while (cur && !round.aborted) {
        const p = PROVIDERS.find((x) => x.id === cur);
        if (!p) break;
        // 供给轮使用隐藏 Agent webview（同 persist 分区共享登录，但与用户可见会话完全隔离）
        const art = agentRuntimeFor(cur);
        round.supplyPid = cur;
        round.supplyRt = art;
        round.replies[cur] = { status: 'pending', text: '' };
        let plan;
        try {
          plan = toolMode
            ? await supplyToolPlan(toolTid, cur, norm, toolSigs, fullPrompt, lastUserMsg || lastUser, art)
            : await supplySitePlan(thread, cur, fullPrompt, lastUser, art);
        } catch (_) { plan = { mode: 'fresh', reason: 'plan-error', prompt: fullPrompt, web: {} }; }
        round.supplyContext = plan.mode;
        round.supplyReason = plan.reason;
        emitMeta({
          context: plan.mode, reason: plan.reason, web: plan.web || {},
          prompt_truncated: plan.mode === 'fresh' ? promptMeta.prompt_truncated : false
        });
        if (plan.mode === 'fresh') {
          try { delete thread.sites[cur]; supplySaveThreads(); } catch (_) {}
          const rt0 = Date.now();
          const ready = await supplyPrepareFresh(cur, art);
          plan.reset_ms = Date.now() - rt0;
          if (!ready) {
            round.replies[cur] = { status: 'failed', error: '新建网页会话失败：站点未就绪（可到站点窗口刷新后重试）' };
          }
        }
        const pending = round.replies[cur] || {};
        if (round.aborted) break;
        if (!pending.error) {
          round.prompt = plan.prompt;
          const payload = buildPayload(plan.prompt, [], null);
          if (hxLiveSite(p)) await paceWait(cur);
          paceCountRound(cur, 'supply', plan.prompt);
          await runProvider(p, round, payload, timeoutMs, art);
        }
        let rr = round.replies[cur] || {};
        if (rr.status === 'done') {
          chosen = cur;
          siteHealthMark(cur, true);
          let outText = String(rr.text || '');
          let toolRepair = 0;
          let parsed = null;
          if (toolMode) {
            const forceCall = profile === 'tools-strict' || args.tool_choice === 'required';
            const hasToolResult = norm.some((m) => m.role === 'tool');
            const acceptNatural = (parsed, text) => {
              if (!parsed || parsed.bad !== 'no_decision' || profile !== 'tools-auto' || forceCall) return parsed;
              const natural = supplyStripInternal(text);
              if (!natural || /^\s*(?:```(?:json)?|\{)/i.test(natural) || supplyLooksToolIntent(natural, tools, hasToolResult)) return parsed;
              return { calls: [], content: natural, bad: '' };
            };
            parsed = acceptNatural(supplyParseToolReply(outText, tools), outText);
            const needRepair = parsed.bad || (!parsed.calls.length && !parsed.content) || (forceCall && !parsed.calls.length);
            if (needRepair) {
              toolRepair = 1;
              const repairPrompt = supplyToolRepairPrompt(outText, tools, lastUserMsg && lastUserMsg.text);
              round.prompt = repairPrompt;
              round.replies[cur] = { status: 'pending', text: '' };
              const repairPayload = buildPayload(repairPrompt, [], null);
              await runProvider(p, round, repairPayload, timeoutMs, art);
              rr = round.replies[cur] || {};
              if (rr.status === 'done') {
                outText = String(rr.text || '');
                parsed = acceptNatural(supplyParseToolReply(outText, tools), outText);
              }
            }
            if (parsed && parsed.calls.length) {
              toolOut.calls = parsed.calls.map((c, i) => ({
                id: 'call_' + supplyFp(toolTid + ':' + cur + ':' + i + ':' + Date.now()).slice(0, 12),
                type: 'function',
                function: { name: c.name, arguments: JSON.stringify(c.args || {}) }
              }));
              toolOut.content = '';
              toolOut.parse = 'ok';
            } else {
              toolOut.calls = [];
              toolOut.content = supplyStripInternal((parsed && parsed.content) || outText);
              toolOut.parse = (parsed && parsed.content) ? 'ok' : 'failed';
            }
            toolOut.repair = toolRepair;
          }
          const timeoutPartial = /\[等待超时，以上为已生成部分\]\s*$/.test(outText) || !!round.aborted;
          let lateGrowth = 0;
          if (!timeoutPartial) {
            await sleep(350);
            const post = await supplyProbe(cur, art);
            if (post && post.text) {
              lateGrowth = Math.max(0, String(post.text).length - String(outText).length);
              if (lateGrowth < 8) lateGrowth = 0;
            }
          }
          let remembered;
          if (toolMode) {
            let info = null;
            try { info = await convInfoOf(cur, art); } catch (_) {}
            const cid = (info && (info.cid || info.url)) || art.url || '';
            // 修复过的对话已被原始 prose/repair 污染，下一步强制新建，避免复用到脏上下文。
            if (toolRepair) supplyToolSites.delete(toolTid);
            else supplyToolRemember(toolTid, cur, cid, toolSigs);
            remembered = { cid, cidSource: cid ? 'url' : 'synthetic', acked: toolSigs.length };
          } else {
            remembered = await supplyRemember(thread, cur, plan, outText, hashes, art);
          }
          const tracedReq = plan.mode === 'reuse'
            ? Object.assign({}, promptMeta, { prompt_truncated: false, dropped_messages: 0, sys_clipped: false, last_user_clipped: false, picked_messages: 1 })
            : promptMeta;
          chosenTrace = Object.assign({}, baseTrace, {
            decision: { mode: plan.mode, reason: plan.reason },
            web: Object.assign({}, plan.web || {}, {
              cid_after: remembered.cid,
              cid_source: remembered.cidSource,
              cid_missing: !remembered.cid,
              acked_after: remembered.acked
            }),
            req: tracedReq,
            run: {
              status: 'done', reset_ms: plan.reset_ms || 0, failovers: errs.slice(),
              timeout_partial: timeoutPartial, late_growth_chars: lateGrowth,
              tool_mode: toolMode, tool_calls: toolOut.calls.length, tool_parse: toolOut.parse, tool_repair: toolRepair
            },
            reply: { tail_suspect: supplyReplySuspect(outText), chars: outText.length, tool_calls: toolOut.calls.length }
          });
          break;
        }
        try { delete thread.sites[cur]; supplySaveThreads(); } catch (_) {}
        errs.push(cur + '：' + String(rr.error || '未成功'));
        siteHealthMark(cur, false, rr.error || '未成功');
        supplyReserved.delete(cur);
        tried.add(cur);
        if (round.aborted) break;
        const next = pickFree();
        if (!next) break;
        supplyReserved.set(next, callId);
        cur = next;
      }
      if (!chosen) {
        const msg = round.aborted ? '请求已取消' : ('候选站点全部失败 → ' + errs.join('；')).slice(0, 400);
        return {
          ok: false, status: round.aborted ? 499 : 502, error: msg,
          data: { trace: Object.assign({}, baseTrace, { decision: { mode: round.aborted ? 'aborted' : 'failed', reason: 'all_failed' }, web: {}, req: promptMeta, run: { status: round.aborted ? 'aborted' : 'failed', failovers: errs.slice() }, reply: { chars: 0 } }) }
        };
      }
      const s = mcpSupplyDaily(); s.n++; store.set('supplyDaily', s);
      const r = round.replies[chosen];
      const finalContent = supplyStripInternal(toolMode ? toolOut.content : (r.text || ''));
      return {
        ok: true,
        data: {
          content: finalContent, site: chosen, imgs: hxImgsOf(r.html), elapsed_ms: Date.now() - round.ts, queued_ms: queuedMs,
          context: chosenTrace ? chosenTrace.decision.mode : '', context_reason: chosenTrace ? chosenTrace.decision.reason : '',
          session: thread.id, trace: chosenTrace,
          tool_mode: toolMode, tool_calls: toolMode ? toolOut.calls : [],
          tool_parse: toolOut.parse, tool_repair: toolOut.repair, tool_profile: profile
        }
      };
    } finally {
      if (callId) supplyAbortRounds.delete(callId);
      for (const [k, v] of [...supplyReserved]) if (v === callId) supplyReserved.delete(k);
    }
  }

  /* ---------------- FR-6 记忆工具（与「记忆库」UI 同源：memory.js 的 memories/persistMemory） ---------------- */
  async function mcpMemorySearch(args, ctx) {
    if (typeof memories === 'undefined' || typeof memorySearchResult !== 'function') return { ok: false, error: '记忆模块未加载' };
    const r = await memorySearchResult(args || {}, { scope: 'all', limit: 10 }, ctx);
    if (!r.ok) return r;
    const { ok, ...data } = r;
    return { ok: true, data };
  }
  async function mcpMemoryWrite(args, ctx) {
    if (typeof memories === 'undefined' || typeof memoryWriteResult !== 'function') return { ok: false, error: '记忆模块未加载' };
    const r = await memoryWriteResult(args || {}, 'mcp', ctx);
    if (!r.ok) return r;
    const { ok, ...data } = r;
    return { ok: true, data };
  }

  /* ---------------- 任务分发（主进程 mcp-task → 执行 → mcp-reply） ---------------- */
  window.polychat.onMcpTask(async (task) => {
    if (!task || !task.callId) return;
    let out;
    try {
      if (task.tool === 'site_status') out = { ok: true, data: mcpSiteStatus() };
      else if (task.tool === 'aggregate_ask') out = await mcpAggregateAsk(task.args || {});
      else if (task.tool === 'site_image_gen') out = await mcpSiteImageGen(task.args || {});
      else if (task.tool === 'openai_completion') out = await mcpOpenAICompletion(task.args || {}, task.callId);
      else if (task.tool === 'memory_search') out = await mcpMemorySearch(task.args || {}, task.accessContext);
      else if (task.tool === 'memory_write') out = await mcpMemoryWrite(task.args || {}, task.accessContext);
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
    const scopeEl = $('#mcpScope');
    if (scopeEl) {
      const aid = st.accountId || 'local';
      scopeEl.textContent = (aid === 'local' ? '本机匿名 · local' : aid)
        + (Array.isArray(st.scopes) && st.scopes.length ? ' · ' + st.scopes.join(',') : '');
    }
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
  const MCP_DEBUG = {
    mcpSiteStatus, mcpAggregateAsk, mcpSiteImageGen, mcpOpenAICompletion, refreshMcp,
    mcpSetBusy: (on) => { sending = !!on; },
    supplyToolStats: () => Object.assign({}, supplyToolStats),
    supplyToolSites: () => [...supplyToolSites.entries()].map(([id, s]) => ({ id, pid: s.pid, cid: s.cid, turns: s.turns, seen: (s.seen || []).length, ts: s.ts })),
    supplyIsTitleRequest, supplyTitleFor, supplyLastTask: () => Object.assign({}, supplyLastTask),
    supplyThreads: () => [...supplyThreads.values()].map((t) => ({
      id: t.id, genesis: t.genesis, user_turns: (t.userTurnHashes || []).length, ts: t.ts,
      sites: Object.entries(t.sites || {}).map(([pid, s]) => ({ pid, cid: s.cid, cidSource: s.cidSource, acked: s.ackedUserTurns, chars: s.chars, turns: s.turns, ts: s.ts }))
    }))
  };
  let mcpAugN = 0;
  const mcpAugIv = setInterval(() => {
    if (window.PolyChatDebug) { Object.assign(window.PolyChatDebug, MCP_DEBUG); clearInterval(mcpAugIv); }
    else if (++mcpAugN > 60) clearInterval(mcpAugIv);
  }, 100);
