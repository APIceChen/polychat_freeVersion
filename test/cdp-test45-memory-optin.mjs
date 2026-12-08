// 套件 45（记忆库可选注入）：每条记忆可独立选择是否进入自动关联
//   ① 列表显示 自动/手动 状态；手动条目不进入聚合/Agent 自动上下文
//   ② 点击列表 pill 可单独切换；切换后下一轮立即生效
//   ③ 全选/全不选批量操作
//   ④ 编辑器的“参与自动关联”可保存并跨重载保持
//   ⑤ 手动搜索仍可查到仅手动条目（不删除、不只读丢失）
// 安全约束：demo-only；无真实站点；pc.* 快照/回写。
import fs from 'node:fs';
import path from 'node:path';

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => { for (let i = 0; ; i++) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (!r.exceptionDetails) return r.result.value; if (i >= tries - 1) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); await sleep(600); } };
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 30 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:' + CDP_PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {}
    if (!page) await sleep(700);
  }
  if (!page) throw new Error('找不到 PolyChat 页面 target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onclose = () => { const ps = [...pending.values()]; pending.clear(); ps.forEach((fn) => fn({ error: { message: 'WS_CLOSED' } })); };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
  await send('Runtime.enable'); await send('Page.enable');
}
const waitFor = async (expr, ms = 20000, step = 300) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemories === 'function'`, 25000); await sleep(800); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const realClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
  if (!r || r.w < 2 || r.h < 2) return false;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};
const sendUi = async (text) => {
  await ev(`(()=>{const i=document.querySelector('#promptInput');i.value=${JSON.stringify(text)};i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  await sleep(200);
  return realClick('#sendBtn');
};
const lastRound = `(()=>{const h=window.PolyChatDebug.getHistory();return h[h.length-1]})()`;
const doneFor = (text) => `(()=>{const r=${lastRound};return !!r&&r.prompt===${JSON.stringify(text)}&&r.replies&&r.replies.demo&&r.replies.demo.status==='done'})()`;
const memsOf = () => ev(`JSON.stringify(window.PolyChatDebug.getMemories())`).then(JSON.parse);

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMemories === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-45-backup.json'), JSON.stringify(S));

const now = Date.now();
const mems = [
  { id: 'm45a', title: '公开约定', body: '项目代号北辰，公开约定可以自动关联。', tags: ['公开'], sid: '', ts: now, updatedAt: now, source: 'manual', tenantId: 'local', accountId: 'local', ownerId: 'local', visibility: 'private', sharedWith: [], autoInject: true, schemaVersion: 2 },
  { id: 'm45b', title: '私密笔记', body: '项目代号北辰，私密笔记不要自动注入。', tags: ['私密'], sid: '', ts: now + 1, updatedAt: now + 1, source: 'manual', tenantId: 'local', accountId: 'local', ownerId: 'local', visibility: 'private', sharedWith: [], autoInject: false, schemaVersion: 2 },
  { id: 'm45c', title: '手动备注', body: '项目代号北辰，手动备注。', tags: ['手动'], sid: '', ts: now + 2, updatedAt: now + 2, source: 'manual', tenantId: 'local', accountId: 'local', ownerId: 'local', visibility: 'private', sharedWith: [], autoInject: false, schemaVersion: 2 }
];
await ev(`(()=>{localStorage.setItem('pc.memory',JSON.stringify(${JSON.stringify(mems)}));localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));localStorage.setItem('pc.memAuto','true');localStorage.removeItem('pc.memoryEmbed');return true})()`);
await reload();
check('demo 已连接', await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('demo-site')`, 25000));

// ---------- A. 列表状态 ----------
await ev(`document.querySelector('#memoryBtn').click(); true`); await sleep(500);
const pills = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('#memList [data-memauto]')].map((x)=>({id:x.dataset.memauto,t:x.textContent,on:x.classList.contains('on')})))`));
check('列表显示自动/手动状态', pills.find((x) => x.id === 'm45a').on === true && pills.find((x) => x.id === 'm45b').on === false && pills.find((x) => x.id === 'm45c').on === false, JSON.stringify(pills));
await ev(`document.querySelector('#memoryClose').click(); true`); await sleep(300);

// ---------- B. 首轮只注入自动条目 ----------
const text = '项目代号北辰是什么？';
check('发送首轮问题', await sendUi(text));
check('首轮完成', await waitFor(doneFor(text), 30000, 300));
const r1 = JSON.parse(await ev(`JSON.stringify({titles:(${lastRound}).memTitles||[],mode:(${lastRound}).memMode||''})`));
check('首轮只注入公开约定，不注入私密/手动', r1.titles.includes('公开约定') && !r1.titles.includes('私密笔记') && !r1.titles.includes('手动备注'), JSON.stringify(r1));

// ---------- C. 单独切换后立即生效 ----------
await ev(`document.querySelector('[data-memauto="m45b"]').click(); true`); await sleep(300);
let M = await memsOf();
check('点击 pill 将私密笔记改为自动', M.find((m) => m.id === 'm45b').autoInject === true, JSON.stringify(M.map((m) => ({ id: m.id, auto: m.autoInject }))));
await ev(`document.querySelector('#memoryClose').click(); true`); await sleep(300);
const text2 = '项目代号北辰再确认一次？';
check('发送第二轮问题', await sendUi(text2));
check('第二轮完成', await waitFor(doneFor(text2), 30000, 300));
const r2 = JSON.parse(await ev(`JSON.stringify({titles:(${lastRound}).memTitles||[]})`));
check('切换后下一轮立即注入私密笔记', r2.titles.includes('私密笔记'), JSON.stringify(r2));

// ---------- D. 全选/全不选 ----------
await ev(`document.querySelector('#memoryBtn').click(); true`); await sleep(400);
await ev(`(()=>{const c=document.querySelector('#memAutoAllToggle');c.checked=false;c.dispatchEvent(new Event('change',{bubbles:true}));return true})()`); await sleep(300);
M = await memsOf();
check('全部自动关联开关关闭：所有条目均不自动注入', M.filter((m) => !m.draft).every((m) => m.autoInject === false), JSON.stringify(M.map((m) => m.autoInject)));
await ev(`(()=>{const c=document.querySelector('#memAutoAllToggle');c.checked=true;c.dispatchEvent(new Event('change',{bubbles:true}));return true})()`); await sleep(300);
M = await memsOf();
check('全部自动关联开关开启：所有条目均自动注入', M.filter((m) => !m.draft).every((m) => m.autoInject === true), JSON.stringify(M.map((m) => m.autoInject)));

// ---------- E. 编辑器保存并跨重载保持 ----------
const clickItem = await ev(`(()=>{const b=[...document.querySelectorAll('#memList .mem-item')].find((x)=>x.textContent.includes('私密笔记'));if(!b)return false;b.click();return true})()`);
check('选中私密笔记', clickItem);
await ev(`(()=>{const c=document.querySelector('#memAutoInject');c.checked=false;document.querySelector('#memSave').click();return true})()`);
await sleep(500);
M = await memsOf();
check('编辑器关闭自动关联并保存', M.find((m) => m.id === 'm45b').autoInject === false, JSON.stringify(M.find((m) => m.id === 'm45b')));
await reload();
M = await memsOf();
check('重载后自动关联状态保持', M.find((m) => m.id === 'm45b').autoInject === false, JSON.stringify(M.map((m) => ({ id: m.id, auto: m.autoInject }))));

// ---------- F. 手动搜索仍可见 ----------
const hit = JSON.parse(await ev(`(()=>{const r=window.PolyChatDebug.searchMemoryIndex('私密笔记',{limit:5});return JSON.stringify({total:r?r.total:0,titles:(r?r.items:[]).map((m)=>m.title)})})()`));
check('手动搜索仍能查到仅手动条目', hit.total >= 1 && hit.titles.includes('私密笔记'), JSON.stringify(hit));

await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);