/* 聚言 PolyChat — Harness：协议契约/摘要/提醒/续跑/沙箱循环/批准闸门/步骤轨增量渲染 *
 * classic script：与其余 src/*.js 共享全局词法作用域，加载顺序见 index.html（拼接序＝原 app.js 执行序）。 */
'use strict';
  /* ---------------- 聚合 Harness 循环：提问 → LLM 查询命令 → 本机沙箱执行 → 观察回灌 → 终答 ----------------
   * 复用 Agent 工作台的决策解析 / 工具沙箱 / 批准语义，但循环发生在聚合回复卡内：
   * 只读工具与只读命令自动执行，写入 / 其余执行卡内 inline 批准。
   * 免费 Web 大脑输出不稳定 → 协议违约先提醒重输出（HX_REPAIR 次）再降级 plain；
   * 单阶段步数用尽 → 压缩已完成步骤 + 原目标续跑下一阶段（任务拆解），总量 HX_TOTAL 封顶。 */
  const HX_MAX = 4;                // 每阶段工具步数
  const HX_PHASES = 3;             // 阶段数（分解对话续跑）
  const HX_TOTAL = HX_MAX * HX_PHASES;
  const HX_REPAIR = 2;             // 协议违约提醒次数上限
  const hxActive = new Set();      // round.id:pid 正在循环
  const hxStopped = new Set();     // round.id 用户停止
  const hxPermResolve = new Map(); // key -> 批准/拒绝 resolver
  const hxQuiet = new Set();       // key -> 循环期间协议原文不上屏（避免回复卡高度来回跳）
  const HX_AUTO_BINS = new Set(['dir', 'ls', 'pwd', 'ver', 'vol', 'systeminfo', 'tasklist', 'hostname']);
  const HX_AUTO_CMD = [/^git\s+(status|log|diff|branch|show)\b/, /^(node|python|npm|npx|pip)\s+--version\b/];
  function hxAutoAllowed(tool, args) {
    if (tool.kind === 'read') return true;
    if (tool.kind === 'exec') {
      const cmd = String((args && args.cmd) || '').trim();
      const bin = cmd.split(/\s+/)[0].replace(/\.exe$/i, '');
      return HX_AUTO_BINS.has(bin) || HX_AUTO_CMD.some((re) => re.test(cmd));
    }
    return false;
  }
  function paintHarnessRoot(root) {
    const apply = (r) => {
      const short = r.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || r;
      const lab = $('#hxRootLabel'); if (lab) { lab.textContent = short; lab.title = r; }
      const btn = $('#hxRootBtn'); if (btn) btn.title = 'Harness 沙箱工作区：' + r + '（fs.list / fs.read / 写入 / 执行以此为边界；点击切换其它盘或目录，重启后保持）';
      const ag = $('#agRoot'); if (ag) { ag.textContent = r; ag.title = r; }
    };
    if (root) apply(root);
    else window.polychat.harness.root().then((r) => apply(r.root));
  }
  async function changeHarnessRoot() {
    const r = await window.polychat.harness.pickRoot();
    if (r.ok) { paintHarnessRoot(r.root); toast('Harness 工作区已切换：' + r.root + '（重启后保持）', 'ok'); }
  }
  async function hxEnvLine() {
    const si = await window.polychat.harness.sysInfo();
    const ls = await window.polychat.harness.list({ path: '.' });
    return '环境快照：' + JSON.stringify(si.info) + '\n工作区顶层：' + (ls.ok ? ls.entries.map((e) => (e.dir ? '[目录] ' : '') + e.name).join('、') : ls.error) + '\n';
  }
  function hxProtocol(goal, envLine, memLine, maxSteps, phases) {
    const budget = phases > 1
      ? '本阶段最多 ' + maxSteps + ' 步；用尽后聚合台会自动压缩已完成步骤并发 [[CONTINUE]] 让你进入下一阶段（共 ' + phases + ' 阶段 / ' + (maxSteps * phases) + ' 步），所以不必急于收尾，但信息足够时请立刻给 final。'
      : '最多 ' + maxSteps + ' 步，信息足够时请立刻给 final。';
    return '[[POLYCHAT-AGENT]] v1\n你是聚言 Harness 的推理大脑。本机工具由 Harness 沙箱真实执行，你只输出决策，不要臆造执行结果。\n' + envLine + memLine +
      '【可用工具】\n' +
      'sys.info{} 本机系统与工作区信息（只读·自动执行）\n' +
      'fs.list{"path":"."} 列目录（只读·自动执行）\n' +
      'fs.read{"path":"polychat/package.json","maxBytes":4000} 读文件（只读·自动执行）\n' +
      'fs.write{"path":"…","content":"…"} 写文件（需用户在回复卡内批准）\n' +
      'shell.exec{"cmd":"node --version"} 执行命令（白名单 node/npm/npx/git/python/pip/dir/ls/pwd；只读查询自动执行，其余需批准；cmd 内禁止 ; | & > < 反引号 $ 和换行）\n' +
      '【路径规则】一律相对工作区根目录、用正斜杠 /（如 polychat/src/app.js）；越出工作区会被沙箱拒绝。要看其它盘/目录：请用户点输入栏「工作区」切换，或改用只读命令 dir D:\\。\n' +
      '【输出契约·必须严格遵守】\n' +
      '1) 每次回复只输出一个 JSON 代码块，块外不要有任何文字、标题、解释或第二个代码块。\n' +
      '2) 继续行动用 {"thought":"一句话理由","tool":"工具名","args":{…}}；结束任务用 {"thought":"一句话理由","final":"给用户的终答纯文本"}。\n' +
      '3) 字符串必须是合法 JSON：双引号写成 \\"，反斜杠写成 \\\\，换行写成 \\n；Windows 路径优先正斜杠。\n' +
      '4) 格式示例（照此输出，不要加别的内容）：\n```json\n{"thought":"先看工作区结构","tool":"fs.list","args":{"path":"."}}\n```\n' +
      '【循环机制】工具结果会以 [[OBSERVATION]] 消息回灌给你。' + budget + '\n' +
      '若收到 [[PROTOCOL-REPAIR]]，说明你上次回复违约：只需重新输出一个合法 JSON 决策，不要道歉或解释。\n' +
      '目标：' + goal;
  }
  // 阶段续跑用的压缩摘要：只留工具名 + 关键参数 + 成败 + 观察首段，避免把整轮原文再灌一遍
  function hxDigest(steps) {
    const lines = steps.filter((s) => s.tool).map((s, i) => {
      const a = s.args || {};
      const key = String(a.path || a.cmd || '');
      const st = s.obs ? (s.obs.ok ? '成功' : '失败') : (s.perm === 'denied' ? '被拒绝' : '未执行');
      const pv = s.obs && s.obs.preview ? String(s.obs.preview).replace(/\s+/g, ' ').slice(0, 150) : '';
      return (i + 1) + '. ' + s.tool + ' ' + truncStr(key, 70) + ' → ' + st + (pv ? '：' + pv : '');
    });
    return truncStr(lines.join('\n'), 1800) || '（尚无已执行步骤）';
  }
  function hxRepairMsg(badText) {
    return '[[PROTOCOL-REPAIR]] 你上一条回复没有可解析的决策 JSON（或缺少 tool / final 字段），违反了输出契约。\n' +
      '请立刻重新输出：且仅输出一个 ```json 代码块，内容为 {"thought":"…","tool":"…","args":{…}} 或 {"thought":"…","final":"…"}。\n' +
      '块外不要任何文字；字符串内反斜杠写成 \\\\、双引号写成 \\"、换行写成 \\n；路径用正斜杠 /。\n' +
      '你上一条回复开头（供定位问题）：' + truncStr(String(badText || '').replace(/\s+/g, ' '), 200);
  }
  function hxContinueMsg(goal, steps, phase, lead) {
    return '[[CONTINUE]] ' + (lead || '阶段 ' + (phase - 1) + ' 的 ' + HX_MAX + ' 步已用尽，任务还没给 final。聚合台已把已完成步骤压缩如下，请在阶段 ' + phase + ' 继续拆解（本阶段仍有 ' + HX_MAX + ' 步）。') + '\n' +
      '【已完成步骤摘要】\n' + hxDigest(steps) + '\n' +
      '【要求】不要重复已成功的步骤；信息已足够就直接输出 {"thought":"…","final":"…"}，否则继续输出一个工具决策。仍然只输出一个 JSON 代码块、块外无文字。\n' +
      '目标：' + goal;
  }
  /* 增量渲染：逐子节点比对签名，只重写变化的节点。
     全量 innerHTML 重建会让所有 .ag-step/.hx-div 重放 rise 入场动画（每次刷新整轨闪跳）= 界面抖动根源。
     外壳 .hx-slot 用 display:contents，不破坏 flex gap 与事件委托。 */
  function patchChildren(box, htmls) {
    const nodes = Array.from(box.children);
    while (nodes.length < htmls.length) {
      const d = document.createElement('div');
      d.className = 'hx-slot';
      box.appendChild(d); nodes.push(d);
    }
    while (nodes.length > htmls.length) box.removeChild(nodes.pop());
    htmls.forEach((h, i) => {
      let n = nodes[i];
      if (!n.classList.contains('hx-slot')) {
        const d = document.createElement('div');
        d.className = 'hx-slot';
        box.replaceChild(d, n); n = d;
      }
      if (n.__sig !== h) { n.__sig = h; n.innerHTML = h; }
    });
  }
  function renderHxSteps(round, pid) {
    const refs = cardRefs[round.id] && cardRefs[round.id][pid];
    if (!refs) return;
    const steps = (round.hx && round.hx[pid]) || [];
    let box = refs.card.querySelector('.hx-steps');
    if (!round.hx || !steps.length) { if (box) box.remove(); return; }
    if (!box) {
      box = document.createElement('div');
      box.className = 'hx-steps';
      refs.card.insertBefore(box, refs.card.querySelector('.rcard-foot'));
      const key = round.id + ':' + pid;
      box.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-hxperm],[data-hxstop],[data-hxundo],[data-hxresume]');
        if (!b) return;
        if (b.dataset.hxresume) { hxDrive(round, pid, true); return; }
        if (b.dataset.hxstop) { hxStopped.add(round.id); toast('已停止本轮 Harness 循环', 'warn'); renderHxSteps(round, pid); return; }
        if (b.dataset.hxundo) {
          b.disabled = true;
          const ur = await window.polychat.harness.undo(b.dataset.hxundo).catch(() => ({ ok: false }));
          const st = ((round.hx || {})[pid] || []).find((x) => x.obs && x.obs.undoId === b.dataset.hxundo);
          if (ur.ok && st) { st.obs.undone = true; persistHistory(); toast('已撤销写入', 'ok'); }
          else { b.disabled = false; toast('撤销失败：记录已过期', 'warn'); }
          renderHxSteps(round, pid); return;
        }
        const res = hxPermResolve.get(key);
        if (res) { hxPermResolve.delete(key); res(b.dataset.hxperm === 'yes'); }
      });
    }
    const running = hxActive.has(round.id + ':' + pid);
    const p = PROVIDERS.find((x) => x.id === pid);
    const resumes = steps.filter((s) => s.k === 'resume').length;
    const ph = steps.filter((s) => s.k === 'phase' || s.k === 'resume').length + 1;
    const tn = steps.filter((s) => s.tool).length;
    const lastK = (steps[steps.length - 1] || {}).k;
    let h = '<div class="hx-head">HARNESS 循环<span class="hx-sub">' + esc(p ? p.name : pid) + ' · 阶段 ' + ph + '/' + (HX_PHASES + resumes) + ' · ' + tn + '/' + (HX_TOTAL + resumes * HX_MAX) + ' 步</span><span class="flex-sp"></span>' +
      (running ? '<button class="btn ghost small danger" data-hxstop="1">停止循环</button>'
        : (lastK === 'cap' || lastK === 'stop') ? '<button class="btn ghost small" data-hxresume="1" title="保留已执行步骤，从断点压缩续跑' + (lastK === 'cap' ? '并追加一阶段预算' : '') + '" aria-label="继续循环">继续循环</button>' : '') + '</div>';
    const rows = steps.map((s, i) => {
      // 阶段分隔 / 协议修复：不是工具步，渲染为轻量分隔条，避免步骤轨被噪声撑爆
      if (s.k === 'phase' || s.k === 'repair' || s.k === 'resume') {
        return '<div class="hx-div ' + s.k + '" style="--i:' + i + '"><span class="hx-div-tag mono">' +
          (s.k === 'phase' ? '阶段 ' + (s.phase || ph) : s.k === 'resume' ? '手动续跑' : '协议修复') + '</span><span>' + esc(s.text || '') + '</span></div>';
      }
      const hue = s.k === 'final' ? 'final' : (s.k === 'error' || s.k === 'cap' || s.k === 'stop' || s.k === 'plain') ? 'err' : 'tool';
      const tool = s.tool ? AG_TOOLS[s.tool] : null;
      let c = '<div class="ag-step ' + hue + (s.perm === 'pending' ? ' pending' : '') + '" style="--i:' + i + '">';
      c += '<div class="ag-step-head"><span class="ag-idx mono">' + (i + 1) + '</span>' +
        '<span class="ag-tool mono">' + esc(s.tool || s.k) + '</span>' +
        (tool ? '<span class="ag-kind">' + tool.label + '</span>' : '') +
        '<span class="flex-sp"></span>' +
        (s.obs ? '<span class="ag-ms mono">' + s.obs.ms + 'ms</span>' : '') +
        (s.perm === 'pending' ? '<span class="pill warn">待批准</span>'
          : s.perm === 'approved' ? '<span class="pill ok">已批准</span>'
          : s.perm === 'denied' ? '<span class="pill idle">已拒绝</span>'
          : s.perm === 'auto' ? '<span class="pill info">自动</span>' : '') +
        '</div>';
      if (s.thought) c += '<div class="ag-thought">' + esc(s.thought) + '</div>';
      if (s.args && Object.keys(s.args).length) c += '<pre class="ag-args mono">' + esc(truncStr(JSON.stringify(s.args, null, 2), 600)) + '</pre>';
      if (s.perm === 'pending') c += '<div class="ag-perm"><span>该操作将' + (tool && tool.kind === 'exec' ? '在本机执行命令' : tool && tool.kind === 'write' ? '修改本机文件' : '读取本机文件') + '，是否批准？</span>' +
        '<button class="btn primary small" data-hxperm="yes">批准</button><button class="btn ghost small danger" data-hxperm="no">拒绝</button></div>';
      if (s.obs) c += '<div class="ag-obs ' + (s.obs.ok ? 'ok' : 'bad') + '"><b>' + (s.obs.ok ? '观察' : '观察 · 失败') + '</b>' +
        '<pre class="mono">' + esc(truncStr(s.obs.preview, 1200)) + '</pre>' +
        (s.obs.undoId ? '<button class="btn ghost small" data-hxundo="' + esc(s.obs.undoId) + '"' + (s.obs.undone ? ' disabled' : '') + '>' + (s.obs.undone ? '已撤销' : '撤销写入') + '</button>' : '') +
        '</div>';
      if (s.k === 'final') c += '<div class="ag-final rich">' + mdToHtml(s.text || '') + '</div>';
      if (s.k === 'error' || s.k === 'cap' || s.k === 'stop' || s.k === 'plain') c += '<div class="ag-final err">' + esc(s.text || '') + '</div>';
      return c + '</div>';
    });
    const htmls = [h].concat(rows);
    if (running) htmls.push('<div class="ag-thinking"><i></i><i></i><i></i><span>大脑推理 / 工具执行 / 观察回灌中…</span></div>');
    patchChildren(box, htmls);
    renderMonRail();
  }
  // 首命中精度：免费站点流式存在「假稳定」（网络抖动、思考/代码块切换停顿 >2.4s），
  // 完成门可能提前收下半截 JSON → 被误判协议违约。判违约前对真实站点再做一次「沉降复抓」：
  // 文本仍在变化就继续采纳新文本，真正稳定且仍不可解析才发修复提醒。演示站点（内部回归）跳过，节奏不变。
  async function hxSettle(p, cur) {
    const rt = RT[p.id];
    const u = (rt && rt.url) || '';
    if (!rt || !rt.wv || /demo-site\.html/.test(u) || u.startsWith('file:')) return cur;
    let text = cur, same = 0;
    for (let i = 0; i < 6 && same < 2; i++) {
      await sleep(900);
      let s;
      try { s = await execGuest(rt.wv, '(' + guestPoll.toString() + ')(' + JSON.stringify(cfgOf(p)) + ')', 8000); } catch (_) { break; }
      if (!s || !s.text) continue;
      if (s.text === text) same++; else { same = 0; text = s.text; }
    }
    return text;
  }
  async function hxDrive(round, pid, resume) {
    const key = round.id + ':' + pid;
    if (!round.hx || hxActive.has(key)) return;
    const r = round.replies[pid];
    if (!r || r.status !== 'done') return;
    const p = PROVIDERS.find((x) => x.id === pid);
    if (!p) return;
    const steps = round.hx[pid] = round.hx[pid] || [];
    let resumeWhy = '';
    if (resume) {
      // 续跑＝断点恢复：弹出 cap/stop 终止标记但保留全部已执行步骤；cap 续跑追加一阶段预算
      const last0 = steps[steps.length - 1];
      if (!last0 || (last0.k !== 'cap' && last0.k !== 'stop')) { toast('当前状态不支持续跑（仅上限/停止后可续跑）', 'warn'); return; }
      resumeWhy = last0.k === 'cap' ? '步数上限后手动追加预算' : '停止后手动恢复';
      steps.pop();
      if (last0.k === 'cap') steps.push({ k: 'resume', phase: Math.floor(steps.filter((s) => s.tool).length / HX_MAX) + 1, text: '手动续跑：保留已执行步骤，追加 ' + HX_MAX + ' 步预算（阶段 ' + (Math.floor(steps.filter((s) => s.tool).length / HX_MAX) + 1) + '），压缩上下文继续拆解。' });
      persistHistory();
    }
    hxActive.add(key);
    hxStopped.delete(round.id);
    const act = (state, detail) => setActivity('hx:' + key, { icon: ICONS.agent, label: 'Harness 循环', detail: p.name + ' · ' + detail, state, target: { tab: 'aggregate', rid: round.id, pid } });
    const goal = String(round.prompt || '').replace(/^\(仅附件\)$/, '') || '（见首轮协议消息）';
    const timeoutMs = parseInt($('#timeoutSel').value, 10) * 1000;
    // 计数器从已存步骤推导，重入（重试 / 续跑）时不会重置阶段；resume 分隔条每条追加一阶段预算
    const extra = steps.filter((s) => s.k === 'resume').length * HX_MAX;
    const total = HX_TOTAL + extra, phaseCap = HX_PHASES + extra / HX_MAX;
    let used = steps.filter((s) => s.tool).length;
    let phase = Math.min(phaseCap, Math.floor(used / HX_MAX) + 1);
    let step = used % HX_MAX;
    let repairs = steps.filter((s) => s.k === 'repair').length;
    const ask = async (text, label) => {
      act('run', label);
      // 不清空正文：保留上一条思考/终答，卡片高度不再「空 → 协议全文 → 一行思考」来回跳；
      // 协议原文静默（hxQuiet），进度只由步骤轨与状态栏表达
      r.status = 'streaming';
      hxQuiet.add(key);
      updateReplyCard(round, pid);
      await runProvider(p, round, { text }, timeoutMs);
      hxQuiet.delete(key);
      if (r.status !== 'done') { steps.push({ k: 'error', text: label + '失败：' + (r.error || '未知错误') }); return false; }
      return true;
    };
    try {
      if (resume) {
        // 断点处正文已是思考一句话而非决策 JSON：先发压缩续跑消息拿新决策，再进循环
        renderHxSteps(round, pid);
        if (!await ask(hxContinueMsg(goal, steps, phase, '用户手动续跑（' + resumeWhy + '）。聚合台已把已完成步骤压缩如下，请在阶段 ' + phase + ' 继续拆解（本阶段仍有 ' + (HX_MAX - step) + ' 步）。'), '手动续跑 · 压缩续跑')) return;
      }
      while (!hxStopped.has(round.id)) {
        let d = parseDecision(r.text);
        // 违约 = 解析不出 JSON，或 JSON 里既没有 tool 也没有 final（免费大脑常见的半成品输出）
        if (!d || (d.final === undefined && !d.tool)) {
          // 沉降复抓：排除流式被提前收尾的「假稳定」，半截 JSON 不算违约
          const settled = await hxSettle(p, r.text);
          if (settled !== r.text) {
            r.text = settled; r.html = mdToHtml(settled);
            updateReplyCard(round, pid);
            d = parseDecision(r.text);
          }
        }
        if (!d || (d.final === undefined && !d.tool)) {
          // 协议违约：先提醒重输出（免费 Web 大脑常见），提醒用尽才降级为普通回复
          if (repairs < HX_REPAIR) {
            repairs++;
            const bad = r.text;
            steps.push({ k: 'repair', phase, text: '回复未遵循协议（无有效决策 JSON），已发约束提醒 ' + repairs + '/' + HX_REPAIR + '，等待重新决策。' });
            renderHxSteps(round, pid); persistHistory();
            if (!await ask(hxRepairMsg(bad), '协议修复 ' + repairs + '/' + HX_REPAIR + ' · 提醒大脑重输出')) break;
            continue;
          }
          steps.push({ k: 'plain', text: '连续 ' + HX_REPAIR + ' 次提醒后仍未遵循 Harness 协议（无有效决策 JSON），按普通回复展示。' });
          break;
        }
        if (d.final !== undefined) {
          steps.push({ k: 'final', thought: d.thought || '', text: String(d.final) });
          r.text = String(d.final);
          r.html = mdToHtml(String(d.final));
          updateReplyCard(round, pid);
          break;
        }
        const tool = AG_TOOLS[d.tool];
        const s = { k: 'tool', phase, thought: d.thought || '', tool: d.tool, args: d.args || {}, perm: null, obs: null };
        steps.push(s); step++; used++;
        // 正文收敛为思考一句话，命令与观察交给步骤轨，避免大段 JSON 糊在回复卡里
        r.text = d.thought ? String(d.thought) : '（Harness 决策命令见下方步骤轨）';
        r.html = '<p>' + esc(r.text) + '</p>';
        updateReplyCard(round, pid);
        if (!tool) {
          s.k = 'error';
          s.obs = { ok: false, ms: 0, preview: JSON.stringify({ error: '未知工具 ' + d.tool + '，可用：' + Object.keys(AG_TOOLS).join('/') }, null, 2) };
        } else {
          if (hxAutoAllowed(tool, s.args)) s.perm = 'auto';
          else {
            s.perm = 'pending'; renderHxSteps(round, pid); act('wait', '阶段 ' + phase + ' 步骤 ' + step + ' · ' + d.tool + ' 待批准');
            scrollThread(true);
            toast(p.name + ' 请求' + (tool.kind === 'exec' ? '执行命令' : '写入文件') + '：' + truncStr(JSON.stringify(s.args), 60) + ' · 请在回复卡内批准', 'warn');
            const ok = await new Promise((res) => hxPermResolve.set(key, res));
            s.perm = ok ? 'approved' : 'denied';
            if (!ok) s.obs = { ok: false, ms: 0, preview: JSON.stringify({ error: '用户拒绝了该操作' }, null, 2) };
          }
          if (s.perm !== 'denied') {
            act('run', '阶段 ' + phase + ' 步骤 ' + step + ' · ' + d.tool + ' 执行中');
            const t0 = Date.now();
            let rr;
            try { rr = await tool.run(s.args); } catch (e) { rr = { ok: false, error: e.message || String(e) }; }
            s.obs = { ok: !!rr.ok, ms: Date.now() - t0, preview: truncStr(JSON.stringify(rr, null, 2), 1600), undoId: rr.undoId || null };
          }
        }
        renderHxSteps(round, pid); persistHistory();
        if (used >= total) { steps.push({ k: 'cap', text: '达到总步数上限 ' + total + ' 步（' + phaseCap + ' 阶段 × ' + HX_MAX + ' 步），循环结束；可「继续循环」保留步骤追加预算，或重试从头开始，或送入 Agent 工作台。' }); break; }
        if (hxStopped.has(round.id)) break;
        if (step >= HX_MAX) {
          // 阶段续跑：压缩已完成步骤 + 原目标 → 分解对话继续，而不是硬截断
          phase++; step = 0;
          steps.push({ k: 'phase', phase, text: '阶段 ' + (phase - 1) + ' 步数用尽，已压缩 ' + used + ' 步上下文，进入阶段 ' + phase + '/' + phaseCap + ' 继续拆解任务。' });
          renderHxSteps(round, pid); persistHistory();
          if (!await ask(hxContinueMsg(goal, steps, phase), '阶段 ' + phase + '/' + HX_PHASES + ' · 压缩续跑')) break;
          continue;
        }
        const obsMsg = '[[OBSERVATION]] step=' + used + ' tool=' + (d.tool || '?') + ' ok=' + !!(s.obs && s.obs.ok) + '\n' + (s.obs ? s.obs.preview : '');
        if (!await ask(obsMsg, '步骤 ' + used + ' · 观察回灌')) break;
      }
      if (hxStopped.has(round.id) && (!steps.length || steps[steps.length - 1].k !== 'stop')) steps.push({ k: 'stop', text: '用户停止循环，已执行步骤保留在上方；可「继续循环」从断点续跑。' });
    } finally {
      hxActive.delete(key);
      hxPermResolve.delete(key);
      const last = steps[steps.length - 1];
      const end = last && last.k === 'final' ? '终答' : last && last.k === 'cap' ? '达到上限' : last && last.k === 'stop' ? '已停止' : last && last.k === 'error' ? '失败' : last && last.k === 'plain' ? '未遵循协议' : '结束';
      // 终态映射：final=ok、error=bad；cap/stop/plain 是中性结束（end），不再挂琥珀「待批准」
      act(last && last.k === 'final' ? 'ok' : last && last.k === 'error' ? 'bad' : 'end', used + ' 步 / ' + phase + ' 阶段 · ' + end);
      renderHxSteps(round, pid); persistHistory(); updateReplyCard(round, pid);
    }
  }
  function hxWait(round) {
    return Promise.all(Object.keys(round.replies).map((pid) => hxDrive(round, pid)));
  }
