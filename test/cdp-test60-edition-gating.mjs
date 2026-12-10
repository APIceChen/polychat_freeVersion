// 套件 60（版本形态隔离）：用户版（POLYCHAT_EDITION=user，模拟安装包）不启用开发视图、
// 开发工具卡、复制原始 HTML 与开发调试面；即使档案里残留 acctMode=dev 也强制用户视图。
// 开发版侧由 59（热刷新）与 54/58（开发视图、渲染诊断）覆盖。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const PORT = Number(process.env.CDP_PORT || 9335);
const PROFILE = path.resolve('test/.tmp-60');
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
  if (r.exceptionDetails) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 220));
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

try {
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  fs.mkdirSync(PROFILE, { recursive: true });
  child = spawn(ELECTRON, ['.', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + PORT], {
    cwd: ROOT,
    env: { ...process.env, POLYCHAT_EDITION: 'user' },
    stdio: 'ignore'
  });
  child.on('exit', () => {});
  await connectCDP();
  const ready = await waitFor(`document.readyState==='complete' && !!document.querySelector('#acctBtn') && typeof toast==='function'`);
  check('用户版实例启动', ready);
  await sleep(1200);

  const info = await ev('window.polychat.appInfo()');
  check('主进程上报用户版形态', info && info.devEdition === false && info.packaged === false, JSON.stringify({ devEdition: info && info.devEdition, hotReload: info && info.hotReload }));
  check('开发调试面不挂载', (await ev('typeof window.PolyChatDebug')) === 'undefined');

  // 模拟旧档案里残留开发视图偏好
  await ev(`localStorage.setItem('pc.acctMode','"dev"');true`);
  await ev(`document.querySelector('#acctBtn').click();true`);
  await sleep(900);
  const acct = JSON.parse(await ev(`(()=>{const scr=document.querySelector('#acctScrim');const mode=document.querySelector('#acctMode');const hint=document.querySelector('#acctModeHint');const devCard=document.querySelector('#acctCardDevTools');const path=document.querySelector('#acctPath');return JSON.stringify({open:!scr.hidden,view:scr.dataset.acctMode,modeHidden:mode.hidden,hintHidden:hint.hidden,cardHidden:devCard.hidden,pathShown:getComputedStyle(path).display!=='none',modeShown:getComputedStyle(mode).display!=='none'})})()`));
  check('残留开发偏好被强制回用户视图', acct.open && acct.view === 'user', JSON.stringify(acct));
  check('用户版隐藏视图切换器与开发工具卡', acct.modeHidden && !acct.modeShown && acct.hintHidden && acct.cardHidden, JSON.stringify({ modeHidden: acct.modeHidden, modeShown: acct.modeShown, cardHidden: acct.cardHidden }));
  check('用户版隐藏本机路径等诊断字段', acct.pathShown === false);

  // 回复卡片右键不出现「复制站点原始 HTML」
  await ev(`renderRound({id:'edition60',ts:'10:00',prompt:'形态测试',replies:{demo:{status:'done',text:'hello',html:'<p>hello</p>'}}},false);true`);
  await sleep(500);
  await ev(`(()=>{const c=document.querySelector('.round[data-rid="edition60"] .rcard[data-pid="demo"]');const b=c.getBoundingClientRect();c.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:b.left+60,clientY:b.top+30}));return true})()`);
  await sleep(300);
  const menuText = await ev(`document.querySelector('#ctxMenu').innerText`);
  check('用户版右键无原始 HTML 诊断项', !/复制站点原始 HTML/.test(menuText) && /重试这条回复/.test(menuText), menuText.replace(/\n+/g, ' / ').slice(0, 120));
  await ev(`closeCtxMenu();document.querySelector('#acctClose').click();document.querySelector('.round[data-rid="edition60"]')?.remove();true`);

  // 关于页开发信息同样隐藏
  await ev(`document.querySelector('#aboutBtn').click();true`);
  await sleep(800);
  const about = JSON.parse(await ev(`(()=>{const rows=[...document.querySelectorAll('.about-dev')];return JSON.stringify({shown:rows.filter(x=>!x.hidden).length,total:rows.length,updateInput:!document.querySelector('#aboutFeed').hidden})})()`));
  check('用户版关于页隐藏开发信息但保留更新入口', about.shown === 0 && about.updateInput === true, JSON.stringify(about));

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