// ⚠ 破坏性套件：内含 localStorage.clear()，会清空真实用户历史/配置。
// 默认拒跑；确需运行请设 PC_ALLOW_DESTRUCTIVE=1，并先字节备份 profile.vault / oauth.vault 与 leveldb。
if (process.env.PC_ALLOW_DESTRUCTIVE !== '1') {
  console.log('SKIP | 破坏性套件默认拒跑（会清空真实用户数据）。需运行请设 PC_ALLOW_DESTRUCTIVE=1 并先备份。');
  console.log('==== 0 passed, 0 failed (skipped) ====');
  process.exit(0);
}
// 第二轮测试：多站点广播 / 未登录优雅失败 / 窄视口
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
const shot = async (n) => {
  for (let i = 0; i < 3; i++) {
    try { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); return; }
    catch (_) { await sleep(1200); }
  }
  console.log('  [shot skipped]', n);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
await send('Runtime.enable'); await send('Page.enable');

// 重置并勾选 demo + claude（claude 处于待登录）
await ev(`window.polychat.profileSave({v:1,savedAt:Date.now(),data:{}})`).catch(() => {});
await ev(`localStorage.clear(); location.reload(); 'ok'`).catch(() => {});
await sleep(11000);
await ev(`(()=>{const c=document.querySelector('.pcard[data-pid="claude"] input[data-act="join"]'); if(!c.checked) c.click();})()`);
await sleep(500);
const joinedN = await ev(`document.querySelectorAll('.pjoin input:checked').length`);
check('勾选两个站点', joinedN === 2, 'got ' + joinedN);
await ev(`(()=>{const t=document.getElementById('promptInput');t.value='多站点广播测试：请回复 OK。';t.dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('sendBtn').click();})()`);
// 等待本轮结束（demo 完成 + claude 失败）
let settled = false;
for (let i = 0; i < 45; i++) {
  await sleep(1000);
  settled = await ev(`(()=>{const r=[...document.querySelectorAll('.round')].pop(); if(!r) return false; const cards=[...r.querySelectorAll('.rcard')]; return cards.length===2 && cards.every(c=>c.classList.contains('done')||c.classList.contains('failed'));})()`);
  if (settled) break;
}
check('广播轮次结束（2 卡片）', settled);
const demoDone = await ev(`!![...document.querySelectorAll('.round')].pop().querySelector('.rcard.done')`);
const dsFailed = await ev(`(()=>{const c=[...[...document.querySelectorAll('.round')].pop().querySelectorAll('.rcard.failed')][0]; return c? c.querySelector('.rcard-body').textContent : '';})()`);
check('演示站点成功', demoDone);
check('未登录站点优雅失败并提示', /未登录|受限|验证/.test(dsFailed), dsFailed.slice(0, 60));
const sideBySide = await ev(`(()=>{const c=[...[...document.querySelectorAll('.round')].pop().querySelectorAll('.rcard')]; return c.length===2 && Math.abs(c[0].getBoundingClientRect().top - c[1].getBoundingClientRect().top) < 2 && c[1].getBoundingClientRect().left > c[0].getBoundingClientRect().right;})()`);
check('双卡片并排', sideBySide);
await shot('08-broadcast');

// 串行模式 + 单站点
await ev(`document.getElementById('modeSel').value='serial'`);
await ev(`(()=>{const c=document.querySelector('.pcard[data-pid="claude"] input[data-act="join"]'); if(c.checked) c.click();})()`);
await ev(`(()=>{const t=document.getElementById('promptInput');t.value='串行模式测试';t.dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('sendBtn').click();})()`);
let serialDone = false;
for (let i = 0; i < 30; i++) { await sleep(1000); serialDone = await ev(`document.querySelectorAll('.rcard.done').length >= 2`); if (serialDone) break; }
check('串行模式完成', serialDone);

// 导出 Markdown 内容验证
const md = await ev(`window.PolyChatDebug.buildExportMarkdown()`);
check('导出 Markdown 含轮次与回复', md.includes('## 第 1 轮') && md.includes('### 演示站点') && md.includes('### Claude'));

// 窄视口
await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 700, deviceScaleFactor: 1, mobile: false });
await sleep(800);
const noOverflow = await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`);
check('1024px 无横向溢出', noOverflow);
const sidebarW = await ev(`document.querySelector('.sidebar').getBoundingClientRect().width`);
check('窄视口侧栏收窄', sidebarW <= 252, 'w=' + sidebarW);
await shot('09-narrow');
await send('Emulation.clearDeviceMetricsOverride');

console.log('\n控制台异常:', errs.length); errs.slice(0, 5).forEach(e => console.log(' ', e));
console.log(`==== ${pass} passed, ${fail} failed ====`);
ws.close(); process.exit(fail ? 1 : 0);