/* 聚言 PolyChat — 启动：设置回灌/历史自愈/接线收尾/懒连接 + PolyChatDebug 测试面 *
 * classic script：与其余 src/*.js 共享全局词法作用域，加载顺序见 index.html（拼接序＝原 app.js 执行序）。 */
'use strict';
  /* ---------------- 启动 ---------------- */
  const settings = store.get('settings', {});
  if (settings.ctx === false) $('#ctxToggle').checked = false;
  if (settings.hx) $('#hxToggle').checked = true;
  if (settings.timeout) $('#timeoutSel').value = settings.timeout;
  if (settings.mode) $('#modeSel').value = settings.mode;
  $('#clearSitesChk').checked = store.get('clearSites', true);
  fillOAuthForm();
  renderSidebar();
  // Harness 终答富文本自愈：格式修复前存盘的轮次 html 是纯文本，启动时按步骤轨 final 重渲染（幂等，不动步骤数据）
  let hxMdHeal = false;
  history.forEach((rd) => {
    if (!rd.hx) return;
    Object.keys(rd.replies || {}).forEach((pid) => {
      const st = rd.hx[pid] || [];
      const last = st[st.length - 1];
      const r = rd.replies[pid];
      if (!last || last.k !== 'final' || !r || r.status !== 'done') return;
      const html = mdToHtml(last.text);
      if (r.html !== html) { r.html = html; r.text = String(last.text); hxMdHeal = true; }
    });
  });
  if (hxMdHeal) persistHistory();
  restoreHistory();
  syncConversationChrome();
  paintSessionBar();
  // 历史镜像自愈：旧版本切换会话不写穿 pc.history，启动时若镜像与当前会话轮数不同源立即修复
  if ((store.get('history', []) || []).length !== history.length) persistHistory();
  paintAgBind();
  renderActivity();
  updateCtxSource();
  window.polychat.profilePath().then((m) => { vaultMeta.encrypted = m.encrypted; vaultMeta.path = m.path; paintSaveBadge(); });
  if (restoredFromVault) toast('本地缓存缺失，已从加密档案恢复配置与历史', 'ok');
  // 令牌临期静默续期：保证云记录与身份展示不因过期失效
  window.polychat.oauthStatus().then((st) => {
    if (st.linked && st.hasRefresh && st.expiresAt && st.expiresAt < Date.now() + 60000) {
      return window.polychat.oauthRefresh().then((r) => { if (r.ok) toast('Gitea 令牌已静默续期', 'ok'); });
    }
  }).catch(() => {});
  scheduleVaultSave();
  // 懒连接：启动只打开「参与聚合」勾选的站点标签；其余站点由用户手动「连接 / 窗口」打开
  const order = [...joined].map((id) => PROVIDERS.find((p) => p.id === id)).filter(Boolean)
    .sort((a, b) => (a.id === 'demo' ? -1 : b.id === 'demo' ? 1 : 0));
  order.forEach((p, i) => setTimeout(() => connect(p), i * 700));
  if (DEV_BUILD) window.PolyChatDebug = { isBusy: () => sending, buildExportMarkdown, getHistory: () => history, buildAgentMarkdown, getAgentRuns: () => agentRuns, getMultiState: () => maState, getMultiRun: () => maState.run, getMultiHistory: () => maHistory, parseAgentDecision: parseDecision, buildRelayCapsule, buildRelayExport, getRelayState: () => relayState, persistHistory, sanitizeHtml, renderReplyBody, buildPngBodyHtml, buildPayload, buildReseedPayload, ctxSourceOf, getDefaultPrimary: () => defaultPrimary, setDefaultPrimary, setPrimary, sendPrompt, repairStale: (pid) => repairStaleFor(PROVIDERS.find((p) => p.id === pid)), getRepairTrace: () => repairTrace, getRunResults: () => Array.from(runResults.entries()), getSessions: () => sessions, getActiveSession: () => activeSid, switchSession, newSessionAgg, deleteSession, renameSession, getMemories: () => memories, buildMemoryExport, importMemoryText, tidyMemories, memIsOrphan, memoryPolicyCtx, canReadMemory, canWriteMemory, getMemoryIndexStats: () => (typeof memoryIndex !== 'undefined' && memoryIndex ? memoryIndex.stats() : null), searchMemoryIndex: (q, opts) => (typeof memoryIndex !== 'undefined' && memoryIndex ? memoryIndex.search(q, opts) : null), memoryQueryLine: (p, opts) => memoryQueryLine(p, opts), memorySemanticLine: (p, opts) => memorySemanticLine(p, opts), getMemoryVectorStats: () => (typeof memoryVector !== 'undefined' && memoryVector ? memoryVector.stats() : null), memVecSync: (reason) => syncMemVec(reason || 'debug'), memVecReset: async (reason) => { if (typeof memoryVector === 'undefined' || !memoryVector) return null; await memoryVector.reset(reason || 'debug'); return memoryVector.stats(); }, searchMemoryVector: (q, opts) => (typeof memoryVector !== 'undefined' && memoryVector ? memoryVector.search(q, opts) : Promise.resolve(null)), getMemoryEmbedCfg: () => memoryVecCfg(), memAutoOn: () => memAutoOn(), getActivity: () => Array.from(activity.values()), agentMemLine, getBindings: (sid) => bindingsOf(sid), bindConversation, unbindConversation, defaultBindingFirst, convInfoOf, historyOf, getBindTrace: () => bindTrace, getSiteUrl: (pid) => (RT[pid] && RT[pid].wv ? RT[pid].wv.getURL() : ''), ensureBindingNav, getHxActive: () => Array.from(hxActive), getHxMax: () => HX_MAX, getHxBudget: () => ({ max: HX_MAX, phases: HX_PHASES, total: HX_TOTAL, repair: HX_REPAIR, ctxBudget: HX_CTX_BUDGET, ctxMin: HX_CTX_MIN, ctxReply: HX_CTX_REPLY, resumeMax: HX_RESUME_MAX, gatedMax: HX_GATED_MAX }), hxProtocol, hxGuideText, hxEnvLine, registerHarnessTool, registerHxObsLineHook, registerHxObsMiddleware, registerHxStageMiddleware, registerHxToolMiddleware, registerHxGuard, hxDigest, hxRepairMsg, hxApprovalRepairMsg, hxImgsOf, hxContinueMsg, hxCtxOf, hxObsCap, hxCtxFinalMsg, hxLiveSite, mdToHtml, patchChildren, renderHxSteps, hxDrive, paceDelayFor, paceDailyLeft, paceCountRound, paceGuard, getRestrict: () => restrict, restrictOf, restrictRefresh, restrictMsg, scanRestrictPid, getRT: () => RT, getART: () => ART, banForensics, banProfileOf, getBanCalls: () => store.get('banCalls', []), getBanLog: () => store.get('banLog', []), decisionSay };
  /* Esc 关闭最上层弹层（z-index 最高者）；输入法组合态不拦截 */
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    const open = [...document.querySelectorAll('.modal-scrim')].filter((s) => !s.hidden);
    if (!open.length) return;
    open.sort((a, b) => (parseInt(getComputedStyle(b).zIndex, 10) || 0) - (parseInt(getComputedStyle(a).zIndex, 10) || 0));
    open[0].hidden = true;
  });
