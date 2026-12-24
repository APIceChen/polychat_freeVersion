/* 聚言 PolyChat — 回复卡：图标/轮卡片/正文卡/主回复/PNG 导出/内联 HTML *
 * classic script：与其余 src/*.js 共享全局词法作用域，加载顺序见 index.html（拼接序＝原 app.js 执行序）。 */
'use strict';
  /* ---- 卡片功能栏：纯图标 + Tooltip（不占行高、不拉伸卡片） ---- */
  const ICONS = {
    chevDown: '<path d="M4.5 5.5 9 10l4.5-4.5"/><path d="M4.5 10 9 14.5 13.5 10"/>',
    chevUp: '<path d="M4.5 8 9 3.5 13.5 8"/><path d="M4.5 12.5 9 8l4.5 4.5"/>',
    copy: '<rect x="6.5" y="6.5" width="8.5" height="8.5" rx="2"/><path d="M11.5 6.5v-2A1.5 1.5 0 0 0 10 3H4.5A1.5 1.5 0 0 0 3 4.5V10a1.5 1.5 0 0 0 1.5 1.5h2"/>',
    image: '<rect x="2.5" y="3" width="13" height="12" rx="2"/><circle cx="6.4" cy="6.8" r="1.3"/><path d="m3 12.5 3.6-3.2 2.9 2.4 3-2.6 2.5 2.2"/>',
    download: '<path d="M9 2.8v8"/><path d="M5.6 7.6 9 11l3.4-3.4"/><path d="M3.2 13v1.3a1.5 1.5 0 0 0 1.5 1.5h8.6a1.5 1.5 0 0 0 1.5-1.5V13"/>',
    external: '<path d="M7.5 4H4.6A1.6 1.6 0 0 0 3 5.6v7.8A1.6 1.6 0 0 0 4.6 15h7.8a1.6 1.6 0 0 0 1.6-1.6v-2.9"/><path d="M11 3h4v4"/><path d="M15 3 8.6 9.4"/>',
    list: '<path d="M3.2 4.6h11.6"/><path d="M3.2 9h11.6"/><path d="M3.2 13.4h7.2"/>',
    retry: '<path d="M13.6 9a4.6 4.6 0 1 1-1.4-3.3"/><path d="M13.8 3.4v2.6h-2.6"/>',
    memory: '<path d="M5 3.2h8a1.5 1.5 0 0 1 1.5 1.5v10.1L9 12.2l-5.5 2.6V4.7A1.5 1.5 0 0 1 5 3.2z"/>',
    agent: '<path d="M13.9 6.1A5.7 5.7 0 0 0 4.2 7.3"/><path d="M4.1 11.9a5.7 5.7 0 0 0 9.7-1.2"/><path d="M14 2.8v3.3h-3.3"/><path d="M4 15.2v-3.3h3.3"/>',
    star: '<path d="m9 2.6 1.9 3.9 4.3.6-3.1 3 .7 4.3L9 12.4l-3.8 2 .7-4.3-3.1-3 4.3-.6z"/>',
    link: '<path d="M7.2 10.8 10.8 7.2"/><path d="M8.6 5.4 10.2 3.8a2.6 2.6 0 0 1 3.7 3.7L12.3 9.1"/><path d="M9.4 12.6 7.8 14.2a2.6 2.6 0 0 1-3.7-3.7L5.7 8.9"/>',
    spin: '<path d="M9 2.5a6.5 6.5 0 1 1-6.5 6.5" />'
  };
  function isvg(paths, size) {
    return '<svg viewBox="0 0 18 18" width="' + (size || 15) + '" height="' + (size || 15) + '" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + '</svg>';
  }
  function ibtn(act, paths, tip, cls, hidden) {
    return '<button class="ibtn' + (cls ? ' ' + cls : '') + '" data-ra="' + act + '" data-tip="' + esc(tip) + '" aria-label="' + esc(tip) + '"' + (hidden ? ' hidden' : '') + '>' + isvg(paths) + '</button>';
  }

  function memModeLabel(mode) {
    if (mode === 'hybrid') return '向量混合';
    if (mode === 'vector') return '向量';
    if (mode === 'recent') return '最近';
    if (mode === 'off') return '关闭';
    return '关键词';
  }
  function memVecLabel(v) {
    if (!v) return '未同步';
    if (v.pending) return '向量同步中';
    if (v.error || !v.synced) return '回退关键词';
    return '向量已同步';
  }
  /* 每轮回复卡显式记忆化：不自动把整轮写入向量库；用户点击后保存问答并同步向量。 */
  async function saveRoundMemory(round, pid) {
    const r = round && round.replies && round.replies[pid];
    if (!r || r.status !== 'done' || !r.text) { toast('该回复尚未完成，不能存入记忆库', 'warn'); return; }
    if (r.memSaved) { toast('这轮回复已存入记忆库', 'info'); return; }
    const q = round.prompt === '(仅附件)' ? '' : String(round.prompt || '');
    const full = '问题：' + q + '\n\n回答：' + String(r.text || '');
    const text = full.length > 7900 ? full.slice(0, 7900) + '\n…[截断]' : full;
    const title = (q || String(r.text || '')).replace(/\s+/g, ' ').slice(0, 30) || '对话轮次';
    const res = typeof memoryWriteResult === 'function'
      ? await memoryWriteResult({ text, title, tags: ['round', pid], scope: 'session', sid: activeSid }, 'round')
      : { ok: false, error: '记忆模块未加载' };
    if (!res.ok) { toast('存入记忆库失败：' + res.error, 'err'); return; }
    r.memSaved = true; r.memVector = res.vector || null;
    persistHistory(); updateReplyCard(round, pid);
    toast('已存入记忆库：' + res.title + ' · ' + memVecLabel(r.memVector), 'ok');
  }
  function paintMemButton(round, pid) {
    const refs = cardRefs[round.id] && cardRefs[round.id][pid];
    if (!refs) return;
    const btn = refs.card.querySelector('[data-ra="memory"]');
    if (!btn) return;
    const r = round.replies[pid] || {};
    const can = r.status === 'done' && !!r.text;
    btn.hidden = !can;
    btn.classList.toggle('on', !!r.memSaved);
    btn.dataset.tip = r.memSaved ? '已存入记忆库 · ' + memVecLabel(r.memVector) : '将本轮问答存入记忆库并同步向量';
    btn.setAttribute('aria-label', btn.dataset.tip);
  }

  function renderRound(round, live) {
    $('#hero') && $('#hero').remove();
    syncConversationChrome();
    const el = document.createElement('div');
    el.className = 'round';
    el.dataset.rid = round.id;
    const attHtml = (round.atts || []).map((a) =>
      a.kind === 'image' && a.dataUrl ? '<img src="' + a.dataUrl + '" alt="">' : '<span class="ub-file">附件 · ' + esc(a.name) + '</span>'
    ).join('');
    el.innerHTML =
      '<div class="user-msg"><div class="user-bubble">' +
        '<span class="ub-meta">我 · ' + esc(round.ts) + (round.ctx ? ' · 含共享上下文' + (round.ctxSrc ? '（采纳 ' + esc((provOf(round.ctxSrc) || {}).name || round.ctxSrc) + '）' : '（仅上一轮问题）') : '') + (round.relay ? ' · 会话接力' : '') + (round.hx ? ' · Harness 执行' : '') + ((round.memTitles || []).length ? ' · 关联记忆 ' + round.memTitles.length + ' 条（' + memModeLabel(round.memMode) + '）' : '') + '</span>' +
        esc(round.prompt) +
        (attHtml ? '<span class="ub-atts">' + attHtml + '</span>' : '') +
      '</div></div>' +
      '<div class="replies"></div>';
    const ub = $('.user-bubble', el);
    if (ub) ub.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openCtxMenu(e.clientX, e.clientY, [
        { label: '复制这轮问题', fn: () => navigator.clipboard.writeText(round.prompt || '').then(() => toast('已复制问题', 'ok')) },
        { label: '填入输入框（修改后重发）', fn: () => {
          const inp = $('#promptInput');
          if (!inp) return;
          inp.value = round.prompt === '(仅附件)' ? '' : (round.prompt || '');
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.focus();
          switchTab('aggregate');
          toast('已填入输入框，可修改后发送', 'ok');
        } }
      ]);
    });
    const grid = $('.replies', el);
    cardRefs[round.id] = {};
    Object.keys(round.replies).forEach((pid) => {
      const p = provOf(pid);
      if (!p) return;
      const r = round.replies[pid];
      const card = document.createElement('div');
      card.className = 'rcard ' + (r.status === 'done' ? 'done' : r.status === 'failed' ? 'failed' : r.status === 'stale' ? 'stale' : 'streaming');
      card.dataset.pid = pid;
      card.style.setProperty('--hue', p.hue);
      card.innerHTML =
        '<div class="rcard-head">' + pavatarHtml(p) +
          '<span class="rname">' + esc(p.name) + '</span>' +
          '<span class="rprimary" data-role="rprimary" hidden>主回复</span>' +
          '<span class="rstatus" data-role="rst"></span></div>' +
        '<div class="rcard-body' + (r.text ? '' : ' empty') + '" data-role="rbody"></div>' +
        '<div class="rcard-foot">' +
          ibtn('expand', ICONS.chevDown, '展开全文', '', true) +
          ibtn('primary', ICONS.star, '设为主回复：下一轮共享上下文只采纳这条', 'star') +
          ibtn('copy', ICONS.copy, '复制回复文本') +
          ibtn('png', ICONS.image, '复制为高保真 PNG 图片', 'accent') +
          ibtn('pngsave', ICONS.download, '保存 PNG 文件') +
          ibtn('site', ICONS.external, '打开站点窗口') +
          ibtn('agent', ICONS.agent, '送入 Agent 循环：以这条回复为任务种子', 'accent') +
          ibtn('memory', ICONS.memory, '将本轮问答存入记忆库并同步向量', '', true) +
          ibtn('retry', ICONS.retry, round.hx ? '重试：清空 Harness 步骤从头开始（续跑请用步骤轨「继续循环」）' : '重试这条回复') +
        '</div>';
      const body = $('[data-role="rbody"]', card);
      const rst = $('[data-role="rst"]', card);
      renderReplyBody(body, r, pid);
      setRStatus(rst, r.status, p);
      updateReplyLive(round, pid);
      card.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-ra]');
        const act = btn && btn.dataset.ra;
        if (act === 'copy') {
          navigator.clipboard.writeText(round.replies[pid].text || '').then(() => toast('已复制 ' + p.name + ' 的回复', 'ok'));
        } else if (act === 'site') { connect(p); switchTab(pid); }
        else if (act === 'retry') retryReply(round, pid);
        else if (act === 'expand') { card.classList.toggle('expanded'); syncExpand(round, pid); }
        else if (act === 'png') replyPng(round, pid, false);
        else if (act === 'pngsave') replyPng(round, pid, true);
        else if (act === 'agent') bridgeToAgent(round, pid);
        else if (act === 'memory') saveRoundMemory(round, pid);
        else if (act === 'primary') setPrimary(round, pid);
      });
      // 右键：把卡片底栏高频操作提到菜单里（少移动鼠标找图标）
      card.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        const rNow = round.replies[pid] || {};
        const can = rNow.status === 'done' && !!rNow.text;
        const menu = [
          { label: '复制回复文本', disabled: !rNow.text, fn: () => { navigator.clipboard.writeText(rNow.text || '').then(() => toast('已复制 ' + p.name + ' 的回复', 'ok')); } },
          { label: round.primary === pid ? '取消主回复' : '设为主回复', disabled: !can, fn: () => setPrimary(round, pid) },
          { label: card.classList.contains('expanded') ? '收起全文' : '展开全文', fn: () => { card.classList.toggle('expanded'); syncExpand(round, pid); } },
          { label: '保存为 PNG 文件', disabled: !rNow.text, fn: () => replyPng(round, pid, true) },
          { label: rNow.memSaved ? '已存入记忆库 · ' + memVecLabel(rNow.memVector) : '存入记忆库并同步向量', disabled: !can || !!rNow.memSaved, fn: () => saveRoundMemory(round, pid) },
          { sep: true },
          { label: '重试这条回复', disabled: !!(RT[pid] && RT[pid].busy), fn: () => retryReply(round, pid) },
          { label: '送入 Agent 工作台', disabled: !can, fn: () => bridgeToAgent(round, pid) }
        ];
        // 开发版诊断：复制站点原始 HTML，便于逐站点更新响应选择器/渲染适配；游客/用户版不启用。
        if (devAvailable() && store.get('acctMode', 'user') === 'dev') {
          menu.push({ sep: true }, {
            label: '复制站点原始 HTML',
            disabled: !rNow.html,
            fn: () => copyText(rNow.html || '').then(() => toast('已复制原始 HTML（' + p.name + ' · ' + (rNow.html || '').length + ' 字符）', 'ok')).catch(() => toast('复制失败：剪贴板不可用', 'warn'))
          });
        }
        openCtxMenu(e.clientX, e.clientY, menu);
      });
      grid.appendChild(card);
      cardRefs[round.id][pid] = { card, body, rst };
      paintPrimary(round, pid);
      paintMemButton(round, pid);
      syncExpand(round, pid);
      renderHxSteps(round, pid);
    });
    $('#thread').appendChild(el);
    scrollThread(true);
    return el;
  }
  function setRStatus(rst, status, p) {
    if (status === 'streaming' || status === 'queued') {
      rst.innerHTML = '<span class="spin"></span>' + (status === 'queued' ? '排队中' : '生成中');
    } else if (status === 'done') rst.textContent = '✓ 完成';
    else if (status === 'stale') rst.innerHTML = '<span class="spin"></span>待更新';
    else rst.textContent = '✕ 失败';
  }
  /* 流式过程条：等待/生成期间显示用时、已接收字数与站点进度，避免长回复看起来「卡住」。
     Harness 静默轮（协议原文不上屏）同样更新，只是不渲染正文。 */
  function updateReplyLive(round, pid) {
    const refs = cardRefs[round.id] && cardRefs[round.id][pid];
    if (!refs) return;
    let el = refs.card.querySelector('.rcard-live');
    const r = round.replies[pid] || {};
    if (r.status !== 'streaming' && r.status !== 'queued') { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('div');
      el.className = 'rcard-live';
      const foot = refs.card.querySelector('.rcard-foot');
      if (foot) refs.card.insertBefore(el, foot); else refs.card.appendChild(el);
    }
    const lv = r.live || {};
    const parts = [r.status === 'queued' ? '排队中' : '生成中'];
    if (lv.chars) parts.push('已接收 ' + lv.chars + ' 字');
    else if (r.status === 'streaming') parts.push('等待站点输出');
    if (lv.ms) parts.push(Math.max(1, Math.round(lv.ms / 1000)) + 's');
    if (lv.progress) parts.push(lv.progress);
    el.innerHTML = '<i></i><span>' + esc(parts.join(' · ')) + '</span>' + (lv.quiet ? '<em>协议原文收敛后渲染</em>' : '');
  }

  function updateReplyCard(round, pid) {
    const refs = cardRefs[round.id] && cardRefs[round.id][pid];
    if (!refs) return;
    const r = round.replies[pid];
    const p = provOf(pid);
    refs.card.className = 'rcard ' + (r.status === 'done' ? 'done' : r.status === 'failed' ? 'failed' : r.status === 'stale' ? 'stale' : 'streaming');
    renderReplyBody(refs.body, r, pid);
    renderHxSteps(round, pid);
    updateReplyLive(round, pid);
    setRStatus(refs.rst, r.status, p);
    paintMemButton(round, pid);
    if (r.status === 'streaming') refs.body.scrollTop = refs.body.scrollHeight;
    else if (r.status === 'done') refs.body.scrollTop = 0;
    syncExpand(round, pid);
    scrollThread(false);
  }
  // 长回复默认 420px 内滚动；超出时给出「展开」入口，读全文/核对代码不再被截断
  function syncExpand(round, pid) {
    const refs = cardRefs[round.id] && cardRefs[round.id][pid];
    if (!refs) return;
    requestAnimationFrame(() => {
      const btn = refs.card.querySelector('[data-ra="expand"]');
      if (!btn) return;
      const expanded = refs.card.classList.contains('expanded');
      const clipped = refs.body.scrollHeight > refs.body.clientHeight + 4;
      btn.hidden = !expanded && !clipped;
      btn.innerHTML = isvg(expanded ? ICONS.chevUp : ICONS.chevDown);
      btn.dataset.tip = expanded ? '收起全文' : '展开全文';
      btn.setAttribute('aria-label', btn.dataset.tip);
    });
  }
  /* ---- 主回复：每轮选定一条作为下一轮共享上下文的唯一采纳来源 ---- */
  function setPrimary(round, pid) {
    const r = round.replies[pid];
    const p = provOf(pid);
    if (!r || r.status !== 'done' || !r.text) { toast('该回复尚未完成，不能设为主回复', 'warn'); return; }
    round.primary = round.primary === pid ? '' : pid;
    persistHistory();
    Object.keys(round.replies).forEach((k) => paintPrimary(round, k));
    updateCtxSource();
    toast(round.primary ? '已选定 ' + (p ? p.name : pid) + ' 为主回复，下一轮上下文只采纳它' : '已取消主回复', 'ok');
  }
  function paintPrimary(round, pid) {
    const refs = cardRefs[round.id] && cardRefs[round.id][pid];
    if (!refs) return;
    const on = round.primary === pid;
    refs.card.classList.toggle('primary', on);
    const badge = refs.card.querySelector('[data-role="rprimary"]');
    if (badge) badge.hidden = !on;
    const btn = refs.card.querySelector('[data-ra="primary"]');
    if (btn) {
      btn.classList.toggle('on', on);
      btn.dataset.tip = on ? '取消主回复' : '设为主回复：下一轮共享上下文只采纳这条';
      btn.setAttribute('aria-label', btn.dataset.tip);
    }
  }
  function setDefaultPrimary(pid) {
    const p = provOf(pid);
    defaultPrimary = defaultPrimary === pid ? '' : pid;
    store.set('defaultPrimary', defaultPrimary);
    PROVIDERS.forEach((x) => {
      const c = $('.pcard[data-pid="' + x.id + '"]');
      const b = c && c.querySelector('[data-act="defprimary"]');
      if (!b) return;
      const on = defaultPrimary === x.id;
      b.classList.toggle('on', on);
      b.dataset.tip = on ? '取消默认采用' : '默认采用该站回复为主回复';
      b.setAttribute('aria-label', b.dataset.tip);
    });
    updateCtxSource();
    toast(defaultPrimary ? '默认采用 ' + (p ? p.name : pid) + ' 的回复作为主回复' : '已取消默认采用', 'ok');
  }
  // 下一轮上下文采纳来源：本轮主回复 > 全局默认采用 > Harness 自动采纳终答（多站时每站优先取自己的） > 仅携带上一轮问题
  function ctxSourceOf(round, preferPid) {
    if (!round) return '';
    if (round.primary && round.replies[round.primary] && round.replies[round.primary].status === 'done' && round.replies[round.primary].text) return round.primary;
    const d = defaultPrimary && round.replies[defaultPrimary];
    if (d && d.status === 'done' && d.text) return defaultPrimary;
    // Harness 轮未手动指定主回复时，默认采纳该轮已完成的终答，避免下一轮只带问题不带结论
    if (round.hx) {
      const ok = (k) => { const r = round.replies && round.replies[k]; return r && r.status === 'done' && r.text; };
      if (preferPid && ok(preferPid)) return preferPid;
      const pid = Object.keys(round.replies || {}).find(ok);
      if (pid) return pid;
    }
    return '';
  }
  function updateCtxSource() {
    const el = $('#ctxSource');
    if (!el) return;
    const prev = history.length ? history[history.length - 1] : null;
    if (!$('#ctxToggle').checked) { el.textContent = '上下文已关闭'; el.dataset.state = 'off'; return; }
    const src = ctxSourceOf(prev);
    if (src) {
      const p = provOf(src);
      const hxDone = prev && prev.hx ? Object.keys(prev.replies || {}).filter((k) => { const r = prev.replies[k]; return r && r.status === 'done' && r.text; }) : [];
      const manyHx = !prev.primary && src !== defaultPrimary && hxDone.length > 1;
      el.textContent = manyHx ? '下一轮采纳各站 Harness 终答' : ('下一轮采纳 ' + (p ? p.name : src) + (prev.primary ? ' 主回复' : (prev.hx && src !== defaultPrimary ? ' Harness 终答' : '（默认）')));
      el.dataset.state = 'on';
    } else {
      el.textContent = prev ? '未选定主回复 · 仅携带上一轮问题' : '首轮 · 无上下文';
      el.dataset.state = 'idle';
    }
  }
  /* ---- 输出第二层：高保真 PNG（主进程离屏 Chromium 渲染同一套排版） ---- */
  async function buildPngBodyHtml(r, pid) {
    const html = sanitizeHtml(r.html || '', pid);
    const isRich = /<(p|div|pre|ul|ol|table|h[1-6]|blockquote|br|li|math)\b/i.test(html);
    const doc = new DOMParser().parseFromString(isRich ? html : '<p>' + esc(r.text || '') + '</p>', 'text/html');
    // 静态装饰：代码块语言头（无交互按钮）、表格滚动容器在 PNG 中改为自适应
    Array.from(doc.body.querySelectorAll('pre')).forEach((pre) => {
      if (pre.parentElement && pre.parentElement.classList.contains('codeblock')) return;
      const code = pre.querySelector('code');
      const m = ((code && code.className) || pre.className || '').match(/language-([\w+-]+)/);
      const lang = m ? m[1] : (pre.getAttribute('data-lang') || '');
      const wrap = doc.createElement('div'); wrap.className = 'codeblock';
      pre.parentNode.insertBefore(wrap, pre);
      const head = doc.createElement('div'); head.className = 'cb-head';
      head.innerHTML = '<span>' + esc(lang || 'code') + '</span>';
      wrap.appendChild(head); wrap.appendChild(pre);
    });
    Array.from(doc.body.querySelectorAll('table')).forEach((t) => {
      if (t.parentElement && t.parentElement.classList.contains('tablewrap')) return;
      const w = doc.createElement('div'); w.className = 'tablewrap';
      t.parentNode.insertBefore(w, t); w.appendChild(t);
    });
    // blob: 图片在离屏窗口不可达 → 转 data URL
    for (const img of Array.from(doc.body.querySelectorAll('img[src^="blob:"]'))) {
      try {
        const blob = await (await fetch(img.src)).blob();
        img.src = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
      } catch (_) {
        const sp = doc.createElement('span');
        sp.className = 'img-fallback';
        sp.innerHTML = '<span class="img-fallback-ico"></span>' + esc(img.getAttribute('alt') || '图片');
        img.parentNode.replaceChild(sp, img);
      }
    }
    return doc.body.innerHTML;
  }
  async function replyPng(round, pid, save) {
    const r = round.replies[pid];
    const p = provOf(pid);
    if (!r || !r.text) { toast('暂无回复内容，无法生成图片', 'warn'); return; }
    const refs = cardRefs[round.id] && cardRefs[round.id][pid];
    const btns = refs ? Array.from(refs.card.querySelectorAll('[data-ra="png"],[data-ra="pngsave"]')) : [];
    const old = btns.map((b) => b.innerHTML);
    btns.forEach((b) => { b.disabled = true; });
    if (btns[0]) { btns[0].innerHTML = isvg(ICONS.spin); btns[0].classList.add('busy'); }
    try {
      const html = await buildPngBodyHtml(r, p.id);
      const lg = providerLogo(p.id);
      const res = await window.polychat.renderHtmlPng({ html, hue: p.hue, name: p.name, short: p.short, logo: lg ? lg.src : '', logoBg: lg ? lg.bg : p.hue, ts: round.ts || '', status: r.status });
      if (!res || !res.ok) throw new Error((res && res.error) || '渲染失败');
      if (save) {
        const s = await window.polychat.savePng('polychat-' + p.id + '-' + new Date().toISOString().slice(0, 10) + '.png', res.dataUrl);
        if (s && s.ok) toast('PNG 已保存到 ' + s.path, 'ok');
      } else {
        toast('已复制 PNG（' + res.width + '×' + res.height + '）到剪贴板', 'ok');
      }
    } catch (e) {
      toast('生成图片失败：' + e.message, 'err');
    } finally {
      btns.forEach((b, i) => { b.disabled = false; b.classList.remove('busy'); b.innerHTML = old[i]; });
    }
  }

  // 收尾/抓取时收敛宿主不可达图片（blob: → data:、相对路径补绝对）；失败保留原 html 不阻断收尾
  async function inlineHtml(p, html, siteRt) {
    if (!html || !/<img\b/i.test(html)) return html;
    const rt = siteRt || RT[p.id];
    if (!rt || !rt.wv) return html;
    try {
      const res = await execGuest(rt.wv, guestInvoke(guestInlineImages, cfgOf(p)), 15000);
      return (res && res.html) || html;
    } catch (_) { return html; }
  }

