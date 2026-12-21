/* 聚言 PolyChat — 回复生命周期：runProvider/sendPrompt/retry/抓取/持久化/stale 修复/导出 *
 * classic script：与其余 src/*.js 共享全局词法作用域，加载顺序见 index.html（拼接序＝原 app.js 执行序）。 */
'use strict';
  /* ---------------- 封禁缓解（#31）：每站自动发送节奏闸 + 禁言横幅检测 ----------------
     调研见 docs/platform-terms.md：八家免费网页端均禁止/限制自动化访问，目标=降风控命中+知情，非"合规"。
     节奏闸只约束自动发送（Harness/Agent 循环步骤）：间隔 6–12s 随机抖动 + 每站每日 30 轮上限；
     人工触发的聚合发送不受节奏闸限制（本身即人工节奏）。演示站点跳过（回归步序确定）。
     禁言检测：每 5s 扫各已连接站点的横幅类容器；命中→持久化受限态（含解析出的解禁时间）→
     runProvider/agentAsk 硬拦截 + 循环内自动停止；横幅连续 2 次消失→解除。 */
  const PACE_MIN = 6000, PACE_JIT = 6000, PACE_DAILY_CAP = 30;
  const paceLast = {};                 // pid -> 上次自动发送时刻（会话内记忆，不持久化）
  let restrict = store.get('restrict', {});   // pid -> {until, hit, text, ts, clean}
  function paceDayKey() { const d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function paceState() {
    let s = store.get('paceDaily', null);
    const day = paceDayKey();
    if (!s || s.day !== day) s = { day, counts: {} };
    return s;
  }
  // FR-5：30 次/日节奏闸上限放宽为可配置（pc.paceDailyCap）；默认 null＝不封死（#36「以数据换认知」决议）
  function paceCap() { const v = store.get('paceDailyCap', null); return (typeof v === 'number' && v > 0) ? Math.floor(v) : null; }
  function paceDailyLeft(pid) { const cap = paceCap(); if (cap == null) return 999999; return Math.max(0, cap - (paceState().counts[pid] || 0)); }
  function paceCountRound(pid, src, sig) { const s = paceState(); s.counts[pid] = (s.counts[pid] || 0) + 1; store.set('paceDaily', s); banLogCall(pid, src || 'hx', sig); }

  /* ---------------- 封禁复盘取证账本（FR-2a / todo-002） ----------------
     决议「日额度不封顶、以数据换认知」的还债机制：每次发送记一笔（24h 滚动，来源桶+请求指纹），
     禁言横幅命中时把当时 24h 画像落盘 pc.banLog + docs/ban-forensics/，作为后续定闸的唯一依据。 */
  function banLogCall(pid, src, sig) {
    try {
      const cutoff = Date.now() - 24 * 3600 * 1000;
      let c = store.get('banCalls', []);
      if (!Array.isArray(c)) c = [];
      c.push({ ts: Date.now(), pid, src: src || 'auto', sig: String(sig || '').replace(/\s+/g, ' ').slice(0, 60) });
      store.set('banCalls', c.filter((x) => x && x.ts >= cutoff).slice(-2000));
    } catch (_) {}
  }
  function banProfileOf(pid) {
    const cutoff = Date.now() - 24 * 3600 * 1000;
    const all = (store.get('banCalls', []) || []).filter((x) => x && x.ts >= cutoff);
    const mine = all.filter((x) => x.pid === pid).sort((a, b) => a.ts - b.ts);
    const bySrc = {}; const bySite = {};
    all.forEach((x) => { bySrc[x.src] = (bySrc[x.src] || 0) + 1; bySite[x.pid] = (bySite[x.pid] || 0) + 1; });
    const gaps = [];
    for (let i = 1; i < mine.length; i++) gaps.push(Math.round((mine[i].ts - mine[i - 1].ts) / 1000));
    gaps.sort((a, b) => a - b);
    return {
      window_h: 24, total_all: all.length, total_site: mine.length,
      by_src: bySrc, by_site: bySite,
      gap_min_s: gaps.length ? gaps[0] : null, gap_med_s: gaps.length ? gaps[Math.floor(gaps.length / 2)] : null,
      fingerprints: mine.slice(-10).map((x) => new Date(x.ts).toLocaleTimeString('zh-CN') + ' [' + x.src + '] ' + x.sig)
    };
  }
  async function banForensics(pid, hit, until) {
    try {
      const profile = banProfileOf(pid);
      const ev = { ts: Date.now(), pid, hit: hit || '未知横幅', until: until || null, profile, file: null };
      let log = store.get('banLog', []);
      if (!Array.isArray(log)) log = [];
      log.push(ev);
      const d = new Date(ev.ts);
      const pad = (n) => String(n).padStart(2, '0');
      const fname = 'ban-' + pid + '-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + '-' + pad(d.getSeconds()) + '.md';
      const rel = 'polychat/docs/ban-forensics/' + fname;
      const md = '# 封禁复盘取证：' + pid + '\n\n'
        + '- 命中：' + ev.hit + (ev.until ? '（预计解禁 ' + new Date(ev.until).toLocaleString('zh-CN') + '）' : '') + '\n'
        + '- 记录时间：' + fmtTime(ev.ts) + '\n\n'
        + '## 前 24h 调用画像\n\n'
        + '- 总调用：' + profile.total_all + ' 次（本站 ' + profile.total_site + ' 次）\n'
        + '- 来源桶：' + JSON.stringify(profile.by_src) + '\n'
        + '- 站点分布：' + JSON.stringify(profile.by_site) + '\n'
        + '- 本站相邻调用间隔：最短 ' + (profile.gap_min_s == null ? '—' : profile.gap_min_s + 's') + ' / 中位 ' + (profile.gap_med_s == null ? '—' : profile.gap_med_s + 's') + '\n\n'
        + '## 请求指纹（本站最近 ' + profile.fingerprints.length + ' 条）\n\n```\n' + profile.fingerprints.join('\n') + '\n```\n\n'
        + '> 决议（#36）：日额度不封顶、以数据换认知——本画像是后续定闸的唯一依据。\n';
      const w = await window.polychat.harness.write({ path: rel, content: md });
      if (w && w.ok) ev.file = rel;
      store.set('banLog', log.slice(-50));
      toast('封禁复盘画像已落盘：' + (ev.file || '（写入失败，仅存本地账本）'), 'warn');
      return { ok: true, event: ev };
    } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
  }
  function paceDelayFor(pid, nowMs, lastTs) {
    const last = lastTs !== undefined ? lastTs : (paceLast[pid] || 0);
    return Math.max(0, last + PACE_MIN + Math.floor(Math.random() * PACE_JIT) - nowMs);
  }
  async function paceWait(pid) { const w = paceDelayFor(pid, Date.now()); if (w > 0) await sleep(w); paceLast[pid] = Date.now(); }
  function paceGuard(pid, live) {
    if (!live) return true;
    const cap = paceCap();
    return cap == null ? true : paceDailyLeft(pid) > 0;   // 默认不封死，仅显式配置才设上限
  }
  /* FR-5 站点健康（存在性护栏，非额度护栏）：连续失败 ≥3 → 供给路由临时降权 10 分钟（仅该站）；
     成功一次清零；禁言由横幅 until 硬拦（restrictOf），本表只做路由权重与可视化。 */
  function siteHealthAll() { return store.get('siteHealth', {}) || {}; }
  function siteHealthOf(pid) { return siteHealthAll()[pid] || null; }
  function siteHealthMark(pid, ok, err) {
    const h = siteHealthAll();
    const cur = h[pid] || { fail: 0 };
    if (ok) h[pid] = { fail: 0, lastError: '', ts: Date.now(), downUntil: 0 };
    else {
      const fail = (cur.fail || 0) + 1;
      h[pid] = { fail, lastError: String(err || '').slice(0, 120), ts: Date.now(), downUntil: fail >= 3 ? Date.now() + 10 * 60 * 1000 : 0 };
    }
    store.set('siteHealth', h);
    return h[pid];
  }
  function siteDown(pid) { const h = siteHealthOf(pid); return !!(h && h.downUntil && h.downUntil > Date.now()); }
  function restrictRefresh() { restrict = store.get('restrict', {}); }
  function restrictOf(pid) {
    const r = restrict[pid];
    if (!r) return null;
    if (r.until && Date.now() > r.until) { delete restrict[pid]; store.set('restrict', restrict); return null; }
    return r;
  }
  function restrictMsg(r) { return '站点受限（' + (r.hit || '限制横幅') + (r.until ? '，至 ' + new Date(r.until).toLocaleString('zh-CN') : '') + '）：已暂停发送，解禁后自动恢复'; }
  async function scanRestrictPid(pid) {
    const p = PROVIDERS.find((x) => x.id === pid);
    const rt = RT[pid];
    if (!p || !rt || !rt.wv || !rt.ready) return;
    let res;
    try { res = await execGuest(rt.wv, '(' + guestRestrict.toString() + ')()', 5000); } catch (_) { return; }
    if (!res) return;
    const cur = restrict[pid];
    if (res.hit) {
      if (!cur || cur.until !== res.until || cur.text !== res.text) {
        restrict[pid] = { until: res.until || 0, hit: res.hit, text: res.text, ts: Date.now(), clean: 0 };
        store.set('restrict', restrict);
        toast(p.name + ' 检测到限制横幅（' + res.hit + '）' + (res.until ? '，至 ' + new Date(res.until).toLocaleString('zh-CN') : '') + '：已暂停该站发送', 'err');
        banForensics(pid, res.hit, res.until).catch(() => {});   // FR-2a：命中即固化当时 24h 调用画像
        if (agRun && agRun.status === 'running' && agRun.brain === pid) {
          agStopFlag = true;
          if (typeof agRuntime !== 'undefined' && agRuntime) {
            hxStopped.add(agRuntime.round.id);
            agRuntime.round.aborted = true;
            const key = agRuntime.round.id + ':' + agRuntime.brain;
            const r = hxPermResolve.get(key);
            if (r) { hxPermResolve.delete(key); r(false); }
          }
        }
      } else cur.clean = 0;
    } else if (cur) {
      cur.clean = (cur.clean || 0) + 1;
      if (cur.clean >= 2) { delete restrict[pid]; store.set('restrict', restrict); toast(p.name + ' 限制横幅已消失，恢复发送', 'ok'); }
      else store.set('restrict', restrict);
    }
  }
  setInterval(() => { [...joined].forEach((pid) => { scanRestrictPid(pid); }); }, 5000);

  /* P0 旁路观测：从主进程 netCapture 取本轮（ts >= sinceTs、匹配 wcId）已完成且解析好的 SSE 正文；
     未接入 / 未附加 / 超时返回 null，由 DOM 文本兜底（SSE 主，DOM 备）。 */
  async function fetchSseReply(pid, sinceTs, wcId, waitMs) {
    try {
      const nc = window.polychat && window.polychat.netCapture;
      if (!nc || typeof nc.stats !== 'function' || typeof nc.list !== 'function' || typeof nc.get !== 'function') return null;
      const st = await nc.stats();
      const att = st && Array.isArray(st.attached) ? st.attached : [];
      if (!att.some((a) => a && a.pid === pid && (!wcId || a.wcId === wcId))) return null;
      const deadline = Date.now() + Math.max(0, waitMs == null ? 2500 : waitMs);
      for (;;) {
        const metas = await nc.list({ pid, limit: 50 });
        const hits = (metas || []).filter((m) => m && m.sse && m.finished && m.textLen > 0 && m.ts >= sinceTs && (!wcId || m.wcId === wcId));
        const hit = hits[hits.length - 1];
        if (hit) {
          const full = await nc.get(hit.id);
          if (full && full.sse && full.finished && full.text) return full;
        }
        if (Date.now() >= deadline) break;
        await sleep(Math.min(250, Math.max(50, deadline - Date.now())));
      }
    } catch (_) {}
    return null;
  }
  async function resolveProviderReply(pid, sinceTs, wcId, domText, signal, waitMs) {
    const dom = String(domText || '');
    const sig = signal || 'dom_stable';
    const cutOf = (t) => (typeof hxCutKind === 'function' ? hxCutKind(t) : '');
    const sse = await fetchSseReply(pid, sinceTs, wcId, waitMs);
    if (sse && sse.text) {
      const text = String(sse.text).trim();
      if (text) {
        return {
          source: 'sse',
          finishSignal: 'sse_finished',
          complete: sig !== 'timeout' && !!sse.finished && !sse.truncated,
          cutKind: cutOf(text),
          text, answerText: text, thinkText: String(sse.think || '')
        };
      }
    }
    const cut = cutOf(dom);
    return {
      source: 'dom',
      finishSignal: sig,
      complete: sig !== 'timeout' && !cut,
      cutKind: cut,
      text: dom, answerText: dom, thinkText: ''
    };
  }

  async function runProvider(p, round, payload, timeoutMs, siteRt) {
    const rt = siteRt || RT[p.id];
    const transient = !!(round.transient || siteRt);
    const r = round.replies[p.id];
    // 统一回复契约（P0）：每轮 provider 回复重置，完成时写入 source/finishSignal/complete/cutKind/answerText
    r.source = '';
    r.finishSignal = '';
    r.complete = false;
    r.cutKind = '';
    r.answerText = '';
    r.thinkText = '';
    r.sseSince = 0;
    r.sseWcId = 0;
    // 供给轮在飞时占用站点：人工 UI 轮最多等 30s 让出；仍占用则报错而不是硬撞（同站两路注入会串话）
    if (!round.supply && typeof waitSupplySiteFree === 'function') {
      await waitSupplySiteFree(p.id, 30000);
      if (typeof supplySiteBusy === 'function' && supplySiteBusy(p.id)) {
        finish('failed', '', '站点正被外部供给调用占用（30s 未释放），请稍后重试');
        return;
      }
    }
    rt.busy = true; if (!transient) patchCard(p.id);
    const finish = (status, text, error, meta) => {
      r.status = status;
      if (text !== undefined) r.text = text;
      r.error = error;
      const m = meta || {};
      if (m.source) r.source = m.source;
      if (m.finishSignal) r.finishSignal = m.finishSignal;
      if (m.complete !== undefined) r.complete = !!m.complete;
      if (m.cutKind !== undefined) r.cutKind = String(m.cutKind || '');
      if (m.answerText !== undefined) r.answerText = String(m.answerText || '');
      else if (status === 'done' && r.answerText === '') r.answerText = String(r.text || '');
      if (m.thinkText !== undefined) r.thinkText = String(m.thinkText || '');
      if (status === 'done') {
        if (!r.source) r.source = 'dom';
        if (!r.finishSignal) r.finishSignal = 'dom_stable';
      }
      r.live = null;
      rt.busy = false; if (!transient) patchCard(p.id);
      // Harness 循环期间协议原文不上屏：由 hxDrive 收敛为思考/终答后统一渲染，避免卡片高度来回跳
      if (!transient) {
        if (!hxQuiet.has(round.id + ':' + p.id)) updateReplyCard(round, p.id);
        else updateReplyLive(round, p.id);
        persistHistory();
      }
    };
    // 禁言/限制硬拦截（#31）：受限站点一律不发（人工/自动/重试同闸），卡片如实报错
    const rst = restrictOf(p.id);
    if (rst) { finish('failed', '', restrictMsg(rst)); return; }
    try {
      if (!rt.wv) { if (siteRt) connectAgent(p); else connect(p); }
      // 等待 dom-ready（可见站点 20s；隐藏 Agent 首次冷启动放宽到 40s）
      const readyTries = siteRt ? 80 : 40;
      for (let i = 0; i < readyTries && !rt.ready; i++) await sleep(500);
      if (!rt.ready) throw new Error('站点尚未加载完成');
      // 站点仍在生成（上一轮被取消/超时残留）时先等停止按钮消失（≤30s），避免消息重叠
      for (let i = 0; i < 60; i++) {
        let s0;
        try { s0 = await execGuest(rt.wv, guestInvoke(guestPoll, cfgOf(p)), 8000); } catch (_) { break; }
        if (!s0 || !s0.stopVisible) break;
        if (round.aborted) throw new Error('请求已取消');
        await sleep(500);
      }
      // 等待输入框就绪（登录跳转/账号切换后整页重载，直接报「加载受限」会误伤）
      const pre = await waitSendReady(rt, p);

      const sseSince = Date.now();
      const sendRes = await execGuest(rt.wv,
        '(' + guestSend.toString() + ')(' + JSON.stringify(cfgOf(p)) + ',' + JSON.stringify(payload) + ')', 30000);
      if (!sendRes || !sendRes.ok) throw new Error(sendRes && sendRes.error === 'NO_COMPOSER' ? '找不到输入框：请在「调校」中更新选择器' : '注入失败');
      const before = sendRes.before || 0;
      // 发送成功即进入「生成中」：过程条从这一刻开始计时，不再停留在「排队中」
      r.status = 'streaming';
      r.live = { ms: 0, chars: 0, progress: '', quiet: !transient && hxQuiet.has(round.id + ':' + p.id) };
      if (!transient) updateReplyLive(round, p.id);

      const t0 = Date.now();
      const baseText = pre.text || '';
      const baseStop = !!pre.stopVisible;
      let lastText = '', lastHtml = '', stable = 0, lastDelta = '';
      let firstPoll = true;
      const sseWcId = (() => { try { return rt.wv && typeof rt.wv.getWebContentsId === 'function' ? (rt.wv.getWebContentsId() || 0) : 0; } catch (_) { return 0; } })();
      // 供 Harness 在 DOM 提前收尾/沉降后回查本轮已完成 SSE，避免把搜索过程或截断 DOM 当终答
      r.sseSince = sseSince;
      r.sseWcId = sseWcId;
      // 完成收口：优先采用本轮 SSE 旁路完整正文（含 source/finishSignal/complete/cutKind），未命中时保留 DOM 结果兜底
      const finishDone = async (domText, signal, opts) => {
        const o = opts || {};
        const suffix = o.suffix || '';
        const meta = await resolveProviderReply(p.id, sseSince, sseWcId, domText, signal, o.waitMs);
        rt.lastText = domText;
        const finalText = meta.text + suffix;
        if (meta.source === 'sse' && typeof mdToHtml === 'function') r.html = mdToHtml(finalText);
        else r.html = await inlineHtml(p, lastHtml, rt);
        finish('done', finalText, undefined, {
          source: meta.source,
          finishSignal: meta.finishSignal,
          complete: meta.complete,
          cutKind: meta.cutKind,
          thinkText: meta.thinkText,
          answerText: meta.answerText + suffix
        });
      };
      while (Date.now() - t0 < timeoutMs) {
        if (round.aborted) throw new Error('请求已取消');
        // 首轮尽快探测，之后 500ms 一轮：长回复期间能更早看到增量文本与站点进度
        await sleep(firstPoll ? 250 : 500);
        firstPoll = false;
        let s;
        try { s = await execGuest(rt.wv, guestInvoke(guestPoll, cfgOf(p)), 8000); }
        catch (_) { continue; }
        // 过程条：即使还没有正文，也把用时/已收字数/站点进度上屏，避免长回复看起来卡死
        r.live = {
          ms: Date.now() - t0,
          chars: (s.text || '').length,
          progress: s.thinkHead || '',
          quiet: !transient && hxQuiet.has(round.id + ':' + p.id)
        };
        if (!transient) updateReplyLive(round, p.id);
        // 「有新内容」= 回复节点增多，或末条回复文本相对发送前发生变化
        const changed = s.count > before || (!!s.text && s.text !== baseText);
        // 停止按钮只有在「发送后才出现」时才作为生成中信号；
        // 选择器误匹配到常驻元素（发送前就可见）时忽略它，避免永远等待
        const stopVeto = s.stopVisible && !baseStop;
        // 站点声明了空闲信号（如 DeepSeek 输入框回归）时，信号缺失＝仍在生成，否决「文本稳定」完成判定
        const idleVeto = s.idleSig === false;
        // 本地演示站流式光标仍在＝仍在生成，否决「文本稳定」（防高负载节流假稳定收下半截 JSON）
        const cursorVeto = !!s.streamCursor;
        if (s.text && changed) {
          if (s.text === lastText) stable++; else { stable = 0; lastText = s.text; }
          // html 每轮刷新（不再只在文本变化时取）：图片/代码块壳常在文本稳定后才落地，
          // 收尾取的是 lastHtml，过期会让 Harness 拿不到最终 img src（#34 下载链路）
          if (s.html) lastHtml = s.html;
          r.text = s.text; r.html = s.html || ''; r.status = 'streaming';
          if (!transient && !hxQuiet.has(round.id + ':' + p.id)) updateReplyCard(round, p.id);
          // 供给我真流式：把站点增量文本推给主进程写 SSE（UI 轮无 onDelta，不受影响）
          if (typeof round.onDelta === 'function' && s.text !== lastDelta) {
            lastDelta = s.text;
            try { round.onDelta(s.text, p.id); } catch (_) {}
          }
        }
        const idleReady = s.composerEmpty && s.sendState !== 'disabled';
        // 长文/结构未闭合时不按 1.5s 就收尾：给流式续写留出沉降时间，避免前端半截正文被当成完成
        const openText = !!(typeof hxCutKind === 'function' && hxCutKind(lastText));
        const needStable = openText ? 10 : (String(lastText || '').length > 2600 ? 6 : 3);
        // 完成：有新内容 + 文本连续稳定 + 无有效停止信号 + 空闲信号未否决
        if (changed && lastText && !stopVeto && !idleVeto && !cursorVeto && stable >= needStable) {
          await finishDone(lastText, 'dom_stable');
          return;
        }
        // 兜底：停止按钮残留可见，但文本已长时间稳定且输入区空闲 → 视为完成
        if (changed && lastText && stopVeto && !idleVeto && !cursorVeto && stable >= Math.max(8, needStable) && idleReady) {
          await finishDone(lastText, 'stop');
          return;
        }
        // 25s 仍无新内容且输入框没清空 → 发送未生效
        if (!changed && Date.now() - t0 > 25000 && !s.composerEmpty) {
          throw new Error('发送未生效：站点可能改版或需要人机验证，请打开站点窗口手动发送后点「抓取」');
        }
      }
      if (lastText) await finishDone(lastText, 'timeout', { suffix: '\n\n[等待超时，以上为已生成部分]', waitMs: 0 });
      else throw new Error('等待回复超时');
    } catch (e) {
      finish('failed', r.text || '', e.message || String(e));
    }
  }

  /* 发送前等待输入框就绪（2026-12-10 豆包游客→账号登录复现）：
     账号登录/切换会整页重载，输入框晚几秒出现；旧游客会话在新身份下可能已失效，
     页面可能被站点重定向走。这里统一等待、必要时刷新或回首页，避免把正常的登录
     跳转误报成「站点加载受限」。返回可用的 guestPoll 结果；确认是登录页才抛未登录。 */
  async function waitSendReady(rt, p, isStopped) {
    const stopped = () => !!(isStopped && isStopped());
    const cfg = cfgOf(p);
    const poll = async () => {
      try { return await execGuest(rt.wv, guestInvoke(guestPoll, cfg), 8000); }
      catch (_) { return null; }
    };
    const t0 = Date.now();
    let pre = await poll();
    let reloaded = false, homed = false;
    // 登录页判定：地址命中登录路径，或页面只有登录入口（auth='out'）且无输入框。
    // 仅正文里出现「登录」字样不算（演示站说明文字、页脚协议里都有）。
    const isLoginPage = (x) => !!x && (isLoginUrl(x.url, p.loginHosts) || (x.loginHint && x.auth === 'out'));
    while (!pre || !pre.loggedIn) {
      if (stopped()) throw new Error('STOPPED');
      if (isLoginPage(pre)) throw new Error('未登录：请先在站点窗口完成登录');
      if (Date.now() - t0 > 18000) {
        if (pre && pre.loginHint) throw new Error('未登录：请先在站点窗口完成登录');
        throw new Error(pre && pre.auth === 'in'
          ? '已登录但页面没有输入框（账号切换后旧会话可能已失效）：已尝试恢复，请到站点窗口点「新会话」后重试'
          : '站点加载受限（网络/地区），可尝试刷新或更换站点');
      }
      await sleep(800);
      pre = await poll();
      // 登录后的 SPA 重载偶发卡死：6s 仍无输入框先刷新当前页
      if (!reloaded && Date.now() - t0 > 6000 && (!pre || (!pre.loggedIn && pre.auth !== 'out'))) {
        reloaded = true;
        try { rt.wv.reload(); } catch (_) {}
        for (let i = 0; i < 40 && !rt.ready; i++) await sleep(500);
        await sleep(1000);
        pre = await poll();
      }
      // 刷新仍无效且已登录：当前页很可能是失效的旧游客会话（账号切换），回站点首页恢复输入框
      if (reloaded && !homed && Date.now() - t0 > 11000 && (!pre || (!pre.loggedIn && pre.auth === 'in'))) {
        homed = true;
        rt.selfNavUntil = Date.now() + 6000;
        try { rt.wv.loadURL(p.url); } catch (_) {}
        for (let i = 0; i < 40 && !rt.ready; i++) await sleep(500);
        await sleep(1200);
        pre = await poll();
      }
    }
    return pre;
  }

  /* 发送前对齐网页侧会话：
     - 用户在网页里自己换了会话（manualNav 且会话 id 变化，或落到还没分配 id 的新会话页）→ 跟随当前会话，
       不再导航回旧绑定（长对话换新会话省额度是允许的）；
     - 否则保持原有确定性导航（进入已关联会话）；
     - 跟随用户切换时返回 reseed：网页侧没有历史，发送时补发上一轮问答。 */
  async function prepareSiteSend(pid) {
    const rt = RT[pid];
    if (!rt) return { reseed: false, cid: '', userSwitched: false };
    // 尚未连接：沿用原行为（连接并进入已关联会话）
    if (!rt.wv) await ensureBindingNav(pid);
    const hadPrev = !!rt.lastSendTs;
    const manual = !!(rt.manualNav && rt.manualNav.ts > (rt.lastSendTs || 0));
    let pre = null;
    try { pre = await convInfoOf(pid); } catch (_) {}
    const preCid = (pre && pre.cid) || '';
    const userSwitched = manual && hadPrev && (preCid ? preCid !== (rt.lastCid || '') : true);
    const hold = !!rt.holdBind && !preCid;   // 上次跟随到无 id 的新会话页，站点还没分配会话 id：继续不导航
    if (userSwitched || hold) {
      if (preCid) { const b = bindingFor(pid); if (!b || b.cid !== preCid) followBinding(pid, pre); }
      rt.holdBind = !preCid;
    } else {
      rt.holdBind = false;
      await ensureBindingNav(pid);
    }
    const info = userSwitched || hold ? pre : await convInfoOf(pid);
    const cid = (info && info.cid) || '';
    rt.lastCid = cid || (userSwitched ? '' : (rt.lastCid || ''));
    rt.lastSendTs = Date.now();
    rt.manualNav = null;
    return { reseed: userSwitched, cid, userSwitched };
  }
  /* 发送后复核：站点常在首条消息后分配会话 id，此时把默认关联跟到当前会话，避免下一轮又被导航回旧会话。 */
  async function afterSiteSend(pid) {
    const rt = RT[pid];
    if (!rt || !rt.wv) return;
    try {
      const post = await convInfoOf(pid);
      const cid = (post && post.cid) || '';
      if (cid && cid !== (rt.lastCid || '')) {
        rt.lastCid = cid;
        const b = bindingFor(pid);
        if (!b || b.cid !== cid) followBinding(pid, post);
      }
      if (cid) rt.holdBind = false;
    } catch (_) {}
    rt.lastSendTs = Date.now();
  }

  async function sendPrompt(rawPrompt, atts, targets) {
    if (sending) { toast('上一轮仍在生成中，请稍候', 'warn'); return; }
    let prompt = (rawPrompt || '').trim();
    if (!prompt && !atts.length) { toast('先输入问题或添加附件', 'warn'); return; }
    let siteTargets = targets || [...joined].filter((id) => PROVIDERS.some((p) => p.id === id));
    const prevRound = history.length ? history[history.length - 1] : null;
    const hxOn = $('#hxToggle').checked;
    // 二进制附件登记 FileStore（038 P0-T4）：上下文只带 pcfile:// 引用 + 相对路径，二进制不内联
    if (hxOn && atts.length) {
      const bin = atts.filter((a) => a.kind !== 'text' && a.dataUrl);
      const regs = [];
      for (const a of bin) {
        const r = await window.polychat.file.put({ name: a.name, dataUrl: a.dataUrl, mime: a.type, origin: 'upload', session: activeSid });
        if (r.ok) regs.push(r.file);
      }
      if (regs.length) prompt += '\n【附件资源】' + regs.map((f) => 'pcfile://' + f.id + ' (' + f.relPath + ', ' + f.mime + ', ' + f.size + 'B)').join('；');
    }
    // FR-3/FR-4：AI 大脑后端预检——不可达本轮自动回退网页协议（round.brain 如实记录实际后端）
    // 本地大脑是一等参与者：未勾选任何站点时由它直接接管（Harness 开=工具循环，关=普通对话）。
    const bWants = brainWantsAI();
    let aiCfg = null;
    if (bWants && (hxOn || !siteTargets.length || brainJoinOn())) {
      const bc = brainCfg();
      const pr = await brainProbeUrl(bc.baseURL, 2500);
      if (pr.ok) aiCfg = bc;
      else if (hxOn && siteTargets.length) toast('大脑后端不可达（' + (brainNormBase(bc.baseURL) || '未配置基地址') + '），本轮回退网页协议模式（Harness 开关不变）', 'warn');
      else if (!hxOn && siteTargets.length) toast('本地大脑不可达（' + (brainNormBase(bc.baseURL) || '未配置基地址') + '），本轮仅发送站点', 'warn');
    }
    let brainHost = false;   // Harness AI 模式的虚拟宿主：没有站点也允许「大脑 + 本机工具」直接跑
    if (!siteTargets.length) {
      if (aiCfg) {
        siteTargets = ['brain']; brainHost = true;
        toast('未勾选站点：本轮由本地大脑' + (hxOn ? '执行 Harness 循环' : '直接回答'), 'ok');
      } else {
        toast(bWants ? '未勾选站点，且本地大脑不可达：请启动 Ollama / 检查大脑配置，或勾选站点' : '请先在「链接窗口」勾选至少一个站点，或配置本地大脑', 'warn', { label: '打开本地大脑', fn: () => switchTab('brain') });
        openLink(); return;
      }
    } else if (!hxOn && aiCfg && brainJoinOn()) {
      siteTargets = siteTargets.concat(['brain']);   // 显式「参与聚合」：与站点并列回答
    }
    siteTargets.forEach((pid) => { if (pid !== 'brain') banLogCall(pid, 'manual', prompt); });   // FR-2a 取证账本：人工发送也入桶（本地大脑无风控）
    const payload = buildPayload(prompt, atts, prevRound);
    // 聚合栏「关联记忆」：按当前提问检索当前会话 + 全局记忆；普通聚合直接前缀给所有站点/大脑，
    // Harness 网页协议并入 hxProtocol，AI 后端由 round.memLine 交给 hxDrive 首轮 system。
    const mem = memAutoOn() ? await memorySemanticLine(prompt) : { line: '', titles: [], mode: 'off' };
    if (!hxOn && mem.line) payload.text = mem.line + '\n\n' + payload.text;
    if (hxOn && !aiCfg) {
      payload.text = hxProtocol(payload.text, '', mem.line, HX_MAX, HX_PHASES);
    }
    const round = {
      id: 'r' + (roundSeq++), ts: now(), at: Date.now(), prompt: prompt || '(仅附件)',
      ctx: $('#ctxToggle').checked && !!prevRound,
      ctxSrc: payload.ctxSrc || '',
      hx: hxOn ? {} : undefined,
      hxCtx: hxOn ? {} : undefined,
      memLine: mem.line || '',
      memTitles: mem.titles || [],
      memMode: mem.mode || '',
      brain: hxOn ? (aiCfg ? { mode: 'openai', baseURL: aiCfg.baseURL, model: aiCfg.model } : { mode: 'web' }) : undefined,
      atts: atts.map((a) => ({ name: a.name, kind: a.kind, size: a.size, dataUrl: a.kind === 'image' && a.dataUrl && a.dataUrl.length < 400000 ? a.dataUrl : undefined })),
      replies: {}
    };
    siteTargets.forEach((pid) => {
      // Harness AI 模式的本地大脑宿主：先落 done 空文，由 hxDrive 直接走原生 tool-calling（不经过网页）
      round.replies[pid] = { status: (hxOn && aiCfg && pid === 'brain') ? 'done' : 'queued', text: '' };
    });
    // 上下文账目基准：首轮协议全文长度（站点两侧累积，hxCtxOf 据此累加每步喂入与回复）
    if (hxOn) siteTargets.forEach((pid) => { round.hxCtx[pid] = payload.text.length; });
    history.push(round);
    renderRound(round, true);
    persistHistory();

    sending = true;
    $('#sendBtn').disabled = true;
    const nSite = siteTargets.filter((pid) => pid !== 'brain').length;
    setActivity('send', { icon: ICONS.external, label: '聚合发送', detail: (nSite ? nSite + ' 个站点' : '本地大脑') + '生成中', state: 'run', target: { tab: 'aggregate', rid: round.id } });
    const timeoutMs = parseInt($('#timeoutSel').value, 10) * 1000;
    const jobs = siteTargets.filter((pid) => pid !== 'brain').map((pid) => {
      const p = provOf(pid);
      // AI 模式：站点只作 UI host（首个真实站点），其余站点普通回复不静默；网页协议模式全部静默等收敛
      const quiet = !!round.hx && (!aiCfg || pid === siteTargets[0]);
      return async () => {
        const prep = await prepareSiteSend(pid);
        let sendPayload = payload;
        // Harness 多站并行：每站优先采纳自己上一轮的终答作上下文（不把 A 站结论硬塞给 B 站）
        if (round.hx && !aiCfg && prevRound && $('#ctxToggle').checked) {
          const per = buildPayload(prompt, atts, prevRound, pid);
          sendPayload = Object.assign({}, per, { text: hxProtocol(per.text, '', mem.line, HX_MAX, HX_PHASES) });
          round.hxCtx[pid] = sendPayload.text.length;
        }
        if (prep.reseed && prevRound) {
          if ($('#ctxToggle').checked) {
            sendPayload = buildReseedPayload(prompt, atts, prevRound, pid);
            // Harness 网页协议同样补发上一轮问答：补发文本重新包进协议，并同步上下文账目基准
            if (round.hx && !aiCfg) sendPayload = Object.assign({}, sendPayload, { text: hxProtocol(sendPayload.text, '', mem.line, HX_MAX, HX_PHASES) });
            if (round.hx) round.hxCtx[pid] = sendPayload.text.length;
            toast(p.name + ' 网页侧已是新会话：本轮已补发上一轮问答', 'ok');
          } else toast(p.name + ' 网页侧已是新会话，但「共享上下文」已关闭，本轮不带历史', 'warn');
        }
        // Harness 首轮也静默：协议 JSON 不糊上屏，收敛后由 hxDrive 渲染思考/终答
        if (quiet) hxQuiet.add(round.id + ':' + pid);
        await runProvider(p, round, sendPayload, timeoutMs);
        await afterSiteSend(pid);
        if (quiet) { hxQuiet.delete(round.id + ':' + pid); if (round.replies[pid].status !== 'done') updateReplyCard(round, pid); }
      };
    });
    // 非 Harness 轮：本地大脑显式参与聚合时，与站点并列回答（走 OpenAI 兼容后端，不经网页）
    if (!round.hx && siteTargets.indexOf('brain') >= 0) jobs.push(() => runBrainPlain(round, payload));
    if ($('#modeSel').value === 'serial') { for (const j of jobs) await j(); }
    else await Promise.all(jobs.map((j) => j()));
    // Harness 轮：回复完成后继续「命令 → 执行 → 回灌 → 终答」循环，期间保持发送锁
    if (round.hx) {
      if (aiCfg) { const host = brainHost ? 'brain' : siteTargets[0]; if (host) await hxDrive(round, host); }
      else await hxWait(round);
    }
    sending = false;
    $('#sendBtn').disabled = false;

    // 未手动选定主回复时，按全局默认采用自动落定本轮主回复
    if (!round.primary && defaultPrimary) {
      const dr = round.replies[defaultPrimary];
      if (dr && dr.status === 'done' && dr.text) {
        round.primary = defaultPrimary;
        persistHistory();
        Object.keys(round.replies).forEach((k) => paintPrimary(round, k));
      }
    }
    updateCtxSource();
    const done = Object.values(round.replies).filter((r) => r.status === 'done').length;
    const failed = siteTargets.length - done;
    const onlyBrain = siteTargets.length === 1 && siteTargets[0] === 'brain';
    if (done && !failed) toast(onlyBrain ? '本地大脑已完成本轮' : '本轮完成：' + done + ' 个站点已回复', 'ok');
    else if (done) toast(done + ' 个成功，' + failed + ' 个失败（可在卡片上重试）', 'warn');
    else toast(onlyBrain ? '本地大脑调用失败：请检查 Ollama 是否启动与大脑配置' : '本轮全部失败：请检查登录状态，或先用演示站点验证', 'err');
    setActivity('send', { icon: ICONS.external, label: '聚合发送', detail: done + ' 成功 / ' + failed + ' 失败', state: done ? (failed ? 'bad' : 'ok') : 'bad', target: { tab: 'aggregate', rid: round.id } });
  }

  /* 本地大脑普通回答（非 Harness）：走 OpenAI 兼容后端，与站点回复共用卡片/主回复/导出。 */
  async function runBrainPlain(round, payload) {
    const r = round.replies.brain || (round.replies.brain = { status: 'streaming', text: '' });
    r.status = 'streaming'; r.text = ''; r.error = '';
    updateReplyCard(round, 'brain');
    const cfg = brainCfg();
    if (cfg.mode !== 'openai' || !brainNormBase(cfg.baseURL)) {
      r.status = 'failed'; r.error = '本地大脑未配置：请在「账号与同步 → Harness 大脑后端」启用 OpenAI 兼容模式';
      updateReplyCard(round, 'brain'); persistHistory(); return;
    }
    try {
      // 本地大脑整段返回，期间只有过程条在动：用时上屏，避免长时间无反馈
      const bT0 = Date.now();
      const bIv = setInterval(() => {
        r.live = { ms: Date.now() - bT0, chars: (r.text || '').length, progress: '本地模型推理中', quiet: false };
        updateReplyLive(round, 'brain');
      }, 500);
      const bStop = () => { clearInterval(bIv); r.live = null; };
      try {
        const backend = new OpenAICompatBackend(cfg);
        const msgs = [
          { role: 'system', content: '你是聚言 PolyChat 的本地大脑（在本机运行的 OpenAI 兼容模型）。回答直接、准确、条理清晰；不确定时如实说明。' },
          { role: 'user', content: String(payload.text || '') }
        ];
        const res = await backend.chat(msgs, { timeoutMs: 300000 });
        if (!res.ok) throw new Error(res.error || ('HTTP ' + (res.status || '?')));
        r.text = res.text || '（模型返回空内容）';
        r.html = mdToHtml(r.text);
        r.status = 'done';
      } finally { bStop(); }
    } catch (e) {
      r.status = 'failed';
      r.error = '本地大脑调用失败：' + ((e && e.message) || String(e)) + '（检查 Ollama 是否启动 / 基地址与模型名）';
    }
    updateReplyCard(round, 'brain');
    persistHistory();
  }

  async function retryReply(round, pid) {
    if (pid !== 'brain' && RT[pid] && RT[pid].busy) { toast('该站点正在生成中', 'warn'); return; }
    if (hxActive.has(round.id + ':' + pid)) { toast('该回复的 Harness 循环仍在进行（含待批准），请先完成或停止', 'warn'); return; }
    const p = provOf(pid);
    round.replies[pid] = { status: 'queued', text: '' };
    updateReplyCard(round, pid);
    const prev = history[history.indexOf(round) - 1];
    const attsFull = (round.atts || []).map((a) => ({ ...a, text: a.text }));
    const payload = buildPayload(round.prompt === '(仅附件)' ? '' : round.prompt, attsFull, prev);
    const retryMem = round.memLine || (memAutoOn() ? (await memorySemanticLine(round.prompt)).line : '');
    if (!round.hx && retryMem) payload.text = retryMem + '\n\n' + payload.text;
    if (pid === 'brain') {
      if (round.hx) {
        // Harness 大脑重试：清空步骤，以 round.brain 记录的后端从头再跑（不经过网页）
        round.hx[pid] = [];
        round.hxCtx = round.hxCtx || {};
        round.hxCtx[pid] = String(round.prompt || '').length;
        round.replies[pid] = { status: 'done', text: '' };
        updateReplyCard(round, pid); persistHistory();
        await hxDrive(round, pid);
        return;
      }
      await runBrainPlain(round, payload);
      return;
    }
    if (round.hx) {
      round.hx[pid] = [];
      payload.text = hxProtocol(payload.text, '', retryMem, HX_MAX, HX_PHASES);
      round.hxCtx = round.hxCtx || {};
      round.hxCtx[pid] = payload.text.length;
    }
    if (round.hx) hxQuiet.add(round.id + ':' + pid);
    await runProvider(p, round, payload, parseInt($('#timeoutSel').value, 10) * 1000);
    if (round.hx) { hxQuiet.delete(round.id + ':' + pid); if (round.replies[pid].status !== 'done') updateReplyCard(round, pid); }
    if (round.hx) await hxDrive(round, pid);
  }

  async function captureLatest(p) {
    const rt = RT[p.id];
    if (!rt.wv || !rt.ready) { toast('请先连接该站点', 'warn'); return; }
    try {
      const b = await ensureBindingNav(p.id);
      for (let i = 0; i < 20 && !rt.ready; i++) await sleep(400);
      const s = await execGuest(rt.wv, guestInvoke(guestPoll, cfgOf(p)), 8000);
      if (!s.text) { toast('未抓取到回复内容（可在「调校」中更新回复选择器）', 'warn'); return; }
      const ih = await inlineHtml(p, s.html || '');
      const md = standardReply(ih, s.text, p.id);
      const round = {
        id: 'r' + (roundSeq++), ts: now(), prompt: '手动抓取 · ' + p.name + ' 的最新回复', ctx: false, atts: [],
        replies: { [p.id]: { status: 'done', text: md, html: mdToHtml(md) } }
      };
      history.push(round);
      renderRound(round);
      persistHistory();
      switchTab('aggregate');
      scrollThread(true);
      toast('已抓取 ' + p.name + (b ? '「' + (b.title || b.cid) + '」' : '') + ' 的最新回复', 'ok');
    } catch (e) { toast('抓取失败：' + e.message, 'err'); }
  }

  /* ---------------- 站点新会话：切断站点侧上下文 ---------------- */
  function newSession(p, silent, siteRt) {
    const rt = siteRt || RT[p.id];
    if (!rt.wv) { if (!silent) toast('请先连接该站点', 'warn'); return false; }
    if (rt.busy) { if (!silent) toast(p.name + ' 正在生成中，稍后再开新会话', 'warn'); return false; }
    rt.ready = false; rt.state = 'loading'; rt.lastText = '';
    // 本应用主动开新会话：下一轮发送按「用户换了会话」处理（不导航回旧绑定，并补发上一轮问答）
    rt.selfNavUntil = Date.now() + 6000;
    rt.manualNav = { url: p.url, ts: Date.now() };
    rt.holdBind = true;
    if (p.local) rt.wv.reload();
    else rt.wv.loadURL(p.url);
    if (!siteRt) patchCard(p.id);
    if (!silent) toast('已在 ' + p.name + ' 开启新会话，旧上下文已切断', 'ok');
    return true;
  }

  /* ---------------- 历史持久化 / 导出 / 清空 ---------------- */
  function persistHistory() {
    const slim = slimRounds(history);
    if (!store.set('history', slim)) {
      store.set('history', slim.map((r) => ({ ...r, replies: Object.fromEntries(Object.entries(r.replies).map(([k, v]) => [k, { ...v, html: '' }])) })));
    }
    // 写穿多会话：当前会话用刚瘦身的 slim，其它会话各自瘦身，避免超出 localStorage 配额
    const sessSlim = sessions.map((s) => ({ id: s.id, name: s.name, ts: s.ts, bindings: s.bindings || [], rounds: s.id === activeSid ? slim : slimRounds(s.rounds) }));
    if (!store.set('sessions', sessSlim)) {
      store.set('sessions', sessSlim.map((s) => ({ ...s, rounds: s.rounds.map((r) => ({ ...r, replies: Object.fromEntries(Object.entries(r.replies).map(([k, v]) => [k, { ...v, html: '' }])) })) })));
    }
    store.set('activeSession', activeSid);
    updateCtxSource();
    paintSessionBar();
  }
  // 修复前（思考占位适配上线前）收尾的历史回复只存占位词：标记 stale，站点就绪后只读自动更新
  const STALE_RE = /^(正在思考|思考中|深度思考中|正在深度思考|正在搜索|搜索中|正在阅读|阅读中|正在执行|执行中|Thinking|Reasoning|Searching|Executing)(…|\.{3})?$/;
  const PROGRESS_RE = /^(搜索|阅读|浏览|查阅|参考|已搜索|已阅读)\s*\d*\s*个?(网页|页面|篇|结果|来源)?\s*(…|\.{3})?$/;
  const repairTrace = [];
  const isPlaceLine = (s) => STALE_RE.test(s) || PROGRESS_RE.test(s) || /^搜索确认/.test(s) ||
    s.split(/\s+/).every((w) => STALE_RE.test(w) || PROGRESS_RE.test(w) || /^\d+$/.test(w) || /^个?(网页|页面|篇|结果|来源)$/.test(w));
  const isPlaceText = (t) => !!t && t.split(/\n+/).every((l) => { const s = l.trim(); return !s || isPlaceLine(s); });
  function markStaleReplies() {
    history.forEach((r) => Object.values(r.replies).forEach((x) => {
      if (x.status === 'done' && isPlaceText((x.text || '').trim())) { x.status = 'stale'; x.text = ''; x.html = ''; }
    }));
  }
  async function repairStaleFor(p) {
    const rt = RT[p.id];
    const staleRounds = history.filter((r) => r.replies[p.id] && r.replies[p.id].status === 'stale').reverse();
    if (!staleRounds.length || !rt.wv || !rt.ready || rt.busy || rt.repairing) return;
    rt.repairing = true;
    const trace = (m) => { repairTrace.push(p.id + ' ' + m); if (repairTrace.length > 120) repairTrace.shift(); };
    trace('start stale=' + staleRounds.length);
    // 只读：按 DOM 顺序配对 user/assistant 轮次，供「问题原文校验」定位历史轮
    function guestTurns(cfg) {
      const userSels = ['.segment-user', '[class*="user-message"]', '[class*="msg-user"]', '.msg.user', '[class*="conv--human__text-wrap"]'];
      const respSels = cfg.response || [];
      const isUser = (n) => userSels.some((s) => { try { return n.matches(s); } catch (_) { return false; } });
      const isResp = (n) => respSels.some((s) => { try { return n.matches(s); } catch (_) { return false; } });
      const PLACE = /^(正在思考|思考中|深度思考中|正在深度思考|正在搜索|搜索中|正在阅读|阅读中|正在执行|执行中|Thinking|Reasoning|Searching|Executing)(…|\.{3})?$/;
      const PROG = /^(搜索|阅读|浏览|查阅|参考|已搜索|已阅读)\s*\d*\s*个?(网页|页面|篇|结果|来源)?\s*(…|\.{3})?$/;
      const placeLine = (s) => PLACE.test(s) || PROG.test(s) || /^搜索确认/.test(s) ||
        s.split(/\s+/).every((w) => PLACE.test(w) || PROG.test(w) || /^\d+$/.test(w) || /^个?(网页|页面|篇|结果|来源)$/.test(w));
      const CHROME = /(__code|__hd|__inner|__lang|__option|__expand|__table|__actions|__toolbar|__footer|__header|actions-sticky)/;
      const thinkSels = (cfg.thinking || []).join(',');
      const turns = [];
      let nodes = [];
      try { nodes = Array.from(document.querySelectorAll(userSels.concat(respSels).join(','))).filter((n) => !CHROME.test(String(n.className))); } catch (_) {}
      nodes.forEach((n) => {
        if (isUser(n)) { turns.push({ user: (n.innerText || '').trim(), assistant: '' }); return; }
        if (!isResp(n)) return;
        try { if (respSels.some((s) => n.querySelector(s))) return; } catch (_) {} // 只保留内层正文节点（外层气泡还含进度头）
        if (thinkSels) { try { const md = n.querySelector('[class*="markdown"]') || (/markdown/.test(String(n.className)) ? n : null); const mt = md ? (md.innerText || '').trim() : ''; if (n.querySelector(thinkSels) && (!mt || mt.split(/\n+/).every((l) => { const s = l.trim(); return !s || placeLine(s); }))) return; } catch (_) {} }
        let t = (n.innerText || '').replace(/[​-‍﻿]/g, '').replace(/^思考已完成\s*\n?/, '').trim();
        const ls = t.split('\n'); while (ls.length && placeLine(ls[0].trim())) ls.shift(); t = ls.join('\n').trim();
        if (t && t.split(/\n+/).every((l) => { const s = l.trim(); return !s || placeLine(s); })) return;
        if (!turns.length) turns.push({ user: '', assistant: t });
        else if (!turns[turns.length - 1].assistant) turns[turns.length - 1].assistant = t;
      });
      return turns.slice(-10);
    }
    // 隐藏标签懒渲染：在屏但被当前视图不透明遮盖（用户无感），抓完还原
    const wrap = $('.wv-wrap[data-pid="' + p.id + '"]');
    const view = $('.view.active');
    const off = wrap && !wrap.classList.contains('active');
    const oldWrap = wrap ? wrap.getAttribute('style') : null;
    const oldView = view ? view.getAttribute('style') : null;
    if (off) {
      wrap.style.cssText = 'opacity:1;pointer-events:none;z-index:0;';
      if (view) view.style.cssText = 'background:var(--bg);z-index:2;';
    }
    const readTurns = () => execGuest(rt.wv, '(' + guestTurns.toString() + ')(' + JSON.stringify(cfgOf(p)) + ')', 10000);
    // 遮盖后 guest 才恢复渲染：等到「有正文的轮次」出现再匹配，避免拿半截 DOM 配错
    const waitTurns = async (ms) => {
      const t0 = Date.now(); let ts = [];
      while (Date.now() - t0 < ms) {
        ts = await readTurns().catch(() => []);
        if (ts.length && ts.some((t) => t.assistant)) return ts;
        await sleep(1500);
      }
      trace('waitTurns exhausted n=' + ts.length + ' asst=' + ts.filter((t) => t.assistant).length);
      return ts;
    };
    // 问题原文校验：注入上下文会回声上一轮问题，includes 会配错轮次。
    // 只认「【我的问题】」之后的正文（去掉站点操作行），且取最新一条匹配轮（重试后的最终答案）。
    const questionOf = (u) => {
      let s = String(u || '');
      const i = s.lastIndexOf('【我的问题】');
      if (i >= 0) s = s.slice(i + 6);
      return s.split('\n').map((l) => l.trim()).filter((l) => l && !/^(编辑|复制|分享|重试|删除|引用|更多|赞|踩)$/.test(l)).join('\n').trim();
    };
    const findFor = (turns, round) => {
      const want = (round.prompt || '').trim();
      if (!want) return null;
      for (let i = turns.length - 1; i >= 0; i--) {
        const t = turns[i];
        if (t.assistant && t.user && questionOf(t.user) === want) return t;
      }
      return null;
    };
    let n = 0;
    try {
      await sleep(800);
      let turns = await waitTurns(9000);
      trace('home turns=' + turns.length + ' asst=' + turns.filter((t) => t.assistant).length + ' url=' + rt.wv.getURL());
      // 会话候选：Kimi/DeepSeek 用历史锚点；元宝历史项不是 <a>，用 data-conversation-id + dt-agent-id 拼 URL
      const hrefsRaw = await execGuest(rt.wv, 'JSON.stringify([...new Set([...document.querySelectorAll("a[href]")].map(a=>a.getAttribute("href")).filter(h=>h&&(/\\/chat\\/(s\\/)?[0-9a-f]{8}-/.test(h)||/\\/chat\\/[A-Za-z0-9]{8,}(\\/|$)/.test(h))).concat([...document.querySelectorAll("[data-conversation-id]")].map(el=>{const cid=el.getAttribute("data-conversation-id");const aid=el.getAttribute("dt-agent-id")||location.pathname.split("/")[2]||"";return aid&&cid?"/chat/"+aid+"/"+cid:null;}).filter(Boolean)))].slice(0,8))', 8000).catch(() => '[]');
      const chats = JSON.parse(hrefsRaw || '[]');
      trace('chats=' + chats.length);
      for (const round of staleRounds) {
        let hit = findFor(turns, round);
        trace('round ' + round.id + ' prompt=' + (round.prompt || '').slice(0, 14) + ' hit0=' + !!hit);
        for (const href of chats) {
          if (hit) break;
          const url = href.startsWith('http') ? href : new URL(href, rt.wv.getURL()).toString();
          if (url === rt.wv.getURL()) { turns = await waitTurns(6000); hit = findFor(turns, round); trace('re-read current hit=' + !!hit + ' turns=' + turns.length); continue; }
          rt.wv.loadURL(url);
          turns = await waitTurns(12000);
          hit = findFor(turns, round);
          trace('nav ' + url.slice(-12) + ' turns=' + turns.length + ' asst=' + turns.filter((t) => t.assistant).length + ' hit=' + !!hit);
        }
        if (!hit) continue; // 校验不通过绝不写回：宁可保持待更新，也不配错轮次
        const x = round.replies[p.id];
        x.status = 'done'; x.text = hit.assistant; x.html = ''; x.error = undefined;
        updateReplyCard(round, p.id); n++;
        trace('repaired ' + round.id + ' len=' + hit.assistant.length);
      }
      if (n) { persistHistory(); toast('已只读更新 ' + n + ' 条 ' + p.name + ' 历史占位回复', 'ok'); }
    } catch (e) { trace('ERR ' + (e && e.message || e)); }
    finally {
      rt.repairing = false;
      if (off) {
        if (oldWrap === null) wrap.removeAttribute('style'); else wrap.setAttribute('style', oldWrap);
        if (view) { if (oldView === null) view.removeAttribute('style'); else view.setAttribute('style', oldView); }
      }
    }
  }
  function restoreHistory() {
    markStaleReplies();
    if (!history.length) return;
    $('#hero') && $('#hero').remove();
    history.forEach((r) => renderRound(r));
  }
  function buildExportMarkdown() {
    const lines = ['# 聚言 PolyChat · 聚合对话导出', '', '导出时间：' + new Date().toLocaleString('zh-CN'), ''];
    history.forEach((r, i) => {
      lines.push('## 第 ' + (i + 1) + ' 轮 · ' + r.ts, '', '**我：**', '', r.prompt, '');
      (r.atts || []).forEach((a) => lines.push('> 附件：' + a.name));
      Object.entries(r.replies).forEach(([pid, x]) => {
        const p = provOf(pid);
        lines.push('### ' + (p ? p.name : pid) + (x.status === 'failed' ? '（失败：' + (x.error || '') + '）' : x.status === 'stale' ? '（待更新：历史思考占位）' : ''), '', replyMarkdown(x, pid), '');
        const hs = (r.hx && r.hx[pid]) || [];
        hs.forEach((s, i) => lines.push('> Harness 步骤 ' + (i + 1) + '：' + (s.tool || s.k) +
          (s.perm ? ' · ' + ({ auto: '自动', approved: '已批准', denied: '已拒绝', pending: '待批准' }[s.perm] || s.perm) : '') +
          (s.obs ? ' · 观察' + (s.obs.ok ? '成功' : '失败') : '') +
          (!s.tool && s.text ? ' · ' + s.text : '')));
        if (hs.length) lines.push('');
      });
      lines.push('---', '');
    });
    return lines.join('\n');
  }
  $('#exportBtn').addEventListener('click', async () => {
    if (!history.length) { toast('暂无对话可导出', 'warn'); return; }
    const res = await window.polychat.exportChat('polychat-对话-' + new Date().toISOString().slice(0, 10) + '.md', buildExportMarkdown());
    if (res.ok) toast('已导出到 ' + res.path, 'ok');
  });
  $('#clearBtn').addEventListener('click', () => {
    if (!history.length) { toast('对话已经是空的', 'warn'); return; }
    if (sending) { toast('上一轮仍在生成中，请稍候再清空', 'warn'); return; }
    $('#clearScrim').hidden = false;
  });
  $('#clearCancel').addEventListener('click', () => { $('#clearScrim').hidden = true; });
  $('#clearScrim').addEventListener('click', (e) => { if (e.target === e.currentTarget) $('#clearScrim').hidden = true; });
  $('#clearConfirm').addEventListener('click', () => {
    $('#clearScrim').hidden = true;
    const resetSites = $('#clearSitesChk').checked;
    const stash = history.slice();
    const clearSid = activeSid;
    const bindStash = (activeSession().bindings || []).slice();
    let bindChanged = false;
    history = [];
    activeSession().rounds = history;
    cardRefsClear();
    $('#thread').innerHTML = '';
    persistHistory();
    restoreHero();
    if (resetSites) {
      // 站点被切到新会话后，指向旧网页会话的绑定已失效：只清掉本轮实际被重置站点的旧关联，未重置站点保持原关联
      const resetPids = [...joined].filter((pid) => {
        const p = PROVIDERS.find((x) => x.id === pid);
        return !!(p && RT[pid] && RT[pid].wv);
      });
      const cur = activeSession();
      const oldList = cur.bindings || [];
      const keep = oldList.filter((b) => !(b && resetPids.indexOf(b.pid) >= 0));
      if (keep.length !== oldList.length) {
        cur.bindings = keep;
        bindChanged = true;
        persistHistory(); paintSessionBar(); paintBind(); paintAgBind();
      }
      [...joined].forEach((pid, i) => {
        const p = PROVIDERS.find((x) => x.id === pid);
        if (p && RT[pid].wv) setTimeout(() => newSession(p, true), i * 350);
      });
    }
    store.set('clearSites', resetSites);
    toast(resetSites ? '已清空聚合记录，并让已勾选站点开启新会话' : '已清空聚合记录；站点自身会话仍保留旧上下文', 'warn',
      { label: '撤销', fn: () => {
        history = stash; activeSession().rounds = history; restoreHistory();
        if (bindChanged && activeSid === clearSid) {
          activeSession().bindings = bindStash;
          paintSessionBar(); paintBind(); paintAgBind();
        }
        persistHistory(); toast('已恢复聚合记录（站点会话不受影响）', 'ok');
      } });
  });

