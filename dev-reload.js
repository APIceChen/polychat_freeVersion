/* 聚言 PolyChat — 开发热刷新（仅源码运行）
   目标：改代码后不用关窗口再跑 Bat。
   - 保存 src/**（渲染层 JS/CSS/HTML/图标）→ 自动重载窗口；档案、历史、站点登录会话都保留
   - 保存 main.js / preload.js / src/memory-policy.js / package.json → 只提示，Ctrl+Shift+R 整机重启
   - 快捷键：Ctrl+R 或 F5 重载；Ctrl+Shift+R 重启；Ctrl+Shift+I 开发者工具
   - 问答进行中不自动重载，避免打断生成；手动快捷键仍然立即执行
   - 关闭：源码启动前设置 POLYCHAT_DEV_WATCH=0
   主进程模块，不随安装包分发；main.js 中仅在 !app.isPackaged 时 require。 */
'use strict';

const fs = require('fs');
const path = require('path');

const RELOAD_EXTS = new Set(['.js', '.html', '.css', '.json', '.svg', '.png', '.jpg', '.jpeg', '.ico', '.woff', '.woff2']);
const MAIN_FILES = ['main.js', 'preload.js', 'package.json', 'src/memory-policy.js'];

function createDevReload({ app, root, getWin, isEnabled, log = (...a) => console.log('[dev]', ...a) }) {
  const mainFiles = new Set(MAIN_FILES.map((f) => path.join(root, f).toLowerCase()));
  const rootFiles = ['main.js', 'preload.js', 'package.json'];
  let timer = null;
  let pendingReload = null;
  let pendingRestart = null;
  let busyRetry = null;
  let mainHintAt = 0;
  let started = false;
  const closers = [];
  // 开发版是否处于启用状态：用户版视图、游客、安装包都由主进程实时判定。
  const enabled = () => (typeof isEnabled === 'function' ? !!isEnabled() : true);

  const liveWin = () => {
    const w = getWin && getWin();
    return w && !w.isDestroyed() ? w : null;
  };

  function toastInPage(text, kind) {
    const w = liveWin();
    if (!w) return;
    const js = `(()=>{try{if(typeof window.toast==='function')window.toast(${JSON.stringify(text)},${JSON.stringify(kind || 'ok')});}catch(_){}})()`;
    try { w.webContents.executeJavaScript(js, true).catch(() => {}); } catch (_) {}
  }

  function doReload(reason) {
    const w = liveWin();
    if (!w) return;
    try {
      w.webContents.reload();
      w.webContents.once('did-finish-load', () => {
        toastInPage('已热刷新 · ' + reason, 'ok');
        log('reload', reason);
      });
    } catch (e) { log('reload failed:', e.message); }
  }

  function doRestart(reason) {
    log('restart', reason);
    try { toastInPage('正在重启…', 'warn'); } catch (_) {}
    setTimeout(() => {
      try { app.relaunch(); } catch (e) { log('relaunch failed:', e.message); }
      app.exit(0);
    }, 120);
  }

  /* 自动重载：页面加载中或问答进行中时延后，避免打断 */
  function autoReload(reason) {
    if (!enabled()) return;
    const w = liveWin();
    if (!w) return;
    if (w.webContents.isLoading()) { busyRetry = setTimeout(() => autoReload(reason), 500); return; }
    w.webContents.executeJavaScript('!!(window.PolyChatDebug&&PolyChatDebug.isBusy&&PolyChatDebug.isBusy())', true)
      .then((busy) => {
        if (busy) {
          if (!busyRetry) busyRetry = setTimeout(() => { busyRetry = null; autoReload(reason); }, 2000);
          return;
        }
        if (!enabled()) return;
        doReload(reason);
      })
      .catch(() => { if (enabled()) doReload(reason); });
  }

  function schedule(rel, isMain) {
    if (!enabled()) return;
    if (isMain) pendingRestart = rel;
    else pendingReload = rel || 'src';
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!enabled()) { pendingRestart = pendingReload = null; return; }
      const mainRel = pendingRestart;
      const srcRel = pendingReload;
      pendingRestart = pendingReload = null;
      if (mainRel) {
        const now = Date.now();
        if (now - mainHintAt > 3000) {
          mainHintAt = now;
          toastInPage('主进程代码已更改（' + mainRel + '）· Ctrl+Shift+R 重启', 'warn');
          log('main changed:', mainRel, '-> Ctrl+Shift+R');
        }
        return;
      }
      if (srcRel) autoReload(srcRel);
    }, 260);
  }

  function classify(filePath) {
    if (!filePath) return;
    const abs = path.resolve(root, filePath);
    const rel = path.relative(root, abs).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..')) return;
    const base = path.basename(rel);
    if (base.startsWith('.') || /(?:^|\/)(?:\.pc-run|node_modules|models|dist|test|docs|shots)(?:\/|$)/.test(rel)) return;
    if (/\.(?:tmp|swp|log)$/i.test(base) || base.includes('.tmp')) return;
    if (mainFiles.has(abs.toLowerCase())) { schedule(rel, true); return; }
    if (rel.startsWith('src/') && RELOAD_EXTS.has(path.extname(rel).toLowerCase())) schedule(rel, false);
  }

  /* ---- 文件监听：优先递归 fs.watch，失败时降级为轮询 ---- */
  function watchDir(dir) {
    try {
      const w = fs.watch(dir, { recursive: true }, (ev, fn) => {
        if (!fn) return;
        classify(path.join('src', String(fn)));
      });
      w.on('error', () => { try { w.close(); } catch (_) {} log('watch error, fallback to polling'); startPolling(); });
      closers.push(() => { try { w.close(); } catch (_) {} });
      return true;
    } catch (e) {
      log('fs.watch unsupported:', e.message);
      return false;
    }
  }

  /* 轮询兜底：只扫 src 下的文本/样式/脚本与根入口文件，不碰 node_modules/models */
  function walk(dir, out) {
    let list = [];
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const d of list) {
      if (d.name.startsWith('.') || d.name === 'node_modules' || d.name === 'models' || d.name === 'dist') continue;
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p, out);
      else if (RELOAD_EXTS.has(path.extname(d.name).toLowerCase())) out.push(p);
    }
  }

  function startPolling() {
    const snap = new Map();
    const scan = () => {
      const files = [];
      walk(path.join(root, 'src'), files);
      rootFiles.forEach((f) => files.push(path.join(root, f)));
      const seen = new Set();
      for (const f of files) {
        seen.add(f);
        let st = null;
        try { st = fs.statSync(f); } catch (_) { continue; }
        const sig = st.mtimeMs + ':' + st.size;
        const prev = snap.get(f);
        snap.set(f, sig);
        if (prev !== undefined && prev !== sig) classify(f);
      }
      for (const f of [...snap.keys()]) if (!seen.has(f)) { snap.delete(f); classify(f); }
    };
    scan();
    const t = setInterval(scan, 900);
    closers.push(() => clearInterval(t));
  }

  /* ---- 快捷键 ---- */
  function attachKeys(wc, isGuest) {
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' && input.type !== 'rawKeyDown') return;
      // 开发版关闭（用户版视图/游客/安装包）时不拦截、不响应任何开发快捷键。
      if (!enabled()) return;
      const ctrl = input.control;
      const shift = input.shift;
      const alt = input.alt;
      const key = String(input.key || '').toLowerCase();
      if (process.env.POLYCHAT_DEV_KEYS === '1') log('key', input.type, JSON.stringify({ key: input.key, code: input.code, control: input.control, shift: input.shift, alt: input.alt }));
      const isReload = key === 'f5' || (ctrl && !shift && !alt && key === 'r');
      const isRestart = ctrl && shift && !alt && key === 'r';
      const isDevTools = ctrl && shift && !alt && key === 'i';
      if (isReload) {
        event.preventDefault();
        if (busyRetry) { clearTimeout(busyRetry); busyRetry = null; }
        doReload('快捷键');
      } else if (isRestart) {
        event.preventDefault();
        doRestart('快捷键');
      } else if (isDevTools) {
        event.preventDefault();
        try {
          if (isGuest) wc.openDevTools({ mode: 'detach' });
          else {
            const w = liveWin();
            if (!w) return;
            if (w.webContents.isDevToolsOpened()) w.webContents.closeDevTools();
            else w.webContents.openDevTools({ mode: 'detach' });
          }
        } catch (_) {}
      }
    });
  }

  function installWindow(w) {
    if (!w || w.isDestroyed()) return;
    attachKeys(w.webContents, false);
    w.webContents.on('did-attach-webview', (e, guest) => attachKeys(guest, true));
  }

  function start() {
    if (started) return;
    started = true;
    if (process.env.POLYCHAT_DEV_WATCH === '0') { log('watcher disabled by POLYCHAT_DEV_WATCH=0'); return; }
    const ok = watchDir(path.join(root, 'src'));
    for (const f of rootFiles) {
      try {
        const w = fs.watch(path.join(root, f), () => classify(f));
        closers.push(() => { try { w.close(); } catch (_) {} });
      } catch (_) {}
    }
    if (!ok) startPolling();
    log('热刷新已启用：保存 src/* 自动重载；Ctrl+R / F5 重载，Ctrl+Shift+R 重启，Ctrl+Shift+I 开发者工具');
  }

  function dispose() {
    closers.splice(0).forEach((fn) => { try { fn(); } catch (_) {} });
    if (timer) clearTimeout(timer);
    if (busyRetry) clearTimeout(busyRetry);
  }

  return { start, installWindow, dispose, reloadNow: () => doReload('快捷键'), restartNow: () => doRestart('快捷键'), sendTestKey: (key, modifiers = []) => { const w = liveWin(); if (!w) return false; const ev = { type: 'keyDown', keyCode: key, modifiers }; w.webContents.sendInputEvent(ev); w.webContents.sendInputEvent({ ...ev, type: 'keyUp' }); return true; } };
}

module.exports = { createDevReload };