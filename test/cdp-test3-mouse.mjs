// ⚠ 破坏性套件：内含 localStorage.clear()，会清空真实用户历史/配置。
// 默认拒跑；确需运行请设 PC_ALLOW_DESTRUCTIVE=1，并先字节备份 profile.vault / oauth.vault 与 leveldb。
if (process.env.PC_ALLOW_DESTRUCTIVE !== '1') {
  console.log('SKIP | 破坏性套件默认拒跑（会清空真实用户数据）。需运行请设 PC_ALLOW_DESTRUCTIVE=1 并先备份。');
  console.log('==== 0 passed, 0 failed (skipped) ====');
  process.exit(0);
}
// 真实鼠标链路测试：Input.dispatchMouseEvent 验证所有关键区域可点击
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
const targets = await (await fetch('http://127.0.0.1:9222/json')).json();
const page = targets.find(t => t.type === 'page' && t.url.includes('index.html'));
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let mid = 0; const pending = new Map(); const errs = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300));
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++mid; pending.set(id, m => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result));
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rect = async (sel) => ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return null; const r=el.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height};})()`);
const click = async (sel) => {
  const r = await rect(sel);
  if (!r) throw new Error('no rect for ' + sel);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return r;
};
const clickAt = async (x, y) => {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
};
const shot = async (n) => {
  for (let i = 0; i < 3; i++) {
    try { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); return; }
    catch (_) { await sleep(1000); }
  }
};
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
await send('Runtime.enable'); await send('Page.enable');

await ev(`window.polychat.profileSave({v:1,savedAt:Date.now(),data:{}})`).catch(() => {});
await ev(`localStorage.clear(); location.reload(); 'ok'`).catch(() => {});
await sleep(11000);

// 1. 真实鼠标点击首屏演示按钮
await click('#heroDemoBtn');
let done = false;
for (let i = 0; i < 40; i++) { await sleep(1000); done = await ev(`!!document.querySelector('.rcard.done')`); if (done) break; }
check('鼠标点击首屏按钮触发演示轮', done);

// 2. 鼠标点击输入框 -> 聚焦 -> 键入 -> 鼠标点击发送
await click('#promptInput');
const focused = await ev(`document.activeElement && document.activeElement.id`);
check('鼠标点击输入框获得焦点', focused === 'promptInput', 'active=' + focused);
await send('Input.insertText', { text: '真实鼠标与键盘链路测试：请回复收到。' });
const val = await ev(`document.getElementById('promptInput').value`);
check('键入文本进入输入框', val.includes('真实鼠标'));
await click('#sendBtn');
let done2 = false;
for (let i = 0; i < 40; i++) { await sleep(1000); done2 = await ev(`document.querySelectorAll('.rcard.done').length >= 2`); if (done2) break; }
check('鼠标点击发送完成第二轮', done2);
await shot('10-mouse-rounds');

// 3. 鼠标点击共享上下文开关
const before = await ev(`document.getElementById('ctxToggle').checked`);
await click('.composer-bar .switch');
const after = await ev(`document.getElementById('ctxToggle').checked`);
check('鼠标切换共享上下文开关', before !== after);
await click('.composer-bar .switch'); // 还原

// 4. 鼠标点击站点 tab -> guest 内真实点击与键入
await click('.tab[data-tab="demo"]');
await sleep(700);
check('鼠标切换站点窗口', await ev(`document.querySelector('.wv-wrap[data-pid="demo"]').classList.contains('active')`));
const wrap = await rect('.wv-wrap[data-pid="demo"]');
// guest 输入框位于演示页底部
await clickAt(wrap.x, wrap.y + wrap.h / 2 - 40);
await sleep(400);
await send('Input.insertText', { text: 'guest 内鼠标键入' });
await sleep(300);
const guestVal = await ev(`document.querySelector('.wv-wrap[data-pid="demo"] webview').executeJavaScript('document.getElementById("chat-input").value', true)`);
check('guest 站点内鼠标聚焦+键入', guestVal === 'guest 内鼠标键入', 'val=' + guestVal);
await shot('11-guest-input');
// 鼠标点击工具栏「← 聚合」
await click('.wv-wrap[data-pid="demo"] [data-wv="back"]');
await sleep(400);
check('鼠标返回聚合视图', await ev(`document.getElementById('aggregateView').classList.contains('active')`));

// 5. 聚合区再次可点击（回归确认）：点击输入框并清空残留
await click('#promptInput');
check('返回后输入框仍可聚焦', await ev(`document.activeElement.id === 'promptInput'`));

// 6. 鼠标点击侧栏刷新按钮 -> toast
await click('#refreshAllBtn');
await sleep(500);
check('鼠标点击侧栏按钮有反馈', await ev(`document.querySelectorAll('.toast').length > 0`));

// 7. 鼠标点击回复卡片「复制」
await click('.rcard [data-ra="copy"]');
await sleep(500);
check('鼠标点击复制有 toast', await ev(`[...document.querySelectorAll('.toast')].some(t=>t.textContent.includes('已复制'))`));
await shot('12-final');

console.log('\n控制台异常:', errs.length); errs.slice(0, 5).forEach(e => console.log(' ', e));
console.log(`==== ${pass} passed, ${fail} failed ====`);
ws.close(); process.exit(fail ? 1 : 0);