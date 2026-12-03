// ⚠ 破坏性套件：内含 localStorage.clear()，会清空真实用户历史/配置。
// 默认拒跑；确需运行请设 PC_ALLOW_DESTRUCTIVE=1，并先字节备份 profile.vault / oauth.vault 与 leveldb。
if (process.env.PC_ALLOW_DESTRUCTIVE !== '1') {
  console.log('SKIP | 破坏性套件默认拒跑（会清空真实用户数据）。需运行请设 PC_ALLOW_DESTRUCTIVE=1 并先备份。');
  console.log('==== 0 passed, 0 failed (skipped) ====');
  process.exit(0);
}
// 两层上下文语义：清空聚合 vs 站点会话；新会话切断站点侧上下文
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
const ev = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const shot = async (n) => { for (let i = 0; i < 3; i++) { try { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); return; } catch (_) { await sleep(1000); } } };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const guestCount = () => ev(`document.querySelector('.wv-wrap[data-pid="demo"] webview').executeJavaScript('document.querySelectorAll(".demo-reply").length', true)`);
const guestLastUser = () => ev(`document.querySelector('.wv-wrap[data-pid="demo"] webview').executeJavaScript('(function(){var u=document.querySelectorAll(".msg.user");return u.length?u[u.length-1].innerText:"";})()', true)`);
const sendRound = async (text) => { await ev(`(()=>{const t=document.getElementById('promptInput');t.value=${JSON.stringify(text)};t.dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('sendBtn').click();})()`); };
const waitDone = async (n, maxSec) => { for (let i = 0; i < maxSec * 2; i++) { await sleep(500); if ((await ev(`document.querySelectorAll('.rcard.done').length`)) >= n) return true; } return false; };
await send('Runtime.enable'); await send('Page.enable');
await ev(`window.polychat.profileSave({v:1,savedAt:Date.now(),data:{}})`).catch(() => {});
await ev(`localStorage.clear(); location.reload(); 'ok'`).catch(() => {});
await sleep(11000);

// 1. 两轮对话，第二轮应携带共享上下文进入站点会话
await sendRound('第一轮：请记住暗号 ALPHA-7。');
check('第一轮完成', await waitDone(1, 40));
await sendRound('第二轮：暗号是什么？');
check('第二轮完成', await waitDone(2, 40));
const u2 = await guestLastUser();
check('共享上下文注入站点会话', u2.includes('【上下文') && u2.includes('ALPHA-7'), u2.slice(0, 40));
check('不再使用多模型对照参考框架', !u2.includes('仅供对照'));
const c2 = await guestCount();
check('站点会话累积 2 条回复', c2 === 2, 'count=' + c2);

// 2. 清空弹层：解释 + 默认重置站点
await ev(`document.getElementById('clearBtn').click()`);
await sleep(400);
check('清空弹层打开', await ev(`!document.getElementById('clearScrim').hidden`));
check('默认勾选重置站点会话', await ev(`document.getElementById('clearSitesChk').checked`));
await shot('15-clear-dialog');
await ev(`document.getElementById('clearConfirm').click()`);
await sleep(2500);
check('聚合记录清空', await ev(`document.querySelectorAll('.round').length === 0`));
const cAfter = await guestCount();
check('站点会话同步重置', cAfter === 0, 'count=' + cAfter);

// 3. 撤销只恢复聚合记录，站点会话保持新会话
await ev(`[...document.querySelectorAll('.toast button')].find(b=>b.textContent==='撤销').click()`);
await sleep(600);
check('撤销恢复 2 轮聚合记录', await ev(`document.querySelectorAll('.round').length === 2`));
check('站点会话不受撤销影响', (await guestCount()) === 0);

// 4. 清空但关闭重置：站点会话保留
await sendRound('第三轮：新会话后的第一条。');
check('第三轮完成', await waitDone(3, 40));
await ev(`document.getElementById('clearBtn').click()`);
await sleep(300);
await ev(`document.getElementById('clearSitesChk').click()`); // 关闭
await ev(`document.getElementById('clearConfirm').click()`);
await sleep(1200);
check('聚合清空', await ev(`document.querySelectorAll('.round').length === 0`));
check('关闭重置时站点会话保留', (await guestCount()) === 1, 'count=' + (await guestCount()));

// 5. 工具栏 / 卡片「新会话」按钮
check('卡片有新会话按钮', await ev(`!!document.querySelector('.pcard[data-pid="demo"] [data-act="newsession"]')`));
await ev(`document.querySelector('.tab[data-tab="demo"]').click()`);
await sleep(500);
await ev(`document.querySelector('.wv-wrap[data-pid="demo"] [data-wv="newsession"]').click()`);
await sleep(2500);
check('工具栏新会话切断站点上下文', (await guestCount()) === 0);
await shot('16-new-session');

console.log('\n控制台异常:', errs.length); errs.slice(0, 5).forEach(e => console.log(' ', e));
console.log(`==== ${pass} passed, ${fail} failed ====`);
ws.close(); process.exit(fail ? 1 : 0);