/* 聚言 PolyChat — 本地大脑独立窗口 + 链接窗口大脑卡 + 参与聚合开关
 * 本地模型（Ollama / 任意 OpenAI 兼容后端）不再只是 Harness 的后端：
 *   - 拥有独立标签页与对话窗口，零站点也能直接对话；
 *   - 聚合发送在未勾选任何站点时自动交给本地大脑（显式勾选则并列参与）；
 *   - 链接窗口提供大脑卡片（状态 / 参与聚合 / 打开窗口 / 检测 / 配置）。
 * classic script：依赖 core/rich/backend 的全局符号，加载顺序 backend.js 之后。 */
'use strict';
  const BRAIN_CHAT_MAX = 60;
  let brainChat = store.get('brainChat', []);
  if (!Array.isArray(brainChat)) brainChat = [];
  let brainChatBusy = false;
  let brainWinProbeState = null;   // {ok, ms, error, at, base}
  let brainWinProbeBase = '';

  /* 显式「参与聚合」：默认关闭；未勾选任何站点时仍会隐式使用本地大脑回答（见 sendPrompt）。 */
  function brainJoinOn() { return store.get('brainJoin', false) === true; }
  function setBrainJoin(on) {
    store.set('brainJoin', !!on);
    renderBrainCardNow();
    if (typeof updateSelSummary === 'function') updateSelSummary();
    toast(on ? '本地大脑已加入聚合：之后每轮与站点并列回答' : '本地大脑已退出聚合（零站点时仍会自动接管）', on ? 'ok' : 'warn');
  }
  function brainReadyForChat() {
    const c = brainCfg();
    return c.mode === 'openai' && !!brainNormBase(c.baseURL);
  }

  /* ---------------- 大脑标签页 / 独立窗口 ---------------- */
  function brainStateText() {
    const c = brainCfg();
    if (c.mode !== 'openai') return '未启用 AI 模式';
    if (!brainNormBase(c.baseURL)) return '未配置基地址';
    if (brainWinProbeState && brainWinProbeBase === brainNormBase(c.baseURL)) {
      return brainWinProbeState.ok ? '就绪 · ' + brainWinProbeState.ms + 'ms' : '不可达';
    }
    return '待检测';
  }
  function paintBrainWindow() {
    const c = brainCfg();
    const dot = $('#brainTabDot');
    if (dot) {
      const st = brainStateText();
      dot.className = 'tdot ' + (st.startsWith('就绪') ? 's-ready' : st === '不可达' ? 's-error' : 's-off');
      dot.title = '本地大脑：' + st;
    }
    const meta = $('#brainWinMeta');
    if (meta) {
      const base = brainNormBase(c.baseURL);
      const state = brainStateText();
      meta.innerHTML =
        '<span class="brain-meta-item"><b>模式</b>' + (c.mode === 'openai' ? 'OpenAI 兼容' : '网页协议（未启用）') + '</span>' +
        '<span class="brain-meta-item"><b>基地址</b><code class="mono">' + esc(base || '—') + '</code></span>' +
        '<span class="brain-meta-item"><b>模型</b><code class="mono">' + esc(c.model || '—') + '</code></span>' +
        '<span class="brain-meta-item"><b>状态</b><span class="brain-state' + (state.startsWith('就绪') ? ' ok' : state === '不可达' ? ' bad' : '') + '">' + esc(state) + '</span></span>';
    }
    const empty = $('#brainEmpty');
    if (empty) {
      const ok = brainReadyForChat();
      empty.classList.toggle('compact', brainChat.length > 0);
      if (brainChat.length) empty.hidden = true;
      else {
        empty.hidden = false;
        const h = empty.querySelector('h4'), p = empty.querySelector('p');
        if (h) h.textContent = ok ? '本地大脑已配置，可以直接开始对话' : '本地模型已就位后，这里就是它自己的窗口';
        if (p && ok) p.innerHTML = '当前使用 <code class="mono">' + esc(c.model || '未指定模型') + '</code> · <code class="mono">' + esc(brainNormBase(c.baseURL)) + '</code>。<br>下面的对话只在你本机运行，不会发送到任何网页站点。';
      }
    }
    renderBrainChat();
    const fm = $('#brainFootMeta');
    if (fm) fm.textContent = '仅在本机运行 · 本地对话 ' + Math.ceil(brainChat.length / 2) + ' 轮 · 不影响聚合会话';
    const send = $('#brainSend');
    if (send) { send.disabled = brainChatBusy; send.querySelector('span').textContent = brainChatBusy ? '生成中' : '发送'; }
  }
  function renderBrainChat() {
    const box = $('#brainChat');
    if (!box) return;
    const empty = $('#brainEmpty');
    if (empty) empty.hidden = brainChat.length > 0;
    $$('.bmsg', box).forEach((n) => n.remove());
    brainChat.forEach((m) => {
      const el = document.createElement('div');
      el.className = 'bmsg ' + (m.role === 'user' ? 'user' : 'ai');
      el.innerHTML = m.role === 'user'
        ? '<div class="bmsg-meta">我 · ' + esc(m.ts || '') + '</div><div class="bmsg-body">' + esc(m.text) + '</div>'
        : '<div class="bmsg-meta">本地大脑 · ' + esc(m.ts || '') + '</div><div class="bmsg-body rich">' + mdToHtml(m.text) + '</div>';
      box.appendChild(el);
    });
    if (brainChatBusy) {
      const c = brainCfg();
      box.insertAdjacentHTML('beforeend',
        '<div class="bmsg ai thinking" id="brainThinking"><div class="bmsg-meta">本地大脑 · 思考中</div>' +
        '<div class="bmsg-body"><span class="spin"></span> 正在调用 ' + esc(c.model || '模型') + '…</div></div>');
    }
    box.scrollTop = box.scrollHeight;
  }
  async function probeBrainWin(silent) {
    const c = brainCfg();
    const base = brainNormBase(c.baseURL);
    if (!base) {
      brainWinProbeState = { ok: false, error: '未配置基地址', ms: 0 };
      brainWinProbeBase = '';
      paintBrainWindow();
      if (!silent) toast('先在「配置大脑」里填写基地址（如 http://127.0.0.1:11434/v1）', 'warn');
      return false;
    }
    const btn = $('#brainWinProbe');
    if (btn) { btn.disabled = true; btn.textContent = '检测中…'; }
    const r = await brainProbeUrl(base, 3000);
    brainWinProbeState = r; brainWinProbeBase = base;
    if (btn) { btn.disabled = false; btn.textContent = '检测连接'; }
    paintBrainWindow();
    if (!silent) toast(r.ok ? '本地大脑可用（' + r.ms + 'ms' + ((r.models || []).length ? ' · ' + r.models.slice(0, 3).join(', ') : '') + '）' : '本地大脑不可达：' + (r.error || ('HTTP ' + r.status)), r.ok ? 'ok' : 'err');
    return !!r.ok;
  }
  async function sendBrainChat() {
    if (brainChatBusy) { toast('本地大脑正在生成，请稍候', 'warn'); return; }
    const input = $('#brainInput');
    const text = ((input && input.value) || '').trim();
    if (!text) { toast('先输入内容', 'warn'); return; }
    const c = brainCfg();
    if (!brainReadyForChat()) {
      toast('先在「配置大脑」里启用 OpenAI 兼容模式并填写基地址/模型', 'warn');
      $('#acctScrim').hidden = false;
      if (typeof openAcctCard === 'function') openAcctCard('brain');
      return;
    }
    if (input) { input.value = ''; input.style.height = ''; }
    brainChat.push({ role: 'user', text, ts: now() });
    brainChat = brainChat.slice(-BRAIN_CHAT_MAX);
    store.set('brainChat', brainChat);
    brainChatBusy = true;
    paintBrainWindow();   // 重绘对话区并挂上「思考中」气泡（renderBrainChat 依据 busy 补挂）
    try {
      const msgs = [{ role: 'system', content: '你是聚言 PolyChat 的本地大脑（在本机运行的 OpenAI 兼容模型）。回答直接、准确、条理清晰；不确定时如实说明。' }]
        .concat(brainChat.slice(-40).map((m) => ({ role: m.role, content: String(m.text) })));
      const backend = new OpenAICompatBackend({ baseURL: c.baseURL, model: c.model });
      const res = await backend.chat(msgs, { timeoutMs: 300000 });
      if (!res.ok) throw new Error(res.error || ('HTTP ' + (res.status || '?')));
      brainChat.push({ role: 'assistant', text: res.text || '（模型返回空内容）', ts: now() });
      brainWinProbeState = { ok: true, ms: res.ms || 0 }; brainWinProbeBase = brainNormBase(c.baseURL);
    } catch (e) {
      brainChat.push({ role: 'assistant', text: '调用本地大脑失败：' + ((e && e.message) || String(e)) + '\n\n请检查 Ollama 是否已启动（`ollama serve`），以及「配置大脑」中的基地址与模型名。', ts: now() });
      brainWinProbeState = { ok: false, error: (e && e.message) || String(e), ms: 0 }; brainWinProbeBase = brainNormBase(c.baseURL);
      toast('本地大脑调用失败：' + ((e && e.message) || String(e)), 'err');
    }
    brainChat = brainChat.slice(-BRAIN_CHAT_MAX);
    store.set('brainChat', brainChat);
    brainChatBusy = false;
    paintBrainWindow();
  }
  function clearBrainChat() {
    if (brainChatBusy) { toast('生成中，稍后再清空', 'warn'); return; }
    brainChat = []; store.set('brainChat', []);
    paintBrainWindow();
    toast('本地对话已清空（聚合会话不受影响）', 'warn');
  }

  /* ---------------- 链接窗口中的大脑卡（不占用 .pcard，避免与站点计数/回归断言混淆） ---------------- */
  function renderBrainCardNow() {
    const card = $('.brain-pcard');
    if (!card) return;
    const c = brainCfg();
    const st = brainStateText();
    const stateEl = card.querySelector('[data-role="state"]');
    if (stateEl) { stateEl.className = 'pstate ' + (st.startsWith('就绪') ? 's-ready' : st === '不可达' ? 's-error' : 's-off'); stateEl.innerHTML = '<i></i>' + esc(st); }
    const j = card.querySelector('[data-act="brainjoin"]');
    if (j) j.checked = brainJoinOn();
    const model = card.querySelector('[data-role="bmodel"]');
    if (model) model.textContent = c.mode === 'openai' ? (c.model || '未指定模型') : '未启用 AI 模式';
  }
  function renderBrainCard(list) {
    if (!list || list.querySelector('.brain-pcard')) { renderBrainCardNow(); return; }
    const c = brainCfg();
    const card = document.createElement('div');
    card.className = 'brain-pcard';
    card.style.setProperty('--hue', BRAIN_PROV.hue);
    card.innerHTML =
      '<div class="pcard-top">' +
        '<span class="pavatar">AI</span>' +
        '<span class="pname">本地大脑 <small style="color:var(--faint);font-weight:400">本地 · 免站点</small></span>' +
        '<span class="pstate" data-role="state"><i></i>待检测</span>' +
        '<label class="pjoin" data-tip="参与聚合：与站点并列回答；关闭后零站点时仍会自动接管" title="参与聚合：与站点并列回答；关闭后零站点时仍会自动接管"><input type="checkbox" data-act="brainjoin" aria-label="本地大脑参与聚合"><i></i><span>参与聚合</span></label>' +
      '</div>' +
      '<div class="pcard-detail">' +
        '<span class="focus-tag">Ollama / OpenAI</span>' +
        '<span class="brain-model mono" data-role="bmodel">' + esc(c.mode === 'openai' ? (c.model || '未指定模型') : '未启用 AI 模式') + '</span>' +
        '<span class="flex-sp"></span>' +
        '<button class="pbtn accent" data-act="brainopen">打开窗口</button>' +
        '<button class="pbtn" data-act="brainprobe">检测</button>' +
        '<button class="pbtn" data-act="braincfg">设置</button>' +
      '</div>';
    card.addEventListener('click', (e) => {
      if (e.target.closest('.pjoin')) return;
      const b = e.target.closest('[data-act]');
      const act = b && b.dataset.act;
      if (act === 'brainopen') { switchTab('brain'); closeLink(); }
      else if (act === 'brainprobe') probeBrainWin(false);
      else if (act === 'braincfg') { $('#acctScrim').hidden = false; if (typeof openAcctCard === 'function') openAcctCard('brain'); if (typeof brainProbeAndPaint === 'function') brainProbeAndPaint(); }
      else { switchTab('brain'); closeLink(); }
    });
    card.querySelector('[data-act="brainjoin"]').addEventListener('change', (e) => setBrainJoin(e.target.checked));
    list.appendChild(card);
    renderBrainCardNow();
  }

  function switchBrainModel(m) {
    if (!m) return;
    if (typeof brainUseModel === 'function') { brainUseModel(m); return; }
    brainSetCfg({ model: m });
  }

  /* ---------------- 接线 ---------------- */
  (function bindBrainWindow() {
    if (!$('#brainView')) return;
    $('.tab[data-tab="brain"]').addEventListener('click', () => switchTab('brain'));
    $('.tab[data-tab="brain"]').addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const cur = brainCfg().model;
      openCtxMenu(e.clientX, e.clientY, [
        { label: (cur === 'qwen3:8b' ? '✓ ' : '') + '模型：Qwen3 8B（主力）', fn: () => switchBrainModel('qwen3:8b') },
        { label: (cur === 'qwen2.5-coder:7b' ? '✓ ' : '') + '模型：Qwen2.5-Coder 7B（写代码）', fn: () => switchBrainModel('qwen2.5-coder:7b') },
        { sep: true },
        { label: '检测大脑连接', fn: () => probeBrainWin(false) },
        { label: '打开大脑设置', fn: () => { $('#acctScrim').hidden = false; if (typeof openAcctCard === 'function') openAcctCard('brain'); } },
        { sep: true },
        { label: '清空本地对话', danger: true, fn: clearBrainChat }
      ]);
    });
    $('#brainWinProbe').addEventListener('click', () => probeBrainWin(false));
    $('#brainWinCfg').addEventListener('click', () => { $('#acctScrim').hidden = false; if (typeof openAcctCard === 'function') openAcctCard('brain'); if (typeof brainProbeAndPaint === 'function') brainProbeAndPaint(); });
    $('#brainEmptyCfg') && $('#brainEmptyCfg').addEventListener('click', () => { $('#acctScrim').hidden = false; if (typeof openAcctCard === 'function') openAcctCard('brain'); });
    $('#brainEmptyProbe') && $('#brainEmptyProbe').addEventListener('click', () => probeBrainWin(false));
    $('#brainClearChat').addEventListener('click', clearBrainChat);
    $('#brainSend').addEventListener('click', sendBrainChat);
    const inp = $('#brainInput');
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendBrainChat(); }
    });
    inp.addEventListener('input', () => {
      inp.style.height = 'auto';
      inp.style.height = Math.min(180, inp.scrollHeight) + 'px';
    });
    paintBrainWindow();
  })();

  /* 调试面：测试/排查用 */
  const BRAIN_WIN_DEBUG = {
    brainJoinOn, setBrainJoin, brainReadyForChat, getBrainChat: () => brainChat.slice(),
    sendBrainChat, clearBrainChat, probeBrainWin, getBrainWinProbe: () => brainWinProbeState
  };
  let brainWinAugN = 0;
  const brainWinAugIv = setInterval(() => {
    if (window.PolyChatDebug) { Object.assign(window.PolyChatDebug, BRAIN_WIN_DEBUG); clearInterval(brainWinAugIv); }
    else if (++brainWinAugN > 80) clearInterval(brainWinAugIv);
  }, 100);