// Harness/CDP 闭环跑测：自动拉起源码版 Electron（隔离 profile + 9222），顺序跑套件，结束杀进程。
// 用法：node test/run-cdp.mjs [套件文件名...]（默认 23/26/28）
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electron = require('electron');
const PORT = Number(process.env.CDP_PORT || 9222);
const profile = path.join(root, 'test', '.tmp-cdp-profile');
const appLog = path.join(root, 'test', '.tmp-cdp-app.log');
const suites = process.argv.slice(2);
if (!suites.length) suites.push('cdp-test23-hx-protocol-phases.mjs', 'cdp-test26-hx-ctx-budget.mjs', 'cdp-test28-protocol-resilience.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function cdpUp() { try { const r = await fetch('http://127.0.0.1:' + PORT + '/json/version', { signal: AbortSignal.timeout(800) }); return r.ok; } catch (_) { return false; } }
function killTree(pid) {
  if (!pid) return;
  try { if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); else process.kill(-pid, 'SIGKILL'); } catch (_) {}
}
// test22 会自行重启 Electron，runner 的 child.pid 已失效；收尾按端口找监听者再杀，避免残留 9222
function pidsOnPort(port) {
  if (process.platform !== 'win32') return [];
  const r = spawnSync('netstat', ['-ano'], { encoding: 'utf8', windowsHide: true });
  const out = (r.stdout || '').split(/\r?\n/);
  const re = new RegExp(':' + port + '\\s+\\S+\\s+LISTENING\\s+(\\d+)');
  const pids = new Set();
  for (const line of out) { const m = line.match(re); if (m) pids.add(Number(m[1])); }
  return [...pids];
}
function killPort(port) { pidsOnPort(port).forEach(killTree); }
async function main() {
  if (await cdpUp()) { console.error('CDP ' + PORT + ' 已被占用：先退出正在调试的 PolyChat，保证跑测隔离'); process.exit(2); }
  if (!fs.existsSync(electron)) { console.error('找不到 Electron：' + electron); process.exit(2); }
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  // 实盘登录态：只复制豆包分区里鉴权相关的小目录（不含 Cache），测试后随 profile 清理
  const seed = process.env.CDP_SEED_PARTITION;
  if (seed) {
    const dst = path.join(profile, 'Partitions', 'doubao');
    fs.mkdirSync(dst, { recursive: true });
    for (const d of ['Network', 'Local Storage', 'Session Storage', 'IndexedDB', 'WebStorage']) {
      const src = path.join(seed, d);
      if (!fs.existsSync(src)) continue;
      try { fs.cpSync(src, path.join(dst, d), { recursive: true }); } catch (e) { console.log('seed skip ' + d + ': ' + e.code); }
    }
  }
  const logFd = fs.openSync(appLog, 'w');
  const child = spawn(electron, ['.', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, '--no-first-run'], {
    cwd: root,
    env: { ...process.env, POLYCHAT_DEV_WATCH: '0', POLYCHAT_TEST_NO_VAULT: '1' },
    stdio: ['ignore', logFd, logFd],
    windowsHide: true
  });
  let exiting = false;
  const cleanup = () => { if (exiting) return; exiting = true; killTree(child.pid); killPort(PORT); try { fs.closeSync(logFd); } catch (_) {} if (seed) { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (_) {} } };
  process.on('SIGINT', () => { cleanup(); process.exit(130); });
  process.on('exit', cleanup);

  const t0 = Date.now();
  let up = false;
  while (Date.now() - t0 < 90000) {
    if (child.exitCode != null) break;
    if (await cdpUp()) { up = true; break; }
    await sleep(800);
  }
  if (!up) {
    console.error('Electron/CDP 未就绪（' + PORT + '）。日志尾部：');
    try { console.error(fs.readFileSync(appLog, 'utf8').split('\n').slice(-30).join('\n')); } catch (_) {}
    cleanup();
    process.exit(2);
  }
  console.log('CDP ready on ' + PORT + ' · profile=' + profile);

  let failed = 0;
  for (const s of suites) {
    const file = path.isAbsolute(s) ? s : path.join(root, 'test', s);
    if (!fs.existsSync(file)) { console.log('SKIP missing ' + s); failed++; continue; }
    console.log('\n===== ' + s + ' =====');
    const code = await new Promise((res) => {
      const p = spawn(process.execPath, [file], { cwd: root, stdio: 'inherit', env: { ...process.env, CDP_PORT: String(PORT) } });
      p.on('exit', (c) => res(c == null ? 1 : c));
    });
    if (code !== 0) failed++;
  }
  cleanup();
  await sleep(500);
  console.log('\nCDP 闭环结束：' + (suites.length - failed) + '/' + suites.length + ' 套件通过');
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(2); });
