/* 聚言 PolyChat — MultiAgent：多个独立网页 AI 串行接力、共享中间信息 *
 * P0 结构化交接/黑板；P1 可选每轮 Harness 工具（统一批准闸门）；P2 NEXT/DONE 提示由编排器校验采纳。
 * classic script：与其余 src/*.js 共享全局词法作用域，加载顺序见 index.html（拼接序＝原 app.js 执行序）。 */
'use strict';
  const maModel = window.MAState;
  const MA_STATUS_TEXT = { idle: '空闲', running: '接力中', done: '已完成', stopped: '已停止', failed: '失败' };
  const MA_FLOW_TEXT = { relay: '串行接力', manual: '手动编排', election: '推举编排' };
  const MA_STOP_TEXT = { max_turns: '达到轮次上限', route_done: '模型标记收尾', integrated: '编排整合完成', max_tasks: '达到任务上限', no_progress: '无进展停止', stopped: '用户停止', error: '执行失败' };
  const maState = {
    running: false, status: 'idle', goal: '', agents: [], maxTurns: 4, timeoutMs: 180000, newSession: true,
    tools: false, toolSteps: 2, flow: 'relay', orchestrator: '', parallel: false, elected: '',
    turns: [], run: null, startedAt: 0, error: '', stopReason: ''
  };
  let maStopFlag = false, maTick = null;
  const maActive = new Map();
  const maEmptyNode = $('#maEmpty');

  function maStopError() { const e = new Error('STOPPED'); e.stopped = true; return e; }
  function maNames(ids) {
    return (ids || []).map((id) => (PROVIDERS.find((p) => p.id === id) || {}).name || id).join(' → ');
  }
  function maRole(idx, total) {
    if (idx === 0) return '提议与拆解';
    if (idx === total - 1) return '整合交付';
    return '接力推进与审查';
  }
  function maStripHints(raw) {
    return String(raw || '')
      .replace(/\[\[\s*(?:NEXT\s*[:：]\s*[A-Za-z0-9_-]+|DONE)\s*\]\]/ig, '')
      .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  function maParseHints(raw) {
    const s = String(raw || '');
    const out = { next: '', done: false };
    const m = s.match(/\[\[\s*NEXT\s*[:：]\s*([A-Za-z0-9_-]+)\s*\]\]/i);
    if (m) out.next = m[1].toLowerCase();
    if (/\[\[\s*DONE\s*\]\]/i.test(s)) out.done = true;
    return out;
  }
  function maExtractSection(body, title) {
    const lines = String(body || '').split(/\r?\n/);
    let start = -1, level = 0;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i].trim();
      const hm = l.match(/^(#{1,4})\s*(.+)$/);
      if (hm) {
        const t = hm[2].replace(/[*_`]/g, '').trim();
        if (t.includes(title)) { start = i + 1; level = hm[1].length; break; }
        continue;
      }
      const plain = l.replace(/[*_`]/g, '').match(/^(?:交接给下一位|交接)\s*[:：]\s*(.*)$/);
      if (plain) return plain[1].trim();
      if (l.replace(/[*_`]/g, '').trim() === title) { start = i + 1; level = 7; break; }
    }
    if (start < 0) return '';
    const out = [];
    for (let i = start; i < lines.length; i++) {
      const l = lines[i];
      const hm = l.trim().match(/^(#{1,4})\s+\S/);
      if (hm && hm[1].length <= level) break;
      out.push(l);
    }
    return out.join('\n').trim();
  }
  function maExtractArtifacts(body) {
    const out = [];
    const re = /(?:^|[\s`'"(（【])([A-Za-z0-9_./\-\u4e00-\u9fff]+\.(?:js|ts|mjs|cjs|jsx|tsx|json|py|md|html|css|scss|txt|yaml|yml|sh|bat|cmd|java|go|rs|c|cpp|h|sql|toml|ini|conf))(?=$|[\s`'")）】,，。；;:：])/g;
    let m;
    while ((m = re.exec(body)) && out.length < 12) {
      const f = m[1].replace(/^\.\//, '');
      if (f && !/^https?:/i.test(f) && out.indexOf(f) < 0) out.push(f);
    }
    return out;
  }
  function maParseOutput(raw) {
    const hints = maParseHints(raw);
    const body = maStripHints(raw);
    return { body, handoff: maExtractSection(body, '交接给下一位'), artifacts: maExtractArtifacts(body), hints };
  }
  function maEnvelopeOf(parsed, raw) {
    const body = parsed.body || '';
    const summary = maExtractSection(body, '结论') || body.replace(/^#{1,4}\s+.*$/gm, '').trim();
    const questions = maExtractSection(body, '阻塞 / 待确认') || maExtractSection(body, '阻塞');
    const structured = !!(parsed.handoff || parsed.artifacts.length || /(^|\n)##\s*(结论|产出\s*\/\s*文件)/.test(body));
    return {
      version: 1, status: 'done', structured,
      summary: summary.slice(0, 900), handoff: parsed.handoff || '',
      artifacts: (parsed.artifacts || []).slice(), questions: questions.slice(0, 700),
      hints: parsed.hints || {}, raw: String(raw || '').slice(0, 20000)
    };
  }
  function maAgentOf(pid) { return PROVIDERS.find((x) => x.id === pid) || { id: pid, name: pid, hue: 'var(--indigo)' }; }
  function maSpecialistsOf(agents, orch) { return (agents || []).filter((id) => id !== orch); }
  function maProposalPrompt(goal, pid) {
    const p = maAgentOf(pid);
    return '[[POLYCHAT-MULTIAGENT]] v1\n' +
      '你是 PolyChat MultiAgent 推举阶段的候选 Orchestrator：' + p.name + '。\n' +
      '任务目标：\n' + goal + '\n\n' +
      '请独立提交一份可执行方案，说明路线、关键步骤与建议分工。不要等待其他成员。\n' +
      '请按以下 Markdown 小节输出：\n## 结论\n## 方案\n## 建议分工\n## 风险\n';
  }
  function maVotePrompt(goal, voterPid, proposals) {
    const p = maAgentOf(voterPid);
    const parts = proposals.map((c) => '【方案 ' + c.proposalId + '】\n' + compressText(c.text || '', 1000, true)).join('\n\n');
    return '[[POLYCHAT-MULTIAGENT]] v1\n' +
      '你是 PolyChat MultiAgent 推举阶段的投票成员：' + p.name + '。\n' +
      '任务目标：\n' + goal + '\n\n' +
      '以下是匿名候选方案：\n' + parts + '\n\n' +
      '请从可执行性、分工清晰度、风险控制和整合潜力比较，只选一个方案。\n' +
      '请先简要说明理由，最后单独一行输出 [[VOTE:P1]]（只能填一个方案编号）。\n';
  }
  function maParseVote(raw) {
    const m = String(raw || '').match(/\[\[\s*VOTE\s*[:：]\s*(P\d+)\s*\]\]/i);
    return m ? m[1].toUpperCase() : '';
  }
  function maTallyElection(proposals, votes, agents) {
    const counts = {};
    proposals.forEach((c) => { counts[c.pid] = 0; });
    votes.forEach((v) => {
      const c = proposals.find((x) => x.proposalId === v.voteId);
      if (c) counts[c.pid] = (counts[c.pid] || 0) + 1;
    });
    const ranked = proposals.map((c) => ({
      pid: c.pid, name: c.name, proposalId: c.proposalId,
      count: counts[c.pid] || 0, len: (c.text || '').length, order: agents.indexOf(c.pid)
    })).sort((a, b) => b.count - a.count || b.len - a.len || a.order - b.order);
    const tieBreak = ranked.length > 1 && ranked[0].count === ranked[1].count;
    return { winner: ranked.length ? ranked[0].pid : '', counts, tieBreak, ranked };
  }
  function maPlanPrompt(goal, orchPid, specialists, proposals) {
    const o = maAgentOf(orchPid);
    const lines = specialists.map((id) => '- [' + id + '] ' + maAgentOf(id).name).join('\n');
    const propNote = proposals && proposals.length
      ? '【候选方案摘要】\n' + proposals.map((c) => '- ' + c.name + '（' + c.proposalId + '）：' + compressText(c.text || '', 260, true)).join('\n') + '\n\n'
      : '';
    return '[[POLYCHAT-MULTIAGENT]] v1\n' +
      '你是本次协作的 Orchestrator：' + o.name + '。\n' +
      '任务目标：\n' + goal + '\n\n' +
      '执行成员（Specialist）：\n' + lines + '\n\n' +
      propNote +
      '请把目标拆成每位 Specialist 各一项可独立完成的子任务，并写明整合要求。\n' +
      '请严格按以下 Markdown 小节输出：\n## 总计划\n...\n## 分工\n' +
      specialists.map((id) => '- [' + id + '] ...').join('\n') + '\n## 整合要求\n...\n';
  }
  function maParsePlan(raw, specialists) {
    const out = {};
    const sec = maExtractSection(raw, '分工') || raw || '';
    sec.split(/\r?\n/).forEach((line) => {
      const t = line.trim();
      if (!t) return;
      const m = t.match(/^[-*]\s*\[([A-Za-z0-9_-]+)\]\s*(.+)$/) || t.match(/^[-*]\s*([A-Za-z0-9_-]+)\s*[:：\-]\s*(.+)$/);
      if (!m) return;
      const pid = m[1].toLowerCase();
      if (specialists.indexOf(pid) >= 0 && !out[pid]) out[pid] = m[2].trim();
    });
    return out;
  }
  function maSpecialistPrompt(goal, orchPid, pid, assignment, planText) {
    const p = maAgentOf(pid);
    const o = maAgentOf(orchPid);
    return '[[POLYCHAT-MULTIAGENT]] v1\n' +
      '你是 PolyChat MultiAgent 的 Specialist：' + p.name + '。\n' +
      '总目标：\n' + goal + '\n\n' +
      'Orchestrator：' + o.name + '\n' +
      '你的分工：\n' + assignment + '\n\n' +
      '【Orchestrator 计划摘录】\n' + compressText(planText || '', 1100, true) + '\n\n' +
      '请独立完成你的分工，不要等待其他 Specialist。\n' +
      '请按以下 Markdown 小节输出：\n## 结论\n## 产出 / 文件\n## 交接给 Orchestrator\n- 关键结论、产物与待整合事项\n## 阻塞 / 待确认\n';
  }
  function maIntegratePrompt(goal, orchPid, specialists, results, planText) {
    const o = maAgentOf(orchPid);
    const parts = specialists.map((id) => {
      const t = results[id] || {};
      const p = maAgentOf(id);
      const arts = (t.artifacts && t.artifacts.length) ? '\n产物：' + t.artifacts.join('、') : '';
      const hand = t.handoff ? '\n交接：' + compressText(t.handoff, 500, true) : '';
      return '【' + p.name + '】\n' + compressText(t.text || '', 1400, true) + hand + arts;
    }).join('\n\n');
    return '[[POLYCHAT-MULTIAGENT]] v1\n' +
      '你是本次协作的 Orchestrator：' + o.name + '。\n' +
      '任务目标：\n' + goal + '\n\n' +
      '【总计划摘录】\n' + compressText(planText || '', 1000, true) + '\n\n' +
      '【Specialist 结果】\n' + parts + '\n\n' +
      '请整合全部 Specialist 结果，给出最终交付（可执行方案 / 代码或文件清单 / 验证方式 / 遗留风险）。\n' +
      '请按以下 Markdown 小节输出：\n## 结论\n## 产出 / 文件\n## 验证方式\n## 遗留风险\n';
  }

  /* 每轮输入：任务目标 + 滚动摘要 + 上一轮产出/交接块 + 涉及文件引用（P0 黑板） */
  function maBuildPrompt(goal, turns, idx, total, pid, opts) {
    const o = opts || {};
    const p = PROVIDERS.find((x) => x.id === pid) || { name: pid };
    const role = maRole(idx, total);
    const isFinal = idx === total - 1;
    const prior = turns || [];
    const prev = prior.length ? prior[prior.length - 1] : null;
    const recap = prior.slice(0, -1).map((t, i) => {
      const src = t.handoff || t.text || '';
      return '第 ' + (i + 1) + ' 轮 · ' + t.name + '（' + t.role + '）：' + compressText(src, 520, true);
    }).join('\n');
    const latest = prev
      ? '第 ' + prior.length + ' 轮 · ' + prev.name + '（' + prev.role + '）产出：\n' + compressText(prev.text || '', 1800, true) +
        (prev.handoff ? '\n\n【上一轮交接给下一位】\n' + compressText(prev.handoff, 900, true) : '')
      : '（首轮，尚无接力记录）';
    const arts = [];
    prior.forEach((t) => (t.artifacts || []).forEach((a) => { if (arts.indexOf(a) < 0 && arts.length < 12) arts.push(a); }));
    let history = '';
    if (prior.length) {
      if (recap) history += '【滚动摘要】\n' + recap + '\n\n';
      history += '【上一轮产出】\n' + latest;
    } else history = latest;
    if (arts.length) history += '\n\n【涉及文件 / 产物引用】\n' + arts.map((a) => '- ' + a).join('\n');
    const ask = isFinal
      ? '请整合以上全部接力结果，给出最终交付（可执行代码 / 文件清单 / 验证方式 / 遗留风险）。\n' +
        '请按以下 Markdown 小节输出：\n## 结论\n## 产出 / 文件\n## 验证方式\n## 遗留风险\n'
      : (idx === 0 ? '先拆解任务并给出第一版方案或实现起点；' : '先审查、补全上一位成员的产出，再推进下一步；') + '\n' +
        '请按以下 Markdown 小节输出：\n## 结论\n## 产出 / 文件\n## 交接给下一位\n- 3 条以内：关键结论、待办与注意事项\n## 阻塞 / 待确认\n';
    const toolsNote = o.tools
      ? '【本机工具】本轮可用 Harness 本机工具：只读自动执行，写入/非只读执行需用户批准；不要用站点自带技能。完成后仍按上述小节输出终答。\n'
      : '';
    const hintNote = !isFinal && o.allowHints !== false
      ? '\n【可选路由】如需指定下一位成员或提前收尾，可在正文最后单独一行写 [[NEXT:站点ID]]（可选：' + (o.agents || []).join('、') + '）或 [[DONE]]；PolyChat 会校验并在轮次上限内采纳。\n'
      : '';
    return '[[POLYCHAT-MULTIAGENT]] v1\n' +
      '你是 PolyChat MultiAgent 的参与成员：' + p.name + '。多个独立网页 AI 由 PolyChat 串行接力、共享中间信息，共同完成任务。\n' +
      '当前：第 ' + (idx + 1) + '/' + total + ' 轮 · 你的角色：' + role + '\n' +
      '任务目标：\n' + goal + '\n\n' +
      '【已共享的接力黑板】\n' + history + '\n\n' +
      (toolsNote ? toolsNote + '\n' : '') +
      '【你的本轮要求】\n' + ask + hintNote;
  }

  function maMemberRole(pid) {
    const flow = maState.flow || 'relay';
    if (flow === 'relay') return { label: '轮转', cls: 'relay' };
    if (flow === 'election') {
      if (maState.elected === pid) return { label: '主持·推举', cls: 'orch' };
      return maState.elected ? { label: '执行', cls: 'spec' } : { label: '候选', cls: 'relay' };
    }
    return maState.orchestrator === pid ? { label: '主持', cls: 'orch' } : { label: '执行', cls: 'spec' };
  }
  function maOpenSite(pid) {
    const p = PROVIDERS.find((x) => x.id === pid);
    if (!p) return;
    if (typeof connect === 'function') connect(p);
    if (typeof switchTab === 'function') switchTab(pid);
  }
  function maOnShow() { if (!maState.running) maPaintAgents(); }
  function maPaintAgents() {
    const el = $('#maAgents');
    if (!el) return;
    el.innerHTML = PROVIDERS.filter((p) => !p.virtual).map((p) => {
      const rt = RT[p.id] || {};
      const stt = rt.busy ? 'busy' : (rt.state || 'off');
      const checked = maState.agents.includes(p.id);
      const role = checked ? maMemberRole(p.id) : null;
      const stTxt = STATE_LABEL[stt] || stt;
      return '<div class="rtarget ma-member" style="--hue:' + p.hue + '">' +
        '<label class="ma-member-main"><input type="checkbox" data-ma="' + p.id + '"' + (checked ? ' checked' : '') + (maState.running ? ' disabled' : '') + '><i></i>' +
        '<span class="rt-name">' + esc(p.name) + '</span></label>' +
        (role ? '<span class="ma-role-chip ' + role.cls + '">' + esc(role.label) + '</span>' : '') +
        '<button type="button" class="ibtn ma-open-site" data-maopen="' + p.id + '" data-tip="打开站点 · ' + esc(stTxt) + '" aria-label="打开 ' + esc(p.name) + ' 站点">' + (typeof isvg === 'function' && typeof ICONS !== 'undefined' ? isvg(ICONS.external, 13) : '↗') + '</button>' +
        '<span class="ma-rt-dot s-' + stt + '" data-tip="状态：' + esc(stTxt) + '" aria-label="' + esc(stTxt) + '"></span></div>';
    }).join('');
    const cnt = $('#maCount');
    if (cnt) cnt.textContent = String(maState.agents.length);
    const hint = $('#maRoleHint');
    if (hint) {
      if (maState.flow === 'manual') hint.textContent = '从「Orchestrator」中选择主持成员，其余已选成员自动成为 Specialist。';
      else if (maState.flow === 'election') hint.textContent = maState.elected ? '推举完成：已选成员成为 Orchestrator，其余为 Specialist。' : '运行后先由所有成员提交方案并互相投票，推举一位 Orchestrator。';
      else hint.textContent = '勾选未就绪站点会打开站点窗口以便登录；串行接力按站点顺序轮转。';
    }
  }
  function maPaintFlow() {
    const flow = maState.flow || 'relay';
    const dis = !!maState.running;
    $$('#maFlow [data-maflow]').forEach((b) => {
      const on = b.dataset.maflow === flow;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.disabled = dis;
    });
    const list = maState.agents || [];
    if (flow === 'manual' && list.indexOf(maState.orchestrator) < 0) maState.orchestrator = list[0] || '';
    if (flow !== 'manual' && flow !== 'election') maState.orchestrator = '';
    const sel = $('#maOrchestrator');
    const wrap = $('#maOrchWrap');
    if (sel) {
      if (flow === 'manual') {
        sel.innerHTML = list.map((id) => {
          const p = PROVIDERS.find((x) => x.id === id) || { name: id };
          return '<option value="' + esc(id) + '">' + esc(p.name) + '</option>';
        }).join('');
        sel.value = maState.orchestrator || '';
        sel.disabled = dis || !list.length;
      } else if (flow === 'election') {
        const nm = maState.elected ? ((PROVIDERS.find((x) => x.id === maState.elected) || {}).name || maState.elected) : '推举产生';
        sel.innerHTML = '<option>' + esc(nm) + '</option>';
        sel.disabled = true;
      } else {
        sel.innerHTML = '<option>不区分</option>';
        sel.disabled = true;
      }
    }
    if (wrap) wrap.hidden = flow === 'relay';
    const pw = $('#maParallelWrap');
    const pc = $('#maParallel');
    if (pw) pw.hidden = flow === 'relay';
    if (pc) pc.disabled = dis || flow === 'relay';
    const mt = $('#maMaxTurns');
    if (mt) mt.disabled = dis || flow !== 'relay';
    const fh = $('#maFlowHint');
    if (fh) {
      if (flow === 'relay') fh.textContent = '串行接力：成员轮流发言；最大轮次生效。';
      else if (flow === 'manual') fh.textContent = maState.parallel ? '手动编排：Orchestrator 规划后，Specialist 并行执行分到的子任务。' : '手动编排：Orchestrator 规划后，Specialist 按顺序执行分到的子任务。';
      else fh.textContent = maState.parallel ? '推举编排：先提案投票产生 Orchestrator，再由 Specialist 并行执行分工。' : '推举编排：先提案投票产生 Orchestrator，再由 Specialist 按顺序执行分工。';
    }
    const note = $('#maModeNote');
    if (note) {
      if (flow === 'relay') note.textContent = '串行执行：每轮把任务、共享接力记录与交接块交给下一位成员；最后一轮负责整合交付。开启本机工具后，成员轮内复用 Agent Harness 工具闸门。';
      else if (flow === 'manual') note.textContent = '手动编排：指定一位 Orchestrator 负责规划与最终整合；其余成员作为 Specialist 按分工执行，可选择并行或串行。';
      else note.textContent = '推举编排：所有成员先各自提交方案，再匿名投票选出 Orchestrator；当选者负责规划与整合，其余作为 Specialist 执行分工。';
    }
  }
  function maPaintMeta() {
    const st = maState.status;
    const run = maState.run;
    const flow = maState.flow || 'relay';
    $('#maDot').className = 'ag-dot ' + st;
    $('#maStateText').textContent = MA_STATUS_TEXT[st] || st;
    const names = maNames(maState.agents);
    const flowLabel = MA_FLOW_TEXT[flow] || flow;
    let meta = names ? flowLabel + (flow === 'relay' ? ' · 最多 ' + maState.maxTurns + ' 轮' : (maState.parallel ? ' · Specialist 并行' : ' · Specialist 串行')) + (maState.tools ? ' · 工具 ' + maState.toolSteps + ' 步' : '') : '未选择站点';
    if (st === 'running') {
      const active = maState.turns.filter((t) => t.status === 'streaming');
      const cur = active[active.length - 1];
      const sec = Math.max(0, Math.round((Date.now() - maState.startedAt) / 1000));
      if (flow === 'relay') {
        if (cur) meta = '第 ' + maState.turns.length + '/' + maState.maxTurns + ' 轮 · 等待 ' + cur.name + ' · ' + sec + 's';
      } else if (cur) {
        meta = flowLabel + ' · ' + (maState.parallel ? '并行' : '串行') + ' · 进行中 ' + active.map((t) => t.name).join(' + ') + ' · ' + sec + 's';
      }
      if (flow === 'election' && maState.elected) meta += ' · 主持 ' + maNames([maState.elected]);
      if (run) meta += ' · 任务 ' + run.tasks.length + ' · 产物 ' + run.artifacts.length;
    } else if (st === 'done' || st === 'stopped') {
      const ms = maState.turns.reduce((n, t) => n + (t.ms || 0), 0);
      const doneN = maState.turns.filter((t) => t.status === 'done').length;
      meta = names + ' · ' + (flow === 'relay' ? doneN + ' 轮完成' : doneN + ' 项完成') + ' · ' + (ms / 1000).toFixed(1) + 's';
      if (flow === 'election' && maState.elected) meta += ' · 主持 ' + maNames([maState.elected]);
      if (st === 'done') { const sr = MA_STOP_TEXT[maState.stopReason] || maState.stopReason || ''; if (sr) meta += ' · ' + sr; }
      else meta += ' · 用户停止';
      if (run) meta += ' · 产物 ' + run.artifacts.length + ' · 事件 ' + run.events.length;
    } else if (st === 'failed') {
      meta = names + ' · ' + (maState.error || '失败');
      if (run) meta += ' · 事件 ' + run.events.length;
    }
    $('#maMeta').textContent = meta;
    const dis = !!maState.running;
    const runBtn = $('#maRun');
    if (runBtn) runBtn.disabled = dis;
    $('#maRunBtn').disabled = dis;
    $('#maStop').disabled = !dis;
    const comp = $('.ma-composer');
    if (comp) comp.classList.toggle('ma-running', dis);
    const waiting = $('#maWaiting');
    if (waiting) waiting.hidden = !dis;
    const waitGoal = $('#maWaitGoal');
    if (waitGoal) waitGoal.textContent = dis ? (maState.goal || '') : '';
    $('#maClear').disabled = dis;
    ['maTimeout', 'maNewSession', 'maTools', 'maToolSteps'].forEach((id) => { const el = $('#' + id); if (el) el.disabled = dis; });
    $$('#maAgents input[data-ma]').forEach((el) => { el.disabled = dis; });
    maPaintFlow();
  }
  function maPaint() {
    maPaintMeta();
    const tl = $('#maTimeline');
    if (!tl) return;
    if (!maState.turns.length) {
      tl.innerHTML = '';
      tl.appendChild(maEmptyNode);
      return;
    }
    const stPill = { running: 'info', done: 'ok', stopped: 'warn', failed: 'idle' }[maState.status] || 'idle';
    const run = maState.run;
    const runMeta = run ? '任务 ' + run.tasks.length + ' · 产物 ' + run.artifacts.length + ' · 事件 ' + run.events.length : '';
    let h = '<div class="ag-goal-card"><span class="ag-goal-l">联合目标</span><b>' + esc(maState.goal) + '</b>' +
      '<span class="flex-sp"></span>' + (runMeta ? '<span class="ag-ms mono">' + runMeta + '</span>' : '') +
      '<span class="pill ' + stPill + '">' + (MA_STATUS_TEXT[maState.status] || maState.status) + '</span></div>';
    maState.turns.forEach((t, i) => {
      const stateCls = t.status === 'failed' || t.status === 'stopped' ? 'err' : t.final ? 'final' : '';
      const cls = stateCls + (t.kind && t.kind !== 'turn' ? ' k-' + t.kind : '');
      const badge = t.final && t.status === 'done' ? '<span class="pill ok">' + (String(t.role || '').includes('提前') ? '提前整合' : '最终交付') + '</span>' : '';
      h += '<div class="ag-step ' + cls + '" style="--i:' + i + '">' +
        '<div class="ag-step-head"><span class="ag-idx mono">' + (i + 1) + '</span>' +
        '<span class="ag-tool mono" style="color:' + (t.hue || 'var(--teal)') + '">' + esc(t.name) + '</span>' +
        '<span class="ag-kind">' + esc(t.role) + '</span><span class="flex-sp"></span>' +
        (t.status === 'streaming' ? '<span class="pill warn">生成中…</span>'
          : t.status === 'failed' ? '<span class="pill warn">失败</span>'
          : t.status === 'stopped' ? '<span class="pill idle">已停止</span>'
          : badge + '<span class="ag-ms mono">' + ((t.ms || 0) / 1000).toFixed(1) + 's · ' + esc(t.source || 'dom') + '</span>') +
        '</div>';
      const ss = (t.steps || []).filter((s) => s && (s.tool || ['error', 'cap', 'stop', 'plain'].indexOf(s.k) >= 0));
      if (ss.length) {
        h += '<div class="ma-tools">' + ss.map((s) => {
          const perm = s.perm === 'pending'
            ? '<span class="pill warn">待批准</span><button class="btn primary small" data-maperm="yes" data-ma-round="' + esc(t.roundId || '') + '" data-ma-pid="' + esc(t.pid) + '">批准</button><button class="btn ghost small danger" data-maperm="no" data-ma-round="' + esc(t.roundId || '') + '" data-ma-pid="' + esc(t.pid) + '">拒绝</button>'
            : s.perm === 'approved' ? '<span class="pill ok">已批准</span>'
            : s.perm === 'denied' ? '<span class="pill idle">已拒绝</span>'
            : s.perm === 'auto' ? '<span class="pill info">自动</span>' : '';
          const ob = s.obs ? (s.obs.ok ? '<span class="ma-tool-ok">观察成功</span>' : '<span class="ma-tool-bad">观察失败</span>') : '';
          const extra = ['error', 'cap', 'stop', 'plain'].indexOf(s.k) >= 0 ? '<span class="ma-tool-bad">' + esc(String(s.text || '').slice(0, 180)) + '</span>' : '';
          return '<div class="ma-tool"><span class="mono">' + esc(s.tool || s.k) + '</span>' + ob + perm + extra + '</div>';
        }).join('') + '</div>';
      }
      if (t.status === 'streaming') {
        h += '<div class="ag-thinking"><span class="spin"></span>等待 ' + esc(t.name) + ' 回复并回传中间信息…</div>';
      } else if (t.status === 'failed' || t.status === 'stopped') {
        h += '<div class="ag-final err">' + esc(t.text || t.status) + '</div>';
      } else {
        h += '<div class="ag-final rich">' + mdToHtml(t.text) + '</div>';
        const refs = (t.artifactRefs && t.artifactRefs.length) ? t.artifactRefs : (t.artifacts || []).map((ref) => ({ ref }));
        if (refs.length) h += '<div class="ma-artifacts">' + refs.map((a) => '<span class="ma-artifact mono">' + esc(a.ref || a) + (a.version ? ' · v' + a.version : '') + '</span>').join('') + '</div>';
        if (t.handoff) h += '<div class="ma-handoff"><b>' + (t.kind === 'specialist' ? '交接给 Orchestrator' : '交接给下一位') + '</b>' + esc(String(t.handoff).slice(0, 1200)) + '</div>';
      }
      h += '</div>';
    });
    tl.innerHTML = h;
    tl.scrollTop = tl.scrollHeight;
  }

  async function maPrepareSite(pid, fresh) {
    const p = PROVIDERS.find((x) => x.id === pid);
    if (!fresh) return p;
    const rt = RT[pid];
    if (!rt.wv) connect(p);
    for (let i = 0; i < 80 && !rt.ready; i++) { if (maStopFlag) throw maStopError(); await sleep(500); }
    if (!rt.ready) throw new Error(p.name + ' 尚未加载完成');
    if (rt.busy) throw new Error(p.name + ' 正在生成中');
    newSession(p, true);
    for (let i = 0; i < 80 && !rt.ready; i++) { if (maStopFlag) throw maStopError(); await sleep(500); }
    if (!rt.ready) throw new Error(p.name + ' 新会话未就绪');
    return p;
  }
  function maStopNow() {
    if (!maState.running) return;
    maStopFlag = true;
    maActive.forEach(({ round, pid }) => {
      if (!round) return;
      round.aborted = true;
      if (typeof hxStopped !== 'undefined') hxStopped.add(round.id);
      if (typeof hxPermResolve !== 'undefined') {
        const key = round.id + ':' + pid;
        const r = hxPermResolve.get(key);
        if (r) { hxPermResolve.delete(key); r(false); }
      }
    });
    $('#maStop').disabled = true;
    toast('已请求停止 MultiAgent 任务', 'warn');
  }

  class MaOrchestrator extends HxOrchestrator {
    constructor(opts) {
      super(opts);
      const o = opts || {};
      this.flow = o.flow || 'relay';
      this.agents = o.agents || [];
      this.maxTurns = o.maxTurns || 4;
      this.timeoutMs = o.timeoutMs || 180000;
      this.parallel = !!o.parallel;
      this.manualOrch = o.orchestrator || '';
      this.registerGuard(HxOrchestrator.guards.modelDone());
      if (this.policy.maxTasks) this.registerGuard(HxOrchestrator.guards.maxTasks(this.policy.maxTasks));
      if (this.policy.noProgressLimit) this.registerGuard(HxOrchestrator.guards.noProgress(this.policy.noProgressLimit));
    }
    async runFlow() {
      if (this.flow === 'relay') return this.runRelay();
      return this.runOrchestrated();
    }
    async electionPhase(agents, timeoutMs) {
      const props = agents.map((pid) => ({
        pid, p: maAgentOf(pid), prompt: maProposalPrompt(maState.goal, pid),
        task: this.startTask(pid, { role: '推举提案', kind: 'proposal' })
      }));
      maPaint();
      const prs = await Promise.allSettled(props.map((it) => this.driveTask(it.pid, it.p, it.prompt, it.task, timeoutMs, false)));
      const pbad = prs.find((r) => r.status === 'rejected');
      if (pbad) throw pbad.reason;
      const proposals = props.map((it, idx) => {
        const c = { pid: it.pid, name: it.p.name, proposalId: 'P' + (idx + 1), text: it.task.text || '', taskId: it.task.taskId };
        maModel.appendEvent(maState.run, 'election.proposal', { taskId: it.task.taskId, pid: it.pid, proposalId: c.proposalId });
        return c;
      });
      const votes = agents.map((voter) => ({
        voter, p: maAgentOf(voter), prompt: maVotePrompt(maState.goal, voter, proposals),
        task: this.startTask(voter, { role: '民主投票', kind: 'vote' })
      }));
      maPaint();
      const vrs = await Promise.allSettled(votes.map((it) => this.driveTask(it.voter, it.p, it.prompt, it.task, timeoutMs, false)));
      const vbad = vrs.find((r) => r.status === 'rejected');
      if (vbad) throw vbad.reason;
      const ballots = votes.map((it) => {
        const voteId = maParseVote(it.task.text || '');
        maModel.appendEvent(maState.run, 'election.vote', { taskId: it.task.taskId, voter: it.voter, voteId: voteId || 'invalid' });
        return { voter: it.voter, voteId };
      });
      const tally = maTallyElection(proposals, ballots.filter((b) => b.voteId), agents);
      if (!tally.winner) throw new Error('推举未产生有效 Orchestrator');
      maState.elected = tally.winner;
      maState.orchestrator = tally.winner;
      maModel.appendEvent(maState.run, 'orchestrator.elected', {
        winner: tally.winner, counts: tally.counts, tieBreak: tally.tieBreak,
        votes: ballots.map((b) => ({ voter: b.voter, voteId: b.voteId || '' }))
      });
      maPaintAgents(); maPaintMeta();
      toast('推举产生 Orchestrator：' + maNames([tally.winner]) + (tally.tieBreak ? '（平分按方案篇幅裁决）' : ''), 'ok');
      return { proposals, ballots, tally, props, votes };
    }
    async runSpecialists(assignments, parallel, timeoutMs) {
      const toolsOn = !!maState.tools;
      const make = (a) => ({
        a, p: maAgentOf(a.pid),
        task: this.startTask(a.pid, { role: 'Specialist 执行', kind: 'specialist' })
      });
      if (!parallel) {
        const out = [];
        for (const a of assignments) {
          this.checkStop();
          const it = make(a);
          await this.driveTask(it.a.pid, it.p, it.a.prompt, it.task, timeoutMs, toolsOn);
          out.push(it.task);
        }
        return out;
      }
      const items = assignments.map(make);
      maPaint();
      const rs = await Promise.allSettled(items.map((it) => this.driveTask(it.a.pid, it.p, it.a.prompt, it.task, timeoutMs, toolsOn)));
      const bad = rs.find((r) => r.status === 'rejected');
      if (bad) throw bad.reason;
      return items.map((it) => it.task);
    }
    async runOrchestrated() {
      let orch = this.manualOrch;
      let proposals = [];
      if (this.flow === 'election') {
        const res = await this.electionPhase(this.agents, this.timeoutMs);
        orch = res.tally.winner;
        proposals = res.proposals;
      }
      if (this.agents.indexOf(orch) < 0) throw new Error('Orchestrator 不在已选成员中');
      maState.orchestrator = orch;
      const specialists = maSpecialistsOf(this.agents, orch);
      if (!specialists.length) throw new Error('手动/推举编排至少需要一位 Specialist');
      const planOut = await this.runTask(orch, maPlanPrompt(maState.goal, orch, specialists, proposals), this.timeoutMs, {
        role: '任务规划', kind: 'plan'
      });
      const planText = planOut.task.text || '';
      const parsedPlan = maParsePlan(planText, specialists);
      const plan = {};
      specialists.forEach((id) => {
        plan[id] = parsedPlan[id] || '围绕总目标独立完成一个方面，给出具体方案或实现要点、风险与可交接结果。';
      });
      maModel.appendEvent(maState.run, 'plan.ready', { taskId: planOut.task.taskId, orchestrator: orch, assignments: plan });
      maPaint();
      const assignments = specialists.map((id) => ({
        pid: id, prompt: maSpecialistPrompt(maState.goal, orch, id, plan[id], planText)
      }));
      const tasks = await this.runSpecialists(assignments, this.parallel, this.timeoutMs);
      const results = {};
      tasks.forEach((t) => { results[t.pid] = t; });
      await this.runTask(orch, maIntegratePrompt(maState.goal, orch, specialists, results, planText), this.timeoutMs, {
        role: '整合交付', kind: 'integrate', final: true
      });
      return 'integrated';
    }
    async runRelay() {
      let nextPid = '';
      let reason = 'max_turns';
      for (let i = 0; i < this.maxTurns; i++) {
        this.checkStop();
        const pid = nextPid || this.agents[i % this.agents.length];
        nextPid = '';
        const role = maRole(i, this.maxTurns);
        const priorTurns = maState.turns.slice();
        const prompt = maBuildPrompt(maState.goal, priorTurns, i, this.maxTurns, pid, { tools: maState.tools, agents: this.agents, allowHints: true });
        const rst = restrictOf(pid);
        if (rst) throw new Error(restrictMsg(rst));
        const out = await this.runTask(pid, prompt, this.timeoutMs, { i, role, kind: 'turn', final: i === this.maxTurns - 1 });
        const task = out.task;
        const parsed = out.parsed;
        if (parsed.hints.next && this.agents.indexOf(parsed.hints.next) >= 0 && parsed.hints.next !== pid) {
          nextPid = parsed.hints.next;
          maModel.appendEvent(maState.run, 'route.next', { taskId: task.taskId, next: nextPid });
        }
        const stop = this.judgeStop({
          task, parsed, taskCount: maState.turns.length,
          allowModelDone: !task.final && maState.turns.length >= Math.min(2, this.maxTurns)
        });
        if (stop) {
          if (stop.reason === 'route_done') {
            task.final = true; task.role = '提前整合交付';
            maModel.appendEvent(maState.run, 'route.done', { taskId: task.taskId });
          }
          maPaint();
          reason = stop.reason || 'done';
          break;
        }
        maPaint();
      }
      return reason;
    }
  }

  async function runMulti() {
    if (maState.running) { toast('MultiAgent 上一次接力仍在运行', 'warn'); return; }
    const goal = $('#maGoal').value.trim();
    if (!goal) { toast('先输入 MultiAgent 联合任务目标', 'warn'); return; }
    const checked = new Set($$('#maAgents input[data-ma]:checked').map((el) => el.dataset.ma));
    const agents = PROVIDERS.filter((p) => checked.has(p.id)).map((p) => p.id);
    if (agents.length < 2) { toast('MultiAgent 至少勾选两个站点（例如豆包 + DeepSeek）', 'warn'); return; }
    if (sending) { toast('聚合对话正在生成中，请稍候再运行 MultiAgent', 'warn'); return; }
    if (typeof agRun !== 'undefined' && agRun && agRun.status === 'running') { toast('Agent 循环运行中，请稍候再运行 MultiAgent', 'warn'); return; }
    if (agents.some((id) => RT[id] && RT[id].busy)) { toast('所选站点正在生成中，请稍候再运行 MultiAgent', 'warn'); return; }
    const maxTurns = parseInt($('#maMaxTurns').value, 10) || 4;
    const timeoutMs = (parseInt($('#maTimeout').value, 10) || 180) * 1000;
    const fresh = $('#maNewSession').checked;
    const toolsOn = $('#maTools') && $('#maTools').checked;
    const toolSteps = (parseInt($('#maToolSteps') && $('#maToolSteps').value, 10) || 2);
    const flow = maState.flow || 'relay';
    const parallel = flow !== 'relay' && !!(($('#maParallel') && $('#maParallel').checked));
    const manualOrch = ($('#maOrchestrator') && $('#maOrchestrator').value) || '';
    if (flow === 'manual' && (!manualOrch || agents.indexOf(manualOrch) < 0)) {
      toast('手动编排需要先选择一位 Orchestrator', 'warn'); return;
    }
    maStopFlag = false;
    $('#maGoal').value = '';
    maState.running = true; maState.status = 'running'; maState.goal = goal; maState.agents = agents;
    maState.maxTurns = maxTurns; maState.timeoutMs = timeoutMs; maState.newSession = fresh;
    maState.tools = !!toolsOn; maState.toolSteps = toolSteps;
    maState.flow = flow; maState.parallel = parallel;
    maState.orchestrator = flow === 'manual' ? manualOrch : '';
    maState.elected = ''; maState.stopReason = '';
    maState.run = maModel.createRun({
      goal, agents, maxTurns, timeoutMs,
      options: { newSession: fresh, tools: !!toolsOn, toolSteps, flow, parallel, orchestrator: maState.orchestrator }
    });
    maState.turns = maState.run.tasks;
    maState.startedAt = Date.now(); maState.error = '';
    maPaintAgents(); maPaint();
    clearInterval(maTick);
    maTick = setInterval(maPaintMeta, 1000);
    try {
      for (const pid of agents) {
        if (maStopFlag) throw maStopError();
        const p = await maPrepareSite(pid, fresh);
        if (!fresh) await ensureBindingNav(pid).catch(() => {});
        if (!p || !hxLiveSite(p)) continue;
        if (!paceGuard(pid, true)) throw new Error(p.name + ' 今日自动发送已达上限');
        paceCountRound(pid, 'multi', goal);
      }
      const orch = new MaOrchestrator({
        model: maModel, run: maState.run,
        flow, agents, maxTurns, timeoutMs, parallel, orchestrator: maState.orchestrator,
        stopCheck: () => maStopFlag,
        hooks: {
          agentOf: maAgentOf,
          paint: maPaint,
          parse: (out) => maParseOutput(out.text),
          envelope: (parsed, out) => maEnvelopeOf(parsed, out.text),
          toolsEnabled: () => !!maState.tools
        },
        taskRunner: (pid, p, prompt, task, turnTimeout, useTools) => {
          const runner = new HxRunner({
            provider: p, pid, goal: maState.goal,
            control: {
              isStopped: () => maStopFlag,
              onActive: (round) => { task.roundId = round.id; maActive.set(round.id, { round, pid, task }); },
              onInactive: (roundId) => { maActive.delete(roundId); }
            },
            hooks: {
              onSteps: (steps) => { task.steps = steps.slice(); maPaint(); },
              present: (txt) => hxDeepseekPresent(txt, pid)
            }
          });
          return runner.run({ prompt, timeoutMs: turnTimeout, useTools, toolSteps: maState.toolSteps || 2 });
        }
      });
      const outcome = await orch.run();
      const reason = outcome.reason || orch.stopReason || (flow === 'relay' ? 'max_turns' : 'integrated');
      maState.stopReason = reason;
      maState.status = 'done';
      maModel.finishRun(maState.run, 'done', '', maState.stopReason);
    } catch (e) {
      const stopped = maStopFlag || (e && e.stopped) || String(e.message) === 'STOPPED' || String(e.message || '').includes('请求已取消');
      const run = maState.run;
      if (run) {
        run.tasks.filter((t) => t.status === 'streaming').forEach((t) => {
          maModel.failTask(run, t, stopped ? 'stopped' : 'failed', stopped ? '已停止' : (e.message || String(e)));
        });
      }
      maState.status = stopped ? 'stopped' : 'failed';
      maState.stopReason = stopped ? 'stopped' : 'error';
      maState.error = stopped ? '' : (e.message || String(e));
      if (run) maModel.finishRun(run, maState.status, maState.error, maState.stopReason);
      if (!stopped) toast('MultiAgent 失败：' + maState.error, 'err');
    } finally {
      clearInterval(maTick); maTick = null; maState.running = false;
      maPaintAgents(); maPaint();
      if (maState.status === 'done') toast('MultiAgent 完成：' + maState.turns.length + ' 项任务', 'ok');
      else if (maState.status === 'stopped') toast('MultiAgent 已停止', 'warn');
    }
  }

  (function maInit() {
    const provs = PROVIDERS.filter((p) => !p.virtual);
    const def = [...joined].filter((id) => provs.some((p) => p.id === id));
    maState.agents = def.length ? provs.filter((p) => def.includes(p.id)).map((p) => p.id) : provs.slice(0, 1).map((p) => p.id);
    maState.tools = !!($('#maTools') && $('#maTools').checked);
    maState.toolSteps = parseInt($('#maToolSteps') && $('#maToolSteps').value, 10) || 2;
    const flowOn = $('#maFlow .ma-flow-btn.on');
    maState.flow = (flowOn && flowOn.dataset.maflow) || 'relay';
    maState.parallel = !!(($('#maParallel') && $('#maParallel').checked));
    maState.orchestrator = maState.agents[0] || '';
    maPaintAgents();
    maPaint();
    $('#maAgents').addEventListener('click', (e) => {
      const ob = e.target.closest('[data-maopen]');
      if (!ob) return;
      e.preventDefault();
      maOpenSite(ob.dataset.maopen);
    });
    $('#maAgents').addEventListener('change', () => {
      if (maState.running) return;
      const prev = new Set(maState.agents);
      const checked = new Set($$('#maAgents input[data-ma]:checked').map((el) => el.dataset.ma));
      maState.agents = PROVIDERS.filter((p) => checked.has(p.id)).map((p) => p.id);
      if (maState.agents.indexOf(maState.orchestrator) < 0) maState.orchestrator = maState.agents[0] || '';
      if (maState.elected && maState.agents.indexOf(maState.elected) < 0) maState.elected = '';
      maPaintAgents();
      maPaint();
      const added = maState.agents.filter((id) => !prev.has(id));
      added.forEach((id) => {
        const rt = RT[id] || {};
        const stt = rt.busy ? 'busy' : (rt.state || 'off');
        if (stt !== 'ready' && stt !== 'busy') maOpenSite(id);
      });
    });
    $('#maFlow').addEventListener('click', (e) => {
      const b = e.target.closest('[data-maflow]');
      if (!b || maState.running) return;
      maState.flow = b.dataset.maflow || 'relay';
      if (maState.flow !== 'election') maState.elected = '';
      if (maState.flow === 'manual' && maState.agents.indexOf(maState.orchestrator) < 0) maState.orchestrator = maState.agents[0] || '';
      maPaintAgents();
      maPaint();
    });
    $('#maOrchestrator').addEventListener('change', () => {
      if (maState.running) return;
      maState.orchestrator = $('#maOrchestrator').value || '';
      maPaintAgents();
      maPaint();
    });
    $('#maParallel').addEventListener('change', () => {
      maState.parallel = !!$('#maParallel').checked;
      maPaint();
    });
    $('#maMaxTurns').addEventListener('change', () => { maState.maxTurns = parseInt($('#maMaxTurns').value, 10) || 4; maPaintMeta(); });
    $('#maTools').addEventListener('change', () => { maState.tools = !!$('#maTools').checked; maPaintMeta(); });
    $('#maToolSteps').addEventListener('change', () => { maState.toolSteps = parseInt($('#maToolSteps').value, 10) || 2; maPaintMeta(); });
    const legacyRun = $('#maRun');
    if (legacyRun) legacyRun.addEventListener('click', runMulti);
    $('#maRunBtn').addEventListener('click', runMulti);
    $('#maGoal').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runMulti(); } });
    $('#maStop').addEventListener('click', maStopNow);
    $('#maTimeline').addEventListener('click', (e) => {
      const pb = e.target.closest('[data-maperm]');
      if (!pb) return;
      const rid = pb.dataset.maRound || '';
      const pid = pb.dataset.maPid || '';
      if (!rid || !pid) return;
      const key = rid + ':' + pid;
      const r = hxPermResolve.get(key);
      if (r) { hxPermResolve.delete(key); r(pb.dataset.maperm === 'yes'); }
    });
    $('#maClear').addEventListener('click', () => {
      if (maState.running) return;
      maState.turns = []; maState.run = null; maState.status = 'idle'; maState.error = ''; maState.goal = ''; maState.stopReason = '';
      maState.elected = '';
      if (maState.flow === 'manual' && maState.agents.indexOf(maState.orchestrator) < 0) maState.orchestrator = maState.agents[0] || '';
      maPaintAgents();
      maPaint();
    });
  })();
