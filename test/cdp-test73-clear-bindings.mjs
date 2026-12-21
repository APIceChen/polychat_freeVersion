// 套件 73：清空聚合 + 站点开启新会话时，同步解除被重置站点的旧关联（未重置站点保留），并验证撤销与切换会话不再被旧绑定导航回旧会话。
// 仅本地演示站点与合成 Kimi 绑定，不触碰真实站点与用户档案。
import fs from 'node:fs';
const PORT = Number(process.env.CDP_PORT || 9222);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
const tryEv = async (expr) => { try { return await ev(expr); } catch (_) { return undefined; } };
const waitFor = async (expr, ms = 30000, step = 300) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await tryEv(expr)) return true; await sleep(step); } return false; };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };

let page = null;
for (let i = 0; i < 60 && !page; i++) {
  try { const t = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {}
  if (!page) await sleep(500);
}
if (!page) { console.error('找不到 PolyChat 页面 target'); process.exit(1); }
ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
await send('Runtime.enable');
try {
  await waitFor(`!!window.PolyChatDebug && !!document.querySelector('#acctBtn')`, 30000);
  await ev(`(()=>{localStorage.setItem('pc.joined', JSON.stringify(['demo'])); localStorage.setItem('pc.focused', JSON.stringify('demo')); localStorage.removeItem('pc.defaultPrimary'); localStorage.removeItem('pc.brain'); return true})()`);
  check('演示站点已连接就绪', await waitFor(`(()=>{const rt=window.PolyChatDebug.getRT().demo;return !!(rt&&rt.wv&&rt.ready&&window.PolyChatDebug.getSiteUrl('demo').includes('demo-site'))})()`, 30000));
  await ev(`(()=>{const h=document.querySelector('#hxToggle'); if(h) h.checked=false; return true})()`);
  const sid = await ev(`window.PolyChatDebug.newSessionAgg('绑定清理测试').id`);
  await ev(`window.PolyChatDebug.sendPrompt('绑定清理联动测试 CLEARBIND：只回一句话。', [], ['demo']);true`);
  check('测试轮完成', await waitFor(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];return !!(r&&r.replies&&r.replies.demo&&r.replies.demo.status==='done'&&!window.PolyChatDebug.isBusy())})()`, 60000));
  await ev(`(()=>{const D=window.PolyChatDebug;const u=D.getSiteUrl('demo');D.bindConversation('demo',{cid:'demo-local',url:u.split('?')[0]+'?old=1',title:'旧演示会话'}, ${JSON.stringify(sid)});D.bindConversation('kimi',{cid:'11111111-2222-3333-4444-555555555555',url:'https://www.kimi.com/chat/11111111-2222-3333-4444-555555555555',title:'未重置旧关联'}, ${JSON.stringify(sid)});return true})()`);

  // 1) 清空 + 已勾选站点开启新会话：被重置站点（demo）旧关联解除；未加入/未重置站点（kimi）保留
  await ev(`(()=>{document.querySelector('#clearBtn').click();return true})()`);
  await sleep(400);
  await ev(`(()=>{document.querySelector('#clearSitesChk').checked=true;document.querySelector('#clearConfirm').click();return true})()`);
  await sleep(2500);
  const cleared = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;const s=D.getSessions().find(x=>x.id===${JSON.stringify(sid)});const stored=(JSON.parse(localStorage.getItem('pc.sessions')||'[]').find(x=>x.id===${JSON.stringify(sid)})||{});return JSON.stringify({rounds:(s.rounds||[]).length,pids:(s.bindings||[]).map(b=>b.pid),storedPids:((stored.bindings)||[]).map(b=>b.pid),url:D.getSiteUrl('demo'),count:(document.querySelector('#sessBindsCount')||{}).textContent})})()`));
  check('清空并重置站点：轮次归零', cleared.rounds === 0);
  check('被重置站点（demo）旧关联解除，未重置站点（kimi）保留', cleared.pids.join(',') === 'kimi' && cleared.storedPids.join(',') === 'kimi' && cleared.count === '1', JSON.stringify(cleared.pids));
  // 2) 切走再切回：旧关联已解除，不应再导航到旧网页会话
  await ev(`window.PolyChatDebug.newSessionAgg('切换用会话'); true`);
  await sleep(500);
  await ev(`window.PolyChatDebug.switchSession(${JSON.stringify(sid)}); true`);
  await sleep(4000);
  const switched = JSON.parse(await ev(`JSON.stringify({url:window.PolyChatDebug.getSiteUrl('demo'),pids:window.PolyChatDebug.getBindings(${JSON.stringify(sid)}).map(b=>b.pid)})`));
  check('切换会话不再被旧关联导航回旧会话', !/old=1/.test(switched.url) && switched.pids.join(',') === 'kimi', JSON.stringify(switched));
  // 3) 撤销：恢复聚合记录与关联
  await ev(`(()=>{const b=[...document.querySelectorAll('#toastZone .toast button')].find(x=>x.textContent==='撤销');if(b)b.click();return true})()`);
  await sleep(700);
  const undone = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;const s=D.getSessions().find(x=>x.id===${JSON.stringify(sid)});return JSON.stringify({rounds:(s.rounds||[]).length,pids:(s.bindings||[]).map(b=>b.pid).sort()})})()`));
  check('撤销恢复聚合记录与旧关联', undone.rounds === 1 && undone.pids.join(',') === 'demo,kimi', JSON.stringify(undone));
  // 4) 不重置站点时清空：保留站点旧关联（站点仍沿用旧会话）
  await ev(`(()=>{document.querySelector('#clearBtn').click();return true})()`);
  await sleep(300);
  await ev(`(()=>{document.querySelector('#clearSitesChk').checked=false;document.querySelector('#clearConfirm').click();return true})()`);
  await sleep(700);
  const kept = JSON.parse(await ev(`window.PolyChatDebug.getBindings(${JSON.stringify(sid)}).map(b=>b.pid).sort().join(',') ? JSON.stringify(window.PolyChatDebug.getBindings(${JSON.stringify(sid)}).map(b=>b.pid).sort()) : '[]'`));
  check('未重置站点时清空保留旧关联', kept.join(',') === 'demo,kimi', JSON.stringify(kept));
  check('全程无控制台异常', errs.length === 0, errs.slice(0, 2).join(' | '));
  console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
} catch (e) {
  console.log('ERROR | ' + (e && e.message));
  fail++;
  console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
} finally {
  try { ws && ws.close(); } catch (_) {}
  process.exit(fail ? 1 : 0);
}
