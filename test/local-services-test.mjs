// 本机生态服务管理（local-services.js）单元自检：不启动真实 Ollama/OpenCode/Hermes。
// 用临时 Node 进程模拟端口与日志，验证 status/start/already/stop/logs/未安装/未知 id/启动进度/启动失败。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import pkg from '../local-services.js';

const { createLocalServices } = pkg;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 18999;
const OUT = 19000;   // 备用端口（避免冲突时换一个）
const SLOW = 19001;  // 延迟 2s 才监听的慢服务
const CRASH = 19002; // 启动即退出的服务
const CMD = 19003;   // .cmd 启动器（路径含空格，验证 cmd /d /s /c 引号）
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-svc-'));
const cmdDir = path.join(dir, 'cmd dir');
fs.mkdirSync(cmdDir, { recursive: true });
fs.writeFileSync(path.join(cmdDir, 'server.cjs'), `require('http').createServer((q,s)=>s.end('cmd')).listen(${CMD},'127.0.0.1');console.log('cmd ready')`);
const cmdPath = path.join(cmdDir, 'run me.cmd');
fs.writeFileSync(cmdPath, `@echo off\r\necho ARGS:%*\r\n"${process.execPath}" "%~dp0server.cjs"\r\n`);
let pass = 0, fail = 0;
const check = (name, ok, extra) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (extra ? ' | ' + extra : '')); };

const handlers = {};
const ipcMain = { handle: (n, f) => { handlers[n] = f; } };
const app = { getPath: () => dir };
const defs = [
  {
    id: 'fake', name: 'Fake', desc: 'test · ' + PORT, port: PORT, url: 'http://127.0.0.1:' + PORT,
    web: true, bulk: true, exe: () => [process.execPath],
    args: ['-e', `console.log('fake ready');require('http').createServer((q,s)=>s.end('ok')).listen(${PORT},'127.0.0.1')`],
    env: () => ({ FAKE_TOKEN: 'x' }), cwd: () => dir
  },
  {
    id: 'slow', name: 'Slow', desc: 'slow boot · ' + SLOW, port: SLOW, url: 'http://127.0.0.1:' + SLOW,
    web: true, bulk: true, exe: () => [process.execPath],
    args: ['-e', `console.log('booting');setTimeout(()=>console.log('Web interface: http://127.0.0.1:${SLOW}'),1200);setTimeout(()=>require('http').createServer((q,s)=>s.end('slow')).listen(${SLOW},'127.0.0.1'),2000)`],
    env: () => ({}), cwd: () => dir
  },
  {
    id: 'crash', name: 'Crash', desc: 'exits immediately', port: CRASH, url: '',
    web: false, bulk: true, exe: () => [process.execPath],
    args: ['-e', 'console.log("will exit");process.exit(1)'], env: () => ({}), cwd: () => dir
  },
  {
    id: 'cmdfake', name: 'CmdFake', desc: 'cmd launcher · ' + CMD, port: CMD, url: 'http://127.0.0.1:' + CMD,
    web: false, bulk: false, exe: () => [cmdPath], args: ['a b', '--port', String(CMD)], images: [], env: () => ({}), cwd: () => cmdDir
  },
  {
    id: 'missing', name: 'Missing', desc: 'not installed', port: OUT, url: '',
    exe: () => [path.join(dir, 'nope.exe')], args: [], env: () => ({}), cwd: () => dir
  },
  {
    id: 'foreign', name: 'Foreign', desc: 'port conflict', port: OUT, url: '',
    images: ['definitely-not-node.exe'],
    exe: () => [process.execPath], args: [], env: () => ({}), cwd: () => dir
  }
];
const svc = createLocalServices({ app, ipcMain, getToken: () => 'tok', getWorkdir: () => dir, defs });

const get = (url) => new Promise((resolve) => {
  const req = http.get(url, (res) => { let s = ''; res.on('data', (d) => s += d); res.on('end', () => resolve(s)); });
  req.on('error', () => resolve(''));
  req.setTimeout(1500, () => { req.destroy(); resolve(''); });
});
async function waitFor(fn, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(250);
  }
  return null;
}
const statusOf = async (id) => (await svc.statusAll()).find((s) => s.id === id);

try {
  check('IPC 已注册', ['svc-status', 'svc-start', 'svc-stop', 'svc-logs'].every((n) => typeof handlers[n] === 'function'));

  let list = await svc.statusAll();
  const fake0 = list.find((s) => s.id === 'fake');
  const miss0 = list.find((s) => s.id === 'missing');
  check('初始状态：已安装但未运行', fake0.installed === true && fake0.running === false && !fake0.pid, JSON.stringify(fake0));
  check('未安装服务被识别', miss0.installed === false && miss0.running === false);

  // 启动立即返回（不等端口），随后状态轮询进入 running。
  const r1 = await svc.start('fake');
  const fake1 = await waitFor(async () => { const s = await statusOf('fake'); return s.running ? s : null; }, 8000);
  check('启动立即返回，端口随后就绪', r1.ok === true && !!fake1 && (await get('http://127.0.0.1:' + PORT)) === 'ok',
    JSON.stringify({ pid: r1.pid, firstRunning: r1.running, progress: r1.progress }));

  const r2 = await svc.start('fake');
  check('重复启动返回 already', r2.ok === true && r2.already === true);

  list = await svc.statusAll();
  const fake2 = list.find((s) => s.id === 'fake');
  check('状态：运行中 + 端口 pid', fake2.running === true && fake2.pid === fake1.pid, JSON.stringify({ pid: fake2.pid, running: fake2.running }));

  const lg = svc.logs('fake', 50);
  check('日志读回启动命令与输出', lg.ok === true && /fake ready/.test(lg.text) && lg.path.includes('svc-fake.log'), lg.text.split('\n').slice(0, 2).join(' / '));

  // 慢启动：后台静默启动 + 进度百分比 + 可取消（再次 start 返回 already）。
  const s0 = await svc.start('slow');
  const slow0 = await statusOf('slow');
  check('慢服务：启动立即返回 starting 状态', s0.ok === true && slow0.starting === true && slow0.running === false && slow0.progress >= 5 && slow0.progress < 100,
    JSON.stringify({ starting: slow0.starting, progress: slow0.progress, phase: slow0.phase }));
  const again = await svc.start('slow');
  check('启动中重复启动 → already/starting（不重复拉起）', again.ok === true && again.already === true && again.starting === true);
  await sleep(1000);
  const slow1 = await statusOf('slow');
  check('进度随时间推进', slow1.starting === true && slow1.progress > slow0.progress, JSON.stringify({ before: slow0.progress, after: slow1.progress, phase: slow1.phase }));
  const slowRun = await waitFor(async () => { const s = await statusOf('slow'); return s.running ? s : null; }, 12000);
  check('慢服务最终 running 且进度 100', !!slowRun && slowRun.progress === 100 && (await get('http://127.0.0.1:' + SLOW)) === 'slow',
    JSON.stringify({ running: slowRun && slowRun.running, progress: slowRun && slowRun.progress }));

  // 启动后立即退出的进程：应暴露 start_error，而不是一直“未启动”。
  const cr = await svc.start('crash');
  const crashSt = await waitFor(async () => { const s = await statusOf('crash'); return s.start_error ? s : null; }, 6000);
  check('进程退出 → start_error（启动失败）', cr.ok === true && !!crashSt && /进程已退出/.test(crashSt.start_error) && crashSt.running === false,
    crashSt && crashSt.start_error);

  // .cmd 服务：路径含空格，经隐藏启动器交给 cmd 执行；启动/停止整树。
  const c0 = await svc.start('cmdfake');
  const cmdRun = await waitFor(async () => { const s = await statusOf('cmdfake'); return s.running ? s : null; }, 8000);
  check('.cmd 启动器（含空格路径）可启动', c0.ok === true && !!cmdRun && (await get('http://127.0.0.1:' + CMD)) === 'cmd',
    JSON.stringify({ pid: c0.pid, error: c0.error, running: cmdRun && cmdRun.running }));
  const cmdLog = svc.logs('cmdfake', 50).text || '';
  check('.cmd 参数含空格仍完整传入', /ARGS:.*a b.*--port/.test(cmdLog), cmdLog.trim().slice(-120));
  const c1 = await svc.stop('cmdfake');
  await sleep(400);
  check('.cmd 停止后端口关闭', c1.ok === true && (await get('http://127.0.0.1:' + CMD)) === '');

  const bad = await svc.start('missing');
  check('未安装 → 结构化错误（含安装/环境变量提示）', bad.ok === false && /未找到/.test(bad.error) && /POLYCHAT_MISSING_EXE/.test(bad.error), bad.error);

  const unk = await svc.start('nope');
  check('未知 id 被拒绝', unk.ok === false && /未知服务/.test(unk.error));

  const s1 = await svc.stop('fake');
  await sleep(300);
  check('停止后端口关闭', s1.ok === true && s1.running === false && (await get('http://127.0.0.1:' + PORT)) === '', JSON.stringify({ running: s1.running }));
  const s2 = await svc.stop('fake');
  check('重复停止幂等', s2.ok === true && s2.running === false);

  // 外部程序占用端口：不冒充运行、不误杀
  const ext = spawn(process.execPath, ['-e', `require('http').createServer((q,s)=>s.end('ext')).listen(${OUT},'127.0.0.1')`], { stdio: 'ignore', windowsHide: true });
  await sleep(1200);
  const fst = (await svc.statusAll()).find((s) => s.id === 'foreign');
  check('外部占用端口 → conflict 且不算运行', fst.conflict === true && fst.running === false && fst.pid > 0, JSON.stringify({ conflict: fst.conflict, running: fst.running, image: fst.image }));
  const fstop = await svc.stop('foreign');
  check('停止外部占用服务被拒绝', fstop.ok === false && /占用/.test(fstop.error), fstop.error);
  check('外部进程未被误杀', (await get('http://127.0.0.1:' + OUT)) === 'ext');
  try { spawnSync('taskkill', ['/PID', String(ext.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) {}
} catch (e) {
  fail++;
  console.log('FAIL | 套件异常 | ' + (e && e.message));
} finally {
  try { await svc.stop('fake'); } catch (_) {}
  try { await svc.stop('slow'); } catch (_) {}
  try { await svc.stop('crash'); } catch (_) {}
  try { await svc.stop('cmdfake'); } catch (_) {}
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
