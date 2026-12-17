/* 聚言 PolyChat — 本机生态服务管理：Ollama / OpenCode / Hermes / Open WebUI 的启停与状态 *
 * 只做进程托管与端口探测：不打包第三方程序、不代理其流量；服务以独立进程运行，关闭 PolyChat 不结束它们。
 * 安全：服务 id 白名单；exe 与参数固定（不走 shell 字符串）；日志写入 userData/logs。 */
'use strict';
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn, execFile } = require('child_process');
const clientToken = require('./client-token-sync.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Strata / Qwen4 的上下文窗口：模型原生 256K，512K 属实验性 rope 外推，列出供高级用户选择。
const SVC_CTX_CHOICES = [8192, 16384, 32768, 65536, 131072, 262144, 524288];
function svcCtxValue(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return Number.isInteger(v) ? v : 0;
  const s = String(v).trim().toLowerCase();
  const m = s.match(/^(\d+)\s*k$/);
  if (m) return Number(m[1]) * 1024;
  return /^\d+$/.test(s) ? Number(s) : 0;
}
function svcCtxLabel(n) { return n % 1024 === 0 ? (n / 1024) + 'K' : String(n); }
function exists(p) { try { return !!p && fs.existsSync(p); } catch (_) { return false; } }
/* Windows 托盘 ollama app.exe 是 serve 的父进程。只结束 serve，托盘会立刻再拉起一个不带模型目录的进程。 */
function ollamaStopImages(exe) {
  return /(?:^|[\\/])ollama\.exe$/i.test(String(exe || '')) ? ['ollama app.exe', 'ollama.exe'] : [];
}
function dirHasModels(dir) {
  const root = path.join(String(dir || ''), 'manifests');
  if (!exists(root)) return false;
  const stack = [root];
  let n = 0;
  while (stack.length && n < 80) {
    const cur = stack.pop();
    let ents = [];
    try { ents = fs.readdirSync(cur, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of ents) {
      if (++n > 80) return true;
      if (e.isFile()) return true;
      if (e.isDirectory()) stack.push(path.join(cur, e.name));
    }
  }
  return false;
}
/* 发布版不读安装目录。顺序：环境变量 → 用户目录里已有清单的 Ollama 库 → 仅开发版的仓库 models/ollama。都没有就留空，让 Ollama 用自己的默认库。 */
function detectOllamaModelsDir(input) {
  const o = input || {};
  const clean = (list) => (list || []).map((d) => String(d || '').trim()).filter(Boolean);
  const explicit = clean(o.explicit);
  const standard = clean(o.standard);
  const dev = clean(o.dev);
  const has = o.hasModels || dirHasModels;
  const ex = o.existsDir || exists;
  const found = [...explicit, ...standard, ...dev].find((d) => has(d));
  if (found) return { dir: found, source: explicit.includes(found) ? 'env' : (standard.includes(found) ? 'ollama' : 'dev') };
  const bare = explicit.find((d) => ex(d));
  return bare ? { dir: bare, source: 'env' } : { dir: '', source: 'default' };
}

function which(names) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const n of names) {
    for (const d of dirs) {
      const p = path.join(d, n);
      if (exists(p)) return p;
    }
  }
  return '';
}

// pip / pipx 常把脚本放在 Python 用户目录，扫一层版本目录即可，不做深度遍历。
function pythonBins(name) {
  const roots = [
    process.env.APPDATA && path.join(process.env.APPDATA, 'Python'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Python')
  ].filter(Boolean);
  const out = [];
  for (const root of roots) {
    let dirs = [];
    try { dirs = fs.readdirSync(root); } catch (_) { continue; }
    for (const d of dirs) out.push(path.join(root, d, 'Scripts', name), path.join(root, d, name));
  }
  return out;
}

function createLocalServices(opts) {
  const { app, ipcMain, getToken, getWorkdir, defs: customDefs } = opts || {};
  const children = new Map();   // id -> { child, startedAt }
  const logDir = path.join(app.getPath('userData'), 'logs');
  try { fs.mkdirSync(logDir, { recursive: true }); } catch (_) {}
  const logPath = (id) => path.join(logDir, 'svc-' + id + '.log');
  // Windows：detached 进程没有控制台，服务再拉子进程（如 Ollama 的 llama-server）会新开可见黑窗。
  // 改为「GUI 子系统启动器」：用 Electron 以 RUN_AS_NODE 运行一段启动脚本，脚本 detached 脱离
  // Electron 作业对象，再以 windowsHide 拉起服务——服务获得隐藏控制台，子进程全部继承隐藏，
  // 全程无黑窗；服务独立于 PolyChat 存活，退出码写回文件供进度/失败提示使用。
  const isWin = process.platform === 'win32';
  const launcherPath = path.join(logDir, 'service-launcher.js');
  const LAUNCHER_SRC = `'use strict';
const fs = require('fs');
const { spawn } = require('child_process');
let spec;
try { spec = JSON.parse(process.env.POLYCHAT_LAUNCH_SPEC || ''); } catch (e) { process.exit(2); }
if (!spec || !spec.exe) process.exit(2);
const env = Object.assign({}, process.env, spec.env || {});
delete env.POLYCHAT_LAUNCH_SPEC;
delete env.ELECTRON_RUN_AS_NODE;
let fd = -1;
try { fd = fs.openSync(spec.log, 'a'); } catch (_) {}
let child;
function q(s) { return '"' + String(s).replace(/"/g, '""') + '"'; }
try {
  const isCmd = process.platform === 'win32' && /\\.(cmd|bat)$/i.test(spec.exe);
  let file = spec.exe, argv = spec.args || [];
  if (isCmd) {
    // .cmd/.bat 不能直接 spawn：交给 cmd /d /s /c call 执行，参数逐个加引号，仍保持 windowsHide。
    // 用 call + 不额外包整行引号，避免 cmd 在含空格路径上把首尾引号剥错。
    const line = 'call ' + [q(spec.exe)].concat(argv.map(q)).join(' ');
    file = process.env.ComSpec || 'cmd.exe';
    argv = ['/d', '/s', '/c', line];
  }
  child = spawn(file, argv, {
    cwd: spec.cwd || undefined, env, windowsHide: true,
    windowsVerbatimArguments: isCmd,
    stdio: ['ignore', fd >= 0 ? fd : 'ignore', fd >= 0 ? fd : 'ignore']
  });
} catch (e) {
  try { fs.appendFileSync(spec.log, 'spawn error: ' + (e.message || e) + '\\n'); } catch (_) {}
  try { fs.writeFileSync(spec.exitFile, 'error'); } catch (_) {}
  process.exit(1);
}
if (fd >= 0) { try { fs.closeSync(fd); } catch (_) {} }
let done = false;
function finish(code) {
  if (done) return;
  done = true;
  try { fs.writeFileSync(spec.exitFile, String(code)); } catch (_) {}
  process.exit(0);
}
child.on('error', (e) => {
  try { fs.appendFileSync(spec.log, 'spawn error: ' + (e.message || e) + '\\n'); } catch (_) {}
  finish('error');
});
child.on('exit', (code, sig) => finish(code == null ? (sig ? 'signal ' + sig : '?') : code));
`;
  function ensureLauncher() {
    try {
      if (!exists(launcherPath) || fs.readFileSync(launcherPath, 'utf8') !== LAUNCHER_SRC) fs.writeFileSync(launcherPath, LAUNCHER_SRC);
      return launcherPath;
    } catch (_) { return ''; }
  }
  function cleanExitFiles(id) {
    try {
      for (const f of fs.readdirSync(logDir)) {
        if (f.startsWith('svc-' + id + '-') && f.endsWith('.exit')) { try { fs.unlinkSync(path.join(logDir, f)); } catch (_) {} }
      }
    } catch (_) {}
  }
  const exitFileFor = (id) => path.join(logDir, 'svc-' + id + '-' + Date.now() + '.exit');

  const configFile = path.join(app.getPath('userData'), 'local-services.json');
  let cfgCache = { key: '', val: { services: {}, error: '' } };
  function readConfig() {
    let st;
    try { st = fs.statSync(configFile); } catch (e) {
      if (e && e.code === 'ENOENT') return { services: {}, error: '' };
      return { services: {}, error: '配置文件不可读，已用默认值：' + (e.message || e) };
    }
    const key = st.mtimeMs + ':' + st.size;
    if (cfgCache.key === key) return cfgCache.val;
    let val;
    try {
      const j = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      const svc = j && typeof j === 'object' && j.services && typeof j.services === 'object' ? j.services : {};
      val = { services: svc, error: '' };
    } catch (e) {
      val = { services: {}, error: '配置文件无法解析，已用默认值：' + (e.message || e) };
    }
    cfgCache = { key, val };
    return val;
  }
  function loadConfigDoc() {
    try {
      const j = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      if (j && typeof j === 'object') {
        if (!j.services || typeof j.services !== 'object') j.services = {};
        return j;
      }
    } catch (_) {}
    return { version: 1, services: {} };
  }
  function writeConfigDoc(doc) {
    doc.version = 1;
    if (!doc.services || typeof doc.services !== 'object') doc.services = {};
    if (!Object.keys(doc.services).length) delete doc.services;
    try { fs.mkdirSync(path.dirname(configFile), { recursive: true }); } catch (_) {}
    const tmp = configFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n');
    fs.renameSync(tmp, configFile);
    cfgCache = { key: '', val: { services: {}, error: '' } };
  }
  function ensureConfigFile() {
    if (exists(configFile)) return;
    try { writeConfigDoc({ version: 1, services: {} }); } catch (_) {}
  }
  function setServiceConfig(id, patch) {
    const s = svcOf(String(id));
    if (!s) return { ok: false, error: '未知服务：' + id };
    patch = patch || {};
    const doc = loadConfigDoc();
    const cur = (doc.services[s.id] && typeof doc.services[s.id] === 'object') ? doc.services[s.id] : {};
    if ('exe' in patch) {
      if (!patch.exe) delete cur.exe;
      else {
        const p = path.resolve(String(patch.exe));
        let isFile = false;
        try { isFile = fs.statSync(p).isFile(); } catch (_) {}
        if (!isFile) return { ok: false, error: '程序文件不存在：' + p };
        if (!/\.(exe|cmd|bat)$/i.test(p)) return { ok: false, error: '请选择 .exe / .cmd / .bat 程序' };
        cur.exe = p;
      }
    }
    if ('port' in patch) {
      if (patch.port == null || patch.port === '') delete cur.port;
      else {
        if (!['ollama', 'opencode', 'open-webui', 'strata'].includes(s.id)) return { ok: false, error: s.name + ' 暂不支持端口覆盖' };
        const n = Number(patch.port);
        if (!Number.isInteger(n) || n < 1 || n > 65535) return { ok: false, error: '端口需为 1–65535' };
        cur.port = n;
      }
    }
    if ('modelsDir' in patch) {
      if (patch.modelsDir == null || patch.modelsDir === '') delete cur.modelsDir;
      else if (s.id !== 'ollama' && s.id !== 'strata') return { ok: false, error: '只有 Ollama / Strata 支持模型目录' };
      else cur.modelsDir = String(patch.modelsDir).trim();
    }
    if ('context' in patch) {
      if (patch.context == null || patch.context === '') delete cur.context;
      else if (s.id !== 'ollama' && s.id !== 'strata') return { ok: false, error: s.name + ' 暂不支持上下文设置' };
      else {
        const n = svcCtxValue(patch.context);
        if (!SVC_CTX_CHOICES.includes(n)) return { ok: false, error: '上下文需为 8K/16K/32K/64K/128K/256K/512K' };
        cur.context = n;
      }
    }
    if (Object.keys(cur).length) doc.services[s.id] = cur; else delete doc.services[s.id];
    try { writeConfigDoc(doc); } catch (e) { return { ok: false, error: '保存配置失败：' + (e.message || e) }; }
    return { ok: true, path: configFile };
  }
  function resetServiceConfig(id) {
    const s = svcOf(String(id));
    if (!s) return { ok: false, error: '未知服务：' + id };
    const doc = loadConfigDoc();
    delete doc.services[s.id];
    try { writeConfigDoc(doc); } catch (e) { return { ok: false, error: '保存配置失败：' + (e.message || e) }; }
    return { ok: true, path: configFile };
  }

  function modelsDir() {
    const home = process.env.USERPROFILE || process.env.HOME || '';
    const local = process.env.LOCALAPPDATA || '';
    const work = getWorkdir ? getWorkdir() : '';
    const packaged = !!(app && app.isPackaged);
    return detectOllamaModelsDir({
      explicit: [process.env.POLYCHAT_MODELS_DIR, process.env.OLLAMA_MODELS],
      standard: [
        home && path.join(home, '.ollama', 'models'),
        local && path.join(local, 'Ollama', 'models')
      ],
      dev: packaged ? [] : [
        path.join(__dirname, 'models', 'ollama'),
        work && path.join(work, 'polychat', 'models', 'ollama'),
        work && path.join(work, 'models', 'ollama')
      ]
    });
  }
  function envToken() { try { return String((getToken && getToken()) || ''); } catch (_) { return ''; } }
  function workdir() { try { return (getWorkdir && getWorkdir()) || process.cwd(); } catch (_) { return process.cwd(); } }

  function defaultDefs() {
    const appData = process.env.APPDATA || '';
    const localAppData = process.env.LOCALAPPDATA || '';
    const home = process.env.USERPROFILE || process.env.HOME || '';
    const programFiles = process.env.ProgramFiles || process.env['ProgramFiles'] || '';
    const cfg = readConfig();
    const cfgError = cfg.error || '';
    const ent = (id) => (cfg.services[id] && typeof cfg.services[id] === 'object' ? cfg.services[id] : {});
    const cfgExe = (id) => { const v = ent(id).exe; return typeof v === 'string' && v.trim() ? v.trim() : ''; };
    const cfgPort = (id, fallback) => {
      const n = Number(ent(id).port);
      return Number.isInteger(n) && n > 0 && n < 65536 ? n : fallback;
    };
    const overrides = (id, keys) => keys.filter((k) => ent(id)[k] != null && ent(id)[k] !== '');
    const ollamaPort = cfgPort('ollama', 11434);
    const ollamaCtxCfg = svcCtxValue(ent('ollama').context);
    const ollamaCtx = SVC_CTX_CHOICES.includes(ollamaCtxCfg) ? ollamaCtxCfg : 0;   // 0 = 跟随 Ollama 默认
    const opencodePort = cfgPort('opencode', 41730);
    const webuiPort = cfgPort('open-webui', 3000);
    const strataPort = cfgPort('strata', 8080);
    const strataCtxCfg = svcCtxValue(ent('strata').context);
    const strataCtx = SVC_CTX_CHOICES.includes(strataCtxCfg) ? strataCtxCfg : 8192;
    const strataMdCfg = ent('strata').modelsDir;
    const strataMd = (process.env.POLYCHAT_STRATA_MODEL || '') || (typeof strataMdCfg === 'string' ? strataMdCfg.trim() : '');
    const mdCfg = typeof ent('ollama').modelsDir === 'string' ? ent('ollama').modelsDir.trim() : '';
    const found = modelsDir();
    const md = mdCfg || found.dir;
    const mdSource = mdCfg ? 'config' : found.source;
    const token = envToken();
    const def = (o) => Object.assign(o, { config_error: cfgError, cfg: ent(o.id) });
    return [
      def({
        id: 'ollama', name: 'Ollama', desc: '本地模型 · ' + ollamaPort + (ollamaCtx ? ' · ' + svcCtxLabel(ollamaCtx) : ''), port: ollamaPort,
        url: 'http://127.0.0.1:' + ollamaPort, web: false, bulk: true, images: ['ollama.exe'],
        exe: () => [process.env.POLYCHAT_OLLAMA_EXE, cfgExe('ollama'),
          path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe'),
          programFiles && path.join(programFiles, 'Ollama', 'ollama.exe')].filter(Boolean),
        bins: ['ollama.exe', 'ollama'],
        args: ['serve'],
        env: () => Object.assign(md ? { OLLAMA_MODELS: md } : {},
          ollamaCtx ? { OLLAMA_CONTEXT_LENGTH: String(ollamaCtx) } : {},
          ollamaPort !== 11434 ? { OLLAMA_HOST: '127.0.0.1:' + ollamaPort } : {}),
        modelsDirResolved: md, modelsSource: mdSource,
        overrides: overrides('ollama', ['exe', 'port', 'modelsDir', 'context']),
        cwd: () => workdir()
      }),
      def({
        id: 'opencode', name: 'OpenCode', desc: 'Web 工作台 · ' + opencodePort, port: opencodePort,
        url: 'http://127.0.0.1:' + opencodePort, web: true, bulk: true, images: ['opencode.exe'],
        exe: () => [process.env.POLYCHAT_OPENCODE_EXE, cfgExe('opencode'),
          path.join(appData, 'npm', 'node_modules', 'opencode-ai', 'bin', 'opencode.exe'),
          path.join(home, '.bun', 'bin', 'opencode.exe'),
          path.join(home, '.opencode', 'bin', 'opencode.exe'),
          path.join(localAppData, 'pnpm', 'opencode.exe')].filter(Boolean),
        bins: ['opencode.exe', 'opencode'],
        args: ['web', '--port', String(opencodePort), '--hostname', '127.0.0.1'],
        env: () => (token ? { POLYCHAT_TOKEN: token } : {}),
        overrides: overrides('opencode', ['exe', 'port']),
        cwd: () => workdir()
      }),
      def({
        id: 'hermes', name: 'Hermes', desc: 'Agent 面板 · 9119', port: 9119,
        url: 'http://127.0.0.1:9119', web: true, bulk: true, images: ['hermes.exe', 'python.exe', 'pythonw.exe'],
        exe: () => [process.env.POLYCHAT_HERMES_EXE, cfgExe('hermes'),
          path.join(home, '.local', 'bin', 'hermes.exe')].concat(pythonBins('hermes.exe')).filter(Boolean),
        bins: ['hermes.exe', 'hermes'],
        args: ['dashboard', '--no-open'],
        env: () => (token ? { POLYCHAT_TOKEN: token } : {}),
        overrides: overrides('hermes', ['exe']),
        cwd: () => workdir()
      }),
      def({
        id: 'strata', name: 'Strata', desc: 'Qwen4 · ' + strataPort + ' · ' + svcCtxLabel(strataCtx) + ' · 与 Ollama 互斥', port: strataPort,
        url: 'http://127.0.0.1:' + strataPort + '/v1', web: false, bulk: false,
        // Qwen4 首次启动要校验/加载 22GB，官方说明为几十秒到数分钟：给足 8 分钟再判超时。
        startTimeout: 8 * 60 * 1000,
        images: ['strata-q4-lite.exe', 'strata.exe', 'python.exe', 'pythonw.exe'],
        exe: () => [process.env.POLYCHAT_STRATA_EXE, cfgExe('strata'),
          path.join(localAppData, 'Strata', 'terminal', 'current', 'bin', 'strata.cmd'),
          path.join(localAppData, 'Strata', 'terminal', 'current', 'bin', 'strata.exe')].filter(Boolean),
        bins: ['strata.cmd', 'strata.exe', 'strata'],
        args: () => (strataMd ? ['launch', '--model-path', strataMd, '--custom-label', 'Qwen4-Compact',
          '--data-dir', strataMd, '--context', String(strataCtx), '--vision', 'off', '--kv', 'int8',
          '--parallel', '1', '--mtp', 'off', '--tune', 'skip', '--access', 'local',
          '--no-api-key', '--port', String(strataPort), '--yes', '--no-tui'] : []),
        overrides: overrides('strata', ['exe', 'port', 'modelsDir', 'context']),
        preflight: () => {
          if (!strataMd) return '未配置 Strata 模型目录：点该行「配置」选择 Qwen4 模型目录';
          try { if (!fs.statSync(strataMd).isDirectory()) return 'Strata 模型目录不是文件夹：' + strataMd; } catch (_) { return 'Strata 模型目录不存在：' + strataMd; }
          return '';
        },
        cwd: () => workdir()
      }),
      def({
        id: 'open-webui', name: 'Open WebUI', desc: 'Ollama 图形界面 · ' + webuiPort + '（可选）', port: webuiPort,
        url: 'http://127.0.0.1:' + webuiPort, web: true, bulk: false, images: ['open-webui.exe', 'python.exe', 'pythonw.exe'],
        exe: () => [process.env.POLYCHAT_OPENWEBUI_EXE, cfgExe('open-webui'),
          path.join(localAppData, 'open-webui-venv', 'Scripts', 'open-webui.exe'),
          path.join(home, '.local', 'bin', 'open-webui.exe')].concat(pythonBins('open-webui.exe')).filter(Boolean),
        bins: ['open-webui.exe', 'open-webui'],
        args: ['serve', '--host', '127.0.0.1', '--port', String(webuiPort)],
        env: () => ({
          OLLAMA_BASE_URL: 'http://127.0.0.1:' + ollamaPort,
          RAG_EMBEDDING_ENGINE: 'ollama',
          RAG_EMBEDDING_MODEL: 'nomic-embed-text',
          RAG_OLLAMA_BASE_URL: 'http://127.0.0.1:' + ollamaPort,
          RAG_EMBEDDING_MODEL_AUTO_UPDATE: 'false',
          ENABLE_RAG_WEB_SEARCH: 'false',
          OFFLINE_MODE: 'true',
          HF_HUB_OFFLINE: '1',
          ENABLE_OPENAI_API: 'true',
          OPENAI_API_BASE_URLS: 'http://127.0.0.1:17322/v1;http://127.0.0.1:' + strataPort + '/v1',
          OPENAI_API_KEYS: token ? token + ';local' : ';local',
          WEBUI_URL: 'http://127.0.0.1:' + webuiPort,
          WEBUI_AUTH: 'false',
          DATA_DIR: path.join(localAppData, 'open-webui-data')
        }),
        overrides: overrides('open-webui', ['exe', 'port']),
        cwd: () => localAppData
      })
    ];
  }
  const defs = () => (typeof customDefs === 'function' ? customDefs() : customDefs) || defaultDefs();
  const svcOf = (id) => defs().find((s) => s.id === id) || null;
  const envExe = (id) => 'POLYCHAT_' + String(id).replace(/[^A-Za-z0-9]/g, '').toUpperCase() + '_EXE';

  function findExe(s) {
    const list = (typeof s.exe === 'function' ? s.exe() : s.exe) || [];
    for (const p of list) if (exists(p)) return p;
    const w = which(s.bins || []);
    return w || '';
  }
  function portOpen(port) {
    return new Promise((resolve) => {
      const c = net.connect({ host: '127.0.0.1', port });
      let done = false;
      const end = (v) => { if (done) return; done = true; try { c.destroy(); } catch (_) {} resolve(v); };
      c.setTimeout(450);
      c.once('connect', () => end(true));
      c.once('timeout', () => end(false));
      c.once('error', () => end(false));
    });
  }
  function netstatPids(ports) {
    if (process.platform !== 'win32') return Promise.resolve(new Map());
    return new Promise((resolve) => {
      execFile('netstat', ['-ano'], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
        const map = new Map();
        if (err || !stdout) return resolve(map);
        for (const line of String(stdout).split(/\r?\n/)) {
          const m = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)/i);
          if (!m) continue;
          const port = Number(m[1]);
          if (ports.includes(port) && !map.has(port)) map.set(port, Number(m[2]));
        }
        resolve(map);
      });
    });
  }
  function alive(rec) {
    try { return !!rec && !!rec.child && rec.child.exitCode === null && !rec.child.killed; } catch (_) { return false; }
  }
  function readTail(file, max) {
    try {
      const sz = fs.statSync(file).size;
      const start = Math.max(0, sz - (max || 32768));
      const buf = Buffer.alloc(sz - start);
      const fd = fs.openSync(file, 'r');
      try { fs.readSync(fd, buf, 0, buf.length, start); } finally { fs.closeSync(fd); }
      return buf.toString('utf8');
    } catch (_) { return ''; }
  }
  /* 启动进度：进程已拉起 → 日志关键标记 → 端口监听。进度用于 UI 百分比条。 */
  const trackers = new Map();   // id -> { progress, phase, startedAt, done, error }
  const START_TIMEOUT = 90000;
  async function trackStart(id, rec) {
    const t = trackers.get(id);
    while (t && children.get(id) === rec && !t.done) {
      await sleep(400);
      if (children.get(id) !== rec) break;
      const s = svcOf(id);
      if (!s) break;
      const elapsed = Date.now() - t.startedAt;
      if (await portOpen(s.port)) { t.progress = 100; t.phase = '就绪'; t.done = true; break; }
      const lg = readTail(logPath(id), 32768);
      let marker = 0;
      if (/Listening on 127\.0\.0\.1:\d+|model list cache hydration complete/i.test(lg)) marker = 82;
      if (/Web interface:/i.test(lg)) marker = 90;
      if (/HERMES_DASHBOARD_READY|Strata is serving/i.test(lg)) marker = 92;
      if (/Uvicorn running|Application startup complete/i.test(lg)) marker = 92;
      const timed = Math.min(70, 8 + Math.floor(elapsed / 300) * 2);
      t.progress = Math.max(t.progress, marker, timed);
      t.phase = t.progress >= 70 ? '等待端口就绪' : '正在启动';
      if (rec.helper) {
        if (t.exitFile && exists(t.exitFile)) {
          let code = '';
          try { code = String(fs.readFileSync(t.exitFile, 'utf8')).trim().split(/\s+/)[0]; } catch (_) {}
          t.error = '进程已退出（code ' + (code || '?') + '），查看日志';
          t.phase = '已退出'; t.done = true; break;
        }
      } else if (!alive(rec)) {
        t.error = '进程已退出，查看日志'; t.phase = '已退出'; t.done = true; break;
      }
      const limit = Number(t.timeout) > 0 ? Number(t.timeout) : START_TIMEOUT;
      if (elapsed > limit) { t.error = '启动超时（' + Math.round(limit / 1000) + 's），查看日志'; t.phase = '启动超时'; t.done = true; break; }
    }
  }

  function imageOf(pid) {
    if (!pid || process.platform !== 'win32') return '';
    return new Promise((resolve) => {
      execFile('tasklist', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 4000 }, (err, stdout) => {
        if (err || !stdout) return resolve('');
        const m = String(stdout).match(/^"([^"]+)"/);
        resolve(m ? m[1].toLowerCase() : '');
      });
    });
  }
  async function one(s) {
    const portOpenNow = await portOpen(s.port);
    const rec = children.get(s.id);
    const managed = alive(rec) && !rec.helper;
    // 经隐藏启动器托管时，服务进程可能是其子进程（如 Hermes 的 python）；启动器活着即视为“本服务”。
    const owned = managed || !!(rec && rec.helper && alive(rec));
    let pid = managed ? rec.child.pid : 0;
    if (portOpenNow && !pid) {
      const pids = await netstatPids([s.port]);
      pid = pids.get(s.port) || 0;
    }
    // 端口被别的程序占用时不冒充本服务；停止也不误杀外部进程。
    const hasImages = Array.isArray(s.images) && s.images.length > 0;
    let image = '';
    if (portOpenNow && !owned && hasImages && pid) image = await imageOf(pid);
    const match = !!(image && hasImages && s.images.some((n) => String(n).toLowerCase() === image));
    const foreign = !!(portOpenNow && !owned && match === false && image);
    const unknown = !!(portOpenNow && !owned && hasImages && !image);
    const running = portOpenNow && (owned || !hasImages || match);
    const exe = findExe(s);
    const tr = trackers.get(s.id);
    const starting = !running && !!tr && !tr.done;
    return {
      id: s.id, name: s.name, desc: s.desc, port: s.port, url: s.url,
      web: s.web !== false, bulk: s.bulk !== false,
      installed: !!exe, path: exe,
      running, port_open: portOpenNow, foreign, conflict: foreign || unknown,
      starting,
      progress: starting ? (tr.progress || 5) : (running ? 100 : 0),
      phase: starting ? (tr.phase || '正在启动') : '',
      start_error: (!running && tr && tr.done && tr.error) ? tr.error : '',
      pid, managed, image, log_path: logPath(s.id),
      overrides: Array.isArray(s.overrides) ? s.overrides : [],
      config_error: s.config_error || '',
      config: s.cfg ? { exe: s.cfg.exe || '', port: s.cfg.port || '', modelsDir: s.cfg.modelsDir || '', context: s.cfg.context || '' } : {},
      models_dir: s.modelsDirResolved || '',
      models_source: s.modelsSource || '',
      preflight_error: s.preflight ? (s.preflight() || '') : '',
      syncable: s.id === 'opencode' || s.id === 'hermes',
      token_state: (s.id === 'opencode' || s.id === 'hermes')
        ? clientToken.state(s.id, clientToken.clientFile(s.id), envToken()) : ''
    };
  }
  async function statusAll() { return Promise.all(defs().map(one)); }

  function appendLog(id, text) {
    try { fs.appendFileSync(logPath(id), '[' + new Date().toISOString() + '] ' + text + '\n'); } catch (_) {}
  }
  async function start(id) {
    const s = svcOf(String(id));
    if (!s) return { ok: false, error: '未知服务：' + id };
    const cur = await one(s);
    if (cur.running) return { ok: true, already: true, status: cur };
    if (cur.starting) return { ok: true, already: true, starting: true, progress: cur.progress, phase: cur.phase, status: cur };
    if (cur.port_open) return { ok: false, error: '端口 ' + s.port + ' 被 ' + (cur.image || '其他程序') + ' 占用（PID ' + cur.pid + '），不是 ' + s.name + '，未启动' };
    const exe = findExe(s);
    if (!exe) return { ok: false, error: '未找到 ' + s.name + '：请先安装，或设置环境变量 ' + envExe(s.id) + ' 指向可执行文件' };
    const pre = s.preflight ? s.preflight() : '';
    if (pre) return { ok: false, error: pre };
    const args = typeof s.args === 'function' ? s.args() : (s.args || []);
    const p = logPath(s.id);
    const header = '[' + new Date().toISOString() + '] ' + exe + ' ' + args.join(' ') + '\n';
    const helper = isWin;
    let child, exitFile = '';
    try {
      if (helper) {
        cleanExitFiles(s.id);
        exitFile = exitFileFor(s.id);
        try { fs.writeFileSync(p, header); } catch (_) {}
        const spec = {
          exe, args, env: s.env ? s.env() : {},
          cwd: s.cwd ? s.cwd() : undefined, log: p, exitFile
        };
        const launcher = ensureLauncher();
        if (!launcher) return { ok: false, error: '无法创建隐藏启动器：' + launcherPath };
        child = spawn(process.execPath, [launcher], {
          env: Object.assign({}, process.env, {
            ELECTRON_RUN_AS_NODE: '1',
            POLYCHAT_LAUNCH_SPEC: JSON.stringify(spec)
          }),
          windowsHide: true, detached: true, stdio: 'ignore'
        });
      } else {
        let fd = -1;
        try { fd = fs.openSync(p, 'w'); fs.writeSync(fd, header); } catch (_) {}
        try {
          child = spawn(exe, args, {
            cwd: s.cwd ? s.cwd() : undefined,
            env: Object.assign({}, process.env, s.env ? s.env() : {}),
            windowsHide: true, detached: true,
            stdio: ['ignore', fd >= 0 ? fd : 'ignore', fd >= 0 ? fd : 'ignore']
          });
        } finally {
          if (fd >= 0) { try { fs.closeSync(fd); } catch (_) {} }
        }
      }
    } catch (e) {
      return { ok: false, error: '启动失败：' + (e.message || e) };
    }
    const rec = { child, startedAt: Date.now(), helper };
    children.set(s.id, rec);
    child.on('error', (e) => {
      appendLog(s.id, 'spawn error: ' + (e.message || e));
      const tr = trackers.get(s.id);
      if (tr && !tr.done) { tr.done = true; tr.error = '启动器失败：' + (e.message || e); tr.phase = '启动失败'; }
    });
    child.on('exit', (code, sig) => {
      if (rec.helper) {
        // 启动器与服务工作周期一致：它退出意味着服务已结束，读取退出码补一条失败提示。
        const tr = trackers.get(s.id);
        if (tr && !tr.done) {
          let ex = '';
          try { ex = String(fs.readFileSync(exitFile, 'utf8')).trim(); } catch (_) {}
          tr.done = true; tr.phase = '已退出';
          tr.error = '进程已退出（code ' + (ex || code || '?') + '），查看日志';
        }
        return;
      }
      children.delete(s.id);
      const tr = trackers.get(s.id);
      if (tr && !tr.done) { tr.done = true; tr.error = '进程已退出（code ' + code + (sig ? '，signal ' + sig : '') + '），查看日志'; tr.phase = '已退出'; }
      appendLog(s.id, 'exit code=' + code + (sig ? ' signal=' + sig : ''));
    });
    child.unref();
    trackers.set(s.id, { progress: 5, phase: '已拉起进程', startedAt: rec.startedAt, done: false, error: '', exitFile, timeout: Number(s.startTimeout) || 0 });
    trackStart(s.id, rec);
    // 立即返回，UI 用 600ms 轮询显示进度条；不阻塞按钮等待端口。
    const st = await one(s);
    const running = st.running;
    return {
      ok: true, pid: st.pid || (helper ? 0 : child.pid),
      running, starting: !running, progress: running ? 100 : 5,
      phase: running ? '就绪' : '已拉起进程', status: st
    };
  }
  function killImages(images) {
    if (process.platform !== 'win32') return Promise.resolve();
    return Promise.all(images.map((image) => new Promise((resolve) => {
      execFile('taskkill', ['/IM', image, '/T', '/F'], { windowsHide: true, timeout: 8000 }, () => resolve());
    })));
  }
  function killTree(pid) {
    return new Promise((resolve) => {
      if (process.platform === 'win32') {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 8000 }, () => resolve());
      } else {
        try { process.kill(pid, 'SIGTERM'); } catch (_) {}
        setTimeout(resolve, 800);
      }
    });
  }
  async function stop(id) {
    const s = svcOf(String(id));
    if (!s) return { ok: false, error: '未知服务：' + id };
    const rec = children.get(s.id);
    // 启动器与服务工作周期一致，优先整树结束启动器；启动器已退出再按端口找服务。
    let pid = (rec && alive(rec)) ? rec.child.pid : 0;
    let fromNetstat = false;
    if (!pid) {
      const pids = await netstatPids([s.port]);
      pid = pids.get(s.port) || 0;
      fromNetstat = !!pid;
    }
    if (pid && fromNetstat && !alive(rec)) {
      const cur = await one(s);
      if (cur.conflict) return { ok: false, error: '端口 ' + s.port + ' 被 ' + (cur.image || '其他程序') + ' 占用（PID ' + pid + '），不是 ' + s.name + '，未执行停止' };
    }
    const images = ollamaStopImages(findExe(s));
    const stopFamily = () => images.length ? killImages(images) : Promise.resolve();
    if (images.length) await killImages(images.slice(0, 1));
    if (pid) await killTree(pid);
    if (images.length > 1) await killImages(images.slice(1));
    children.delete(s.id);
    trackers.delete(s.id);
    cleanExitFiles(s.id);
    let running = true;
    let nudged = false;
    for (let i = 0; i < 24 && running; i++) {
      running = await portOpen(s.port);
      if (running && images.length && !nudged && i >= 2) { nudged = true; await stopFamily(); }
      if (running) await sleep(250);
    }
    cleanExitFiles(s.id);
    const status = await one(s);
    if (running) return { ok: false, error: '停止后端口仍在监听', pid, running: true, status };
    return { ok: true, pid, running: false, status };
  }
  function syncToken(id) {
    if (id !== 'opencode' && id !== 'hermes') return { ok: false, error: '该服务不需要同步令牌：' + id };
    return clientToken.sync(id, clientToken.clientFile(id), envToken());
  }
  function logs(id, lines) {
    const s = svcOf(String(id));
    if (!s) return { ok: false, error: '未知服务：' + id };
    const p = logPath(s.id);
    let text = '';
    try {
      const sz = fs.statSync(p).size;
      const start = Math.max(0, sz - 64 * 1024);
      const buf = Buffer.alloc(sz - start);
      const fd = fs.openSync(p, 'r');
      try { fs.readSync(fd, buf, 0, buf.length, start); } finally { fs.closeSync(fd); }
      text = buf.toString('utf8');
    } catch (_) { text = ''; }
    const n = Math.max(20, Math.min(400, Number(lines) || 120));
    return { ok: true, path: p, text: text ? text.split(/\r?\n/).slice(-n).join('\n') : '（暂无日志）' };
  }

  const HELP = {
    ollama: ['Ollama 未安装或未找到', '默认安装位置：%LOCALAPPDATA%\\Programs\\Ollama\\ollama.exe。装好后点「选择程序」指向 ollama.exe；便携版也可设置 POLYCHAT_OLLAMA_EXE。'],
    opencode: ['OpenCode 未安装或未找到', '用 npm / bun 全局安装后，点「选择程序」指向 opencode.exe；或确保 opencode 在 PATH 中。也可设置 POLYCHAT_OPENCODE_EXE。'],
    hermes: ['Hermes 未安装或未找到', 'pip / pipx 安装后通常位于 %USERPROFILE%\\.local\\bin 或 Python Scripts 目录。点「选择程序」定位 hermes.exe；也可设置 POLYCHAT_HERMES_EXE。'],
    'open-webui': ['Open WebUI 未安装或未找到', '通常位于 Python 虚拟环境的 Scripts 目录。点「选择程序」定位 open-webui.exe；也可设置 POLYCHAT_OPENWEBUI_EXE。'],
    strata: ['Strata 未安装或未找到', '默认在 %LOCALAPPDATA%\\Strata\\terminal\\current\\bin\\strata.cmd。点「选择程序」定位，并在配置里选择 Qwen4 模型目录；也可设置 POLYCHAT_STRATA_EXE / POLYCHAT_STRATA_MODEL。']
  };
  if (ipcMain) {
    ipcMain.handle('svc-status', async () => ({ ok: true, data: await statusAll() }));
    ipcMain.handle('svc-start', (e, id) => start(id));
    ipcMain.handle('svc-stop', (e, id) => stop(id));
    ipcMain.handle('svc-logs', (e, arg) => logs(arg && arg.id, arg && arg.lines));
    ipcMain.handle('svc-sync-token', (e, id) => syncToken(id));
    ipcMain.handle('svc-set-config', (e, patch) => setServiceConfig(patch && patch.id, patch || {}));
    ipcMain.handle('svc-reset-config', (e, id) => resetServiceConfig(id));
    ipcMain.handle('svc-pick-exe', async (e, id) => {
      const s = svcOf(String(id));
      if (!s) return { ok: false, error: '未知服务：' + id };
      let dialog, win = null;
      try { const el = require('electron'); dialog = el.dialog; win = el.BrowserWindow.getFocusedWindow(); } catch (_) {}
      if (!dialog) return { ok: false, error: '当前环境不支持文件选择' };
      const opts = {
        title: '选择 ' + s.name + ' 程序',
        properties: ['openFile'],
        filters: [{ name: '程序', extensions: ['exe', 'cmd', 'bat'] }, { name: '所有文件', extensions: ['*'] }]
      };
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      return { ok: true, path: r.canceled ? '' : (r.filePaths[0] || '') };
    });
    ipcMain.handle('svc-pick-dir', async (e, id) => {
      const s = svcOf(String(id));
      if (!s) return { ok: false, error: '未知服务：' + id };
      let dialog, win = null;
      try { const el = require('electron'); dialog = el.dialog; win = el.BrowserWindow.getFocusedWindow(); } catch (_) {}
      if (!dialog) return { ok: false, error: '当前环境不支持目录选择' };
      const opts = { title: '选择 ' + s.name + ' 模型目录', properties: ['openDirectory', 'createDirectory'] };
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      return { ok: true, path: r.canceled ? '' : (r.filePaths[0] || '') };
    });
    ipcMain.handle('svc-open-config', async () => {
      try {
        ensureConfigFile();
        const shell = require('electron').shell;
        const err = await shell.openPath(configFile);
        return err ? { ok: false, error: err } : { ok: true, path: configFile };
      } catch (e) { return { ok: false, error: e.message || String(e) }; }
    });
    ipcMain.handle('svc-help', async (e, id) => {
      const s = svcOf(String(id));
      if (!s) return { ok: false, error: '未知服务：' + id };
      const h = HELP[s.id] || [s.name + ' 未找到', '安装后点「选择程序」指向可执行文件。'];
      try {
        const el = require('electron');
        const win = el.BrowserWindow.getFocusedWindow();
        const opts = { type: 'info', title: h[0], message: h[0], detail: h[1], buttons: ['知道了'] };
        if (win) await el.dialog.showMessageBox(win, opts); else await el.dialog.showMessageBox(opts);
        return { ok: true };
      } catch (e) { return { ok: false, error: e.message || String(e) }; }
    });
  }
  return { statusAll, start, stop, logs, syncToken, setServiceConfig, resetServiceConfig, configPath: configFile };
}

module.exports = { createLocalServices, ollamaStopImages, detectOllamaModelsDir, dirHasModels };
