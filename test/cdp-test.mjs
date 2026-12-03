// ⚠ 破坏性套件：内含 localStorage.clear()，会清空真实用户历史/配置。
// 默认拒跑；确需运行请设 PC_ALLOW_DESTRUCTIVE=1，并先字节备份 profile.vault / oauth.vault 与 leveldb。
if (process.env.PC_ALLOW_DESTRUCTIVE !== '1') {
  console.log('SKIP | 破坏性套件默认拒跑（会清空真实用户数据）。需运行请设 PC_ALLOW_DESTRUCTIVE=1 并先备份。');
  console.log('==== 0 passed, 0 failed (skipped) ====');
  process.exit(0);
}
// CDP 驱动测试：完整验证聚合链路
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SHOTS = path.resolve('test/shots');
fs.mkdirSync(SHOTS, { recursive: true });

// ---- 生成测试 PNG (120x80 渐变) ----
function makePng(file) {
  const W = 120, H = 80;
  const raw = Buffer.alloc(H * (1 + W * 4));
  for (let y = 0; y < H; y++) {
    raw[y * (1 + W * 4)] = 0;
    for (let x = 0; x < W; x++) {
      const o = y * (1 + W * 4) + 1 + x * 4;
      raw[o] = 90 + x; raw[o + 1] = 140 + y; raw[o + 2] = 255 - x; raw[o + 3] = 255;
    }
  }
  const crcTable = [...Array(256)].map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const cc = Buffer.alloc(4); cc.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, cc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 6;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
  ]);
  fs.writeFileSync(file, png);
  return file;
}
const testImg = makePng(path.resolve('test/test-image.png'));
fs.writeFileSync(path.resolve('test/test-note.txt'), '这是测试文本附件。\n关键数字：42。');

// ---- CDP 客户端 ----
const targets = await (await fetch('http://127.0.0.1:9222/json')).json();
const page = targets.find(t => t.type === 'page' && t.url.includes('index.html'));
if (!page) { console.error('NO PAGE TARGET'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let mid = 0; const pending = new Map();
const consoleErrors = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('EXC: ' + JSON.stringify(m.params.exceptionDetails).slice(0, 400));
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push('CON: ' + m.params.args.map(a => a.value || a.description || '').join(' ').slice(0, 300));
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(method + ': ' + JSON.stringify(m.error))) : res(m.result));
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('EVAL: ' + JSON.stringify(r.exceptionDetails).slice(0, 500));
  return r.result.value;
};
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64'));
  console.log('  [shot]', name);
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok, extra) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (extra ? ' | ' + extra : '')); };

await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable');

// 0. 重置持久化状态，保证从首屏开始
await ev(`window.polychat.profileSave({v:1,savedAt:Date.now(),data:{}})`).catch(() => {});
await ev(`localStorage.clear(); location.reload(); 'ok'`).catch(() => {});
await sleep(11000);

// 1. 初始状态
await sleep(3000);
const cards = await ev(`document.querySelectorAll('.pcard').length`);
check('侧栏 9 个站点卡片', cards === 9, 'got ' + cards);
const wvs = await ev(`document.querySelectorAll('webview').length`);
check('webview 已挂载', wvs >= 8, 'got ' + wvs);
const states = await ev(`[...document.querySelectorAll('.pcard')].map(c=>c.querySelector('.pname').textContent.trim()+'='+c.querySelector('[data-role=state]').textContent.trim()).join(', ')`);
console.log('  状态:', states);
check('调校弹层初始不可见', await ev(`getComputedStyle(document.getElementById('tunerScrim')).display === 'none'`));
check('附件行初始不可见', await ev(`getComputedStyle(document.getElementById('attRow')).display === 'none'`));
await shot('01-initial');

// 2. 演示轮次
await ev(`document.getElementById('heroDemoBtn').click()`);
let done = false;
for (let i = 0; i < 40; i++) { await sleep(1000); done = await ev(`!!document.querySelector('.rcard.done')`); if (done) break; }
check('演示站点完成一轮自动对话', done);
const replyText = await ev(`(document.querySelector('.rcard.done .rcard-body')||{}).textContent||''`);
check('回复内容正确抓取', replyText.includes('DemoMind') && replyText.includes('聚合'), replyText.slice(0, 60));
await shot('02-demo-round');

// 3. 附件（图片 + 文本文件）并发送第二轮
const doc = await send('DOM.getDocument');
const fi = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#fileInput' });
await send('DOM.setFileInputFiles', { files: [testImg, path.resolve('test/test-note.txt')], nodeId: fi.nodeId });
await sleep(800);
const chips = await ev(`document.querySelectorAll('.att-chip').length`);
check('附件 chips 渲染', chips === 2, 'got ' + chips);
await ev(`(()=>{const t=document.getElementById('promptInput');t.value='请告诉我附件里的关键数字是多少？';t.dispatchEvent(new Event('input',{bubbles:true}));})()`);
await shot('03-attachments');
await ev(`document.getElementById('sendBtn').click()`);
let done2 = false;
for (let i = 0; i < 40; i++) { await sleep(1000); done2 = await ev(`document.querySelectorAll('.rcard.done').length >= 2`); if (done2) break; }
check('第二轮（含附件）完成', done2);
const r2 = await ev(`[...document.querySelectorAll('.rcard.done .rcard-body')].pop().textContent`);
check('图片粘贴链路生效', r2.includes('1 张图片'), r2.slice(0, 80));
const userBubble2 = await ev(`[...document.querySelectorAll('.user-bubble')].pop().textContent`);
check('文本附件并入正文/展示', userBubble2.includes('test-note.txt'));
await shot('04-round2');

// 4. 站点窗口 tab + 手动抓取
await ev(`document.querySelector('.tab[data-tab="demo"]').click()`); await sleep(500); await ev(`document.querySelector('.wv-wrap[data-pid="demo"] [data-wv="tune"]').click()`);
await sleep(600);
const wvVisible = await ev(`document.querySelector('.wv-wrap[data-pid="demo"]').classList.contains('active')`);
check('站点窗口切换', wvVisible);
await shot('05-site-view');
await ev(`document.querySelector('.wv-wrap[data-pid="demo"] [data-wv="capture"]').click()`);
await sleep(1500);
const rounds = await ev(`document.querySelectorAll('.round').length`);
check('手动抓取生成新轮次', rounds === 3, 'got ' + rounds);
const backAgg = await ev(`document.getElementById('aggregateView').classList.contains('active')`);
check('抓取后回到聚合视图', backAgg);

// 5. 调校弹层
await ev(`document.querySelector('.tab[data-tab="demo"]').click()`); await sleep(500); await ev(`document.querySelector('.wv-wrap[data-pid="demo"] [data-wv="tune"]').click()`);
await sleep(400);
const tunerOpen = await ev(`!document.getElementById('tunerScrim').hidden`);
check('调校弹层打开', tunerOpen);
await shot('06-tuner');
await ev(`document.getElementById('tunerSave').click()`);
await sleep(300);
check('调校保存关闭', await ev(`document.getElementById('tunerScrim').hidden`));

// 6. 清空（确认弹层）+ 撤销
await ev(`document.getElementById('clearBtn').click()`);
await sleep(400);
check('清空确认弹层打开', await ev(`!document.getElementById('clearScrim').hidden`));
await ev(`document.getElementById('clearConfirm').click()`);
await sleep(600);
check('清空生效', await ev(`document.querySelectorAll('.round').length === 0`));
await ev(`[...document.querySelectorAll('.toast button')].find(b=>b.textContent==='撤销').click()`);
await sleep(500);
check('撤销恢复 3 轮', await ev(`document.querySelectorAll('.round').length === 3`));
await shot('07-restored');

// 7. 真实站点状态汇总
const realStates = await ev(`[...document.querySelectorAll('.pcard')].filter(c=>c.dataset.pid!=='demo').map(c=>c.dataset.pid+':'+c.querySelector('[data-role=state]').textContent.trim()).join(' ')`);
console.log('  真实站点:', realStates);

console.log('\n控制台错误数:', consoleErrors.length);
consoleErrors.slice(0, 10).forEach(e => console.log('  ', e));
console.log(`\n==== ${pass} passed, ${fail} failed ====`);
ws.close();
process.exit(fail ? 1 : 0);