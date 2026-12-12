// 套件 62（流式过程条 + Harness 步骤折叠）：
// A. 发送演示站点时，生成期间出现 .rcard-live（用时/已收字数），正文随流式增量增长，完成后过程条移除；
// B. Harness 步骤轨：普通工具步与终答默认折叠；待批准步骤默认展开并高亮且不可收起；确认后自动折叠；
//    手动展开/折叠与「展开全部/折叠全部」在重渲染后保持。
// 安全约束：仅本地演示站点发送；mock 步骤只注入 DOM，不写历史、不触发真实工具。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const PORT = Number(process.env.CDP_PORT || 9339);
const PROFILE = path.resolve('test/.tmp-62');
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

try {
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  fs.mkdirSync(PROFILE, { recursive: true });
  child = spawn(ELECTRON, ['.', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + PORT], { cwd: ROOT, stdio: 'ignore' });
  child.on('exit', () => {});
  await connectCDP();
  check('实例启动', await waitFor(`!!window.PolyChatDebug && !!document.querySelector('#acctBtn')`));
  await sleep(1200);
  await ev(`localStorage.setItem('pc.joined', JSON.stringify(['demo']));true`);
  await ev(`(()=>{const hx=document.querySelector('#hxToggle'); if(hx) hx.checked=false; const c=document.querySelector('#ctxToggle'); if(c) c.checked=false; return true})()`);
  await sleep(2500);

  // ---- A. 流式过程条 ----
  await ev(`window.PolyChatDebug.sendPrompt('请写一段较长的说明文字，用于观察流式刷新与过程条。', [], ['demo']);true`);
  const samples = [];
  const lives = [];
  let liveSeen = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    await sleep(350);
    const s = await tryEval(`(()=>{const c=document.querySelector('.rcard[data-pid="demo"]');if(!c)return null;const live=c.querySelector('.rcard-live');return JSON.stringify({len:(c.querySelector('.rcard-body').innerText||'').length,live:live?live.innerText:null,status:(c.querySelector('.rstatus')||{}).innerText||''})})()`);
    if (!s) continue;
    const o = JSON.parse(s);
    if (o.live) { lives.push(o.live); if (!liveSeen) liveSeen = o.live; }
    samples.push(o);
    if (/完成/.test(o.status)) break;
  }
  const lens = [...new Set(samples.map((s) => s.len))];
  const richLive = lives.find((t) => /已接收 \d+ 字/.test(t) && /\d+s/.test(t));
  check('生成期间出现流式过程条（用时/已收字数）', !!liveSeen && /生成中|排队中/.test(liveSeen) && !!richLive, JSON.stringify(lives.slice(0, 4)));
  check('正文随流式增量刷新（非一次性出现）', lens.length >= 2, 'len 采样=' + lens.join(','));
  await sleep(800);
  const afterDone = await ev(`(()=>{const c=document.querySelector('.rcard[data-pid="demo"]');return JSON.stringify({live:!!c.querySelector('.rcard-live'),status:c.querySelector('.rstatus').innerText})})()`);
  const ad = JSON.parse(afterDone);
  check('完成后过程条移除', ad.live === false && /完成/.test(ad.status), afterDone);

  // ---- B. Harness 时间线（分段回复 + 步骤折叠 + 终答在末尾） ----
  await ev(`(()=>{const r={id:'fold62',ts:'10:00',prompt:'折叠测试',hx:{},replies:{demo:{status:'done',text:'终答正文',html:'<p>终答正文</p>'}}};
    r.hx.demo=[
      {k:'phase',phase:1,text:'阶段 1 开始'},
      {k:'tool',tool:'fs.read',args:{path:'a.txt'},thought:'先读一下文件内容',obs:{ok:true,ms:12,preview:'文件内容预览'}},
      {k:'tool',tool:'fs.write',args:{path:'b.txt'},perm:'pending',thought:'需要写入文件'},
      {k:'tool',tool:'shell.exec',args:{cmd:'node x.js'},perm:'approved',obs:{ok:true,ms:30,preview:'执行成功'}},
      {k:'final',text:'最终答案'}
    ];
    window.PolyChatDebug.getHistory().push(r);renderRound(r,true);renderHxSteps(r,'demo');return true})()`);
  await sleep(500);
  const snap = JSON.parse(await ev(`(()=>{const card=document.querySelector('.round[data-rid="fold62"] .rcard[data-pid="demo"]');const ds=[...card.querySelectorAll('details.ag-step')];const say=card.querySelector('.hx-say');const first=ds[0];const fin=card.querySelector('details.ag-step.final');return JSON.stringify({n:ds.length,open:ds.map(d=>d.open),need:ds.map(d=>!!d.querySelector('.ag-need')),pending:ds.map(d=>d.classList.contains('pending')),sum:ds.map(d=>(d.querySelector('.ag-sum')||{}).textContent||''),divs:card.querySelectorAll('.hx-div').length,say:say?say.textContent:'',sayBefore:!!(say&&first&&(say.compareDocumentPosition(first)&Node.DOCUMENT_POSITION_FOLLOWING)),final:fin?fin.textContent:'',finalInDetails:!!(fin&&fin.querySelector('.ag-final')),finalOpen:!!(fin&&fin.open),bodyHidden:getComputedStyle(card.querySelector('.rcard-body')).display==='none',body:card.querySelector('.rcard-body').textContent})})()`));
  check('步骤渲染为可折叠条目且分隔条保留', snap.n === 4 && snap.divs === 1, JSON.stringify({ n: snap.n, divs: snap.divs }));
  check('工具步默认折叠', snap.open[0] === false && snap.open[2] === false, JSON.stringify(snap.open));
  check('待批准步骤默认展开并高亮', snap.open[1] === true && snap.need[1] === true && snap.pending[1] === true, JSON.stringify({ open: snap.open[1], need: snap.need[1] }));
  check('折叠态显示一行摘要', /文件内容预览/.test(snap.sum[0]), JSON.stringify(snap.sum));
  check('分段回复排在对应工具步之前', /先读一下文件内容/.test(snap.say) && snap.sayBefore === true, JSON.stringify({ say: snap.say, before: snap.sayBefore }));
  check('终答进气泡、final 步骤默认折叠', /最终答案/.test(snap.body) && snap.bodyHidden === false && snap.finalInDetails === true && snap.finalOpen === false, JSON.stringify({ bodyHidden: snap.bodyHidden, finalOpen: snap.finalOpen }));
  const sayNoise = await ev("window.PolyChatDebug.decisionSay('json 复制 下载\\n\\n```json\\n{\"final\":\"x\"}\\n```').trim()");
  check('代码块工具条噪声不进入分段回复', sayNoise === '', JSON.stringify(sayNoise));
  const numeric = JSON.parse(await ev(`(()=>{const box=document.createElement('div');box.innerHTML='<div id="pc-num-a">4</div><div id="pc-num-c"></div><button id="pc-num-s"></button>';document.body.appendChild(box);const r=guestPoll({response:['#pc-num-a'],composer:['#pc-num-c'],send:['#pc-num-s'],stop:['#pc-num-x']});const out={text:r.text,gen:r.generating};box.remove();return JSON.stringify(out)})()`));
  check('纯数字回答不被当成思考占位', numeric.text === '4' && numeric.gen === false, JSON.stringify(numeric));
  const oldNoise = await ev(`(()=>{const r=window.PolyChatDebug.getHistory().find(x=>x.id==='fold62');r.hx.demo[1].say='json 复制 下载';renderHxSteps(r,'demo');const card=document.querySelector('.round[data-rid="fold62"]');return [...card.querySelectorAll('.hx-say')].some((e)=>/json/i.test(e.textContent))})()`);
  check('旧历史里的 json 噪声也被清洗', oldNoise === false);

  // 待批准步骤点击不收起
  await ev(`(()=>{const d=document.querySelectorAll('.round[data-rid="fold62"] details.ag-step')[1];d.querySelector('summary').click();return true})()`);
  await sleep(200);
  const stillOpen = await ev(`document.querySelectorAll('.round[data-rid="fold62"] details.ag-step')[1].open`);
  check('待批准步骤不可收起', stillOpen === true);

  // 手动展开普通步，重渲染后保持
  await ev(`(()=>{const d=document.querySelectorAll('.round[data-rid="fold62"] details.ag-step')[0];d.querySelector('summary').click();return true})()`);
  await sleep(200);
  await ev(`(()=>{const r=window.PolyChatDebug.getHistory().find(x=>x.id==='fold62');renderHxSteps(r,'demo');return true})()`);
  await sleep(250);
  const kept = await ev(`document.querySelectorAll('.round[data-rid="fold62"] details.ag-step')[0].open`);
  check('手动展开在重渲染后保持', kept === true);

  // 确认后自动折叠
  await ev(`(()=>{const r=window.PolyChatDebug.getHistory().find(x=>x.id==='fold62');r.hx.demo[2].perm='approved';renderHxSteps(r,'demo');return true})()`);
  await sleep(250);
  const afterApprove = JSON.parse(await ev(`(()=>{const ds=[...document.querySelectorAll('.round[data-rid="fold62"] details.ag-step')];const d=ds[1];return JSON.stringify({open:d.open,need:!!d.querySelector('.ag-need')})})()`));
  check('确认后默认折叠且高亮消失', afterApprove.open === false && afterApprove.need === false, JSON.stringify(afterApprove));

  // 展开全部 / 折叠全部
  await ev(`(()=>{const b=document.querySelector('.round[data-rid="fold62"] [data-hxfold="all"]');b.click();return true})()`);
  await sleep(300);
  const allOpen = await ev(`[...document.querySelectorAll('.round[data-rid="fold62"] details.ag-step')].map(d=>d.open)`);
  check('展开全部生效', allOpen.every(Boolean), JSON.stringify(allOpen));
  await ev(`(()=>{const b=document.querySelector('.round[data-rid="fold62"] [data-hxfold="all"]');b.click();return true})()`);
  await sleep(300);
  const allClosed = await ev(`[...document.querySelectorAll('.round[data-rid="fold62"] details.ag-step')].map(d=>d.open)`);
  check('折叠全部生效', allClosed.every((v) => v === false), JSON.stringify(allClosed));

  // 清理 mock
  await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const i=h.findIndex(r=>r.id==='fold62');if(i>=0)h.splice(i,1);const el=document.querySelector('.round[data-rid="fold62"]');if(el)el.remove();if(!document.querySelector('#hero'))restoreHero();syncConversationChrome();return true})()`);
  await sleep(250);
  check('清理 mock 轮次', await ev(`!document.querySelector('.round[data-rid="fold62"]')`));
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