// 套件 64（站点能力图标）：各站点适配声明的能力在「链接窗口 / 站点工具栏 / 本地大脑卡」渲染为
// 纯图标 + Tooltip；需要登录的能力降透明度并标注，整站需登录的显示锁标。
// 安全约束：不发起真实站点请求；只打开演示站点 webview（本地 file://），其余站点不连接。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const PORT = Number(process.env.CDP_PORT || 9345);
const PROFILE = path.resolve('test/.tmp-64');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child = null, ws = null, mid = 0; const pending = new Map(); const errs = [];

const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(method + ': ' + JSON.stringify(m.error))) : res(m.result));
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
  check('实例启动', await waitFor(`!!window.PolyChatDebug && !!document.querySelector('#linkWinBtn')`));
  await sleep(800);
  await ev(`localStorage.setItem('pc.joined', JSON.stringify(['demo']));true`);
  await ev(`document.querySelector('#linkWinBtn').click();true`);
  await sleep(900);

  const capsOf = async (pid) => JSON.parse(await ev(`(()=>{const c=document.querySelector('.pcard[data-pid="${pid}"]');if(!c)return 'null';const cs=[...c.querySelectorAll('.pcap')];return JSON.stringify({n:cs.filter(x=>!x.classList.contains('lock')).length,need:cs.filter(x=>x.classList.contains('need-login')).length,lock:!!c.querySelector('.pcap.lock'),tips:cs.map(x=>x.dataset.tip),overflow:getComputedStyle(c).overflow})})()`));
  const db = await capsOf('doubao');
  check('豆包：6 项能力 + 图片/视频标需登录 + 锁标', db.n === 6 && db.need === 2 && db.lock === true, JSON.stringify(db));
  check('豆包 Tooltip 标注需登录', db.tips.some((t) => /图片生成 · 需登录/.test(t)) && db.tips.some((t) => /视频生成 · 需登录/.test(t)), db.tips.join(' | '));
  check('能力条不被卡片裁剪', db.overflow === 'visible', db.overflow);
  const ds = await capsOf('deepseek');
  check('DeepSeek：文本 + 联网 + 深度思考，无生图', ds.n === 3 && !ds.tips.some((t) => /图片生成/.test(t)), JSON.stringify(ds));
  const km = await capsOf('kimi');
  check('Kimi：识图 + 联网 + 深度思考', km.n === 4 && km.tips.some((t) => /识图/.test(t)), JSON.stringify(km));
  const gpt = await capsOf('chatgpt');
  check('ChatGPT：5 项能力 + 整站需登录锁标', gpt.n === 5 && gpt.lock === true, JSON.stringify(gpt));
  const gem = await capsOf('gemini');
  check('Gemini：含视频生成 + 整站需登录', gem.n === 6 && gem.tips.some((t) => /视频生成/.test(t)) && gem.lock === true, JSON.stringify(gem));
  const demo = await capsOf('demo');
  check('演示站点：3 项能力且免登录', demo.n === 3 && demo.lock === false, JSON.stringify(demo));
  const brain = await ev(`(()=>{const c=document.querySelector('.brain-pcard');return c?c.querySelectorAll('.pcap').length:-1})()`);
  check('本地大脑卡：文本 + 本机工具', brain === 2, 'n=' + brain);

  // 悬停 Tooltip 可见（CSS ::after）
  const pos = JSON.parse(await ev(`(()=>{const el=document.querySelector('.pcard[data-pid="doubao"] .pcap:nth-child(3)');const b=el.getBoundingClientRect();return JSON.stringify({x:b.left+b.width/2,y:b.top+b.height/2})})()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y });
  await sleep(400);
  const tipOpacity = await ev(`getComputedStyle(document.querySelector('.pcard[data-pid="doubao"] .pcap:nth-child(3)'),'::after').opacity`);
  check('悬停显示能力 Tooltip', Number(tipOpacity) > 0.5, 'opacity=' + tipOpacity);

  // 站点工具栏：同样的能力条（右侧弹，避免被标签条与 webview 图层盖住）
  await ev(`document.querySelector('#linkScrim').hidden=true;true`);
  await ev(`(()=>{const p=PROVIDERS.find(x=>x.id==='demo');connect(p);return true})()`);
  check('演示站点窗口连接', await waitFor(`!!document.querySelector('.wv-wrap[data-pid="demo"] .wv-toolbar')`, 20000));
  await ev(`document.querySelector('.tab[data-tab="demo"]').click();true`);
  await sleep(1200);
  const bar = JSON.parse(await ev(`(()=>{const w=document.querySelector('.wv-wrap[data-pid="demo"]');const cs=[...w.querySelectorAll('.wv-toolbar .pcap')];return JSON.stringify({n:cs.length,side:!!w.querySelector('.wv-toolbar .pcaps[data-tip-side]'),tips:cs.map(x=>x.dataset.tip)})})()`));
  check('工具栏能力条 + 右侧 Tooltip', bar.n === 3 && bar.side === true, JSON.stringify(bar));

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
