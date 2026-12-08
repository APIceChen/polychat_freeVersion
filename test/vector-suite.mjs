// 向量化可用性自动化流水线（本地/CI 均可）
//   node test/vector-suite.mjs
//   或 npm run test:vector
//
// 流程：每个 UI/索引用例使用独立 Electron profile，顺序执行 43/36/37/39/41/44/45；
//       向量链路与“每轮时机”通过后再执行 40（本地游客 OAuth 绑定）；最后执行 42（自建故障实例）。
//       所有发送均为 demo/mock，不触碰主实例数据。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = path.resolve('.');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const TMP = path.join(ROOT, 'test', '.tmp-vector-suite');
const PORT = Number(process.env.VECTOR_CDP_PORT || 9380);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => console.log('\n=== ' + s + ' ===');
let child = null, currentProfile = '';

function clean(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) {} }
async function startApp(profile) {
  clean(profile);
  fs.mkdirSync(profile, { recursive: true });
  currentProfile = profile;
  child = spawn(ELECTRON, ['.', '--user-data-dir=' + profile, '--remote-debugging-port=' + PORT], { cwd: ROOT, stdio: 'ignore' });
  for (let i = 0; i < 40; i++) {
    try { const t = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json(); if (t.some((x) => x.type === 'page' && x.url.includes('index.html'))) return; } catch (_) {}
    await sleep(500);
  }
  throw new Error('Electron/CDP 启动超时（' + PORT + '）');
}
async function stopApp() {
  if (!child) return;
  try { child.kill(); } catch (_) {}
  try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) {}
  child = null;
  await sleep(1200);
}
function runTest(file, timeout = 900000) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'test', file)], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { CDP_PORT: String(PORT) }),
    stdio: 'inherit',
    timeout
  });
  if (r.error) console.log('[suite] ' + file + ' 运行错误：' + r.error.message);
  return r.status === 0;
}

const suites = [
  'cdp-test43-vector-lifecycle.mjs',
  'cdp-test36-memory-tools.mjs',
  'cdp-test37-memory-vector.mjs',
  'cdp-test39-json-vector-fallback.mjs',
  'cdp-test41-memory-bench.mjs',
  'cdp-test44-vector-timing.mjs',
  'cdp-test45-memory-optin.mjs',
  'cdp-test40-account-isolation.mjs'
];
const results = [];
try {
  clean(TMP);
  for (const f of suites) {
    const profile = path.join(TMP, f.replace(/\.mjs$/, ''));
    log('启动独立 profile: ' + profile);
    await startApp(profile);
    log('运行 ' + f);
    results.push({ file: f, ok: runTest(f) });
    await stopApp();
    clean(profile);
  }

  log('运行 cdp-test42-fault-injection.mjs（自建故障实例）');
  const r42 = spawnSync(process.execPath, [path.join(ROOT, 'test', 'cdp-test42-fault-injection.mjs')], { cwd: ROOT, stdio: 'inherit', timeout: 600000 });
  results.push({ file: 'cdp-test42-fault-injection.mjs', ok: r42.status === 0 });
} catch (e) {
  console.error('[suite] 失败：' + (e && e.message ? e.message : e));
  results.push({ file: 'suite', ok: false });
} finally {
  await stopApp();
  clean(TMP);
}

log('向量化测试汇总');
for (const r of results) console.log((r.ok ? 'PASS' : 'FAIL') + ' | ' + r.file);
const bad = results.filter((r) => !r.ok).length;
console.log('\n==== vector-suite: ' + (results.length - bad) + '/' + results.length + ' suites passed ====');
process.exit(bad ? 1 : 0);
