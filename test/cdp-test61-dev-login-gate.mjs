// 套件 61（开发版登录/视图门禁）：开发版 = 源码运行 + 已登录 + 当前开发视图。
// 游客、切回用户版、退出登录后：开发视图/开发工具/原始 HTML/快捷键全部停止；
// 登录并切到开发版后恢复。快捷键经 dev-test-key → sendInputEvent → before-input-event 实测。
// 不发起真实 OAuth：账号弹层内的登录态用 UI 模拟；打开弹层会触发一次真实 oauthStatus，
// 因此模拟登录都在弹层加载完成之后进行。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const PORT = Number(process.env.CDP_PORT || 9337);
const PROFILE = path.resolve('test/.tmp-61');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child = null;
let ws = null, mid = 0; const pending = new Map();

const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++mid;
  pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result));
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 220));
  return r.result.value;
};
const tryEval = async (expr) => { try { return await ev(expr); } catch (_) { return undefined; } };
const waitFor = async (expr, ms = 30000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await tryEval(expr)) return true; await sleep(300); }
  return false;
};

async function connectCDP() {
  let page = null;
  for (let i = 0; i < 40 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {}
    if (!page) await sleep(500);
  }
  if (!page) throw new Error('找不到 PolyChat 页面 target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onclose = () => { const ps = [...pending.values()]; pending.clear(); ps.forEach((fn) => fn({ error: { message: 'WS_CLOSED' } })); };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  await send('Runtime.enable'); await send('Page.enable');
}

function killTree() {
  try { if (child && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) {}
  try {
    const out = spawnSync('netstat', ['-ano'], { encoding: 'utf8' }).stdout || '';
    const line = out.split('\n').find((l) => l.includes('127.0.0.1:' + PORT) && l.includes('LISTENING'));
    if (line) { const pid = line.trim().split(/\s+/).pop(); if (pid && pid !== '0') spawnSync('taskkill', ['/PID', pid, '/T', '/F'], { stdio: 'ignore' }); }
  } catch (_) {}
}

let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };

async function keyAndWaitNoReload(marker) {
  await ev(`window.__gateMarker=${JSON.stringify(marker)};true`);
  await ev(`window.polychat.devTestKey('F5')`);
  await sleep(1400);
  return ev('window.__gateMarker');
}
async function simulateLogin() {
  await ev(`accountLinked=true;paintIdentity({linked:true,name:'测试用户',sub:'u-test'});store.set('acctMode','dev');applyAcctMode();true`);
  await sleep(500);
  await ev(`accountLinked=true;applyAcctMode();true`);
  await sleep(300);
}
async function openAcct() {
  await ev(`document.querySelector('#acctBtn').click();true`);
  await sleep(1000); // 等 paintAccount 内的真实 oauthStatus 回包，避免覆盖模拟登录态
}

try {
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  fs.mkdirSync(PROFILE, { recursive: true });
  child = spawn(ELECTRON, ['.', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + PORT], {
    cwd: ROOT,
    env: { ...process.env, POLYCHAT_DEV_TEST: '1' },
    stdio: 'ignore'
  });
  child.on('exit', () => {});
  await connectCDP();
  check('开发版构建启动', await waitFor(`!!window.PolyChatDebug && !!document.querySelector('#acctBtn')`));
  await sleep(1200);

  // 1) 游客：有开发版构建，但没有开发视图
  await ev(`store.set('acctMode','dev');localStorage.setItem('pc.acctMode','"dev"');true`);
  await openAcct();
  const guest = JSON.parse(await ev(`(()=>{const scr=document.querySelector('#acctScrim'),mode=document.querySelector('#acctMode'),card=document.querySelector('#acctCardDevTools'),path=document.querySelector('#acctPath');return JSON.stringify({view:scr.dataset.acctMode,modeHidden:mode.hidden,modeShown:getComputedStyle(mode).display!=='none',cardHidden:card.hidden,pathShown:getComputedStyle(path).display!=='none'})})()`));
  check('游客强制用户视图：无切换器/开发工具/诊断字段', guest.view === 'user' && guest.modeHidden && !guest.modeShown && guest.cardHidden && !guest.pathShown, JSON.stringify(guest));
  await ev(`document.querySelector('#acctClose').click();true`);
  const guestKey = await keyAndWaitNoReload('guest');
  check('游客快捷键不生效', guestKey === 'guest', 'marker=' + guestKey);

  await ev(`document.querySelector('#aboutBtn').click();true`);
  await sleep(600);
  const guestAbout = JSON.parse(await ev(`(()=>{const rows=[...document.querySelectorAll('.about-dev')];return JSON.stringify({shown:rows.filter(x=>!x.hidden).length,total:rows.length})})()`));
  check('游客关于页不显示开发信息', guestAbout.shown === 0, JSON.stringify(guestAbout));
  await ev(`document.querySelector('#aboutClose').click();true`);
  await sleep(200);

  // 2) 登录 + 开发版（弹层已加载完再模拟，避免被真实 oauthStatus 覆盖）
  await openAcct();
  await simulateLogin();
  const dev = JSON.parse(await ev(`(()=>{const scr=document.querySelector('#acctScrim'),mode=document.querySelector('#acctMode'),card=document.querySelector('#acctCardDevTools'),path=document.querySelector('#acctPath');return JSON.stringify({view:scr.dataset.acctMode,modeShown:getComputedStyle(mode).display!=='none',cardHidden:card.hidden,pathShown:getComputedStyle(path).display!=='none'})})()`));
  check('登录后开发视图可用', dev.view === 'dev' && dev.modeShown && !dev.cardHidden && dev.pathShown, JSON.stringify(dev));

  // 3) 切回用户版：快捷键立即停止
  await ev(`document.querySelector('#acctMode [data-acctmode="user"]').click();true`);
  await sleep(400);
  const userView = JSON.parse(await ev(`(()=>{const scr=document.querySelector('#acctScrim'),mode=document.querySelector('#acctMode'),card=document.querySelector('#acctCardDevTools'),path=document.querySelector('#acctPath');return JSON.stringify({view:scr.dataset.acctMode,modeShown:getComputedStyle(mode).display!=='none',cardShown:getComputedStyle(card).display!=='none',pathShown:getComputedStyle(path).display!=='none'})})()`));
  check('切到用户版后开发区隐藏', userView.view === 'user' && userView.modeShown && !userView.cardShown && !userView.pathShown, JSON.stringify(userView));
  await ev(`document.querySelector('#acctClose').click();true`);
  const userKey = await keyAndWaitNoReload('userview');
  check('用户版视图下快捷键不生效', userKey === 'userview', 'marker=' + userKey);

  // 4) 重新登录并保持开发版：F5 生效（重载会丢失模拟登录，用持久化的 acctMode+重新模拟恢复）
  await simulateLogin();
  await ev(`window.__gateMarker='dev';true`);
  await ev(`window.polychat.devTestKey('F5')`);
  const devReloaded = await waitFor('typeof window.__gateMarker === "undefined"', 12000);
  check('开发视图下 F5 生效', devReloaded);
  await waitFor(`!!window.PolyChatDebug && !!document.querySelector('#acctBtn')`, 20000);
  await sleep(800);

  // 5) 退出登录：即使原本处于开发版也强制回收
  await simulateLogin();
  await ev(`accountLinked=false;paintIdentity({linked:false});applyAcctMode();true`);
  await sleep(400);
  await openAcct(); // 真实 oauthStatus 也是游客，保持一致
  const logout = JSON.parse(await ev(`(()=>{const scr=document.querySelector('#acctScrim'),mode=document.querySelector('#acctMode'),card=document.querySelector('#acctCardDevTools');return JSON.stringify({view:scr.dataset.acctMode,modeHidden:mode.hidden,cardHidden:card.hidden})})()`));
  check('退出登录立即回收开发视图', logout.view === 'user' && logout.modeHidden && logout.cardHidden, JSON.stringify(logout));
  await ev(`document.querySelector('#acctClose').click();true`);
  const afterLogoutKey = await keyAndWaitNoReload('logout');
  check('退出登录后快捷键不生效', afterLogoutKey === 'logout', 'marker=' + afterLogoutKey);

  console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
} catch (e) {
  console.log('ERROR | ' + (e && e.message));
  fail++;
  console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
} finally {
  try { ws && ws.close(); } catch (_) {}
  killTree();
  await sleep(500);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}