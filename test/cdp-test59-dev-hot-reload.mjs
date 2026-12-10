// 套件 59（开发热刷新）：源码运行时自动监听 src 变化并重载；F5 / Ctrl+R 手动重载；
// Ctrl+Shift+R 整机重启；主进程文件改动只提示不自动重启。
// 快捷键通过 dev-test-key 桥送进 webContents.sendInputEvent，走与真实键盘相同的
// before-input-event 链路（仅 POLYCHAT_DEV_TEST=1 时存在该 IPC）。
// 测试自行 spawn 独立 Electron 实例与 profile；不触碰真实档案，不使用真实站点。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const PORT = Number(process.env.CDP_PORT || 9333);
const PROFILE = path.resolve('test/.tmp-59');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child = null;
let ws = null, mid = 0; const pending = new Map();

function killTree() {
  try { if (child && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) {}
  try {
    const out = spawnSync('netstat', ['-ano'], { encoding: 'utf8' }).stdout || '';
    const line = out.split('\n').find((l) => l.includes('127.0.0.1:' + PORT) && l.includes('LISTENING'));
    if (line) {
      const pid = line.trim().split(/\s+/).pop();
      if (pid && pid !== '0') spawnSync('taskkill', ['/PID', pid, '/T', '/F'], { stdio: 'ignore' });
    }
  } catch (_) {}
}

const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++mid;
  pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result));
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 220));
  return r.result.value;
};
const tryEval = async (expr) => { try { return await ev(expr); } catch (_) { return undefined; } };

async function findPage(maxWait = 30000, notId = null) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxWait) {
    try {
      const t = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json();
      const p = t.find((x) => x.type === 'page' && x.url.includes('index.html') && x.id !== notId);
      if (p) return p;
    } catch (_) {}
    await sleep(500);
  }
  return null;
}

async function connectCDP(maxWait = 30000, notId = null) {
  const page = await findPage(maxWait, notId);
  if (!page) throw new Error('找不到 PolyChat 页面 target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onclose = () => { const ps = [...pending.values()]; pending.clear(); ps.forEach((fn) => fn({ error: { message: 'WS_CLOSED' } })); };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  await send('Runtime.enable'); await send('Page.enable');
  return page;
}

async function waitReady(ms = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const ok = await tryEval('!!(window.PolyChatDebug && typeof PolyChatDebug.getHistory === "function")');
    if (ok) return true;
    await sleep(300);
  }
  return false;
}

async function pressKey(key, modifiers = []) {
  return ev(`window.polychat.devTestKey(${JSON.stringify(key)}, ${JSON.stringify(modifiers)})`);
}

// 重载会丢失 renderer 内的“模拟登录”，每次重载后重新开启开发视图。
async function enableDev() {
  await ev(`accountLinked=true;store.set('acctMode','dev');applyAcctMode();true`);
  await sleep(400);
  await ev(`accountLinked=true;applyAcctMode();true`);
  await sleep(250);
}

async function waitCleared(ms = 12000) {
  await waitReady(ms);
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await tryEval('window.__hotMarker');
    if (v === undefined) return true;
    await sleep(250);
  }
  return false;
}

let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };

try {
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  fs.mkdirSync(PROFILE, { recursive: true });
  child = spawn(ELECTRON, ['.', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + PORT], {
    cwd: ROOT,
    env: { ...process.env, POLYCHAT_DEV_DEBUG_PORT: String(PORT), POLYCHAT_DEV_TEST: '1' },
    stdio: 'ignore'
  });
  child.on('exit', () => {});
  const first = await connectCDP();
  check('测试实例启动并进入开发热刷新环境', await waitReady(), 'pid=' + (child && child.pid));
  check('快捷键测试桥可用', await ev(`typeof window.polychat.devTestKey === 'function'`));
  // 开发版快捷键要求：已登录 + 开发版视图；测试用登录态模拟开启，主进程按 devView 放行。
  await enableDev();
  check('开发视图已开启', await ev(`document.querySelector('#acctMode [data-acctmode="dev"]').classList.contains('on')`));

  // 1) F5 重载
  await ev('window.__hotMarker = "f5"; true');
  await pressKey('F5');
  check('F5 立即重载窗口', await waitCleared(), 'marker 已清除');
  await enableDev();

  // 2) Ctrl+R 重载
  await ev('window.__hotMarker = "ctrlr"; true');
  await pressKey('r', ['control']);
  check('Ctrl+R 立即重载窗口', await waitCleared(), 'marker 已清除');
  await enableDev();

  // 3) 保存 src 文件自动重载（只触碰 mtime，不改内容）
  await ev('window.__hotMarker = "watch"; true');
  const css = path.join(ROOT, 'src', 'styles.css');
  fs.utimesSync(css, new Date(), new Date());
  check('保存 src 文件自动热重载', await waitCleared(15000), 'watcher 生效');
  await enableDev();

  // 4) 主进程文件改动：只提示，不自动重启/重载
  await ev('window.__hotMarker = "main"; true');
  const mjs = path.join(ROOT, 'main.js');
  const later = new Date(Date.now() + 1000);
  fs.utimesSync(mjs, later, later);
  await sleep(1800);
  const hint = await tryEval(`(()=>{const t=[...document.querySelectorAll('.toast')].map(x=>x.innerText).join(' ');return JSON.stringify({hint:/Ctrl\\+Shift\\+R 重启/.test(t),marker:window.__hotMarker||null})})()`);
  const h = hint ? JSON.parse(hint) : {};
  check('主进程改动弹出重启提示且不打断当前页面', h.hint === true && h.marker === 'main', hint);

  // 5) Ctrl+Shift+R 整机重启：旧 target 关闭 → 新进程同端口回来
  await pressKey('r', ['control', 'shift']);
  const closed = await (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < 20000) {
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) return true;
      await sleep(300);
    }
    return false;
  })();
  check('Ctrl+Shift+R 触发进程退出', closed);
  try { ws && ws.close(); } catch (_) {}
  ws = null;
  await sleep(1200);
  const page2 = await connectCDP(40000, first.id);
  const ready2 = await waitReady(40000);
  check('重启后窗口恢复且为新页面实例', ready2 && !!page2 && page2.id !== first.id, 'page=' + (page2 && page2.id));

  console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
} catch (e) {
  console.log('ERROR | ' + (e && e.message));
  fail++;
  console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
} finally {
  try { ws && ws.close(); } catch (_) {}
  killTree();
  await sleep(600);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}