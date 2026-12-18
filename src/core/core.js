/* 聚言 PolyChat — 渲染进程核心：DOM/转义/存储/加密档案写穿/全局状态 *
 * classic script：与其余 src/*.js 共享全局词法作用域，加载顺序见 index.html（拼接序＝原 app.js 执行序）。 */
'use strict';
  const { PROVIDERS, guestSend, guestPoll, guestRestrict, guestScrape, guestInlineImages, guestConvInfo, guestHistory, guestInvoke } = window.PolyAdapters;
  /* 本地大脑（Ollama / 任意 OpenAI 兼容后端）是虚拟参与者：没有 webview、不需要登录，
     但和真实站点一样拥有回复卡 / 主回复 / Harness 步骤轨 / 导出。id 固定为 'brain'，不进入 PROVIDERS（避免站点列表/接力/关联污染）。 */
  const BRAIN_PROV = { id: 'brain', name: '本地大脑', short: 'AI', hue: '#a78bfa', local: true, virtual: true, loginHosts: [], composer: [], send: [], stop: [], response: [], enterToSend: false, caps: ['chat', 'local'] };
  const provOf = (pid) => (pid === 'brain' ? BRAIN_PROV : PROVIDERS.find((p) => p.id === pid));
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const now = () => new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  /* 登录页判定：只匹配主机名与路径，忽略查询串与 hash。
     豆包登录成功后地址是 /chat/?from_login=1，旧的全串 includes('login') 会把已登录误判成「待登录」并拦截发送。
     站点可写精确主机（accounts.google / auth.openai）或短词（login / signin / auth）：
     短词按主机标签或路径段匹配，/oauth2、/author 这类包含关系不算。 */
  function isLoginUrl(url, hosts) {
    let u = null;
    try { u = new URL(String(url || '')); } catch (_) { return false; }
    const host = u.hostname.toLowerCase();
    const path = (u.pathname + (u.hash || '')).toLowerCase();
    return (hosts || []).some((h) => {
      const k = String(h || '').toLowerCase().trim();
      if (!k) return false;
      if (k.indexOf('.') >= 0) return host === k || host.endsWith('.' + k) || host.indexOf(k) >= 0;
      if (host.split('.').indexOf(k) >= 0) return true;
      return new RegExp('(^|[/_.-])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([/_.-]|$)').test(path);
    });
  }

  /* ---------------- 状态 ---------------- */
  const store = {
    get(k, d) { try { const v = localStorage.getItem('pc.' + k); return v ? JSON.parse(v) : d; } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem('pc.' + k, JSON.stringify(v)); scheduleVaultSave(); return true; } catch (_) { return false; } }
  };
  /* 011：当前账号/租户上下文。匿名本地为 local；登录后由主进程按稳定用户 id 生成。
     迁移期只作为字段标记和向量目录依据，不改变现有单活动账号行为。 */
  const TENANT_ID = 'local';
  const ACCOUNT_ID = (() => { try { return String(window.polychat.accountIdSync() || 'local'); } catch (_) { return 'local'; } })();

  /* 版本形态：开发版（源码运行）才具备开发视图、原始 HTML、热刷新能力；
     还要求已登录且当前处于开发版视图。用户版（安装包）与游客模式一律关闭。 */
  const EDITION_INFO = (() => { try { return window.polychat.editionInfoSync() || {}; } catch (_) { return {}; } })();
  const DEV_BUILD = !!EDITION_INFO.devBuild;
  const HOT_RELOAD = !!EDITION_INFO.hotReload;
  function devAvailable() { return DEV_BUILD && !!accountLinked; }

  /* 主进程加密档案为真正来源：启动时若本地缓存缺失则回灌，任何变更写穿备份。 */
  let vaultMeta = { savedAt: null, encrypted: false, path: '' };
  let vaultTimer = null;
  function collectProfile() {
    const data = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('pc.')) data[k.slice(3)] = store.get(k.slice(3), null);
    }
    return { v: 1, savedAt: Date.now(), accountId: ACCOUNT_ID, data };
  }
  function scheduleVaultSave() {
    clearTimeout(vaultTimer);
    vaultTimer = setTimeout(async () => {
      const payload = collectProfile();
      try {
        const r = await window.polychat.profileSave(payload);
        if (r && r.ok) { vaultMeta.savedAt = r.savedAt; paintSaveBadge(); }
      } catch (_) { /* 窗口重载/关闭时 IPC 可能被销毁：不把未处理 rejection 抛到控制台 */ }
    }, 350);
  }
  function hydrateFromVault() {
    try {
      let bound = null;
      try { bound = JSON.parse(localStorage.getItem('pc.accountScope') || 'null'); } catch (_) { bound = null; }
      if (bound && bound !== ACCOUNT_ID) {
        Object.keys(localStorage).filter((k) => k.startsWith('pc.')).forEach((k) => localStorage.removeItem(k));
      }
      localStorage.setItem('pc.accountScope', JSON.stringify(ACCOUNT_ID));
      if (localStorage.getItem('pc.joined') !== null) return false;
      const mirror = window.polychat.profileLoadSync();
      if (!mirror || !mirror.data) return false;
      Object.entries(mirror.data).forEach(([k, v]) => {
        try { localStorage.setItem('pc.' + k, JSON.stringify(v)); } catch (_) {}
      });
      localStorage.setItem('pc.accountScope', JSON.stringify(ACCOUNT_ID));
      vaultMeta.savedAt = mirror.savedAt || null;
      return true;
    } catch (_) { return false; }
  }
  const restoredFromVault = hydrateFromVault();
  const RT = {};                     // 每站点运行时（用户可见 webview）
  const ART = {};                    // 每站点 Agent 运行时（隐藏 webview；/v1、MCP 聚合专用）
  let joined = new Set(store.get('joined', ['demo']));
  let overrides = store.get('overrides', {});
  let history = store.get('history', []);   // [{id,ts,prompt,atts,ctx,replies:{pid:{status,text,error}}}]
  let attachments = [];              // [{name,type,size,kind:'image'|'text'|'file',dataUrl?,text?}]
  let activeTab = 'aggregate';
  let focusedPid = store.get('focused', 'demo');   // 侧栏聚焦堆叠：当前展开并置顶的站点
  let defaultPrimary = store.get('defaultPrimary', '');  // 全局默认采用：该站回复自动成为主回复
  let sending = false;
  let roundSeq = Date.now();
  const cardRefs = {};               // roundId -> pid -> {body, status, card}

  function fmtTime(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    return d.toLocaleDateString('zh-CN') + ' ' + d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
