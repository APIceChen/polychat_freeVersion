// 套件 24：Harness 重试/续跑机制 —— ① cap/stop 终态不再挂「待批准」琥珀 ② 「继续循环」保留步骤断点续跑
//           ③ cap 续跑追加一阶段预算（12→16） ④ 重试＝清空步骤从头开始（语义与续跑区分）。
// 安全约束：发送仅用本地演示站点（joined 临时改为 ['demo']）；执行只走 Harness 沙箱白名单只读工具；
//           起始快照全部 pc.* localStorage，结束写回并 reload 校验用户真实数据完好。
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => { for (let i = 0; ; i++) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (!r.exceptionDetails) return r.result.value; if (i >= tries - 1) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); await sleep(600); } };
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 25 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:9222/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {}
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
const shotSteps = async (n) => {
  await ev(`(()=>{const th=document.querySelector('#thread');const el=document.querySelector('.round:last-child .hx-steps');if(!th||!el)return false;th.style.scrollBehavior='auto';const tr=th.getBoundingClientRect(),er=el.getBoundingClientRect();th.scrollTop+=(er.top-tr.top)-30;return true})()`);
  await sleep(400); await shot(n);
  await ev(`(()=>{const th=document.querySelector('#thread');if(th)th.style.scrollBehavior='';return true})()`);
};
// 硬重载：file:// 启发式缓存可能回旧文件，ignoreCache 保证读到磁盘最新模块
const reload = async () => { await send('Page.reload', { ignoreCache: true }).catch(() => {}); await sleep(5000); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(1200); };
const lastRound = `(()=>{const h=window.PolyChatDebug.getHistory();return h[h.length-1]})()`;
const chainIdleFor = (text) => `(()=>{const r=${lastRound};if(!r||r.prompt!==${JSON.stringify(text)}||!r.hx||!r.replies.demo||r.replies.demo.status!=='done')return false;const s=r.hx.demo||[];const l=s[s.length-1];return !!l&&['final','cap','stop','plain','error'].indexOf(l.k)>=0&&window.PolyChatDebug.getHxActive().length===0})()`;
const sendUi = async (text) => {
  await ev(`(()=>{const i=document.querySelector('#promptInput');i.value=${JSON.stringify(text)};i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  await sleep(200);
  return realClick('#sendBtn');
};
const hxChip = `window.PolyChatDebug.getActivity().filter(a=>a.label==='Harness 循环').map(a=>a.state).join(',')`;
const headOf = `(document.querySelector('.round:last-child .hx-head .hx-sub')||{}).textContent||''`;
await connectCDP();
await reload();
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-24-backup.json'), JSON.stringify(S));
const hist0 = (() => { const ss = JSON.parse(S['pc.sessions'] || '[]'); const act = JSON.parse(S['pc.activeSession'] || 'null'); const a = ss.find((s) => s.id === act) || ss[0]; return a ? (a.rounds || []).length : JSON.parse(S['pc.history'] || '[]').length; })();
const sess0 = S['pc.sessions'] ? JSON.parse(S['pc.sessions']).length : 1;
const joined0 = S['pc.joined'] ?? null, focused0 = S['pc.focused'] ?? null, def0 = S['pc.defaultPrimary'] ?? null, set0 = S['pc.settings'] ?? null, act0 = S['pc.activeSession'] ?? null;
console.log('snapshot: rounds=' + hist0 + ' keys=' + Object.keys(S).length);
await ev(`(()=>{const s=JSON.parse(localStorage.getItem('pc.settings')||'{}');s.hx=true;localStorage.setItem('pc.settings',JSON.stringify(s));return true})()`);
await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));localStorage.removeItem('pc.brain');true`); // 基线归一：临时回 web 大脑（结束全量恢复）
await reload();
check('Harness 开关已开启（基线归一）', await ev(`document.querySelector('#hxToggle').checked===true`));
check('演示站点已连接就绪', await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('demo-site')`, 20000));
await sleep(1500);

// ---------- A. cap 终态：状态栏不再挂琥珀「待批准」，卡内出现「继续循环」 ----------
const TA = '永不收尾演练（Harness）';
check('真实点击发送长循环（用于 cap）', await sendUi(TA));
check('循环跑到总上限 cap', await waitFor(chainIdleFor(TA), 120000, 500));
const A = JSON.parse(await ev(`(()=>{const s=${lastRound}.hx.demo;return JSON.stringify({tools:s.filter(x=>x.tool).length,last:s[s.length-1].k,capText:s[s.length-1].text,head:${headOf},chip:${hxChip},resumeBtn:!!document.querySelector('.round:last-child .hx-steps [data-hxresume]'),chipDom:(()=>{const c=[...document.querySelectorAll('#sbChips .sb-chip')].find(x=>x.textContent.includes('Harness 循环'));return c?c.className+'|'+c.textContent:''})()})})()`));
check('12 步 cap 终态（4×3）', A.tools === 12 && A.last === 'cap', JSON.stringify({ tools: A.tools, last: A.last }));
check('cap 后状态栏为中性终态 end（不再 wait/待批准）', A.chip === 'end', A.chip);
check('end chip 文案为「已结束」且非琥珀 wait 类', A.chipDom.includes('end') && !A.chipDom.includes('wait') && A.chipDom.includes('已结束'), A.chipDom.slice(0, 90));
check('cap 卡内出现「继续循环」按钮', A.resumeBtn);
check('cap 文案给出续跑/重试/工作台三条出路', /总步数上限 12 步/.test(A.capText) && A.capText.includes('继续循环') && A.capText.includes('Agent 工作台'), A.capText);
check('头部 12/12 步', A.head.includes('12/12 步'), A.head);
await shotSteps('110-hx-cap-end');

// ---------- B. cap 续跑：保留步骤 + 追加一阶段预算（12→16） ----------
const n0 = await ev(`${lastRound}.hx.demo.length`);
const prefix0 = await ev(`JSON.stringify(${lastRound}.hx.demo.slice(0,${n0 - 1}))`);
check('真实点击「继续循环」', await fxClick('.round:last-child .hx-steps [data-hxresume]'));
check('续跑立即落地「手动续跑」分隔条', await waitFor(`!!document.querySelector('.round:last-child .hx-steps .hx-div.resume')`, 15000));
const B1 = JSON.parse(await ev(`(()=>{const s=${lastRound}.hx.demo;return JSON.stringify({head:${headOf},n:s.length,prefix:JSON.stringify(s.slice(0,${n0 - 1})),repairs:s.filter(x=>x.k==='repair').length})})()`));
check('续跑后头部预算扩为 16 步 / 阶段 4/4', B1.head.includes('12/16 步') && B1.head.includes('阶段 4/4'), B1.head);
check('已有步骤原样保留（断点续跑而非重置）', B1.prefix === prefix0);
check('续跑不消耗协议修复次数（压缩续跑消息直接拿决策）', B1.repairs === 0, String(B1.repairs));
check('续跑循环再次跑到新上限 16 步', await waitFor(chainIdleFor(TA), 120000, 500));
const B2 = JSON.parse(await ev(`(()=>{const s=${lastRound}.hx.demo;return JSON.stringify({tools:s.filter(x=>x.tool).length,last:s[s.length-1].k,capText:s[s.length-1].text,head:${headOf},chip:${hxChip},resumes:s.filter(x=>x.k==='resume').length})})()`));
check('16 步 cap（12+4）且仅一条续跑分隔', B2.tools === 16 && B2.last === 'cap' && B2.resumes === 1, JSON.stringify({ tools: B2.tools, resumes: B2.resumes }));
check('新上限文案同步为 16 步', /总步数上限 16 步/.test(B2.capText), B2.capText);
check('二次 cap 仍为 end 终态', B2.chip === 'end', B2.chip);
await shotSteps('111-hx-resume-cap16');

// ---------- C. stop 断点续跑：不追加预算、从中断阶段继续 ----------
const TC = '永不收尾演练（Harness 手动续跑）';
check('真实点击发送长循环（用于 stop 续跑）', await sendUi(TC));
check('循环中可见「停止循环」', await waitFor(`!!document.querySelector('.round:last-child .hx-steps [data-hxstop]')`, 60000, 300));
check('真实点击停止', await fxClick('.round:last-child .hx-steps [data-hxstop]'));
check('停止后终态 stop 且状态栏 end', await waitFor(chainIdleFor(TC), 30000) && await ev(`(()=>{const s=${lastRound}.hx.demo;return s[s.length-1].k==='stop'})()`) && (await ev(hxChip)).split(',').pop() === 'end');
check('stop 卡内同样出现「继续循环」', await ev(`!!document.querySelector('.round:last-child .hx-steps [data-hxresume]')`));
const n1 = await ev(`${lastRound}.hx.demo.length`);
check('真实点击 stop 后的「继续循环」', await fxClick('.round:last-child .hx-steps [data-hxresume]'));
check('断点续跑产生新工具步（步数增长）', await waitFor(`${lastRound}.hx.demo.length>${n1}`, 30000));
const C1 = JSON.parse(await ev(`(()=>{const s=${lastRound}.hx.demo;return JSON.stringify({head:${headOf},repairs:s.filter(x=>x.k==='repair').length,resumes:s.filter(x=>x.k==='resume').length,stopGone:!s.some(x=>x.k==='stop')})})()`));
check('stop 续跑不追加预算（仍 /12 步）且无续跑分隔条', C1.head.includes('/12 步') && C1.resumes === 0, C1.head);
check('stop 标记被移除、未误触协议修复', C1.stopGone && C1.repairs === 0, JSON.stringify(C1));
check('续跑中仍可再次停止', await waitFor(`!!document.querySelector('.round:last-child .hx-steps [data-hxstop]')`, 30000, 300) && await fxClick('.round:last-child .hx-steps [data-hxstop]'));
check('再次停止后步数冻结', await waitFor(chainIdleFor(TC), 30000) && await ev(`(()=>{const n=${lastRound}.hx.demo.length;return new Promise(res=>setTimeout(()=>res(${lastRound}.hx.demo.length===n&&${lastRound}.hx.demo[n-1].k==='stop'),2500))})()`));
await shotSteps('112-hx-stop-resume');

// ---------- D. 重试语义：清空步骤从头开始（与续跑明确区分） ----------
check('重试按钮 Tooltip 明示清空从头', await ev(`(()=>{const b=document.querySelector('.round:last-child [data-ra="retry"]');return !!b&&/清空|从头/.test(b.getAttribute('data-tip')||'')})()`));
check('真实点击重试', await fxClick('.round:last-child [data-ra="retry"]'));
check('重试后步骤重置回阶段 1（/12 步、无续跑分隔）', await waitFor(`(()=>{const s=${lastRound}.hx.demo||[];const h=${headOf};return s.length>=1&&s[0].k==='tool'&&h.includes('阶段 1/3')&&h.includes('/12 步')&&!document.querySelector('.round:last-child .hx-div.resume')})()`, 30000));
check('重试首轮为阶段 1 工具步', await ev(`(()=>{const s=${lastRound}.hx.demo;return s[0].phase===1})()`));
check('重试循环中可停止收尾', await waitFor(`!!document.querySelector('.round:last-child .hx-steps [data-hxstop]')`, 30000, 300) && await fxClick('.round:last-child .hx-steps [data-hxstop]'));
check('停止收尾终态 stop', await waitFor(chainIdleFor(TC), 30000));

// ---------- E. 还原真实数据 ----------
await ev(`(()=>{const S=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(S).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
const F = JSON.parse(await ev(`(()=>{const ss=JSON.parse(localStorage.getItem('pc.sessions')||'[]');return JSON.stringify({rounds:JSON.parse(localStorage.getItem('pc.history')||'[]').length,sessions:ss.length,joined:localStorage.getItem('pc.joined'),focused:localStorage.getItem('pc.focused'),def:localStorage.getItem('pc.defaultPrimary'),settings:localStorage.getItem('pc.settings'),active:localStorage.getItem('pc.activeSession')})})()`));
check('还原后轮数/会话数与快照一致', F.rounds === hist0 && F.sessions === sess0, JSON.stringify(F));
check('还原后参与/聚焦/默认采用/设置/当前会话与快照一致', F.joined === joined0 && F.focused === focused0 && F.def === def0 && F.settings === set0 && F.active === act0);
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
process.exit(fail ? 1 : 0);