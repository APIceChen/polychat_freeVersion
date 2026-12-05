/* 聚言 PolyChat — Harness 大脑后端抽象（FR-3/FR-4）：ModelBackend 基类 + WebProtocol/OpenAICompat 子类
 * + 类型注册表（延续 SiteAdapter 插件思想）+ baseURL 归一化 + Ollama/Hermes 探测 + 配置 UI 接线。
 * classic script：与其余 src/*.js 共享全局词法作用域；Key 只进主进程 safeStorage 保险箱（brain.vault），不进 localStorage。 */
'use strict';
  const BRAIN_MODES = ['web', 'openai'];
  const BRAIN_PROBE_PORT = { ollama: 11434, hermes: 8645 };   // 0.19.0 实测：OAI 兼容面是 hermes proxy（默认 8645）；9119 是 dashboard 网关
  /* OpenAI tools 的函数名不允许点号（fs.list），这里做双向映射 */
  const BRAIN_TOOL_MAP = { fs_list: 'fs.list', fs_read: 'fs.read', fs_write: 'fs.write', shell_exec: 'shell.exec', sys_info: 'sys.info' };
  const BRAIN_TOOL_BACK = Object.fromEntries(Object.entries(BRAIN_TOOL_MAP).map(([k, v]) => [v, k]));
  function brainToolSchemas() {
    return [
      { type: 'function', function: { name: 'sys_info', description: '本机系统与 Harness 工作区信息（只读，自动执行）', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
      { type: 'function', function: { name: 'fs_list', description: '列出 Harness 工作区内目录内容（只读，自动执行）', parameters: { type: 'object', properties: { path: { type: 'string', description: '相对工作区根的路径，正斜杠，默认 .' } }, additionalProperties: false } } },
      { type: 'function', function: { name: 'fs_read', description: '读取工作区内文件内容（只读，自动执行）', parameters: { type: 'object', properties: { path: { type: 'string' }, max_bytes: { type: 'number', description: '最多读取字节数（建议 ≤4000）' } }, required: ['path'], additionalProperties: false } } },
      { type: 'function', function: { name: 'fs_write', description: '在工作区写文件（需要用户在步骤轨批准）', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'], additionalProperties: false } } },
      { type: 'function', function: { name: 'shell_exec', description: '在本机执行命令（白名单 node/npm/npx/git/python/pip/dir/ls/pwd 等；只读查询自动执行，其余需批准；禁止 ; | & > < 反引号 $ 换行）', parameters: { type: 'object', properties: { cmd: { type: 'string' } }, required: ['cmd'], additionalProperties: false } } }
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
  function brainUseModel(m) {
    if (!m) return;
    const cfg = brainCfg();
    const patch = { model: m };
    if (cfg.mode !== 'openai') patch.mode = 'openai';
    if (!brainNormBase(cfg.baseURL)) patch.baseURL = 'http://127.0.0.1:11434/v1';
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
    const pH = Number(ov.hermes || BRAIN_PROBE_PORT.hermes);
    const [ollama, hermes] = await Promise.all([brainProbeUrl('127.0.0.1:' + pO, 2500), brainProbeUrl('127.0.0.1:' + pH, 2500)]);
    return { ollama: Object.assign({ port: pO }, ollama), hermes: Object.assign({ port: pH }, hermes) };
  }
  /* ---------------- UI ---------------- */
  let brainProbeCache = null;
  function paintBrainUI() {
    const cfg = brainCfg();
    const sel = $('#brainModeSel'); if (sel) sel.value = cfg.mode;
    const base = $('#brainBase'); if (base && document.activeElement !== base) base.value = cfg.baseURL;
    const mdl = $('#brainModel'); if (mdl && document.activeElement !== mdl) mdl.value = cfg.model;
    document.querySelectorAll('.brain-preset').forEach((b) => b.classList.toggle('on', !!cfg.model && cfg.model === b.dataset.bmodel));
    const pill = $('#brainPill'); if (pill) pill.textContent = cfg.mode === 'openai' ? 'AI · ' + (cfg.model || '未指定模型') : '网页协议';
    const chipLab = $('#brainChipLabel'); if (chipLab) chipLab.textContent = cfg.mode === 'openai' ? (cfg.model || '未指定模型') : '网页协议';
    const chip = $('#brainChip'); if (chip) {
      chip.title = '当前 Harness 推理后端：' + (cfg.mode === 'openai' ? 'OpenAI 兼容（' + (brainNormBase(cfg.baseURL) || '未配置地址') + '）' : '免费网页站点（协议模式）') + '。点击配置。';
    }
    const dot = (el, pr, name) => {
      if (!el) return;
      el.className = 'brain-dot' + (pr ? (pr.ok ? ' ok' : ' bad') : '');
      el.title = pr ? (name + (pr.ok ? ' 可用（' + pr.ms + 'ms' + ((pr.models || []).length ? ' · ' + (pr.models || []).slice(0, 3).join(', ') : '') + '）' : ' 不可用：' + (pr.error || ('HTTP ' + pr.status)))) : name + ' 未探测';
    };
    dot($('#brainDotOllama'), brainProbeCache && brainProbeCache.ollama, 'Ollama');
    dot($('#brainDotHermes'), brainProbeCache && brainProbeCache.hermes, 'Hermes');
    // 本地大脑独立窗口 / 链接窗口大脑卡同步刷新（brainwin.js 可能尚未加载，运行时再补）
    if (typeof paintBrainWindow === 'function') paintBrainWindow();
    if (typeof renderBrainCardNow === 'function') renderBrainCardNow();
    if (typeof updateSelSummary === 'function') updateSelSummary();
  }
  async function brainProbeAndPaint() {
    const btn = $('#brainProbe'); if (btn) { btn.disabled = true; btn.textContent = '探测中…'; }
    try { brainProbeCache = await brainProbeAll(); } catch (_) { brainProbeCache = null; }
    paintBrainUI();
    if (btn) { btn.disabled = false; btn.textContent = '重新探测'; }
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
        brainUseModel(m);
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
    $('#brainProbe').addEventListener('click', brainProbeAndPaint);
    $('#brainProbeRes').addEventListener('click', (e) => {
      // 点探测结果直接填入可用地址（少打字）
      const prO = brainProbeCache && brainProbeCache.ollama, prH = brainProbeCache && brainProbeCache.hermes;
      if (!prO && !prH) return;
      const pick = (prH && prH.ok) ? '127.0.0.1:' + prH.port : (prO && prO.ok) ? '127.0.0.1:' + prO.port : null;
      if (!pick) { toast('未探测到可用本地模型服务', 'warn'); return; }
      const b = brainNormBase(pick);
      brainSetCfg({ mode: 'openai', baseURL: b });
      const models = (prH && prH.ok ? prH.models : prO.models) || [];
      if (models.length && !brainCfg().model) brainSetCfg({ model: models[0] });
      toast('已填入大脑基地址：' + b, 'ok');
    });
    const chip = $('#brainChip');
    if (chip) chip.addEventListener('click', () => { $('#acctScrim').hidden = false; brainProbeAndPaint(); });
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
    ModelBackend, WebProtocolBackend, OpenAICompatBackend
  };
  let brainAugN = 0;
  const brainAugIv = setInterval(() => {
    if (window.PolyChatDebug) { Object.assign(window.PolyChatDebug, BRAIN_DEBUG); clearInterval(brainAugIv); }
    else if (++brainAugN > 60) clearInterval(brainAugIv);
  }, 100);
