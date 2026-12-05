// 套件 27：封禁缓解（#31）—— ① 节奏闸纯函数（6–12s 抖动间隔 / 每站每日 30 轮上限 / 跨日重置）
//           ② 受限态到期自动解除 ③ demo 夹具真实管线：横幅检测→解禁时间解析→持久化→人工/自动发送硬拦截
//           ④ 横幅消失防抖解除（连续 2 次）→恢复正常轮 ⑤ 长循环运行中注入横幅→自动停止且步骤保留。
// 安全约束：发送仅用本地演示站点（joined 临时改为 ['demo']）；禁言横幅用 demo-site.html#bantest 夹具，
//           不向任何真实站点发送；起始快照全部 pc.* localStorage，结束写回并 reload 校验用户真实数据完好。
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
const reload = async () => { await send('Page.reload', { ignoreCache: true }).catch(() => {}); await sleep(5000); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(1200); };
const lastRound = `(()=>{const h=window.PolyChatDebug.getHistory();return h[h.length-1]})()`;
const chainIdleFor = (text) => `(()=>{const r=${lastRound};if(!r||r.prompt!==${JSON.stringify(text)}||!r.hx||!r.replies.demo||['done','failed'].indexOf(r.replies.demo.status)<0)return false;const s=r.hx.demo||[];const l=s[s.length-1];return !!l&&['final','cap','stop','plain','error'].indexOf(l.k)>=0&&window.PolyChatDebug.getHxActive().length===0})()`;
const sendUi = async (text) => {
  await ev(`(()=>{const i=document.querySelector('#promptInput');i.value=${JSON.stringify(text)};i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  await sleep(200);
  return realClick('#sendBtn');
};
// 夹具开关 + 立即扫描（同一 evaluate 内完成，避免与 5s 周期扫描竞态）
const setBan = async (on) => {
  const js = 'location.hash=' + JSON.stringify(on ? '#bantest' : '') + ';true';
  return ev(`(async()=>{const wv=window.PolyChatDebug.getRT().demo.wv;await wv.executeJavaScript(${JSON.stringify(js)});await window.PolyChatDebug.scanRestrictPid('demo');return true})()`);
};
await connectCDP();
await reload();
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-27-backup.json'), JSON.stringify(S));
const tRun = Date.now();
const hist0 = (() => { const ss = JSON.parse(S['pc.sessions'] || '[]'); const act = JSON.parse(S['pc.activeSession'] || 'null'); const a = ss.find((s) => s.id === act) || ss[0]; return a ? (a.rounds || []).length : JSON.parse(S['pc.history'] || '[]').length; })();
const sess0 = S['pc.sessions'] ? JSON.parse(S['pc.sessions']).length : 1;
const joined0 = S['pc.joined'], focused0 = S['pc.focused'], set0 = S['pc.settings'] ?? null, act0 = S['pc.activeSession'] ?? null;
console.log('snapshot: rounds=' + hist0 + ' keys=' + Object.keys(S).length);
await ev(`(()=>{const s=JSON.parse(localStorage.getItem('pc.settings')||'{}');s.hx=true;localStorage.setItem('pc.settings',JSON.stringify(s));return true})()`);
await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));localStorage.removeItem('pc.brain');true`); // 基线归一：临时回 web 大脑（结束全量恢复）
await reload();
check('Harness 开关已开启（基线归一）', await ev(`document.querySelector('#hxToggle').checked===true`));
check('演示站点已连接就绪', await waitFor(`(()=>{const rt=window.PolyChatDebug.getRT().demo;return !!rt&&!!rt.wv&&rt.ready&&window.PolyChatDebug.getSiteUrl('demo').includes('demo-site')})()`, 20000));
await sleep(1000);

// ---------- A. 节奏闸 / 每日上限 / 受限态到期（纯函数） ----------
const A = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;const now=Date.now();
const d1=D.paceDelayFor('x',now,now-1000),d2=D.paceDelayFor('x',now,now-20000),d3=D.paceDelayFor('x',now,0);
const day=(()=>{const d=new Date();return d.getFullYear()+'-'+(d.getMonth()+1)+'-'+d.getDate()})();
localStorage.setItem('pc.paceDaily',JSON.stringify({day,counts:{deepseek:30,kimi:29}}));
localStorage.setItem('pc.paceDailyCap','30');   // #36：上限默认不封死，此处显式配置 30 验证守卫
const gFull=D.paceGuard('deepseek',true),gLeft=D.paceGuard('kimi',true),gDemo=D.paceGuard('deepseek',false),left=D.paceDailyLeft('deepseek');
D.paceCountRound('kimi');
const persisted=JSON.parse(localStorage.getItem('pc.paceDaily')).counts.kimi;
localStorage.setItem('pc.paceDaily',JSON.stringify({day:'2000-1-1',counts:{deepseek:30}}));
const rollover=D.paceDailyLeft('deepseek');
localStorage.setItem('pc.restrict',JSON.stringify({demo:{until:now-1000,hit:'已被禁言',text:'t',ts:0,clean:0}}));
D.restrictRefresh();
const expired=D.restrictOf('demo');
const cleaned=!JSON.parse(localStorage.getItem('pc.restrict')).demo;
const msg=D.restrictMsg({hit:'已被禁言',until:now+86400000});
localStorage.removeItem('pc.paceDaily');localStorage.removeItem('pc.paceDailyCap');localStorage.removeItem('pc.restrict');D.restrictRefresh();
return JSON.stringify({d1,d2,d3,gFull,gLeft,gDemo,left,persisted,rollover,expired,cleaned,msg})})()`));
check('节奏闸间隔 6–12s 随机抖动（刚发过→等待；久未发/从未发→0）', A.d1 >= 5000 && A.d1 <= 11000 && A.d2 === 0 && A.d3 === 0, JSON.stringify({ d1: A.d1, d2: A.d2, d3: A.d3 }));
check('每日上限守卫（显式配置 cap=30）：30 满→拒；29→放；非真实站点跳过', A.gFull === false && A.gLeft === true && A.gDemo === true && A.left === 0);
check('自动轮计数持久化到 pc.paceDaily', A.persisted === 30, String(A.persisted));
check('跨日自动重置（旧日期账目作废）', A.rollover === 30, String(A.rollover));
check('受限态到期自动解除并清理存储', A.expired === null && A.cleaned === true);
check('受限提示含命中词与解禁时间', A.msg.includes('已被禁言') && A.msg.includes('至'), A.msg);

// ---------- B. 真实管线：夹具横幅 → 检测/解析/持久化 → 发送硬拦截 ----------
await setBan(true);
const B = JSON.parse(await ev(`(()=>{const r=window.PolyChatDebug.getRestrict().demo;return JSON.stringify({hit:r&&r.hit,until:r&&r.until,expect:new Date(2099,0,1,0,0).getTime(),persisted:!!(JSON.parse(localStorage.getItem('pc.restrict')||'{}').demo)})})()`));
check('横幅检测命中且解禁时间解析正确（2099-1-1 00:00）', /违反用户使用规范|已被禁言/.test(B.hit || '') && B.until === B.expect, JSON.stringify({ hit: B.hit, until: B.until }));
check('受限态持久化到 pc.restrict', B.persisted === true);
check('真实点击发送受限站点（人工发送同闸）', await sendUi('受限拦截演练（人工）'));
check('人工发送被硬拦截：failed + 站点受限', await waitFor(`(()=>{const r=${lastRound};return r&&r.prompt==='受限拦截演练（人工）'&&r.replies.demo&&r.replies.demo.status==='failed'&&/站点受限/.test(r.replies.demo.error||'')})()`, 20000));
check('Harness 首轮即受限→循环不运行（hxDrive 对 failed 首轮直接跳过，无工具步）', await ev(`(()=>{const r=${lastRound};const s=(r.hx&&r.hx.demo)||[];return s.filter(x=>x.tool).length===0&&window.PolyChatDebug.getHxActive().length===0&&(!s.length||s[s.length-1].k==='stop')})()`));
check('回复卡如实展示受限原因', await ev(`document.querySelector('.round:last-child').textContent.includes('站点受限')`));
await shot('116-restrict-block');

// ---------- C. 横幅消失防抖解除 → 恢复正常轮 ----------
await setBan(false);
const C1 = JSON.parse(await ev(`(()=>{const r=window.PolyChatDebug.getRestrict().demo;return JSON.stringify({still:!!r,clean:r&&r.clean})})()`));
check('横幅消失首次扫描不解除（防抖 clean=1）', C1.still === true && C1.clean === 1, JSON.stringify(C1));
await ev(`window.PolyChatDebug.scanRestrictPid('demo').then(()=>true)`);
check('连续两次消失后解除并清理存储', await ev(`(()=>{const D=window.PolyChatDebug;return D.restrictOf('demo')===null&&!(JSON.parse(localStorage.getItem('pc.restrict')||'{}').demo)})()`));
check('真实点击发送恢复轮', await sendUi('巡检工作区并确认技术栈'));
check('解除后正常 hx 轮收敛终答', await waitFor(chainIdleFor('巡检工作区并确认技术栈'), 90000, 500) && await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;return s[s.length-1].k==='final'})()`));

// ---------- D. 长循环运行中注入横幅 → 自动停止 + 步骤保留 ----------
const TD = '永不收尾演练（受限中断）';
check('真实点击发送长循环演练', await sendUi(TD));
check('循环运行中（≥3 工具步）', await waitFor(`(()=>{const r=${lastRound};return !!r&&r.prompt===${JSON.stringify(TD)}&&!!r.hx&&!!r.hx.demo&&r.hx.demo.filter(x=>x.tool).length>=3})()`, 90000, 500));
await setBan(true);
check('运行中注入横幅→循环自动停止（k=stop 站点受限）', await waitFor(chainIdleFor(TD), 60000, 500) && await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;return s[s.length-1].k==='stop'&&s[s.length-1].text.includes('站点受限')})()`));
const D1 = JSON.parse(await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;return JSON.stringify({tools:s.filter(x=>x.tool).length,active:window.PolyChatDebug.getHxActive().length})})()`));
check('已执行步骤保留（≥3 工具步）且循环不在运行', D1.tools >= 3 && D1.active === 0, JSON.stringify(D1));
await sleep(2500);
check('停止后不再追加新步骤', await ev(`(()=>{const r=${lastRound};return r.hx.demo.filter(x=>x.tool).length===${D1.tools}})()`));
await shot('117-restrict-midstop');
await setBan(false);
await ev(`window.PolyChatDebug.scanRestrictPid('demo').then(()=>true)`);
check('再次解除后受限态清空', await ev(`window.PolyChatDebug.restrictOf('demo')===null`));

// FR-2a 自动取证收尾：横幅夹具会真实触发 scanRestrictPid→banForensics 落盘画像（生产预期行为），
// 但测试不许在 docs/ban-forensics/ 留残留——删除本次运行期间生成的 demo 画像（pc.banLog 由快照还原兜底）。
const frLeft = (() => { try { return fs.readdirSync('docs/ban-forensics').filter((f) => /^ban-demo-.*\.md$/.test(f) && fs.statSync(path.join('docs/ban-forensics', f)).mtimeMs >= tRun - 5000); } catch (_) { return []; } })();
frLeft.forEach((f) => fs.rmSync(path.join('docs/ban-forensics', f)));
check('自动取证画像清理（本套件夹具生成的全部删除 ' + frLeft.length + ' 个）', true);

// ---------- E. 还原真实数据 ----------
await ev(`(()=>{const S=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(S).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
const F = JSON.parse(await ev(`(()=>{const ss=JSON.parse(localStorage.getItem('pc.sessions')||'[]');return JSON.stringify({rounds:JSON.parse(localStorage.getItem('pc.history')||'[]').length,sessions:ss.length,joined:localStorage.getItem('pc.joined'),focused:localStorage.getItem('pc.focused'),settings:localStorage.getItem('pc.settings'),active:localStorage.getItem('pc.activeSession')})})()`));
check('还原后轮数/会话数与快照一致', F.rounds === hist0 && F.sessions === sess0, JSON.stringify(F));
check('还原后参与/聚焦/设置/当前会话与快照一致', F.joined === joined0 && F.focused === focused0 && F.settings === set0 && F.active === act0);
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
setTimeout(() => process.exit(fail ? 1 : 0), 300);