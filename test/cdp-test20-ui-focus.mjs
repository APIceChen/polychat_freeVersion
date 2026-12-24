// 套件 20：UI 重心改造 —— 左侧会话轨 / 链接窗口二级页 / 关联自动抓取 / Agent 工作台精简。
// 安全约束：连接与点击仅用本地演示站点；不触碰真实站点会话、不动 vault；
//           起始快照全部 pc.* localStorage，结束写回并 reload 校验用户真实数据完好。
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CDP_PORT = Number(process.env.CDP_PORT || 9222);
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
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
const clickTab = async (t) => { await ev(`(()=>{const e=document.querySelector('.tab[data-tab="${t}"]');if(e)e.click();return true})()`); await sleep(600); };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(1200); };
const escKey = async () => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(400); };
await connectCDP();
await reload();
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-20-backup.json'), JSON.stringify(S));
const hist0 = (() => { const ss = JSON.parse(S['pc.sessions'] || '[]'); const act = JSON.parse(S['pc.activeSession'] || 'null'); const a = ss.find((s) => s.id === act) || ss[0]; return a ? (a.rounds || []).length : JSON.parse(S['pc.history'] || '[]').length; })(); // 以当前会话 rounds 为准（pc.history 只是镜像，可能滞后）
const joined0 = S['pc.joined'], focused0 = S['pc.focused'] ?? null, def0 = S['pc.defaultPrimary'] ?? null;
console.log('snapshot: rounds=' + hist0 + ' keys=' + Object.keys(S).length);

// ---------- A. 左侧会话轨：聚合页面自有，切页不占位 ----------
const a0 = await ev(`(()=>{const bar=document.querySelector('#sessionBar');const b=bar.getBoundingClientRect();return JSON.stringify({inSidebar:!!bar.closest('.sidebar'),w:b.width,h:b.height,chips:document.querySelectorAll('#sessChips .sess-chip').length,n:window.PolyChatDebug.getSessions().length,total:document.querySelector('#sessTotal').textContent})})()`);
const A0 = JSON.parse(a0);
check('会话轨位于左侧侧栏且可见', A0.inSidebar && A0.w > 100 && A0.h > 60, a0);
check('会话轨渲染全部会话（当前卡片 + 其它会话 chips）', A0.chips + 1 === A0.n && /条会话/.test(A0.total), a0);
await clickTab('agent');
check('Agent 视图下聚合会话轨隐藏不占位', await ev(`document.querySelector('#sessionBar').getBoundingClientRect().width===0 && document.querySelector('.sidebar').getBoundingClientRect().width===0 && document.querySelector('#agentView .agent-rail').getBoundingClientRect().left<60`));
check('Agent 视图下「会话关联」入口随聚合页隐藏', await ev(`document.querySelector('#sessBindBtn').getBoundingClientRect().width===0`));
await shot('95-session-rail-agent');
// 新建两条会话 → chip 全量渲染 + 真实点击切换（聚合页自有侧栏）
const sidA = await ev(`window.PolyChatDebug.getActiveSession()`);
const sidB = await ev(`window.PolyChatDebug.newSessionAgg('UI20-乙').id`); await sleep(500);
const sidC = await ev(`window.PolyChatDebug.newSessionAgg('UI20-丙').id`); await sleep(500);
await clickTab('aggregate');
check('其它会话 chip 数 = 会话数 - 1（当前会话只出现一次）', await ev(`document.querySelectorAll('#sessChips .sess-chip').length===window.PolyChatDebug.getSessions().length-1`));
check('聚合视图下真实点击 chip 切回原会话', await realClick(`#sessChips .sess-chip[data-sess="${sidA}"]`));
await sleep(800);
check('切换后当前会话名更新', await ev(`window.PolyChatDebug.getActiveSession()===${JSON.stringify(sidA)} && document.querySelector('#sessCurName').textContent===window.PolyChatDebug.getSessions().find(s=>s.id===${JSON.stringify(sidA)}).name`));
check('chip 带轮数与关联徽标结构', await ev(`!!document.querySelector('#sessChips .sess-chip .sess-chip-name') && !!document.querySelector('#sessChips .sess-chip .sess-chip-meta')`));
check('聚合视图下会话轨同样可见', await ev(`document.querySelector('#sessionBar').getBoundingClientRect().width>100`));
await shot('96-session-rail-aggregate');

// ---------- B. 链接窗口二级页 ----------
check('真实点击「链接窗口」入口打开二级页', await realClick('#linkWinBtn'));
await sleep(500);
const b0 = await ev(`(()=>{const s=document.querySelector('#linkScrim');return JSON.stringify({open:!s.hidden,cards:s.querySelectorAll('.pcard').length,inModal:!!s.querySelector('#providerList'),allBtn:!!s.querySelector('#connectAllBtn'),refreshBtn:!!s.querySelector('#refreshAllBtn'),count:document.querySelector('#linkWinCount').textContent,joined:new Set(JSON.parse(localStorage.getItem('pc.joined')||'[]')).size})})()`);
const B0 = JSON.parse(b0);
check('站点卡片全部移入弹层（>=9）且批量按钮随迁', B0.open && B0.cards >= 9 && B0.inModal && B0.allBtn && B0.refreshBtn, b0);
check('入口徽标 = 参与聚合站点数', B0.count === String(B0.joined), b0);
await shot('97-link-modal');
await escKey();
check('Esc 关闭链接窗口', await ev(`document.querySelector('#linkScrim').hidden`));
await ev(`document.querySelector('#topStatus').click()`); await sleep(400);
check('顶部状态汇总可点击打开链接窗口', await ev(`!document.querySelector('#linkScrim').hidden`));
// 演示卡片本体点击：聚焦 + 打开窗口 + 自动关闭二级页
check('真实点击演示卡片本体', await fxClick('.pcard[data-pid="demo"] .pname'));
await sleep(900);
check('卡片导航后二级页自动关闭并切到站点标签', await ev(`document.querySelector('#linkScrim').hidden && (document.querySelector('.tab.active')||{}).dataset.tab==='demo'`));
// 默认采用星标（弹层内）
await ev(`window.PolyChatDebug.setDefaultPrimary('')`);
await realClick('#linkWinBtn'); await sleep(400);
check('弹层内真实点击星标设定默认采用', await fxClick('.pcard[data-pid="demo"] [data-act="defprimary"]'));
await sleep(300);
check('默认采用生效且弹层保持打开（可继续管理其它站点）', await ev(`window.PolyChatDebug.getDefaultPrimary()==='demo' && !document.querySelector('#linkScrim').hidden`));
await fxClick('.pcard[data-pid="demo"] [data-act="defprimary"]'); await sleep(300);
check('再次点击取消默认采用', await ev(`window.PolyChatDebug.getDefaultPrimary()===''`));
await ev(`document.querySelector('#linkClose').click()`); await sleep(300);

// ---------- C. 关联二级页：打开即自动抓取 ----------
await clickTab('aggregate');
check('真实点击「会话关联」打开二级页', await realClick('#sessBindBtn'));
await sleep(500);
check('历史按钮改为「重新读取」（自动抓取语义）', await ev(`document.querySelector('#bindHistBtn').textContent.trim()==='重新读取'`));
check('手动关联兜底行保持可见', await ev(`(()=>{const b=document.querySelector('#bindManual').getBoundingClientRect();return b.width>0&&b.height>0})()`));
// 切到演示站点：连接状态下自动读取（无需点任何按钮）
check('真实切换站点到演示', await realClick('#bindProviders .bind-p[data-bp="demo"]'));
const autoDone = await waitFor(`(()=>{const t=document.querySelector('#bindHistList').textContent;return !t.includes('正在读取')})()`, 12000);
check('切换站点后自动完成历史读取（无手动点击）', autoDone);
check('自动读取空结果给出引导文案而非旧「尚未读取历史」', await ev(`(()=>{const t=document.querySelector('#bindHistList').textContent;return !t.includes('尚未读取历史')&&(t.includes('未读取到历史会话')||t.includes('没有匹配')||document.querySelectorAll('#bindHistList .bind-hrow').length>0)})()`));
check('当前窗口会话信息自动刷新（非空渲染）', await ev(`document.querySelector('#bindCurInfo').textContent.trim().length>0`));
await shot('98-bind-auto');
// 未连接站点：自动读取立即落空并提示连接，不卡 busy
await realClick('#bindProviders .bind-p[data-bp="claude"]'); await sleep(900);
check('未连接站点自动读取不卡「正在读取」', await ev(`!document.querySelector('#bindHistList').textContent.includes('正在读取') && document.querySelector('#bindHistList').textContent.includes('站点未连接')`));
await ev(`document.querySelector('#bindClose').click()`); await sleep(300);

// ---------- D. Agent 工作台精简 ----------
await clickTab('agent');
const d0 = await ev(`(()=>{const q=s=>document.querySelector(s);const vis=s=>{const b=q(s).getBoundingClientRect();return b.width>0&&b.height>0};return JSON.stringify({advHidden:q('#agAdv').hidden,summary:q('#agAdvSummary').textContent,run:vis('#agRun'),stop:vis('#agStop'),exp:vis('#agExport'),relay:vis('#agRelay'),mem:vis('#agMemory'),imp:vis('#agImport'),bind:vis('#agBind'),toggle:vis('#agAdvToggle')})})()`);
const D0 = JSON.parse(d0);
check('高级选项默认收起且摘要一行可见', D0.advHidden && /\d+ 步 · \d+s · (自动|确认)/.test(D0.summary), d0);
check('运行/停止/导出常显', D0.run && D0.stop && D0.exp);
check('四个工具按钮 2×2 网格全部可见', D0.relay && D0.mem && D0.imp && D0.bind && D0.toggle);
await shot('99-agent-compact');
check('真实点击展开高级选项', await realClick('#agAdvToggle'));
await sleep(300);
check('展开后可见步数/超时/模式/截断与开关', await ev(`(()=>{const vis=s=>{const b=document.querySelector(s).getBoundingClientRect();return b.width>0&&b.height>0};const swVis=id=>{const b=document.querySelector(id).closest('.switch').getBoundingClientRect();return b.width>0&&b.height>0};return !document.querySelector('#agAdv').hidden&&document.querySelector('#agAdvToggle').getAttribute('aria-expanded')==='true'&&vis('#agStepsVal')&&vis('#agTimeout')&&vis('#agMode')&&vis('#agObsCap')&&swVis('#agAutoRead')&&swVis('#agEnv')&&swVis('#agMem')})()`));
const steps0 = await ev(`parseInt(document.querySelector('#agStepsVal').textContent,10)`);
await ev(`document.querySelector('#agStepsUp').click()`); await sleep(200);
check('步数 +1 后摘要同步', await ev(`document.querySelector('#agAdvSummary').textContent.includes('${steps0 + 1} 步')`));
await ev(`document.querySelector('#agStepsDown').click()`); await sleep(200);
await ev(`(()=>{const t=document.querySelector('#agTimeout');t.value='180';t.dispatchEvent(new Event('change',{bubbles:true}));return true})()`); await sleep(200);
check('超时改动后摘要同步（180s）', await ev(`document.querySelector('#agAdvSummary').textContent.includes('180s')`));
await ev(`(()=>{const t=document.querySelector('#agTimeout');t.value='120';t.dispatchEvent(new Event('change',{bubbles:true}));return true})()`); await sleep(200);
await shot('100-agent-adv-open');
check('再次点击收起高级选项', await realClick('#agAdvToggle'));
await sleep(300);
check('收起后恢复默认隐藏', await ev(`document.querySelector('#agAdv').hidden && document.querySelector('#agAdvToggle').getAttribute('aria-expanded')==='false'`));
// 空态快速目标：种子化但不运行
const runs0 = await ev(`window.PolyChatDebug.getAgentRuns().length`);
const qGoal = await ev(`document.querySelector('#agEmpty [data-qgoal]').dataset.qgoal`);
check('真实点击快速目标 chip', await realClick('#agEmpty [data-qgoal]'));
await sleep(400);
check('快速目标只种子化目标框、不立即运行', await ev(`document.querySelector('#agGoal').value===${JSON.stringify(qGoal)} && window.PolyChatDebug.getAgentRuns().length===${runs0}`));
check('「巡检工作区」立即运行入口仍在', await ev(`!!document.querySelector('#agDemoGoal')`));
await ev(`(()=>{document.querySelector('#agGoal').value='';return true})()`);

// ---------- E. 恢复用户真实数据 ----------
check('无控制台异常', errs.length === 0, errs.slice(0, 2).join(' ; '));
await ev(`(s=>{const keep=new Set(Object.keys(s));for(let i=localStorage.length-1;i>=0;i--){const k=localStorage.key(i);if(k.startsWith('pc.')&&!keep.has(k))localStorage.removeItem(k);}Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));location.reload();return true})(${JSON.stringify(S)})`);
await sleep(6000);
try { ws.close(); } catch (_) {}
await connectCDP(); await sleep(2500);
const fin = await ev(`(()=>{const D=window.PolyChatDebug;return JSON.stringify({rounds:D.getHistory().length,ui:document.querySelectorAll('#thread .round').length,sessions:D.getSessions().length,joined:localStorage.getItem('pc.joined'),focused:localStorage.getItem('pc.focused'),def:localStorage.getItem('pc.defaultPrimary'),chips:document.querySelectorAll('#sessChips .sess-chip').length})})()`);
const F = JSON.parse(fin);
check('恢复后历史/会话/参与配置/默认采用完好', F.rounds === hist0 && F.ui === hist0 && F.sessions === A0.n && F.joined === joined0 && F.focused === focused0 && F.def === def0 && F.chips === A0.n - 1, fin);
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
ws.close();
process.exit(fail ? 1 : 0);