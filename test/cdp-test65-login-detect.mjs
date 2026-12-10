// 套件 65（登录状态识别）：登录页判定只看主机名 + 路径，不看查询串；游客可聊的站点
// 检测到可见「登录」按钮时显示待登录（不拦发送），登录后（头像出现）回到就绪。
// 安全约束：只连接本地演示站点；用注入的假按钮/头像模拟登录态，不访问任何真实站点。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const PORT = Number(process.env.CDP_PORT || 9348);
const PROFILE = path.resolve('test/.tmp-65');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child = null, ws = null, mid = 0; const pending = new Map(); const errs = [];

const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result));
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 220));
  return r.result.value;
};
const tryEval = async (e) => { try { return await ev(e); } catch (_) { return undefined; } };
const waitFor = async (expr, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await tryEval(expr)) return true; await sleep(300); } return false; };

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
const guest = (js) => `(()=>{const wv=document.querySelector('.wv-wrap[data-pid="demo"] webview');if(!wv)return false;return wv.executeJavaScript(${JSON.stringify(js)})})()`;

try {
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  fs.mkdirSync(PROFILE, { recursive: true });
  child = spawn(ELECTRON, ['.', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + PORT], { cwd: ROOT, stdio: 'ignore' });
  child.on('exit', () => {});
  let page = null;
  for (let i = 0; i < 40 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {}
    if (!page) await sleep(500);
  }
  if (!page) throw new Error('找不到 PolyChat 页面 target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onclose = () => { const ps = [...pending.values()]; pending.clear(); ps.forEach((fn) => fn({ error: { message: 'WS_CLOSED' } })); };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
  await send('Runtime.enable'); await send('Page.enable');
  check('实例启动', await waitFor(`!!window.PolyChatDebug && typeof isLoginUrl === 'function'`));
  await sleep(600);
  await ev(`localStorage.setItem('pc.joined', JSON.stringify(['demo']));true`);

  // 1) 登录页判定：查询串里的 from_login 不算登录页
  const U = JSON.parse(await ev(`JSON.stringify({
    dbbase: isLoginUrl('https://www.doubao.com/chat/', ['login','signin','passport','auth']),
    dbafter: isLoginUrl('https://www.doubao.com/chat/?from_login=1', ['login','signin','passport','auth']),
    dblogin: isLoginUrl('https://www.doubao.com/login', ['login','signin','passport','auth']),
    dbhash: isLoginUrl('https://www.doubao.com/chat/#/login', ['login','signin','passport','auth']),
    google: isLoginUrl('https://accounts.google.com/v3/signin/identifier', ['accounts.google','signin','login']),
    deepseek: isLoginUrl('https://chat.deepseek.com/sign_in', ['login','signin','sign_in','auth']),
    oauth: isLoginUrl('https://example.com/oauth2/authorize', ['login','auth']),
    openai: isLoginUrl('https://auth.openai.com/log-in', ['auth.openai','auth0','login']),
    bad: isLoginUrl('', ['login'])
  })`));
  check('豆包登录后地址（?from_login=1）不判登录页', U.dbafter === false && U.dbbase === false, JSON.stringify(U));
  check('真实登录路径 / 主机仍命中', U.dblogin === true && U.google === true && U.deepseek === true && U.openai === true, JSON.stringify(U));
  check('hash 登录命中、/oauth2 不误判', U.dbhash === true && U.oauth === false && U.bad === false, JSON.stringify(U));

  // 1b) 能力锁随登录态切换（登录后「需登录」标注与锁标消失）
  const dyn = JSON.parse(await ev(`(()=>{const d=document.createElement('div');d.innerHTML=capStripHtml({caps:['chat','image'],capsLogin:['image']});applyCapAuth(d,'out');const img=d.querySelector('.pcap[data-cap="image"]'),lock=d.querySelector('.pcap.lock');const out={need:img.classList.contains('need-login'),lock:!lock.hidden,tip:img.dataset.tip};applyCapAuth(d,'in');const inn={need:img.classList.contains('need-login'),lock:!lock.hidden,tip:img.dataset.tip};return JSON.stringify({out,inn})})()`));
  check('能力锁随登录态切换', dyn.out.need === true && dyn.out.lock === true && /需登录/.test(dyn.out.tip) && dyn.inn.need === false && dyn.inn.lock === false && !/需登录/.test(dyn.inn.tip), JSON.stringify(dyn));

  // 2) 演示站点初始就绪
  await ev(`(()=>{const p=PROVIDERS.find(x=>x.id==='demo');connect(p);return true})()`);
  check('演示站点连接', await waitFor(`!!document.querySelector('.wv-wrap[data-pid="demo"] webview') && window.PolyChatDebug.getRT().demo.state === 'ready'`, 30000));
  const ready0 = await ev(`window.PolyChatDebug.getRT().demo.state`);
  check('无登录按钮时状态为就绪', ready0 === 'ready', ready0);

  // 3) 注入可见「登录」按钮 → 待登录（游客提示，不拦发送）
  check('注入登录按钮', await ev(guest(`(()=>{const b=document.createElement('button');b.id='tmp-login';b.textContent='登录';b.style.cssText='position:fixed;right:16px;top:16px;z-index:9999';document.body.appendChild(b);return true})()`)));
  check('检测到未登录 → 待登录', await waitFor(`window.PolyChatDebug.getRT().demo.state === 'login' && window.PolyChatDebug.getRT().demo.auth === 'out'`, 10000), JSON.stringify(await ev(`({state:window.PolyChatDebug.getRT().demo.state,auth:window.PolyChatDebug.getRT().demo.auth})`)));
  const banner = await ev(`(document.querySelector('.wv-wrap[data-pid="demo"] .wv-banner')||{}).innerText||''`);
  check('横幅提示未登录（可游客使用）', /未登录/.test(banner) && /游客/.test(banner), banner);
  const P = '游客状态下也能发送（登录检测）';
  await ev(`window.PolyChatDebug.sendPrompt(${JSON.stringify(P)}, [], ['demo']);true`);
  const sent = await waitFor(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];return r&&r.prompt===${JSON.stringify(P)}&&r.replies.demo&&r.replies.demo.status==='done'})()`, 60000);
  check('未登录不阻断游客发送', sent);

  // 4) 换成头像 → 回到就绪
  check('移除按钮并注入头像', await ev(guest(`(()=>{const b=document.getElementById('tmp-login');if(b)b.remove();const im=document.createElement('img');im.id='tmp-av';im.className='avatar';im.alt='avatar';im.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="11" fill="%23a78bfa"/></svg>');im.style.cssText='position:fixed;left:8px;bottom:8px;width:24px;height:24px;z-index:9999';document.body.appendChild(im);return true})()`)));
  check('登录后回到就绪', await waitFor(`window.PolyChatDebug.getRT().demo.state === 'ready' && window.PolyChatDebug.getRT().demo.auth === 'in'`, 10000), JSON.stringify(await ev(`({state:window.PolyChatDebug.getRT().demo.state,auth:window.PolyChatDebug.getRT().demo.auth})`)));

  // 5) 登录跳转/切换账号时输入框会晚几秒出现：发送前应等待恢复，不得直接报「站点加载受限」
  check('移除输入框并计划 2.5s 后放回（模拟登录重载）', await ev(guest(`(()=>{const ed=document.querySelector('textarea#chat-input');if(!ed)return false;const par=ed.parentNode,next=ed.nextSibling;ed.remove();setTimeout(()=>{par.insertBefore(ed,next);},2500);return true})()`)));
  const P2 = '登录重载中发送（等待输入框恢复）';
  await ev(`window.PolyChatDebug.sendPrompt(${JSON.stringify(P2)}, [], ['demo']);true`);
  const sent2 = await waitFor(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];return r&&r.prompt===${JSON.stringify(P2)}&&r.replies.demo&&r.replies.demo.status==='done'&&!r.replies.demo.error})()`, 90000);
  check('输入框短暂缺失时等待恢复而非直接失败', sent2, await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];return JSON.stringify(r&&r.replies.demo)})()`));

  // 清理注入节点
  await ev(guest(`(()=>{const b=document.getElementById('tmp-login');if(b)b.remove();const a=document.getElementById('tmp-av');if(a)a.remove();return true})()`));
  check('全程无控制台异常', errs.length === 0, errs.slice(0, 2).join(' | '));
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
