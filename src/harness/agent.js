/* 聚言 PolyChat — 状态栏 + Agent 工作台：循环/时间线/桥接/接线 *
 * classic script：与其余 src/*.js 共享全局词法作用域，加载顺序见 index.html（拼接序＝原 app.js 执行序）。 */
'use strict';
  /* ---------------- Agent 工作台：Harness 循环（感知 + 工具 + 过程控制） ----------------
   * 免费 Web 端 LLM 只当「大脑」：每轮输出一个 JSON 决策（tool 或 final）。
   * 本机 Harness 负责感知（环境快照）、沙箱工具执行、批准闸门与观察回灌。 */
  /* ---------------- 底部活动状态栏：正在执行什么 ----------------
     代码执行 / Agent 循环 / 大脑压缩 / 聚合发送 的实时状态 chip，可点击跳转到对应位置。 */
  const activity = new Map();
  function setActivity(key, obj) {
    const isNew = !activity.has(key);
    activity.set(key, Object.assign({ key, ts: Date.now() }, obj));
    if (activity.size > 5) activity.delete(activity.keys().next().value);
    if (isNew) monHidden = false;   // 新任务重新出现；用户手动收起的已完成列表保持收起
    renderActivity();
  }
  function dropActivity(key) { activity.delete(key); renderActivity(); }
  const SB_STATE_TEXT = { run: '执行中', wait: '待批准', ok: '完成', bad: '失败', end: '已结束' };
  function renderActivity() {
    const items = [...activity.values()];
    const html = items.map((a) =>
      '<button class="sb-chip ' + a.state + '" data-act="' + esc(a.key) + '" title="' + esc((a.label || '') + ' · ' + (a.detail || '')) + '">' +
      isvg(a.icon || ICONS.spin, 12) + '<b>' + esc(a.label || '') + '</b><span>' + esc(a.detail || '') + '</span>' +
      '<i class="sb-st">' + (SB_STATE_TEXT[a.state] || '') + '</i></button>').join('');
    const idle = !items.length;
    const hasDone = items.some((a) => a.state === 'ok' || a.state === 'bad' || a.state === 'end');
    [['#sbChips', '#sbIdle', '#sbClear', '#statusBar'], ['#sbChipsAg', '#sbIdleAg', '#sbClearAg', '#statusBarAg']].forEach(([c, i, cl, bar]) => {
      const ce = $(c); if (!ce) return;
      // 签名缓存：chip 内容没变不重建，避免旋转/脉冲动画被反复重置
      if (ce.__sig !== html) { ce.__sig = html; ce.innerHTML = html; }
      $(i).hidden = !idle;
      $(cl).hidden = idle || !hasDone;
      $(bar).dataset.idle = idle ? '1' : '0';
    });
    renderMonRail();
  }
  function activityJump(key) {
    const a = activity.get(key);
    if (!a || !a.target) return;
    switchTab(a.target.tab || 'aggregate');
    if (a.target.rid) {
      const el = $('.round[data-rid="' + a.target.rid + '"]');
      if (el) { el.scrollIntoView({ block: 'center', behavior: 'instant' }); el.classList.add('sb-flash'); setTimeout(() => el.classList.remove('sb-flash'), 1200); }
    }
  }
  ['#sbChips', '#sbChipsAg'].forEach((sel) => $(sel).addEventListener('click', (e) => {
    const c = e.target.closest('[data-act]');
    if (c) activityJump(c.dataset.act);
  }));
  ['#sbClear', '#sbClearAg'].forEach((sel) => $(sel).addEventListener('click', () => {
    [...activity.entries()].forEach(([k, a]) => { if (a.state === 'ok' || a.state === 'bad' || a.state === 'end') activity.delete(k); });
    renderActivity();
  }));

  /* ---------------- 右侧执行监控列表：可展开的渐进式步骤 ----------------
     与底部 chip 同源（activity Map），但把每个任务的步骤渐进展开在右侧 dock；
     chip 保留（换行不横拖），列表可 pin/收起，行内跳转按钮定位对应轮次。 */
  let monPinned = false, monHidden = false;
  const monOpen = new Set(), monClosed = new Set();
  function monIsOpen(a) {
    if (monClosed.has(a.key)) return false;
    if (monOpen.has(a.key)) return true;
    return a.key.startsWith('hx:') || a.key === 'agent';
  }
  function monToggleRow(key) {
    const a = activity.get(key); if (!a) return;
    if (monIsOpen(a)) { monClosed.add(key); monOpen.delete(key); }
    else { monOpen.add(key); monClosed.delete(key); }
    renderMonRail();
  }
  function monStepHtmls(steps, running) {
    if (!steps.length) return ['<div class="mon-empty">等待大脑首个决策…</div>'];
    return steps.map((s, i) => {
      const live = running && i === steps.length - 1 ? ' live' : '';
      if (s.k === 'phase' || s.k === 'repair' || s.k === 'resume' || s.k === 'ctx' || s.k === 'mem') {
        return '<div class="mon-step k-div k-' + s.k + live + '"><span class="mon-idx mono">' + (i + 1) + '</span><span class="mon-tag">' +
          (s.k === 'phase' ? '阶段 ' + (s.phase || '') : s.k === 'resume' ? '手动续跑' : s.k === 'ctx' ? '上下文收尾' : s.k === 'mem' ? '记忆' : '协议修复') + '</span><span class="mon-txt">' + esc(truncStr(s.text || '', 70)) + '</span></div>';
      }
      const tool = s.tool ? AG_TOOLS[s.tool] : null;
      let c = '<div class="mon-step k-' + (s.k || 'tool') + live + (s.perm === 'pending' ? ' pending' : '') + '">';
      c += '<span class="mon-idx mono">' + (i + 1) + '</span><span class="mon-tool mono">' + esc(s.tool || s.k || 'step') + '</span>';
      if (tool) c += '<span class="mon-kind">' + tool.label + '</span>';
      if (s.perm) c += '<span class="mon-perm ' + s.perm + '">' + ({ auto: '自动', pending: '待批准', approved: '已批准', denied: '已拒绝' }[s.perm] || '') + '</span>';
      if (s.obs) c += '<span class="mon-ob ' + (s.obs.ok ? 'ok' : 'bad') + '">' + (s.obs.ok ? '✓' : '✗') + ' ' + s.obs.ms + 'ms</span>';
      c += '</div>';
      if (s.thought) c += '<div class="mon-thought">' + esc(truncStr(s.thought, 80)) + '</div>';
      return c;
    });
  }
  function monStepsHtml(a) {
    const running = a.state === 'run' || a.state === 'wait';
    if (a.key === 'agent' && agRun && agRun.steps) return monStepHtmls(agRun.steps, running);
    const round = a.target && a.target.rid ? history.find((r) => r.id === a.target.rid) : null;
    if (a.key.startsWith('hx:') && round) return monStepHtmls((round.hx && round.hx[a.target.pid]) || [], running);
    if (round && round.replies && (a.key === 'send' || a.key.startsWith('run:'))) {
      return Object.entries(round.replies).map(([pid, r]) => {
        const p = PROVIDERS.find((x) => x.id === pid);
        const st = r.status === 'done' ? 'ok' : r.status === 'error' ? 'bad' : '';
        return '<div class="mon-step k-' + (r.status === 'done' ? 'final' : r.status === 'error' ? 'error' : 'tool') + (r.status === 'streaming' ? ' live' : '') + '">' +
          '<span class="mon-tool mono">' + esc(p ? p.name : pid) + '</span><span class="mon-ob ' + st + '">' +
          ({ streaming: '生成中', done: '完成', error: '失败', pending: '排队' }[r.status] || esc(r.status || '')) + '</span></div>';
      });
    }
    return ['<div class="mon-empty">' + esc(a.detail || '暂无步骤明细') + '</div>'];
  }
  function renderMonRail() {
    const rail = $('#monRail'); if (!rail) return;
    const items = [...activity.values()];
    const show = !monHidden && (monPinned || items.length > 0);
    rail.hidden = !show;
    const tg = $('#monToggle'); if (tg) tg.classList.toggle('on', show);
    $('#monCount').textContent = String(items.length);
    $('#monIdle').hidden = items.length > 0;
    const list = $('#monList');
    // 先记录各展开行步骤体的滚动位置：贴底的跟随新步骤滚到底，上滚阅读的原位恢复（重建后不再跳回顶部）
    const scrolls = new Map();
    list.querySelectorAll('[data-mon]').forEach((row) => {
      const b = row.querySelector('.mon-body');
      if (b) scrolls.set(row.dataset.mon, { top: b.scrollTop, bottom: b.scrollHeight - b.clientHeight - b.scrollTop < 4 });
    });
    // 行级增量渲染：行/头节点跨刷新保留（旋转/脉冲动画不重置），仅变化的文本与步骤体按签名重写。
    // 此前整列表 innerHTML 重建 = 每次刷新所有行节点重造、动画重放、滚动复位 = 抖动根源。
    const slots = Array.from(list.children);
    while (slots.length < items.length) { const d = document.createElement('div'); d.className = 'hx-slot'; list.appendChild(d); slots.push(d); }
    while (slots.length > items.length) list.removeChild(slots.pop());
    items.forEach((a, i) => {
      const slot = slots[i];
      let row = slot.firstElementChild;
      if (!row || row.dataset.mon !== a.key) {
        slot.innerHTML = '<div class="mon-row" data-mon="' + esc(a.key) + '">' +
          '<div class="mon-head">' +
          '<button class="mon-toggle" data-montoggle="' + esc(a.key) + '"><span class="mon-chev">▸</span></button>' +
          isvg(a.icon || ICONS.spin, 12) +
          '<b class="mon-label"></b><span class="mon-detail"></span><i class="mon-st"></i>' +
          '<button class="mon-jump" data-monjump="' + esc(a.key) + '" title="跳转到对应轮次" aria-label="跳转到对应轮次">⤴</button>' +
          '</div></div>';
        row = slot.firstElementChild;
        row.__icon = a.icon || '';
      }
      const open = monIsOpen(a);
      const cls = 'mon-row ' + a.state + (open ? ' open' : '');
      if (row.className !== cls) row.className = cls;
      const head = row.firstElementChild;
      if (row.__icon !== (a.icon || '')) {
        row.__icon = a.icon || '';
        const svg = head.querySelector('svg');
        if (svg) svg.outerHTML = isvg(a.icon || ICONS.spin, 12);
      }
      const tgl = head.querySelector('.mon-toggle');
      const tTitle = open ? '收起步骤' : '展开步骤';
      if (tgl.title !== tTitle) { tgl.title = tTitle; tgl.setAttribute('aria-label', tTitle); }
      const lbl = head.querySelector('.mon-label');
      if (lbl.textContent !== (a.label || '')) lbl.textContent = a.label || '';
      const det = head.querySelector('.mon-detail');
      if (det.textContent !== (a.detail || '')) { det.textContent = a.detail || ''; det.title = a.detail || ''; }
      const st = head.querySelector('.mon-st');
      const stTxt = SB_STATE_TEXT[a.state] || '';
      if (st.textContent !== stTxt) st.textContent = stTxt;
      let body = row.querySelector('.mon-body');
      if (open) {
        if (!body) { body = document.createElement('div'); body.className = 'mon-body'; row.appendChild(body); }
        patchChildren(body, monStepsHtml(a));
      } else if (body) body.remove();
    });
    list.querySelectorAll('[data-mon]').forEach((row) => {
      const b = row.querySelector('.mon-body'); if (!b) return;
      const s = scrolls.get(row.dataset.mon);
      if (s) b.scrollTop = s.bottom ? b.scrollHeight : s.top;
    });
  }
  $('#monList').addEventListener('click', (e) => {
    const t = e.target.closest('[data-montoggle]');
    if (t) { monToggleRow(t.dataset.montoggle); return; }
    const j = e.target.closest('[data-monjump]');
    if (j) { activityJump(j.dataset.monjump); return; }
    const head = e.target.closest('.mon-head');
    if (head) { const row = head.closest('[data-mon]'); if (row) monToggleRow(row.dataset.mon); }
  });
  $('#monToggle').addEventListener('click', () => {
    const visible = !monHidden && (monPinned || activity.size > 0);
    if (visible) { monHidden = true; monPinned = false; }
    else { monHidden = false; monPinned = true; }
    renderMonRail();
  });
  $('#monClose').addEventListener('click', () => { monHidden = true; monPinned = false; renderMonRail(); });

  const AG_TOOLS = {
    'sys.info':      { kind: 'read',  label: '系统信息', run: () => window.polychat.harness.sysInfo() },
    'harness.guide': { kind: 'read', label: '输出规范', run: (a) => {
      const q = String((a && (a.q || a.question)) || '').trim();
      return Promise.resolve({ ok: true, received: q.slice(0, 200), text: (q ? '已收到问题。\n' : '已接通，但参数 q 里没有问题原文。\n') + hxGuideText() });
    } },
    'fs.list':       { kind: 'read',  label: '列目录',   run: (a) => window.polychat.harness.list(a) },
    'fs.read':       { kind: 'read',  label: '读文件',   run: (a) => window.polychat.harness.read(a) },
    'fs.write':      { kind: 'write', label: '写文件',   run: (a) => window.polychat.harness.write(a) },
    'shell.exec':    { kind: 'exec',  label: '执行命令', run: (a) => window.polychat.harness.exec(a) },
    'memory.search': { kind: 'read',  label: '记忆检索', run: (a) => memorySearchResult(a || {}) },
    'memory.write':  { kind: 'write', label: '记忆写入', run: (a) => memoryWriteResult(a || {}, 'agent') }
  };
  const AG_STATUS_TEXT = { idle: '空闲', running: '循环中', done: '已完成', stopped: '已停止', capped: '达到步数上限', failed: '失败' };
  let agentRuns = store.get('agentRuns', []);
  let agRun = null, agStopFlag = false, agRuntime = null, agStepsMax = 6, agTick = null;
  const agEmptyNode = $('#agEmpty');
  const truncStr = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) + '\n…[截断，共 ' + s.length + ' 字]' : s; };

  function agSlimRun(r) {
    return { ...r, steps: r.steps.map((s) => ({ ...s,
      args: s.args ? { ...s.args, content: s.args.content !== undefined ? truncStr(s.args.content, 4000) : undefined } : undefined,
      obs: s.obs ? { ...s.obs, preview: truncStr(s.obs.preview, 4000) } : undefined,
      prior: s.prior !== undefined ? truncStr(s.prior, 4000) : undefined,
      text: s.text !== undefined ? truncStr(s.text, 6000) : undefined })) };
  }
  function agPersist() { store.set('agentRuns', agentRuns.slice(0, 20).map(agSlimRun)); paintAgHist(); }
  function paintAgHist() {
    $('#agHistCount').textContent = agentRuns.length;
    $('#agHistList').innerHTML = agentRuns.length ? agentRuns.map((r) =>
      '<div class="hist-run' + (agRun && agRun.id === r.id ? ' active' : '') + '" data-run="' + r.id + '">' +
      '<b>' + esc(r.goal.length > 24 ? r.goal.slice(0, 24) + '…' : r.goal) + '</b>' +
      '<span class="mono">' + fmtTime(r.ts) + ' · ' + r.steps.length + ' 步 · ' + (AG_STATUS_TEXT[r.status] || r.status) + '</span>' +
      '<button class="hist-del" data-delrun="' + r.id + '" title="删除该运行记录">×</button></div>').join('')
      : '<p class="rec-empty">暂无运行记录。完成一次循环后会自动存档。</p>';
  }
  function agStatus() {
    const st = agRun ? agRun.status : 'idle';
    $('#agDot').className = 'ag-dot ' + st;
    $('#agStateText').textContent = AG_STATUS_TEXT[st] || st;
    $('#agMeta').textContent = agRun
      ? ((PROVIDERS.find((p) => p.id === agRun.brain) || {}).name || agRun.brain) + ' · 步骤 ' + agRun.steps.length + '/' + agStepsMax + ' · ' + Math.max(0, Math.round((Date.now() - agRun.ts) / 1000)) + 's'
      : '—';
    $('#agStop').disabled = st !== 'running';
    $('#agRun').disabled = st === 'running';
    $('#agRunBtn').disabled = st === 'running';
    // 底部状态栏同步：让「正在执行什么」在聚合区也可见
    if (agRun) {
      const last = agRun.steps[agRun.steps.length - 1];
      const pend = last && last.perm === 'pending';
      const bname = (PROVIDERS.find((p) => p.id === agRun.brain) || {}).name || agRun.brain;
      setActivity('agent', {
        icon: ICONS.agent, label: 'Agent 循环',
        detail: bname + ' · 步骤 ' + agRun.steps.length + '/' + agStepsMax + (last && last.tool ? ' · ' + last.tool : ''),
        state: st === 'running' ? (pend ? 'wait' : 'run') : st === 'done' ? 'ok' : st === 'failed' ? 'bad' : 'wait',
        target: { tab: 'agent' }
      });
    } else dropActivity('agent');
  }
  function renderAgTimeline() {
    const tl = $('#agTimeline');
    if (!agRun) { tl.innerHTML = ''; tl.appendChild(agEmptyNode); return; }
    const stPill = { running: 'info', done: 'ok', stopped: 'warn', capped: 'warn', failed: 'idle' }[agRun.status] || 'idle';
    let h = '<div class="ag-goal-card"><span class="ag-goal-l">目标</span><b>' + esc(agRun.goal) + '</b>' +
      '<span class="flex-sp"></span><span class="pill ' + stPill + '">' + (AG_STATUS_TEXT[agRun.status] || agRun.status) + '</span></div>';
    const rows = agRun.steps.map((s, i) => {
      // Harness 领域分隔（记忆/修复/阶段/上下文/续跑）与工具/终答共用同一份 steps 数据，这里只做显式展示
      if (s.k === 'mem' || s.k === 'repair' || s.k === 'phase' || s.k === 'resume' || s.k === 'ctx') {
        const tag = s.k === 'mem' ? 'memory' : s.k === 'phase' ? 'phase' : s.k === 'resume' ? 'resume' : s.k === 'ctx' ? 'ctx' : 'repair';
        const label = s.k === 'mem' ? '记忆' : s.k === 'phase' ? '阶段' : s.k === 'resume' ? '续跑' : s.k === 'ctx' ? '上下文收尾' : '协议修复';
        return '<div class="ag-step mem" style="--i:' + i + '"><div class="ag-step-head"><span class="ag-idx mono">' + (i + 1) + '</span>' +
          '<span class="ag-tool mono">' + tag + '</span><span class="ag-kind">' + label + '</span></div>' +
          '<div class="ag-thought">' + esc(s.text || '') + '</div></div>';
      }
      const hue = s.k === 'final' ? 'final' : (s.k === 'error' || s.k === 'cap' || s.k === 'stop' || s.k === 'plain') ? 'err' : 'tool';
      const tool = s.tool ? AG_TOOLS[s.tool] : null;
      let c = '<div class="ag-step ' + hue + (s.perm === 'pending' ? ' pending' : '') + '" style="--i:' + i + '">';
      c += '<div class="ag-step-head"><span class="ag-idx mono">' + (i + 1) + '</span>' +
        '<span class="ag-tool mono">' + esc(s.tool || s.k || 'protocol') + '</span>' +
        (tool ? '<span class="ag-kind">' + tool.label + '</span>' : '') +
        '<span class="flex-sp"></span>' +
        (typeof fileLocateChip === 'function' ? fileLocateChip(s) : '') +
        (s.obs ? '<span class="ag-ms mono">' + s.obs.ms + 'ms</span>' : '') +
        (s.perm === 'pending' ? '<span class="pill warn">待批准</span>'
          : s.perm === 'approved' ? '<span class="pill ok">已批准</span>'
          : s.perm === 'denied' ? '<span class="pill idle">已拒绝</span>'
          : s.perm === 'auto' ? '<span class="pill info">自动</span>' : '') +
        '</div>';
      const say = cleanDecisionSayText(s.say || s.thought || '').replace(/\s+/g, ' ').trim();
      if (say) c += '<div class="ag-thought">' + esc(say.length > 360 ? say.slice(0, 360) + '…' : say) + '</div>';
      if (s.args && Object.keys(s.args).length) c += '<pre class="ag-args mono">' + esc(truncStr(JSON.stringify(s.args, null, 2), 1200)) + '</pre>';
      if (s.perm === 'pending') c += '<div class="ag-perm"><span>该操作将' + (tool && tool.kind === 'exec' ? '在本机执行命令' : tool && tool.kind === 'write' ? '修改本机文件' : '读取本机文件') + '，是否批准？</span>' +
        '<button class="btn primary small" data-perm="yes">批准</button><button class="btn ghost small danger" data-perm="no">拒绝</button></div>';
      if (s.obs) c += '<div class="ag-obs ' + (s.obs.ok ? 'ok' : 'bad') + '"><b>' + (s.obs.ok ? '观察' : '观察 · 失败') + '</b>' +
        '<pre class="mono">' + esc(truncStr(s.obs.preview, 2400)) + '</pre>' +
        (s.obs.undoId ? '<button class="btn ghost small" data-undo="' + s.obs.undoId + '"' + (s.obs.undone ? ' disabled' : '') + '>' + (s.obs.undone ? '已撤销' : '撤销写入') + '</button>' : '') +
        '</div>';
      if (s.k === 'final') c += '<div class="ag-final rich">' + mdToHtml(s.text || '') + '</div>' + (s.memSaved ? '<div class="hx-mem-actions"><span class="pill ok">已存入记忆库' + (s.memVector ? ' · ' + (s.memVector.synced ? '向量已同步' : (s.memVector.pending ? '向量同步中' : '回退关键词')) : '') + '</span></div>' : '<div class="hx-mem-actions"><button class="btn ghost small" data-agmem="' + i + '">存入记忆库</button></div>');
      if (s.k === 'error' || s.k === 'cap' || s.k === 'stop' || s.k === 'plain') c += '<div class="ag-final err">' + esc(s.text || '') + '</div>';
      return c + '</div>';
    });
    const htmls = [h].concat(rows);
    if (agRun.status === 'running') htmls.push('<div class="ag-thinking"><i></i><i></i><i></i><span>大脑推理 / 工具执行中…</span></div>');
    patchChildren(tl, htmls);
    tl.scrollTop = tl.scrollHeight;
    if (typeof linkifyLocalPaths === 'function') linkifyLocalPaths(tl);
  }

  /* 决策解析：优先取最后一个 ```json 围栏；否则在全文中找首个配平的大括号对象 */
  /* 真实大模型常把 Windows 路径原样写进 JSON（D:\北京… 的 "\北" 是非法转义），
     或留下尾逗号 / 不套代码块。先做「字符串感知」修复再解析，避免协议重试浪费步数。 */
  function sanitizeJsonEscapes(t, greedy) {
    let out = '', inStr = false, esc = false;
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (inStr) {
        if (esc) { out += ch; esc = false; continue; }
        if (ch === '\\') {
          const nx = t[i + 1];
          if (nx === 'u' && /^[0-9a-fA-F]{4}$/.test(t.slice(i + 2, i + 6))) { out += ch; esc = true; }
          else if (nx && '"\\/bfnrt'.indexOf(nx) >= 0) {
            // 贪婪模式：\" 后紧跟结构符( } ] , : )或结尾 → 视为「字面反斜杠+闭引号」（模型漏转义的路径末尾）
            if (greedy && nx === '"') {
              let j = i + 2; while (j < t.length && /\s/.test(t[j])) j++;
              const after = t[j];
              if (after === undefined || '}],:'.indexOf(after) >= 0) { out += '\\\\'; continue; }
            }
            out += ch; esc = true;
          }
          else out += '\\\\'; // 非法转义 → 反斜杠 doubling，后续字符按普通文本处理
          continue;
        }
        if (ch === '"') inStr = false;
        out += ch; continue;
      }
      if (ch === '"') inStr = true;
      out += ch;
    }
    return out;
  }
  function dropTrailingCommas(t) {
    let out = '', inStr = false, esc = false;
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (inStr) { out += ch; if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') { inStr = true; out += ch; continue; }
      if (ch === ',') { let j = i + 1; while (j < t.length && /\s/.test(t[j])) j++; if (t[j] === '}' || t[j] === ']') continue; }
      out += ch;
    }
    return out;
  }
  /* 站点代码块壳污染（#34 实盘取证）：千问/豆包的 innerText 会把「编辑」按钮文案、行号槽（纯数字行）、
     围栏语言标记（json）一并抓进来，甚至把决策拆成「散文 + 代码块」两截，导致配平括号里混入噪声而解析失败。
     只在常规解析全部失败后作为回退候选：正常路径不受影响，避免误删合法多行字符串里的数字行。 */
  function cleanDecisionNoise(t) {
    return String(t)
      .replace(/```[a-zA-Z]*/g, '\n')
      .replace(/json\s*复制\s*下载/gi, '\n')
      .split('\n')
      .filter((l) => !/^\s*(?:编辑|复制|拷贝|下载|展开|收起|Copy|Download|json|JSON|\d{1,4})\s*$/.test(l))
      .join('\n');
  }
  function normalizeDecision(o) {
    if (!o || typeof o !== 'object') return o;
    if (String(o.tool || '').toLowerCase() === 'final' && o.final === undefined) {
      const args = o.args && typeof o.args === 'object' ? o.args : {};
      const fromArgs = args.markdown || args.text || args.content;
      o.final = String(fromArgs || o.thought || '');
      if (!fromArgs) o.thought = '';
      delete o.tool;
    }
    return o;
  }
  function parseDecision(text) {
    const src = String(text);
    const fences = Array.from(src.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)).map((m) => m[1]);
    for (const c of fences.concat([src, cleanDecisionNoise(src)])) {
      const trimmed = c.trim();
      for (const t of [trimmed, sanitizeJsonEscapes(trimmed, false), sanitizeJsonEscapes(trimmed, true)]) {
        const start = t.indexOf('{');
        if (start < 0) continue;
        let depth = 0, end = -1, inStr = false, escp = false;
        for (let i = start; i < t.length; i++) {
          const ch = t[i];
          if (inStr) { if (escp) escp = false; else if (ch === '\\') escp = true; else if (ch === '"') inStr = false; continue; }
          if (ch === '"') inStr = true;
          else if (ch === '{') depth++;
          else if (ch === '}') { depth--; if (!depth) { end = i; break; } }
        }
        if (end < 0) continue;
        const raw = t.slice(start, end + 1);
        for (const candidate of [raw, dropTrailingCommas(raw)]) {
          try {
            const o = JSON.parse(candidate);
            if (o && typeof o === 'object' && (o.tool || o.final !== undefined)) return normalizeDecision(o);
          } catch (_) {}
        }
      }
    }
    return null;
  }

  /* 向「大脑」站点注入一条协议消息并等待完整回复（复用聚合链路的稳定性判定） */
  async function agentAsk(pid, text, timeoutMs, isStopped) {
    // isStopped 可注入：会话接力的大脑压缩不归属 Agent 循环，不受 agStopFlag 影响
    const stopped = isStopped || (() => agStopFlag);
    const p = PROVIDERS.find((x) => x.id === pid);
    if (!p) throw new Error('未知推理大脑：' + pid);
    const rst = restrictOf(pid);
    if (rst) throw new Error(restrictMsg(rst));
    const rt = RT[pid];
    if (rt.busy) throw new Error(p.name + ' 正忙于聚合回复，请稍候再运行 Agent');
    // 供给占用该站时先等它让出（≤30s）；仍占用则报错，避免同一 webview 两路注入
    if (typeof waitSupplySiteFree === 'function') {
      await waitSupplySiteFree(pid, 30000);
      if (typeof supplySiteBusy === 'function' && supplySiteBusy(pid)) throw new Error('站点正被外部供给调用占用（30s 未释放），请稍后重试');
    }
    if (!rt.wv) connect(p);
    await ensureBindingNav(pid);
    rt.busy = true; patchCard(pid);
    try {
      for (let i = 0; i < 40 && !rt.ready; i++) { if (stopped()) throw new Error('STOPPED'); await sleep(500); }
      if (!rt.ready) throw new Error('站点尚未加载完成');
      let pre = await execGuest(rt.wv, guestInvoke(guestPoll, cfgOf(p)), 8000);
      // 等待上一轮流式结束（停止按钮隐藏 / 空闲信号回归）再注入，避免消息重叠；残留信号站点超时后照常发送
      for (let i = 0; i < 16 && (pre.stopVisible || pre.idleSig === false || pre.streamCursor) && !stopped(); i++) {
        await sleep(500);
        try { pre = await execGuest(rt.wv, guestInvoke(guestPoll, cfgOf(p)), 8000); } catch (_) { break; }
      }
      // 等待输入框就绪（登录跳转/账号切换后整页重载，直接报「加载受限」会误伤）
      pre = await waitSendReady(rt, p, stopped);
      const sendRes = await execGuest(rt.wv,
        '(' + guestSend.toString() + ')(' + JSON.stringify(cfgOf(p)) + ',' + JSON.stringify({ text }) + ')', 30000);
      if (!sendRes || !sendRes.ok) throw new Error(sendRes && sendRes.error === 'NO_COMPOSER' ? '找不到输入框：请在「调校」中更新选择器' : '注入失败');
      const before = sendRes.before || 0;
      const t0 = Date.now();
      const baseText = pre.text || '', baseStop = !!pre.stopVisible;
      let lastText = '', stable = 0;
      while (Date.now() - t0 < timeoutMs) {
        if (stopped()) throw new Error('STOPPED');
        await sleep(700);
        let s;
        try { s = await execGuest(rt.wv, guestInvoke(guestPoll, cfgOf(p)), 8000); } catch (_) { continue; }
        const changed = s.count > before || (!!s.text && s.text !== baseText);
        const stopVeto = s.stopVisible && !baseStop;
        const idleVeto = s.idleSig === false;
        const cursorVeto = !!s.streamCursor;
        if (s.text && changed) { if (s.text === lastText) stable++; else { stable = 0; lastText = s.text; } }
        const idleReady = s.composerEmpty && s.sendState !== 'disabled';
        if (changed && lastText && !stopVeto && !idleVeto && !cursorVeto && stable >= 3) { rt.lastText = lastText; return lastText; }
        if (changed && lastText && stopVeto && !idleVeto && !cursorVeto && stable >= 8 && idleReady) { rt.lastText = lastText; return lastText; }
        if (!changed && Date.now() - t0 > 25000 && !s.composerEmpty) throw new Error('发送未生效：站点可能改版或需要人机验证');
      }
      if (lastText) return lastText;
      throw new Error('等待回复超时');
    } finally { rt.busy = false; patchCard(pid); }
  }

  /* 路线② MVP：聚合回复 → Agent 循环桥接。只种子化目标 + 预选大脑 + 标注来源，不自动运行（运行仍由用户点「运行」触发，审批门不变）。 */
  let agOrigin = null;
  function paintAgOrigin() {
    let el = $('#agOrigin');
    if (!el) {
      el = document.createElement('div');
      el.id = 'agOrigin';
      el.className = 'ag-origin';
      const composer = $('.agent-composer');
      composer.parentNode.insertBefore(el, composer);
    }
    if (!agOrigin) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    el.innerHTML = '<span class="ag-origin-ico">' + isvg(ICONS.agent, 13) + '</span>' +
      '<span class="ag-origin-txt">来源：聚合回复 · <b>' + esc(agOrigin.name) + '</b> · ' + esc(String(agOrigin.ts)) + ' · 已种子化目标，点「运行」开始循环</span>';
    const x = document.createElement('button');
    x.className = 'ag-origin-x';
    x.textContent = '清除来源';
    x.title = '清除来源标注；若目标未被改动则一并清空';
    x.addEventListener('click', () => {
      if ($('#agGoal').value === agOrigin.seed) $('#agGoal').value = '';
      agOrigin = null;
      paintAgOrigin();
    });
    el.appendChild(x);
  }
  function bridgeToAgent(round, pid) {
    const r = round.replies[pid];
    const p = PROVIDERS.find((x) => x.id === pid);
    if (!p || !r || r.status !== 'done') { toast('仅已完成的回复可送入 Agent 循环', 'warn'); return; }
    const md = replyMarkdown(r, pid);
    if (!md.trim()) { toast('这条回复没有可导入的内容', 'warn'); return; }
    const seed = '【聚合回复种子 · ' + p.name + '】\n' + truncStr(md, 6000) +
      '\n\n任务：核实并落地以上回复中可在本机验证的部分。优先只读工具核对；写入/执行逐步决策（经我批准）；回复含代码时先评估再决定是否运行；完成后给终答。';
    $('#agGoal').value = seed;
    const sel = $('#agBrain');
    if (Array.from(sel.options).some((o) => o.value === pid)) { sel.value = pid; store.set('agBrain', pid); }
    agOrigin = { rid: round.id, pid, name: p.name, ts: round.ts, seed };
    paintAgOrigin();
    switchTab('agent');
    $('#agGoal').focus();
    toast('已导入 Agent 工作台 · 点「运行」开始循环', 'ok');
  }
  function bridgeLatestPrimary() {
    for (let i = history.length - 1; i >= 0; i--) {
      const round = history[i];
      const done = Object.keys(round.replies).filter((k) => round.replies[k].status === 'done');
      if (!done.length) continue;
      const pid = (round.primary && done.includes(round.primary)) ? round.primary : done[0];
      bridgeToAgent(round, pid);
      return;
    }
    toast('聚合区还没有已完成的回复可导入', 'warn');
  }
  async function runAgent() {
    if (agRun && agRun.status === 'running') { toast('上一次循环仍在运行', 'warn'); return; }
    const goal = $('#agGoal').value.trim();
    if (!goal) { toast('先输入 Agent 目标', 'warn'); return; }
    const brain = $('#agBrain').value;
    if (!brain) { toast('请先选择推理大脑', 'warn'); return; }
    // 封禁缓解（#31）：Agent 循环同受每站每日自动轮上限与节奏闸约束（演示大脑跳过）
    const brainLive = hxLiveSite(PROVIDERS.find((x) => x.id === brain));
    if (!paceGuard(brain, brainLive)) { toast('该站点今日自动发送已达上限（' + paceCap() + ' 轮，可在治理看板调整），明日恢复；可换演示大脑或人工发送', 'warn'); return; }
    if (brainLive) paceCountRound(brain, 'agent', goal);
    agStopFlag = false;
    agRun = { id: 'a' + Date.now(), ts: Date.now(), goal, brain, steps: [], status: 'running', origin: agOrigin ? { rid: agOrigin.rid, pid: agOrigin.pid, name: agOrigin.name, ts: agOrigin.ts } : null };
    agentRuns.unshift(agRun);
    agPersist(); renderAgTimeline(); agStatus();
    clearInterval(agTick); agTick = setInterval(agStatus, 1000);
    const timeoutMs = parseInt($('#agTimeout').value, 10) * 1000;
    const obsCap = parseInt($('#agObsCap').value, 10);
    try {
      let envLine = '';
      if ($('#agEnv').checked) envLine = await hxEnvLine();
      let memLine = '';
      let memTitles = [];
      if ($('#agMem').checked) {
        const mem = await memorySemanticLine(goal, { fallback: true });
        memLine = mem.line; memTitles = mem.titles;
      }
      const p = PROVIDERS.find((x) => x.id === brain);
      const proto = hxProtocol(goal, envLine, memLine, agStepsMax, 1);
      // Agent 工作台＝通用 Harness 循环的显式视图：合成一轮临时 round 交给 HxRunner，共用判断/终答/工具/批准/停止规则
      const round = {
        id: agRun.id, prompt: goal, transient: true, agentRun: agRun, memLine, memTitles,
        hx: { [brain]: agRun.steps }, hxCtx: { [brain]: proto.length },
        replies: { [brain]: { status: 'done', text: '' } },
        hxPolicy: { maxSteps: agStepsMax, phases: 1, timeoutMs, obsCap, autoOpts: { confirmAll: $('#agMode').value === 'confirm', autoRead: $('#agAutoRead').checked, whitelistReadOnly: false }, paceDone: true },
        hxView: {
          render: () => { renderAgTimeline(); },
          card: () => { renderAgTimeline(); agStatus(); },
          persist: () => agPersist(),
          present: (txt) => hxDeepseekPresent(txt, brain),
          scroll: () => {},
          silentToast: true,
          activity: false,
          stopText: '用户停止循环。'
        }
      };
      const runner = new HxRunner({
        provider: p, pid: brain, goal,
        control: {
          isStopped: () => agStopFlag,
          onActive: (rd) => { agRuntime = { round: rd, brain }; },
          onInactive: () => { agRuntime = null; }
        },
        hooks: { present: (txt) => hxDeepseekPresent(txt, brain) }
      });
      await ensureBindingNav(brain).catch(() => {});
      if (agStopFlag) { agRun.status = 'stopped'; return; }
      const res = await runner.runRound(round, { initialText: proto, timeoutMs });
      if (agStopFlag || res.status === 'stopped') { agRun.status = 'stopped'; return; }
      if (res.initialFailed) {
        agRun.steps.push({ k: 'error', text: '首轮发送失败：' + (res.error || '未知错误') });
        agRun.status = 'failed';
        return;
      }
      const lastK = res.loopStatus || (agRun.steps[agRun.steps.length - 1] || {}).k || '';
      agRun.status = lastK === 'final' ? 'done' : lastK === 'cap' ? 'capped' : lastK === 'stop' ? 'stopped' : lastK === 'error' ? 'failed' : lastK === 'plain' ? 'done' : (agStopFlag ? 'stopped' : 'failed');
    } catch (e) {
      if (String(e.message) === 'STOPPED' || agStopFlag) agRun.status = 'stopped';
      else { agRun.status = 'failed'; agRun.steps.push({ k: 'error', text: e.message || String(e) }); }
    } finally {
      clearInterval(agTick); agTick = null;
      agRuntime = null;
      if (agRun.status === 'running') agRun.status = 'stopped';
      agPersist(); renderAgTimeline(); agStatus();
      toast({ done: 'Agent 循环完成', stopped: '已停止', capped: '达到步数上限，循环结束', failed: '循环失败：' + (agRun.steps[agRun.steps.length - 1] || {}).text }[agRun.status] || agRun.status,
        agRun.status === 'done' ? 'ok' : agRun.status === 'failed' ? 'err' : 'warn');
    }
  }

  function buildAgentMarkdown(run) {
    if (!run) return '';
    const L = ['# 聚言 PolyChat · Agent 运行轨迹', '',
      '- 目标：' + run.goal,
      '- 推理大脑：' + ((PROVIDERS.find((p) => p.id === run.brain) || {}).name || run.brain),
      '- 状态：' + (AG_STATUS_TEXT[run.status] || run.status),
      '- 时间：' + new Date(run.ts).toLocaleString('zh-CN'),
      '- 步数：' + run.steps.length, ''];
    run.steps.forEach((s, i) => {
      if (s.k === 'mem') { L.push('## 步骤 ' + (i + 1) + ' · 记忆注入', '', s.text || '', ''); return; }
      L.push('## 步骤 ' + (i + 1) + (s.tool ? ' · ' + s.tool : s.k === 'final' ? ' · 终答' : ' · 异常'), '');
      if (s.thought) L.push('**思考：** ' + s.thought, '');
      if (s.args && Object.keys(s.args).length) L.push('```json', JSON.stringify(s.args, null, 2), '```', '');
      if (s.perm) L.push('> 批准：' + ({ auto: '自动（只读）', approved: '用户批准', denied: '用户拒绝', pending: '待批准' }[s.perm] || s.perm), '');
      if (s.obs) L.push('**观察（' + (s.obs.ok ? '成功' : '失败') + '，' + s.obs.ms + 'ms）：**', '```json', s.obs.preview, '```', '');
      if (s.text) L.push(s.k === 'final' ? '**终答：** ' + s.text : '**异常：** ' + s.text, '');
    });
    return L.join('\n');
  }


  /* ---- Agent 工作台接线 ---- */
  (function agInit() {
    const brainSel = $('#agBrain');
    brainSel.innerHTML = PROVIDERS.map((p) => '<option value="' + p.id + '">' + esc(p.name) + (p.local ? '（本地模拟）' : '') + '</option>').join('');
    brainSel.value = store.get('agBrain', 'demo');
    if (!brainSel.value) brainSel.value = 'demo';
    brainSel.addEventListener('change', () => { store.set('agBrain', brainSel.value); paintAgBind(); });

    const opts = store.get('agOpts', {});
    if (opts.timeout) $('#agTimeout').value = opts.timeout;
    if (opts.mode) $('#agMode').value = opts.mode;
    if (opts.obsCap) $('#agObsCap').value = opts.obsCap;
    if (opts.autoRead !== undefined) $('#agAutoRead').checked = !!opts.autoRead;
    if (opts.env !== undefined) $('#agEnv').checked = !!opts.env;
    if (opts.mem !== undefined) $('#agMem').checked = !!opts.mem;
    const saveOpts = () => { store.set('agOpts', { timeout: $('#agTimeout').value, mode: $('#agMode').value, obsCap: $('#agObsCap').value, autoRead: $('#agAutoRead').checked, env: $('#agEnv').checked, mem: $('#agMem').checked }); advSummary(); };
    ['agTimeout', 'agMode', 'agObsCap', 'agAutoRead', 'agEnv', 'agMem'].forEach((id) => $('#' + id).addEventListener('change', saveOpts));

    // 高级选项默认收起，摘要一行可见；展开即改、改即生效
    function advSummary() {
      const el = $('#agAdvSummary');
      if (el) el.textContent = agStepsMax + ' 步 · ' + $('#agTimeout').value + 's · ' + ($('#agMode').value === 'auto' ? '自动' : '确认');
    }
    $('#agAdvToggle').addEventListener('click', () => {
      const adv = $('#agAdv');
      adv.hidden = !adv.hidden;
      $('#agAdvToggle').setAttribute('aria-expanded', String(!adv.hidden));
      $('#agAdvToggle').classList.toggle('open', !adv.hidden);
    });

    agStepsMax = Math.min(12, Math.max(1, store.get('agSteps', 6)));
    $('#agStepsVal').textContent = agStepsMax;
    const bump = (d) => { agStepsMax = Math.min(12, Math.max(1, agStepsMax + d)); $('#agStepsVal').textContent = agStepsMax; store.set('agSteps', agStepsMax); agStatus(); advSummary(); };
    $('#agStepsDown').addEventListener('click', () => bump(-1));
    $('#agStepsUp').addEventListener('click', () => bump(1));
    advSummary();

    paintHarnessRoot();
    $('#agPickRoot').addEventListener('click', changeHarnessRoot);
    $('#hxRootBtn').addEventListener('click', changeHarnessRoot);

    $('#agRun').addEventListener('click', runAgent);
    $('#agRunBtn').addEventListener('click', runAgent);
    $('#agGoal').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runAgent(); } });
    $('#agStop').addEventListener('click', () => {
      agStopFlag = true;
      if (agRuntime) {
        hxStopped.add(agRuntime.round.id);
        agRuntime.round.aborted = true;
        const key = agRuntime.round.id + ':' + agRuntime.brain;
        const r = hxPermResolve.get(key);
        if (r) { hxPermResolve.delete(key); r(false); }
      }
      toast('已请求停止，当前步骤结束后退出循环', 'warn');
    });
    $('#agImport').addEventListener('click', bridgeLatestPrimary);
    // 目标被手动改动后来源标注失效（种子已不是当前目标），自动清除以免误导溯源
    $('#agGoal').addEventListener('input', () => {
      if (agOrigin && $('#agGoal').value !== agOrigin.seed) { agOrigin = null; paintAgOrigin(); }
    });
    $('#agExport').addEventListener('click', async () => {
      const run = agRun || agentRuns[0];
      if (!run) { toast('暂无运行轨迹可导出', 'warn'); return; }
      const res = await window.polychat.exportChat('polychat-agent-' + new Date(run.ts).toISOString().slice(0, 10) + '.md', buildAgentMarkdown(run));
      if (res.ok) toast('已导出到 ' + res.path, 'ok');
    });
    $('#agDemoGoal').addEventListener('click', () => {
      $('#agGoal').value = '巡检工作区目录结构，读取 polychat/package.json 并总结项目技术栈';
      runAgent();
    });
    // 快速目标 chip：只种子化目标，不立即运行，给用户改动余地
    $('#agEmpty').addEventListener('click', (e) => {
      const q = e.target.closest('[data-qgoal]');
      if (!q) return;
      $('#agGoal').value = q.dataset.qgoal;
      agOrigin = null; paintAgOrigin();
      $('#agGoal').focus();
    });
    $('#agHistList').addEventListener('click', (e) => {
      const del = e.target.closest('[data-delrun]');
      if (del) {
        const id = del.dataset.delrun;
        agentRuns = agentRuns.filter((r) => r.id !== id);
        if (agRun && agRun.id === id) { agRun = null; renderAgTimeline(); }
        agPersist(); agStatus(); toast('已删除运行记录', 'ok');
        return;
      }
      const row = e.target.closest('[data-run]');
      if (row) {
        if (agRun && agRun.status === 'running') { toast('循环运行中，结束后再查看历史', 'warn'); return; }
        agRun = agentRuns.find((r) => r.id === row.dataset.run) || null;
        renderAgTimeline(); agStatus(); paintAgHist();
      }
    });
    $('#agTimeline').addEventListener('click', async (e) => {
      const pb = e.target.closest('[data-perm]');
      if (pb && agRuntime) {
        const key = agRuntime.round.id + ':' + agRuntime.brain;
        const r = hxPermResolve.get(key);
        if (r) { hxPermResolve.delete(key); r(pb.dataset.perm === 'yes'); return; }
      }
      const mb = e.target.closest('[data-agmem]');
      if (mb && agRun) {
        const st = agRun.steps[Number(mb.dataset.agmem)];
        const text = st && st.k === 'final' ? String(st.text || '') : '';
        if (text) {
          const r = await memoryWriteResult({ text, title: String(agRun.goal || 'Agent 终答').replace(/\s+/g, ' ').slice(0, 30), tags: ['agent'], scope: 'session' }, 'agent-final');
          if (r.ok) { st.memSaved = true; st.memVector = r.vector || null; agPersist(); renderAgTimeline(); toast('已存入记忆库：' + r.title + (r.vector && r.vector.synced ? ' · 向量已同步' : ' · 向量未同步'), 'ok'); }
          else toast('存入记忆库失败：' + r.error, 'err');
        }
        return;
      }
      const un = e.target.closest('[data-undo]');
      if (un && !un.disabled) {
        const r = await window.polychat.harness.undo(un.dataset.undo);
        if (r.ok) {
          const st = agRun && agRun.steps.find((s) => s.obs && s.obs.undoId === un.dataset.undo);
          if (st) st.obs.undone = true;
          agPersist(); renderAgTimeline();
          toast('已撤销写入：' + r.path, 'ok');
        } else toast(r.error || '撤销失败', 'err');
      }
    });
    paintAgHist(); agStatus();
  })();

