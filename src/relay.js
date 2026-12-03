/* 聚言 PolyChat — 会话接力：压缩胶囊/大脑压缩/注入 *
 * classic script：与其余 src/*.js 共享全局词法作用域，加载顺序见 index.html（拼接序＝原 app.js 执行序）。 */
'use strict';
  /* ---------------- 会话接力：导出 → 压缩（本地提取 / 大脑压缩）→ 注入新会话 ----------------
     跨会话上下文搬运：把聚合记录（或站点网页回复）压缩成纪要胶囊，
     在目标站点开新会话（重置网页侧轮次计数）并把胶囊作为首条消息注入。全程零 API。
     大脑压缩 = 把导出文本发给一个免费 Web 大模型做摘要（复用 Agent 注入链路），失败可回退本地。 */
  const relayState = {
    source: 'history', site: 'demo', session: activeSid, rounds: 0, budget: 4000, mode: 'balanced',
    keepCode: true, dedupe: true, keepAtts: false, newSession: true,
    targets: new Set(), siteTexts: [], capsule: '', stats: null, busy: false,
    engine: 'local', brain: 'deepseek', brainCapsule: '', brainStatus: 'idle',
    brainError: '', brainMs: 0, brainT0: 0, bindId: ''
  };
  let relayBrainTick = null;
  const relayName = (pid) => (PROVIDERS.find((p) => p.id === pid) || {}).name || pid;
  function compressText(t, budget, keepCode) {
    let s = String(t || '');
    if (!keepCode) s = s.replace(/```[\s\S]*?```/g, '[代码块略]');
    s = s.replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (s.length <= budget) return s;
    // 保头留尾：结论常在尾部，中段省略并标注省略量
    const head = Math.ceil(budget * 0.62), tail = Math.max(40, Math.floor(budget * 0.3));
    return s.slice(0, head).replace(/\s+\S*$/, '') + '\n……[中段省略 ' + Math.max(0, s.length - head - tail) + ' 字]……\n' + s.slice(s.length - tail).replace(/^\S*\s+/, '');
  }
  // 完整导出（供大脑压缩阅读）：不套纪要预算，仅 cap 总量防止注入过长
  function relaySourceRounds() {
    const s = sessions.find((x) => x.id === relayState.session);
    const rounds = s ? (s.id === activeSid ? history : (s.rounds || [])) : history;
    return rounds.filter((r) => !r.relay);
  }
  function buildRelayExport() {
    const st = relayState, blocks = [];
    let raw = 0;
    if (st.source === 'history') {
      const all = relaySourceRounds();
      const rs = st.rounds > 0 ? all.slice(-st.rounds) : all;
      rs.forEach((r, i) => {
        const entries = Object.entries(r.replies).filter(([, x]) => x.status === 'done' && x.text);
        raw += (r.prompt || '').length + entries.reduce((n, [, x]) => n + x.text.length, 0);
        const parts = entries.map(([pid, x]) => '[' + relayName(pid) + ']\n' + x.text);
        blocks.push('R' + (i + 1) + ' 问: ' + (r.prompt || '') + '\n' + (parts.join('\n') || '(无有效回复)'));
      });
    } else {
      (st.siteTexts || []).forEach((t, i) => { raw += t.length; blocks.push('回复 ' + (i + 1) + '\n' + t); });
    }
    return { raw, blocks: blocks.length, text: compressText(blocks.join('\n\n'), 24000, true) };
  }
  function buildRelayCapsule() {
    const st = relayState, budget = st.budget;
    if (st.engine === 'brain') {
      const ex = buildRelayExport();
      const body = (st.brainCapsule || '').trim();
      const ready = ex.raw > 0 && !!body;
      const src = (st.source === 'history' ? '聚合记录 · ' + (memSessionName(st.session) || '当前会话') : relayName(st.site) + ' 网页回复') + ' · 大脑压缩 ' + relayName(st.brain);
      const capsule = ready
        ? '【会话接力 · 压缩上下文纪要】来源: ' + src + ' | 原文 ' + ex.raw + ' 字 → 纪要 ' + body.length + ' 字\n\n' + body + '\n\n【纪要结束】'
        : '';
      st.capsule = capsule;
      st.stats = { raw: ex.raw, out: capsule.length, blocks: ex.blocks, ratio: ex.raw ? Math.max(0, Math.round((1 - capsule.length / ex.raw) * 100)) : 0, ready };
      return capsule;
    }
    const blocks = [];
    let raw = 0;
    if (st.source === 'history') {
      const all = relaySourceRounds();
      const rs = st.rounds > 0 ? all.slice(-st.rounds) : all;
      const perRound = budget / Math.max(1, rs.length);
      rs.forEach((r, i) => {
        const entries = Object.entries(r.replies).filter(([, x]) => x.status === 'done' && x.text);
        raw += (r.prompt || '').length + entries.reduce((n, [, x]) => n + x.text.length, 0);
        const tag = 'R' + (i + 1) + (r.ts ? ' · ' + r.ts : '');
        if (st.mode === 'questions') {
          blocks.push(tag + ' 问: ' + compressText(r.prompt, Math.max(120, perRound), true));
        } else {
          const seen = new Set(), parts = [];
          const per = Math.max(160, perRound * 0.8 / Math.max(1, entries.length));
          entries.forEach(([pid, x]) => {
            const key = x.text.slice(0, 160);
            if (st.dedupe && seen.has(key)) { parts.push('[' + relayName(pid) + '] 与上文同旨，略'); return; }
            seen.add(key);
            parts.push('[' + relayName(pid) + ']\n' + compressText(x.text, per, st.keepCode));
          });
          const a = parts.join('\n') || '(无有效回复)';
          blocks.push(st.mode === 'answers' ? tag + '\n' + a
            : tag + ' 问: ' + compressText(r.prompt, Math.max(120, perRound * 0.2), true) + '\n' + a);
        }
        if (st.keepAtts && (r.atts || []).length) blocks[blocks.length - 1] += '\n附件: ' + r.atts.map((a) => a.name).join('、');
      });
    } else {
      const texts = st.siteTexts || [];
      raw = texts.reduce((n, t) => n + t.length, 0);
      const per = Math.max(200, budget / Math.max(1, texts.length));
      texts.forEach((t, i) => blocks.push('回复 ' + (i + 1) + '\n' + compressText(t, per, st.keepCode)));
    }
    let body = blocks.join('\n\n');
    if (body.length > budget) body = compressText(body, budget, st.keepCode);
    const src = st.source === 'history' ? '聚合记录 ' + blocks.length + ' 轮' : relayName(st.site) + ' 网页回复 ' + blocks.length + ' 条';
    const capsule = '【会话接力 · 压缩上下文纪要】来源: ' + src + ' | 原文 ' + raw + ' 字 → 纪要 ' + body.length + ' 字\n\n' + body + '\n\n【纪要结束】';
    st.capsule = capsule;
    st.stats = { raw, out: capsule.length, blocks: blocks.length, ratio: raw ? Math.max(0, Math.round((1 - capsule.length / raw) * 100)) : 0, ready: raw > 0 };
    return capsule;
  }
  function paintRelay() {
    const st = relayState;
    buildRelayCapsule();
    const brain = st.engine === 'brain';
    const empty = !st.stats.raw;
    const ready = !!st.stats.ready;
    let preview;
    if (empty) preview = st.source === 'history' ? '暂无聚合记录：先进行一轮对话，或切到「站点网页」抓取当前会话回复。' : '尚未抓取到回复：选择站点后点「抓取网页回复」。';
    else if (brain && !ready) preview =
      st.brainStatus === 'generating' ? '大脑压缩中：' + relayName(st.brain) + ' 正在阅读导出的对话并生成纪要…\n\n完成后纪要将显示在这里，可注入目标站点的新会话。'
      : st.brainStatus === 'failed' ? '大脑压缩失败：' + st.brainError + '\n\n可重试，或点左侧「改用本地提取」回退到零成本的本地压缩。'
      : '导出已就绪（' + st.stats.raw + ' 字）。点左侧「生成大脑纪要」，由 ' + relayName(st.brain) + ' 压缩成 ' + st.budget + ' 字以内的上下文摘要。';
    else preview = st.capsule;
    $('#relayPreview').textContent = preview;
    $('#relayStats').innerHTML = empty ? '<span class="rs-empty">暂无可导出内容</span>' :
      '<span>原文 <b>' + st.stats.raw + '</b> 字</span><span class="rs-arrow">→</span><span>纪要 <b>' + (ready ? st.stats.out : '—') + '</b> 字</span>' +
      '<span class="rs-ratio">' + (ready ? (st.stats.out >= st.stats.raw ? '无需压缩' : '压缩 ' + st.stats.ratio + '%') : '等待大脑') + '</span>' +
      (brain ? '<span class="rs-brain">大脑 · ' + esc(relayName(st.brain)) + '</span>' : '') +
      '<span>' + st.stats.blocks + (st.source === 'history' ? ' 轮' : ' 条') + '</span>';
    $('#relayInject').disabled = !ready || st.busy || st.brainStatus === 'generating';
    $('#relayBudgetVal').textContent = st.budget;
    $('#relayRoundsVal').textContent = st.rounds === 0 ? '全部' : st.rounds + ' 轮';
    $('#relaySiteFld').hidden = st.source !== 'site';
    $('#relayBindFld').hidden = st.source !== 'site';
    if (st.source === 'site') {
      const bs = $('#relayBind');
      const list = bindingsOf().filter((b) => b.pid === st.site);
      bs.innerHTML = '<option value="">当前窗口会话（未指定关联）</option>' + list.map((b) => '<option value="' + b.id + '">' + esc(b.title || b.cid) + '</option>').join('');
      bs.value = st.bindId && list.some((b) => b.id === st.bindId) ? st.bindId : '';
      if (!bs.value) st.bindId = '';
    }
    $('#relaySessionFld').hidden = st.source !== 'history';
    if (st.source === 'history') {
      const sel = $('#relaySession');
      sel.innerHTML = sessions.map((s) => '<option value="' + s.id + '">' + esc(s.name) + ' · ' + (s.id === activeSid ? history.length : (s.rounds || []).length) + ' 轮</option>').join('');
      sel.value = st.session;
    }
    $('#relayScrape').hidden = st.source !== 'site';
    $('#relayRoundsRow').hidden = st.source !== 'history';
    $('#relayLocalCtl').hidden = brain;
    $('#relayBrainCtl').hidden = !brain;
    $$('#relayEngineSeg button').forEach((b) => b.classList.toggle('on', b.dataset.eng === st.engine));
    $$('#relaySourceSeg button').forEach((b) => b.classList.toggle('on', b.dataset.src === st.source));
    const bs = $('#relayBrainState');
    bs.hidden = st.brainStatus === 'idle';
    bs.dataset.state = st.brainStatus;
    if (st.brainStatus === 'generating') bs.innerHTML = '<span class="spin"></span>压缩中 · ' + esc(relayName(st.brain)) + ' · ' + Math.max(0, Math.round((Date.now() - st.brainT0) / 1000)) + 's';
    else if (st.brainStatus === 'done') bs.innerHTML = '✓ 大脑纪要已生成 · ' + st.brainCapsule.length + ' 字 · 耗时 ' + (st.brainMs / 1000).toFixed(1) + 's';
    else if (st.brainStatus === 'failed') bs.innerHTML = '✕ ' + esc(st.brainError);
    $('#relayBrainFallback').hidden = st.brainStatus !== 'failed';
    $('#relayBrainRun').disabled = st.brainStatus === 'generating' || empty;
    $('#relayBrainRun').textContent = st.brainStatus === 'generating' ? '压缩中…' : (st.brainCapsule ? '重新生成大脑纪要' : '生成大脑纪要');
  }
  function paintRelayTargets() {
    $('#relayTargets').innerHTML = PROVIDERS.map((p) => {
      const rt = RT[p.id], stt = rt.busy ? 'busy' : rt.state;
      return '<label class="rtarget" style="--hue:' + p.hue + '"><input type="checkbox" data-rt="' + p.id + '"' + (relayState.targets.has(p.id) ? ' checked' : '') + '><i></i>' +
        '<span class="rt-name">' + esc(p.name) + '</span><span class="rt-state s-' + stt + '">' + STATE_LABEL[stt] + '</span></label>';
    }).join('');
  }
  function openRelay(preset, opts) {
    relayState.targets = new Set(preset && preset.length ? preset : [...joined]);
    if (!relayState.targets.size) relayState.targets = new Set(['demo']);
    if (!sessions.some((s) => s.id === relayState.session)) relayState.session = activeSid;
    if (opts && opts.session) relayState.session = opts.session;
    if (opts && opts.engine) {
      relayState.engine = opts.engine;
      if (opts.brain && opts.brain !== relayState.brain) {
        relayState.brain = opts.brain;
        relayState.brainCapsule = ''; relayState.brainStatus = 'idle'; relayState.brainError = '';
      }
      $('#relayBrain').value = relayState.brain;
    }
    paintRelayTargets(); paintRelay();
    $('#relayScrim').hidden = false;
  }
  async function relayBrainRun() {
    const st = relayState;
    if (st.brainStatus === 'generating') return;
    if (sending) { toast('聚合正在生成中，请稍候再运行大脑压缩', 'warn'); return; }
    const ex = buildRelayExport();
    if (!ex.raw) { toast('暂无可导出的对话内容', 'warn'); return; }
    st.brainStatus = 'generating'; st.brainError = ''; st.brainT0 = Date.now(); st.brainCapsule = '';
    setActivity('relay', { icon: ICONS.retry, label: '大脑压缩', detail: relayName(st.brain) + ' · 生成纪要中', state: 'run', target: { tab: 'aggregate' } });
    paintRelay();
    clearInterval(relayBrainTick);
    relayBrainTick = setInterval(paintRelay, 1000);
    const prompt = '[[POLYCHAT-RELAY]] v1\n你是聚言会话接力的压缩大脑。请把下面的对话导出压缩成上下文纪要，供另一个 AI 在新会话中接续对话。\n要求：仅输出纪要正文（无寒暄、无代码围栏）；保留关键结论、决策、文件路径与代码要点、未决问题；按主题组织；控制在 ' + st.budget + ' 字以内。\n【对话导出】\n' + ex.text;
    try {
      const reply = await agentAsk(st.brain, prompt, parseInt($('#relayBrainTimeout').value, 10) * 1000, () => false);
      let body = String(reply || '').trim().replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim();
      if (!body) throw new Error('大脑返回了空内容');
      if (body.length > st.budget) body = compressText(body, st.budget, true);
      st.brainCapsule = body;
      st.brainMs = Date.now() - st.brainT0;
      st.brainStatus = 'done';
      setActivity('relay', { icon: ICONS.retry, label: '大脑压缩', detail: relayName(st.brain) + ' · ' + body.length + ' 字纪要', state: 'ok', target: { tab: 'aggregate' } });
      toast('大脑纪要已生成：' + relayName(st.brain) + ' · ' + body.length + ' 字', 'ok');
    } catch (e) {
      st.brainStatus = 'failed';
      st.brainError = e.message === 'STOPPED' ? '已取消' : e.message;
      st.brainMs = Date.now() - st.brainT0;
      setActivity('relay', { icon: ICONS.retry, label: '大脑压缩', detail: relayName(st.brain) + ' · ' + st.brainError, state: 'bad', target: { tab: 'aggregate' } });
      toast('大脑压缩失败：' + st.brainError + '，可回退本地提取', 'err');
    } finally {
      clearInterval(relayBrainTick); relayBrainTick = null;
      paintRelay();
    }
  }
  async function relayScrape() {
    const p = PROVIDERS.find((x) => x.id === relayState.site);
    const rt = RT[p.id];
    if (!rt.wv) connect(p);
    for (let i = 0; i < 40 && !rt.ready; i++) await sleep(500);
    if (!rt.ready) { toast('站点尚未加载完成，无法抓取', 'warn'); return; }
    const b = relayState.bindId ? bindingsOf().find((x) => x.id === relayState.bindId && x.pid === p.id) : bindingFor(p.id);
    if (b) await ensureBindingNav(p.id, b);
    for (let i = 0; i < 20 && !rt.ready; i++) await sleep(400);
    try {
      const s = await execGuest(rt.wv, '(' + guestScrape.toString() + ')(' + JSON.stringify(cfgOf(p)) + ')', 10000);
      relayState.siteTexts = (s && s.texts) || [];
      relayState.brainCapsule = ''; relayState.brainStatus = 'idle'; relayState.brainError = '';
      toast('已抓取 ' + p.name + (b ? '「' + (b.title || b.cid) + '」' : '') + ' 网页回复 ' + relayState.siteTexts.length + ' 条', relayState.siteTexts.length ? 'ok' : 'warn');
      paintRelay();
    } catch (e) { toast('抓取失败：' + e.message, 'err'); }
  }
  async function relayInject() {
    const st = relayState;
    if (st.busy) return;
    if (sending) { toast('聚合正在生成中，请稍候再接力', 'warn'); return; }
    const targets = [...st.targets].filter((id) => PROVIDERS.some((p) => p.id === id));
    if (!targets.length) { toast('请至少勾选一个接力目标站点', 'warn'); return; }
    buildRelayCapsule();
    if (!st.stats.ready) { toast(st.engine === 'brain' ? '请先生成大脑纪要（或回退本地提取）' : '暂无可导出的对话内容', 'warn'); return; }
    if (st.brainStatus === 'generating') { toast('大脑压缩进行中，请稍候', 'warn'); return; }
    st.busy = true; $('#relayInject').disabled = true;
    const text = '【会话接力 · 上下文纪要】以下是此前对话的压缩纪要（不是新提问）。请阅读并记住，然后仅回复「已接收上下文，可继续」：\n\n' + st.capsule + '\n\n纪要结束后，后续提问将基于此上下文继续。';
    const round = {
      id: 'r' + (roundSeq++), ts: now(),
      prompt: '会话接力 → ' + targets.map(relayName).join('、') + '（新会话 + 纪要注入）',
      ctx: false, atts: [], relay: true, replies: {}
    };
    targets.forEach((pid) => { round.replies[pid] = { status: 'queued', text: '' }; });
    history.push(round); renderRound(round, true); persistHistory();
    $('#relayScrim').hidden = true; switchTab('aggregate');
    scrollThread(true); // 渲染时聚合视图可能隐藏（scrollTop 无效），显示后强制滚到接力轮
    sending = true; $('#sendBtn').disabled = true;
    const timeoutMs = parseInt($('#timeoutSel').value, 10) * 1000;
    await Promise.all(targets.map(async (pid) => {
      const p = PROVIDERS.find((x) => x.id === pid);
      if (st.newSession) {
        if (!RT[pid].wv) connect(p);
        newSession(p, true);
        for (let i = 0; i < 40 && !RT[pid].ready; i++) await sleep(500);
      }
      await runProvider(p, round, { text, files: [] }, timeoutMs);
    }));
    sending = false; $('#sendBtn').disabled = false;
    st.busy = false; $('#relayInject').disabled = false;
    const done = Object.values(round.replies).filter((r) => r.status === 'done').length;
    toast(done === targets.length ? '接力完成：' + done + ' 个站点已在新会话接收上下文'
      : done ? '接力：' + done + '/' + targets.length + ' 个站点成功（失败卡片可重试）'
      : '接力失败：请检查站点登录状态，或先用演示站点验证',
      done === targets.length ? 'ok' : done ? 'warn' : 'err');
  }
  (function relayInit() {
    $('#relayBtn').addEventListener('click', () => openRelay());
    $('#agRelay').addEventListener('click', () => openRelay([$('#agBrain').value], { engine: 'brain', brain: $('#agBrain').value }));
    $('#relayClose').addEventListener('click', () => { $('#relayScrim').hidden = true; });
    $('#relayScrim').addEventListener('click', (e) => { if (e.target === e.currentTarget) $('#relayScrim').hidden = true; });
    $$('#relaySourceSeg button').forEach((b) => b.addEventListener('click', () => {
      relayState.source = b.dataset.src;
      relayState.brainCapsule = ''; relayState.brainStatus = 'idle'; relayState.brainError = '';
      if (relayState.source === 'site' && !relayState.siteTexts.length) relayScrape(); else paintRelay();
    }));
    $('#relaySession').addEventListener('change', (e) => {
      relayState.session = e.target.value;
      relayState.brainCapsule = ''; relayState.brainStatus = 'idle'; relayState.brainError = '';
      paintRelay();
    });
    $$('#relayEngineSeg button').forEach((b) => b.addEventListener('click', () => {
      if (relayState.brainStatus === 'generating') { toast('大脑压缩进行中，完成后再切换引擎', 'warn'); return; }
      relayState.engine = b.dataset.eng; paintRelay();
    }));
    const brainSel = $('#relayBrain');
    brainSel.innerHTML = PROVIDERS.map((p) => '<option value="' + p.id + '">' + esc(p.name) + '</option>').join('');
    brainSel.value = relayState.brain;
    brainSel.addEventListener('change', () => {
      relayState.brain = brainSel.value;
      relayState.brainCapsule = ''; relayState.brainStatus = 'idle'; relayState.brainError = '';
      paintRelay();
    });
    $('#relayBrainRun').addEventListener('click', relayBrainRun);
    $('#relayBrainFallback').addEventListener('click', () => {
      relayState.engine = 'local'; paintRelay();
      toast('已改用本地提取压缩（零成本、即时）', 'ok');
    });
    const siteSel = $('#relaySite');
    siteSel.innerHTML = PROVIDERS.map((p) => '<option value="' + p.id + '">' + esc(p.name) + '</option>').join('');
    siteSel.value = relayState.site;
    siteSel.addEventListener('change', () => { relayState.site = siteSel.value; relayState.bindId = ''; relayState.siteTexts = []; relayScrape(); });
    $('#relayBind').addEventListener('change', (e) => {
      relayState.bindId = e.target.value;
      relayState.siteTexts = []; relayState.brainCapsule = ''; relayState.brainStatus = 'idle'; relayState.brainError = '';
      relayScrape();
    });
    $('#relayScrape').addEventListener('click', relayScrape);
    $('#relayRoundsDown').addEventListener('click', () => { relayState.rounds = Math.max(0, relayState.rounds - 1); relayState.brainCapsule = ''; relayState.brainStatus = 'idle'; paintRelay(); });
    $('#relayRoundsUp').addEventListener('click', () => { relayState.rounds = Math.min(40, relayState.rounds + 1); relayState.brainCapsule = ''; relayState.brainStatus = 'idle'; paintRelay(); });
    $('#relayBudget').addEventListener('input', () => { relayState.budget = parseInt($('#relayBudget').value, 10); paintRelay(); });
    $('#relayMode').addEventListener('change', () => { relayState.mode = $('#relayMode').value; paintRelay(); });
    [['relayKeepCode', 'keepCode'], ['relayDedupe', 'dedupe'], ['relayKeepAtts', 'keepAtts'], ['relayNewSession', 'newSession']].forEach(([id, k]) => {
      $('#' + id).addEventListener('change', (e) => { relayState[k] = e.target.checked; if (k !== 'newSession') paintRelay(); });
    });
    $('#relayTargets').addEventListener('change', (e) => {
      const pid = e.target.dataset && e.target.dataset.rt;
      if (!pid) return;
      if (e.target.checked) relayState.targets.add(pid); else relayState.targets.delete(pid);
    });
    $('#relayCopy').addEventListener('click', () => {
      if (!relayState.stats || !relayState.stats.ready) { toast('暂无纪要可复制', 'warn'); return; }
      navigator.clipboard.writeText(relayState.capsule).then(() => toast('纪要已复制到剪贴板', 'ok'));
    });
    $('#relayExport').addEventListener('click', async () => {
      if (!relayState.stats || !relayState.stats.ready) { toast('暂无纪要可导出', 'warn'); return; }
      const res = await window.polychat.exportChat('polychat-接力纪要-' + new Date().toISOString().slice(0, 10) + '.md', relayState.capsule);
      if (res.ok) toast('已导出到 ' + res.path, 'ok');
    });
    $('#relayInject').addEventListener('click', relayInject);
  })();

