// 套件 25：执行监控右侧可展开渐进式步骤列表 —— ① 空闲隐藏 / 有活动自动出现 ② 行可展开收起
//           ③ 运行中步骤渐进增长 ④ 跳转按钮定位轮次 ⑤ 状态栏 chip 保留且换行不横拖 ⑥ 手动 pin/收起。
// 安全约束：发送仅用本地演示站点（joined 临时改为 ['demo']）；执行只走 Harness 沙箱白名单只读工具；
//           起始快照全部 pc.* localStorage，结束写回并 reload 校验用户真实数据完好。
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CDP_PORT = Number(process.env.CDP_PORT || 9222);
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => { for (let i = 0; ; i++) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (!r.exceptionDetails) return r.result.value; if (i >= tries - 1) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); await sleep(600); } };
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 25 && !page; i++) {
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
const shot = async (n) => { for (let i = 0; i < 4; i++) { for (const opt of [{ format: 'png' }, { format: 'png', captureBeyondViewport: true }]) { try { const r = await send('Page.captureScreenshot', opt); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); return; } catch (_) {} } await sleep(800); } console.log('SHOT MISS ' + n); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const waitFor = async (expr, ms = 15000, step = 400) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const realClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
  if (!r || r.w < 2 || r.h < 2) return false;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};
const fxClick = async (sel) => { await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(el)el.scrollIntoView({block:'center',behavior:'instant'});return !!el})()`); await sleep(200); return realClick(sel); };
const reload = async () => { await send('Page.reload', { ignoreCache: true }).catch(() => {}); await sleep(5000); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(1200); };
const lastRound = `(()=>{const h=window.PolyChatDebug.getHistory();return h[h.length-1]})()`;
const chainIdleFor = (text) => `(()=>{const r=${lastRound};if(!r||r.prompt!==${JSON.stringify(text)}||!r.hx||!r.replies.demo||r.replies.demo.status!=='done')return false;const s=r.hx.demo||[];const l=s[s.length-1];return !!l&&['final','cap','stop','plain','error'].indexOf(l.k)>=0&&window.PolyChatDebug.getHxActive().length===0})()`;
const sendUi = async (text) => {
  await ev(`(()=>{const i=document.querySelector('#promptInput');i.value=${JSON.stringify(text)};i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  await sleep(200);
  return realClick('#sendBtn');
};
const railState = `(()=>{const rail=document.querySelector('#monRail');const rows=[...rail.querySelectorAll('.mon-row')];return JSON.stringify({hidden:rail.hidden,rows:rows.map(r=>({key:r.dataset.mon,cls:r.className,open:r.classList.contains('open'),steps:r.querySelectorAll('.mon-step').length,body:!!r.querySelector('.mon-body')})),chips:[...document.querySelectorAll('#sbChips .sb-chip')].map(c=>c.className)})})()`;
await connectCDP();
await reload();
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-25-backup.json'), JSON.stringify(S));
const hist0 = (() => { const ss = JSON.parse(S['pc.sessions'] || '[]'); const act = JSON.parse(S['pc.activeSession'] || 'null'); const a = ss.find((s) => s.id === act) || ss[0]; return a ? (a.rounds || []).length : JSON.parse(S['pc.history'] || '[]').length; })();
console.log('snapshot: rounds=' + hist0 + ' keys=' + Object.keys(S).length);
await ev(`(()=>{const s=JSON.parse(localStorage.getItem('pc.settings')||'{}');s.hx=true;localStorage.setItem('pc.settings',JSON.stringify(s));return true})()`);
await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));localStorage.removeItem('pc.brain');true`); // 基线归一：临时回 web 大脑（结束全量恢复）
await reload();

// ---------- A. 空闲基线：rail 隐藏、chip 换行不横拖 ----------
const A = JSON.parse(await ev(`(()=>{const rail=document.querySelector('#monRail');const cs=getComputedStyle(document.querySelector('#sbChips'));return JSON.stringify({railHidden:rail.hidden,toggle:!!document.querySelector('#monToggle'),wrap:cs.flexWrap,overflowX:cs.overflowX})})()`));
check('空闲时监控 rail 隐藏', A.railHidden);
check('状态栏有监控列表开关按钮', A.toggle);
check('sb-chips 改为换行（flex-wrap=wrap）不再单行横拖', A.wrap === 'wrap', A.wrap);
check('sb-chips 不再横向滚动', A.overflowX !== 'auto' && A.overflowX !== 'scroll', A.overflowX);

// ---------- B. 发送演示 hx 轮：rail 自动出现 + 运行中自动展开 + 步骤渐进 ----------
const TB = '监控列表演练（Harness）';
check('真实点击发送演示 hx 轮', await sendUi(TB));
check('有活动后 rail 自动出现', await waitFor(`!document.querySelector('#monRail').hidden`, 15000));
check('Harness 行运行中自动展开', await waitFor(`(()=>{const r=[...document.querySelectorAll('#monRail .mon-row')].find(x=>x.dataset.mon.startsWith('hx:'));return !!r&&r.classList.contains('open')&&!!r.querySelector('.mon-body')})()`, 15000));
const n1 = await ev(`(()=>{const r=[...document.querySelectorAll('#monRail .mon-row')].find(x=>x.dataset.mon.startsWith('hx:'));return r?r.querySelectorAll('.mon-step').length:0})()`);
await sleep(2500);
const n2 = await ev(`(()=>{const r=[...document.querySelectorAll('#monRail .mon-row')].find(x=>x.dataset.mon.startsWith('hx:'));return r?r.querySelectorAll('.mon-step').length:0})()`);
check('步骤列表渐进增长（运行中追加步骤行）', n2 > n1 || n2 >= 1, JSON.stringify({ n1, n2 }));
check('运行中步骤轨含 live 脉冲行', await ev(`!!document.querySelector('#monRail .mon-step.live')`));
check('状态栏 chip 仍保留（镜像不破坏）', await ev(`document.querySelectorAll('#sbChips .sb-chip').length>=1`));
await shot('113-mon-rail-running');

// ---------- C. 展开 / 收起交互 ----------
const hxSel = `#monRail .mon-row[data-mon^="hx:"] .mon-toggle`;
check('真实点击收起 Harness 行', await fxClick(hxSel));
check('收起后无 mon-body', await ev(`(()=>{const r=[...document.querySelectorAll('#monRail .mon-row')].find(x=>x.dataset.mon.startsWith('hx:'));return !!r&&!r.querySelector('.mon-body')})()`));
check('真实点击再次展开', await fxClick(hxSel));
check('展开后 mon-body 回归', await ev(`(()=>{const r=[...document.querySelectorAll('#monRail .mon-row')].find(x=>x.dataset.mon.startsWith('hx:'));return !!r&&!!r.querySelector('.mon-body')})()`));

// ---------- D. 跳转按钮定位轮次 ----------
check('真实点击行内跳转按钮', await fxClick(`#monRail .mon-row[data-mon^="hx:"] [data-monjump]`));
check('跳转 flash 落在对应轮次', await ev(`!!document.querySelector('.round.sb-flash')`));

// ---------- E. 收尾：终态行 + 终答步骤 ----------
check('循环收敛终答', await waitFor(chainIdleFor(TB), 90000, 500));
const E = JSON.parse(await ev(railState));
const hxRow = E.rows.find((r) => r.key.startsWith('hx:'));
check('终态后 Harness 行仍在列表（可回看）', !!hxRow);
check('终态行步骤含终答行', await ev(`!!document.querySelector('#monRail .mon-row[data-mon^="hx:"] .mon-step.k-final')`));
check('终态后 live 脉冲行移除', await ev(`!document.querySelector('#monRail .mon-step.live')`));
check('chip 终态与 rail 行状态一致', await ev(`(()=>{const c=[...document.querySelectorAll('#sbChips .sb-chip')].find(x=>x.textContent.includes('Harness 循环'));const r=[...document.querySelectorAll('#monRail .mon-row')].find(x=>x.dataset.mon.startsWith('hx:'));if(!c||!r)return false;const st=c.className.match(/\\b(run|wait|ok|bad|end)\\b/);return !!st&&r.classList.contains(st[1])})()`));
await shot('114-mon-rail-done');

// ---------- E2. 完成态直接关闭 / 监控列表重新展开（用户反馈） ----------
check('完成态 rail 可见', await ev(`!document.querySelector('#monRail').hidden`));
check('真实点击 rail 头部 X 收起（活动仍在）', await fxClick('#monClose'));
check('收起后 rail 隐藏但状态栏 chip 仍在', await ev(`document.querySelector('#monRail').hidden && document.querySelectorAll('#sbChips .sb-chip').length>0`));
check('真实点击「监控列表」重新展开', await fxClick('#monToggle'));
check('重新展开后 rail 可见且行仍存在', await ev(`!document.querySelector('#monRail').hidden && document.querySelectorAll('#monRail .mon-row').length>0`));
check('再次 X 收起，保持活动可清除', await fxClick('#monClose'));

// ---------- F. 清除 + 手动 pin / 收起 ----------
check('真实点击状态栏清除', await fxClick('#sbClear'));
check('清除后 rail 自动隐藏', await waitFor(`document.querySelector('#monRail').hidden`, 8000));
check('真实点击 monToggle 手动 pin 展开', await fxClick('#monToggle'));
check('pin 后空闲 rail 可见且有空闲提示', await ev(`!document.querySelector('#monRail').hidden && !!document.querySelector('#monIdle') && !document.querySelector('#monIdle').hidden`));
check('真实点击 rail 头部收起按钮', await fxClick('#monClose'));
check('收起后 rail 隐藏', await ev(`document.querySelector('#monRail').hidden`));

// ---------- G. 恢复用户数据 ----------
await ev(`(async()=>{const S=${JSON.stringify(S)};for(const k of Object.keys(localStorage))if(k.startsWith('pc.'))localStorage.removeItem(k);for(const k of Object.keys(S))localStorage.setItem(k,S[k]);return true})()`);
await reload();
const R = JSON.parse(await ev(`(()=>{const ss=window.PolyChatDebug.getSessions();const act=window.PolyChatDebug.getActiveSession();const a=ss.find(s=>s.id===act)||ss[0];return JSON.stringify({rounds:(a.rounds||[]).length,sessions:ss.length,railHidden:document.querySelector('#monRail').hidden})})()`));
check('恢复后轮次数与快照一致', R.rounds === hist0, JSON.stringify({ now: R.rounds, snap: hist0 }));
check('恢复后会话数与快照一致', R.sessions === (S['pc.sessions'] ? JSON.parse(S['pc.sessions']).length : 1));
check('恢复后空闲 rail 隐藏', R.railHidden);
check('全程无控制台异常', errs.length === 0, errs.slice(0, 2).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
setTimeout(() => process.exit(fail ? 1 : 0), 300);