// 套件 63（网页侧换会话后的上下文衔接）：用户在站点里自己新开/切换会话后，
// 下一轮发送不再被导航回旧绑定，并补发上一轮问答（避免模型说「找不到上文」）。
// 安全约束：仅本地演示站点发送；用 monkeypatch convInfoOf 模拟会话 id 变化，不触碰真实站点。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const PORT = Number(process.env.CDP_PORT || 9341);
const PROFILE = path.resolve('test/.tmp-63');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child = null;
let ws = null, mid = 0; const pending = new Map(); const errs = [];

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
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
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

const lastRound = `(()=>{const h=window.PolyChatDebug.getHistory();return h[h.length-1]})()`;
const waitDone = (prompt) => waitFor(`(()=>{const r=${lastRound};return r&&r.prompt===${JSON.stringify(prompt)}&&r.replies.demo&&r.replies.demo.status==='done'})()`, 45000);
const replyOf = async () => JSON.parse(await ev(`(()=>{const r=${lastRound};const t=r.replies.demo.text||'';const m=t.match(/已收到你的问题：「([\\s\\S]*?)」（共 (\\d+) 字）/);return JSON.stringify({head:m?m[1]:'',len:m?Number(m[2]):-1,text:t.slice(0,80)})})()`));

try {
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  fs.mkdirSync(PROFILE, { recursive: true });
  child = spawn(ELECTRON, ['.', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + PORT], { cwd: ROOT, stdio: 'ignore' });
  child.on('exit', () => {});
  await connectCDP();
  check('实例启动', await waitFor(`!!window.PolyChatDebug && !!document.querySelector('#acctBtn')`));
  await sleep(1200);
  await ev(`localStorage.setItem('pc.joined', JSON.stringify(['demo']));true`);
  await ev(`(()=>{const hx=document.querySelector('#hxToggle'); if(hx) hx.checked=false; const c=document.querySelector('#ctxToggle'); if(c) c.checked=true; return true})()`);
  await sleep(2500);

  // 1) 首轮：记录本轮所在网页会话
  await ev(`window.PolyChatDebug.sendPrompt('第一轮问题：记住暗号 ALPHA-63', [], ['demo']);true`);
  check('首轮完成', await waitDone('第一轮问题：记住暗号 ALPHA-63'));
  const rt1 = JSON.parse(await ev(`JSON.stringify({cid:RT.demo.lastCid||'',ts:!!RT.demo.lastSendTs})`));
  check('首轮记录网页会话 id', rt1.cid === 'demo-local' && rt1.ts, JSON.stringify(rt1));

  // 2) 模拟用户在网页侧新开会话：会话 id 变化 + 手动导航标记（url 用真实演示页地址，避免后续导航到无效链接）
  await ev(`(()=>{const u=window.PolyChatDebug.getSiteUrl('demo');window.__origConvInfo = convInfoOf; convInfoOf = async () => ({cid:'demo-new-63', url:u, title:'新会话', loggedIn:true}); RT.demo.manualNav = {url:u, ts:Date.now()}; return true})()`);
  await ev(`window.PolyChatDebug.sendPrompt('第二轮问题：暗号是什么', [], ['demo']);true`);
  check('第二轮完成', await waitDone('第二轮问题：暗号是什么'));
  const r2 = await replyOf();
  check('换会话后补发上一轮问答', /上一轮问答/.test(r2.head) && r2.len > 40 + 60, JSON.stringify({ head: r2.head.slice(0, 40), len: r2.len }));
  const st2 = JSON.parse(await ev(`(()=>{const bs=window.PolyChatDebug.getBindings().filter(b=>b.pid==='demo');return JSON.stringify({cid:RT.demo.lastCid||'',n:bs.length,first:bs[0]&&bs[0].cid})})()`));
  check('默认关联跟到新会话', st2.cid === 'demo-new-63' && st2.first === 'demo-new-63', JSON.stringify(st2));

  // 3) 恢复真实会话探测：未换会话时不补发
  await ev(`(()=>{convInfoOf = window.__origConvInfo; RT.demo.manualNav = null; RT.demo.lastCid = 'demo-local'; return true})()`);
  await ev(`window.PolyChatDebug.sendPrompt('第三轮问题：再确认一次', [], ['demo']);true`);
  check('第三轮完成', await waitDone('第三轮问题：再确认一次'));
  const r3 = await replyOf();
  check('未换会话不补发问答', !/上一轮问答/.test(r3.head), JSON.stringify({ head: r3.head.slice(0, 40), len: r3.len }));

  // 4) 共享上下文关闭时：不补发，只提示
  await ev(`(()=>{const u=window.PolyChatDebug.getSiteUrl('demo'); convInfoOf = async () => ({cid:'demo-new-64', url:u, title:'新会话2', loggedIn:true}); document.querySelector('#ctxToggle').checked=false; RT.demo.manualNav = {url:u, ts:Date.now()}; return true})()`);
  await ev(`window.PolyChatDebug.sendPrompt('第四轮问题：不带上下文', [], ['demo']);true`);
  check('第四轮完成', await waitDone('第四轮问题：不带上下文'));
  const r4 = await replyOf();
  check('共享上下文关闭时不补发', !/上一轮问答/.test(r4.head) && r4.len === '第四轮问题：不带上下文'.length, JSON.stringify({ head: r4.head.slice(0, 40), len: r4.len }));

  await ev(`(()=>{convInfoOf = window.__origConvInfo; document.querySelector('#ctxToggle').checked=true; return true})()`);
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