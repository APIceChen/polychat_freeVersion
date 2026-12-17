/* 聚言 PolyChat — Harness 大脑后端抽象（FR-3/FR-4）：ModelBackend 基类 + WebProtocol/OpenAICompat 子类
 * + 类型注册表（延续 SiteAdapter 插件思想）+ baseURL 归一化 + Ollama 探测 + 配置 UI 接线。
 * classic script：与其余 src/*.js 共享全局词法作用域；Key 只进主进程 safeStorage 保险箱（brain.vault），不进 localStorage。 */
'use strict';
  const BRAIN_MODES = ['web', 'openai'];
  const BRAIN_PROBE_PORT = { ollama: 11434 };   // 只探测本机 Ollama；Hermes 不是必需依赖，不再做 8645 探测
  /* OpenAI tools 的函数名不允许点号（fs.list），这里做双向映射 */
  const BRAIN_TOOL_MAP = { fs_list: 'fs.list', fs_read: 'fs.read', fs_write: 'fs.write', shell_exec: 'shell.exec', sys_info: 'sys.info', memory_search: 'memory.search', memory_write: 'memory.write' };
  const BRAIN_TOOL_BACK = Object.fromEntries(Object.entries(BRAIN_TOOL_MAP).map(([k, v]) => [v, k]));
  function brainToolSchemas() {
    return [
      { type: 'function', function: { name: 'sys_info', description: '本机系统与 Harness 工作区信息（只读，自动执行）', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
      { type: 'function', function: { name: 'fs_list', description: '列出 Harness 工作区内目录内容（只读，自动执行）', parameters: { type: 'object', properties: { path: { type: 'string', description: '相对工作区根的路径，正斜杠，默认 .' } }, additionalProperties: false } } },
      { type: 'function', function: { name: 'fs_read', description: '读取工作区内文件内容（只读，自动执行）', parameters: { type: 'object', properties: { path: { type: 'string' }, max_bytes: { type: 'number', description: '最多读取字节数（建议 ≤4000）' } }, required: ['path'], additionalProperties: false } } },
      { type: 'function', function: { name: 'fs_write', description: '在工作区写文件（需要用户在步骤轨批准）', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'], additionalProperties: false } } },
      { type: 'function', function: { name: 'shell_exec', description: '在本机执行命令（白名单 node/npm/npx/git/python/pip/dir/ls/pwd 等；只读查询自动执行，其余需批准；禁止 ; | & > < 反引号 $ 换行）', parameters: { type: 'object', properties: { cmd: { type: 'string' } }, required: ['cmd'], additionalProperties: false } } },
      { type: 'function', function: { name: 'memory_search', description: '检索 PolyChat 本机记忆库（只读，自动执行）。用于查找用户偏好、约定、项目背景、历史结论。', parameters: { type: 'object', properties: { query: { type: 'string', description: '检索词；空串返回最近记忆' }, limit: { type: 'number', description: '返回条数 1–20，默认 8' }, scope: { type: 'string', enum: ['current', 'global', 'session', 'all'], description: 'current=当前会话+全局（默认）；global=仅全局；session=仅当前会话；all=全部' }, tags: { type: 'array', items: { type: 'string' }, description: '标签过滤（需全部匹配）' } }, additionalProperties: false } } },
      { type: 'function', function: { name: 'memory_write', description: '向 PolyChat 本机记忆库写入一条记忆（需要用户在步骤轨批准）。适合记录用户明确要求记住的约定、偏好或结论。', parameters: { type: 'object', properties: { text: { type: 'string', description: '记忆正文（≤8000 字）' }, title: { type: 'string', description: '标题（可选）' }, tags: { type: 'array', items: { type: 'string' }, description: '标签（可选，最多 10 个）' }, scope: { type: 'string', enum: ['global', 'session'], description: 'global=所有会话可见（默认）；session=仅当前会话' } }, required: ['text'], additionalProperties: false } } }
    ];
  }
  function brainCfg() {
    const b = store.get('brain', {}) || {};
    return {
      mode: BRAIN_MODES.indexOf(b.mode) >= 0 ? b.mode : 'web',
      baseURL: String(b.baseURL || '').trim(),
      model: String(b.model || '').trim()
    };
  }
  function brainSetCfg(patch) { store.set('brain', Object.assign(brainCfg(), patch || {})); paintBrainUI(); }
  /* 选定模型时顺手补齐可用状态：网页协议模式 → openai；空基地址 → 本机 Ollama。 */
  function brainUseModel(m, base) {
    if (!m) return;
    const cfg = brainCfg();
    const patch = { model: m };
    if (cfg.mode !== 'openai') patch.mode = 'openai';
    if (base) patch.baseURL = base;
    else if (!brainNormBase(cfg.baseURL)) patch.baseURL = 'http://127.0.0.1:11434/v1';
    brainSetCfg(patch);
    const now = brainCfg();
    toast('本地大脑：' + now.model + ' · ' + (brainNormBase(now.baseURL) || '未配置地址'), 'ok');
  }
  function brainWantsAI() { return brainCfg().mode === 'openai'; }
  function brainNormBase(u) {
    let s = String(u || '').trim().replace(/\/+$/, '');
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    if (!/\/v1$/i.test(s)) s += '/v1';
    return s;
  }
  /* ---------------- 后端类型注册表 ---------------- */
  class ModelBackend {
    constructor(cfg) { this.cfg = cfg || {}; }
    get id() { return 'base'; }
    get label() { return this.id; }
    async available() { return false; }
    async chat() { throw new Error(this.id + ' 后端不支持 chat()（网页协议由站点回复驱动）'); }
  }
  class WebProtocolBackend extends ModelBackend {
    get id() { return 'web'; }
    get label() { return '网页协议'; }
    async available() { return true; }
  }
  class OpenAICompatBackend extends ModelBackend {
    get id() { return 'openai'; }
    get label() { return 'OpenAI 兼容'; }
    async available() { const r = await brainProbeUrl(this.cfg.baseURL, 2500); return !!r.ok; }
    async chat(messages, opts) {
      const o = opts || {};
      const base = brainNormBase(this.cfg.baseURL);
      if (!base) return { ok: false, error: '未配置基地址（账号与同步 → Harness 大脑后端）' };
      // 主进程代理：file:// 渲染进程直连 127.0.0.1 会被私网访问策略拦截；Key 也不出主进程
      try {
        return await window.polychat.brainChat({ baseURL: base, model: this.cfg.model || '', messages, tools: o.tools || null, timeoutMs: o.timeoutMs });
      } catch (e) {
        return { ok: false, error: '主进程代理失败：' + ((e && e.message) || String(e)), ms: 0 };
      }
    }
  }
  const BRAIN_BACKENDS = new Map();
  function registerBrainBackend(Cls) { if (Cls && Cls.prototype instanceof ModelBackend) BRAIN_BACKENDS.set(new Cls({}).id, Cls); }
  registerBrainBackend(WebProtocolBackend);
  registerBrainBackend(OpenAICompatBackend);
  function activeBrainBackend() {
    const cfg = brainCfg();
    const Cls = BRAIN_BACKENDS.get(cfg.mode) || WebProtocolBackend;
    return new Cls(cfg);
  }
  /* ---------------- 探测（FR-4：未安装=灰显不报错；主进程代理由此绕开渲染进程私网访问限制） ---------------- */
  async function brainProbeUrl(u, ms) {
    const base = brainNormBase(u);
    if (!base) return { ok: false, error: '未配置地址', ms: 0 };
    try { return await window.polychat.brainProbe({ baseURL: base, ms: ms || 2500 }); }
    catch (e) { return { ok: false, error: (e && e.message) || String(e), ms: 0 }; }
  }
  async function brainProbeAll() {
    const ov = store.get('brainProbePorts', null) || {};
    const pO = Number(ov.ollama || BRAIN_PROBE_PORT.ollama);
    const ollama = await brainProbeUrl('127.0.0.1:' + pO, 2500);
    return { ollama: Object.assign({ port: pO }, ollama) };
  }
  /* ---------------- 账号弹层：运行状态总览 + 卡片跳转 ---------------- */
  function setAcctStat(id, tone, value, note) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove('on', 'warn', 'off');
    if (tone) el.classList.add(tone);
    const v = el.querySelector('.acct-stat-v');
    if (v) v.textContent = value || '—';
    const n = el.querySelector('.acct-stat-n');
    if (n && note != null) n.textContent = note;
  }
  function stampAcctStatus() {
    const el = document.getElementById('acctStatusTime');
    if (el) el.textContent = '更新于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
  }
  function openAcctCard(name) {
    // 模型后端已并入本地生态卡：brain 直接展开本地生态，不再有独立卡片。
    const map = { svc: 'acctCardSvc', brain: 'acctCardLocal', account: 'acctCardAccount' };
    const el = document.getElementById(map[name]);
    if (!el) return;
    document.querySelectorAll('details.acct-card').forEach((o) => { if (o !== el) o.open = false; });
    el.open = true;
    const target = name === 'brain' ? document.getElementById('acctCardBrain') : el;
    if (target && target.scrollIntoView) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  /* ---------------- UI ---------------- */
  let brainProbeCache = null;
  function paintBrainUI() {
    const cfg = brainCfg();
    const sel = $('#brainModeSel'); if (sel) sel.value = cfg.mode;
    const base = $('#brainBase'); if (base && document.activeElement !== base) base.value = cfg.baseURL;
    const mdl = $('#brainModel'); if (mdl && document.activeElement !== mdl) mdl.value = cfg.model;
    document.querySelectorAll('.brain-preset').forEach((b) => b.classList.toggle('on', !!cfg.model && cfg.model === b.dataset.bmodel));
    const host = (cfg.baseURL || '').replace(/^https?:\/\//i, '').replace(/\/v1\/?$/i, '');
    const pill = $('#brainPill');
    if (pill) {
      pill.textContent = cfg.mode === 'openai' ? '本地 · ' + (cfg.model || '未指定模型') : '网页站点';
      pill.className = 'pill ' + (cfg.mode === 'openai' ? 'ok' : 'info');
    }
    const chipLab = $('#brainChipLabel'); if (chipLab) chipLab.textContent = cfg.mode === 'openai' ? (cfg.model || '未指定模型') : '网页站点';
    const chip = $('#brainChip'); if (chip) {
      chip.title = '当前 Harness 推理后端：' + (cfg.mode === 'openai' ? 'OpenAI 兼容（' + (brainNormBase(cfg.baseURL) || '未配置地址') + '）' : '免费网页站点（协议模式）') + '。执行分级：网页=站点容器执行+Harness 下载；本地=批准制受限沙箱（L0+闸门，目标 L1）。点击配置。';
    }
    const brief = $('#acctBrainBrief');
    if (brief) brief.textContent = cfg.mode === 'openai' ? (/127\.0\.0\.1:11434/.test(host) ? '本地 Ollama' : (host || '未配置地址')) : '免费网页站点';
    const lead = $('#brainLead');
    if (lead) lead.textContent = cfg.mode === 'openai'
      ? '当前走本地或兼容接口。这一轮连不上时，会改回已加入的免费网页站点。'
      : '当前用已加入的免费网页站点当大脑。站点按文字约定回一段 JSON，不读取本地模型。';
    const now = $('#brainNowText');
    if (now) now.textContent = cfg.mode === 'openai'
      ? ('当前：本地模型' + (cfg.model ? ' · ' + cfg.model : ' · 未指定模型') + (host ? ' @ ' + host : ''))
      : '当前：免费网页站点。上面的本地模型卡未启用。';
    const local = $('#brainLocal');
    if (local) local.hidden = cfg.mode !== 'openai';
    const cap = $('#brainLocalCap');
    if (cap) cap.textContent = '点一张卡选用本地模型。引擎未启动时，这一轮会改回免费网页站点。';
    const testBtn = $('#brainTest');
    if (testBtn) testBtn.hidden = cfg.mode !== 'openai';
    const prO = brainProbeCache && brainProbeCache.ollama;
    const dot = $('#brainDotOllama');
    if (dot) {
      dot.hidden = cfg.mode !== 'openai';
      dot.className = 'brain-dot' + (prO ? (prO.ok ? ' ok' : ' bad') : '');
      dot.title = prO ? ('Ollama' + (prO.ok ? ' 可用（' + prO.ms + 'ms' + ((prO.models || []).length ? ' · ' + (prO.models || []).slice(0, 3).join(', ') : '') + '）' : ' 不可用：' + (prO.error || ('HTTP ' + prO.status)))) : 'Ollama 未探测';
    }
    if (cfg.mode !== 'openai') {
      const stale = $('#brainTestRes');
      if (stale) { stale.textContent = ''; stale.className = 'brain-test-res'; }
    }
    setAcctStat('acctStatOllama', prO ? (prO.ok ? 'on' : 'off') : '', prO ? (prO.ok ? '已连接' : '未连接') : '未检测', 'Ollama · ' + (prO ? prO.port : BRAIN_PROBE_PORT.ollama));
    const localBrain = cfg.mode === 'openai' && /127\.0\.0\.1:11434/.test(host);
    setAcctStat('acctStatBrain', localBrain ? (prO && prO.ok ? 'on' : 'off') : '', cfg.mode === 'openai' ? (cfg.model || '未指定模型') : '网页站点', cfg.mode === 'openai' ? (host || '未配置地址') : '已加入的站点');
    // 本地大脑独立窗口 / 链接窗口大脑卡同步刷新（brainwin.js 可能尚未加载，运行时再补）
    if (typeof paintBrainWindow === 'function') paintBrainWindow();
    if (typeof renderBrainCardNow === 'function') renderBrainCardNow();
    if (typeof updateSelSummary === 'function') updateSelSummary();
  }
  async function brainProbeAndPaint() {
    try { brainProbeCache = await brainProbeAll(); } catch (_) { brainProbeCache = null; }
    paintBrainUI();
    stampAcctStatus();
  }
  (function bindBrainUI() {
    const sel = $('#brainModeSel');
    if (!sel) return;   // 页面旧版本/精简版：静默跳过
    sel.addEventListener('change', () => { brainSetCfg({ mode: sel.value }); if (sel.value === 'openai') brainProbeAndPaint(); });
    $('#brainBase').addEventListener('change', () => brainSetCfg({ baseURL: $('#brainBase').value.trim() }));
    $('#brainModel').addEventListener('change', () => brainSetCfg({ model: $('#brainModel').value.trim() }));
    document.querySelectorAll('.brain-preset').forEach((b) => {
      b.addEventListener('click', () => {
        const m = b.dataset.bmodel || '';
        if (!m) return;
        brainUseModel(m, b.dataset.bbase || '');
      });
    });
    $('#brainKeySave').addEventListener('click', async () => {
      const v = ($('#brainKey').value || '').trim();
      if (!v) { toast('先输入 Key（本地模型通常无需 Key，可留空）', 'warn'); return; }
      const r = await window.polychat.brainKeySet(v);
      if (r.ok) { $('#brainKey').value = ''; $('#brainKey').placeholder = '已保存（' + r.masked + '，输入新值覆盖）'; toast('大脑 Key 已存入本机加密保险箱', 'ok'); }
      else toast('保存失败：' + (r.error || '未知错误'), 'err');
      paintBrainUI();
    });
    $('#brainKeyClear').addEventListener('click', async () => {
      await window.polychat.brainKeyClear();
      $('#brainKey').placeholder = '本地模型可留空';
      toast('大脑 Key 已清除', 'warn'); paintBrainUI();
    });
    $('#brainTest').addEventListener('click', async () => {
      const res = $('#brainTestRes');
      const cfg = brainCfg();
      if (cfg.mode !== 'openai') {
        if (res) { res.textContent = '免费网页站点不探测本地地址。点模型卡才会改用本地模型。'; res.className = 'brain-test-res'; }
        return;
      }
      if (!cfg.baseURL) {
        if (res) { res.textContent = '未配置基地址'; res.className = 'brain-test-res bad'; }
        toast('先在高级里填基地址，或点上方本机基座预设', 'warn');
        return;
      }
      if (res) { res.textContent = '检测中…'; res.className = 'brain-test-res'; }
      const r = await brainProbeUrl(cfg.baseURL, 3000);
      if (r.ok) {
        const ms = (r.models || []);
        if (res) {
          const empty = /127\.0\.0\.1:11434/.test(brainNormBase(cfg.baseURL))
            ? '模型列表为空。托盘启动的 Ollama 可能没用自动检测到的目录，先在上方停止再启动'
            : '模型列表为空';
          res.textContent = '已连接 · ' + (ms.length ? ms.slice(0, 3).join(', ') : empty) + ' · ' + r.ms + 'ms';
          res.className = 'brain-test-res ok';
        }
        if (cfg.mode === 'openai') setAcctStat('acctStatBrain', 'on', cfg.model || '已连接', 'OpenAI 兼容 · ' + r.ms + 'ms');
      } else {
        if (res) { res.textContent = '不可达：' + (r.error || ('HTTP ' + r.status)); res.className = 'brain-test-res bad'; }
        if (cfg.mode === 'openai') setAcctStat('acctStatBrain', 'off', cfg.model || '不可达', 'OpenAI 兼容');
      }
      stampAcctStatus();
    });
    const statusRefresh = $('#acctStatusRefresh');
    if (statusRefresh) statusRefresh.addEventListener('click', () => {
      if (typeof refreshMcp === 'function') refreshMcp();
      brainProbeAndPaint();
    });
    document.querySelectorAll('.acct-stat[data-open]').forEach((el) => {
      el.addEventListener('click', () => openAcctCard(el.dataset.open));
    });
    // 同一时间只展开一张配置卡，避免账号弹层越拉越长
    document.querySelectorAll('details.acct-card').forEach((card) => {
      card.addEventListener('toggle', () => {
        if (!card.open) return;
        document.querySelectorAll('details.acct-card').forEach((o) => { if (o !== card) o.open = false; });
      });
    });
    const chip = $('#brainChip');
    if (chip) chip.addEventListener('click', () => { $('#acctScrim').hidden = false; openAcctCard('brain'); brainProbeAndPaint(); });
    $('#acctBtn').addEventListener('click', () => {
      paintBrainUI();
      // FR-4：打开设置页探测一次（静默、失败仅灰灯）
      if (brainCfg().mode === 'openai' || !brainProbeCache) brainProbeAndPaint();
    });
    paintBrainUI();
    // FR-4：启动探测一次（非阻塞、不报错）
    setTimeout(() => { brainProbeAndPaint(); }, 3000);
  })();
  /* 迟到补挂调试面（轮询兜底，同 mcp-bridge：app.js 的 PolyChatDebug 可能晚于本文件宏任务） */
  const BRAIN_DEBUG = {
    brainCfg, brainSetCfg, brainNormBase, brainProbeUrl, brainProbeAll, brainToolSchemas,
    brainWantsAI, activeBrainBackend, getBrainBackends: () => Array.from(BRAIN_BACKENDS.keys()),
    brainProbeAndPaint, getBrainProbeCache: () => brainProbeCache,
    setAcctStat, openAcctCard, stampAcctStatus,
    ModelBackend, WebProtocolBackend, OpenAICompatBackend
  };
  let brainAugN = 0;
  const brainAugIv = setInterval(() => {
    if (window.PolyChatDebug) { Object.assign(window.PolyChatDebug, BRAIN_DEBUG); clearInterval(brainAugIv); }
    else if (++brainAugN > 60) clearInterval(brainAugIv);
  }, 100);
