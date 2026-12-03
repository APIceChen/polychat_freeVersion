// ⚠ 破坏性套件：内含 localStorage.clear()，会清空真实用户历史/配置。
// 默认拒跑；确需运行请设 PC_ALLOW_DESTRUCTIVE=1，并先字节备份 profile.vault / oauth.vault 与 leveldb。
if (process.env.PC_ALLOW_DESTRUCTIVE !== '1') {
  console.log('SKIP | 破坏性套件默认拒跑（会清空真实用户数据）。需运行请设 PC_ALLOW_DESTRUCTIVE=1 并先备份。');
  console.log('==== 0 passed, 0 failed (skipped) ====');
  process.exit(0);
}
// 富文本渲染 + 完成判定回归（残留停止信号 / 误匹配停止选择器 / 流式光标）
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
const sendRound = async (text) => {
  await ev(`(()=>{const t=document.getElementById('promptInput');t.value=${JSON.stringify(text)};t.dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('sendBtn').click();})()`);
};
const waitDone = async (n, maxSec) => {
  const t0 = Date.now();
  for (let i = 0; i < maxSec * 2; i++) {
    await sleep(500);
    const c = await ev(`document.querySelectorAll('.rcard.done').length`);
    if (c >= n) return (Date.now() - t0) / 1000;
  }
  return -1;
};
await send('Runtime.enable'); await send('Page.enable');
await ev(`window.polychat.profileSave({v:1,savedAt:Date.now(),data:{}})`).catch(() => {});
await ev(`localStorage.clear(); location.reload(); 'ok'`).catch(() => {});
await sleep(11000);

// 1. 富文本渲染
await sendRound('富文本渲染测试：请给出带代码与表格的回复。');
const t1 = await waitDone(1, 40);
check('第一轮完成', t1 > 0, t1 + 's');
const rich = await ev(`(()=>{const b=document.querySelector('.rcard.done .rcard-body'); return {rich:b.classList.contains('rich'), code:!!b.querySelector('.codeblock .cb-head button'), table:!!b.querySelector('.tablewrap table'), quote:!!b.querySelector('blockquote'), link:!!b.querySelector('a[data-external]'), h3:!!b.querySelector('h3'), svg:b.querySelectorAll('svg').length, guestBtn:Array.from(b.querySelectorAll('button')).filter(x=>!x.closest('.cb-head')).length};})()`);
check('富文本容器生效', rich.rich);
check('代码块带语言头+复制按钮', rich.code);
check('表格渲染', rich.table);
check('引用块渲染', rich.quote);
check('链接标记为外部打开', rich.link);
check('标题渲染', rich.h3);
check('guest SVG/按钮已净化', rich.svg === 0 && rich.guestBtn === 0, JSON.stringify(rich));
await ev(`document.querySelector('.rcard.done .cb-head button').click()`);
await sleep(500);
check('代码复制按钮反馈', await ev(`[...document.querySelectorAll('.toast')].some(t=>t.textContent.includes('代码已复制'))`));
await shot('13-rich');

// 2. 导出 Markdown 保留结构
const md = await ev(`window.PolyChatDebug.buildExportMarkdown()`);
check('导出含代码围栏', md.includes('```js'));
check('导出含表格', md.includes('| 阶段 |'));
check('导出含标题', md.includes('### '));

// 3. 残留停止信号（#lingering）：应在稳定后兜底完成，而非超时
await ev(`document.querySelector('.wv-wrap[data-pid="demo"] webview').executeJavaScript("location.hash='#lingering'; 'ok'", true)`);
await sleep(400);
await sendRound('残留停止信号测试。');
const t2 = await waitDone(2, 40);
check('残留停止信号仍及时完成', t2 > 0 && t2 < 35, t2 + 's');
const partial = await ev(`[...document.querySelectorAll('.rcard.done .rcard-body')].pop().textContent.includes('等待超时')`);
check('非超时截断', !partial);

// 4. 停止选择器误匹配常驻元素：基线忽略后应正常完成
await ev(`document.querySelector('.tab[data-tab="demo"]').click()`); await sleep(500); await ev(`document.querySelector('.wv-wrap[data-pid="demo"] [data-wv="tune"]').click()`);
await sleep(300);
await ev(`document.getElementById('tStop').value='header .dot'; document.getElementById('tunerSave').click();`);
await sleep(300);
await ev(`document.querySelector('.wv-wrap[data-pid="demo"] webview').executeJavaScript("location.hash=''; 'ok'", true)`);
await sleep(400);
await sendRound('误匹配停止选择器测试。');
const t3 = await waitDone(3, 40);
check('误匹配停止选择器仍及时完成', t3 > 0 && t3 < 30, t3 + 's');
await shot('14-completion');

// 5. 恢复默认调校
await ev(`document.querySelector('.tab[data-tab="demo"]').click()`); await sleep(500); await ev(`document.querySelector('.wv-wrap[data-pid="demo"] [data-wv="tune"]').click()`);
await sleep(300);
await ev(`document.getElementById('tunerReset').click(); document.getElementById('tunerCancel').click();`);

console.log('\n控制台异常:', errs.length); errs.slice(0, 5).forEach(e => console.log(' ', e));
console.log(`==== ${pass} passed, ${fail} failed ====`);
ws.close(); process.exit(fail ? 1 : 0);