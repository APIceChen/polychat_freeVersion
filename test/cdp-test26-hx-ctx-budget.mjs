// 套件 26：Harness 上下文预算主控制 —— ① 预算常量/动态观察上限/累计账目纯函数 ② 摘要 cap 收缩与收尾消息
//           ③ 协议经济性约束语 ④ demo 端到端账目落地（fed/in/基准，enforcement 跳过保证步序确定）
//           ⑤ 手动续跑硬上限渲染（resumes>=2 隐藏续跑按钮）。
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
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(1200); };
const lastRound = `(()=>{const h=window.PolyChatDebug.getHistory();return h[h.length-1]})()`;
const chainIdleFor = (text) => `(()=>{const r=${lastRound};if(!r||r.prompt!==${JSON.stringify(text)}||!r.hx||!r.replies.demo||r.replies.demo.status!=='done')return false;const s=r.hx.demo||[];const l=s[s.length-1];return !!l&&['final','cap','stop','plain','error'].indexOf(l.k)>=0&&window.PolyChatDebug.getHxActive().length===0})()`;
const sendUi = async (text) => {
  await ev(`(()=>{const i=document.querySelector('#promptInput');i.value=${JSON.stringify(text)};i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  await sleep(200);
  return realClick('#sendBtn');
};
await connectCDP();
await reload();
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-26-backup.json'), JSON.stringify(S));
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

// ---------- A. 预算常量 / 动态观察上限 / 累计账目（纯函数） ----------
const A = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;const b=D.getHxBudget();
const fake={hxCtx:{demo:1000},hx:{demo:[{tool:'fs.read',fed:500,in:120,obs:{preview:'x'.repeat(900)}},{k:'phase',fed:700},{k:'repair',fed:400,in:300},{k:'ctx',fed:600}]}};
const old={hx:{demo:[{tool:'fs.list',obs:{preview:'y'.repeat(300)}}]}};
const steps=[{tool:'fs.list',args:{path:'.'},obs:{ok:true,preview:'x'.repeat(3000)}},{tool:'fs.read',args:{path:'polychat/package.json'},obs:{ok:true,preview:'y'.repeat(3000)}}];
const goal='巡检工作区并确认技术栈';
return JSON.stringify({b,capFull:D.hxObsCap(24000),capMid:D.hxObsCap(1000),capLow:D.hxObsCap(300),capZero:D.hxObsCap(0),
ctx:D.hxCtxOf(fake,'demo'),ctxOld:D.hxCtxOf(old,'demo'),
dig300:D.hxDigest(steps,300),digDef:D.hxDigest(steps),
con300:D.hxContinueMsg(goal,steps,2,null,300),conDef:D.hxContinueMsg(goal,steps,2),
fin:D.hxCtxFinalMsg(goal,steps),
p:D.hxProtocol(goal,'环境快照：{}\\n','',b.max,b.phases),
liveDemo:D.hxLiveSite({id:'demo'})})})()`));
check('预算常量：24000 字 / 收尾阈值 900 / 回复预留 400 / 续跑硬顶 2 / 批准配额 4', A.b.ctxBudget === 24000 && A.b.ctxMin === 900 && A.b.ctxReply === 400 && A.b.resumeMax === 2 && A.b.gatedMax === 4, JSON.stringify(A.b));
check('步数/阶段安全阀保持不变（4×3=12，提醒 2）', A.b.max === 4 && A.b.phases === 3 && A.b.total === 12 && A.b.repair === 2);
check('动态观察上限：宽裕顶格 1600，剩余 1000→600，不足保底 200', A.capFull === 1600 && A.capMid === 600 && A.capLow === 200 && A.capZero === 200, JSON.stringify({ f: A.capFull, m: A.capMid, l: A.capLow, z: A.capZero }));
check('累计账目＝基准＋每步喂入＋大脑回复（含 phase/repair/ctx 分隔）', A.ctx === 1000 + 620 + 700 + 700 + 600, String(A.ctx));
check('旧轮次无 fed/in 按观察预览+开销估算（宁可高估）', A.ctxOld === 1600 + 360, String(A.ctxOld));
check('摘要 cap 收缩生效（300 上限）且默认仍千字内', A.dig300.length <= 325 && A.digDef.length < 700, 'dig300=' + A.dig300.length + ' digDef=' + A.digDef.length);
check('续跑消息随 digestCap 收缩且契约不变', A.con300.length < A.conDef.length && A.con300.startsWith('[[CONTINUE]]') && A.con300.endsWith('目标：巡检工作区并确认技术栈'));
check('上下文收尾消息：前缀 + 压缩摘要 + 目标在末尾', A.fin.startsWith('[[CTX-FINAL]]') && A.fin.includes('已完成步骤摘要') && A.fin.endsWith('目标：巡检工作区并确认技术栈'));
check('协议精简版含直接终答契约，阶段预算/目标位置不变', A.p.includes('直接写 Markdown 终答') && A.p.includes('[[CONTINUE]]') && A.p.includes('3 阶段 / 12 步') && A.p.endsWith('巡检工作区并确认技术栈'));
check('演示站点判定为非真实站点（enforcement 跳过）', A.liveDemo === false);

// ---------- B. demo 端到端：账目落地 + 步序不受 enforcement 影响 ----------
check('真实点击发送永不收尾演练（上下文账目）', await sendUi('永不收尾演练（上下文账目）'));

// ---------- B2. 监控 rail 溢出适配与防抖（长循环运行中实测） ----------
const hxRowSel = `#monRail .mon-row[data-mon^="hx:"]`;
const railN = `(()=>{const r=document.querySelector('${hxRowSel}');return r?r.querySelectorAll('.mon-step').length:0})()`;
const bIdle = chainIdleFor('永不收尾演练（上下文账目）');
check('监控 rail 运行中自动展开', await waitFor(`(()=>{const r=document.querySelector('${hxRowSel}');return !!r&&r.classList.contains('open')&&!!r.querySelector('.mon-body')})()`, 20000));
check('长循环步骤撑开滚动区（≥10 行）', await waitFor(`${railN}>=10`, 90000, 500));
const G = JSON.parse(await ev(`(()=>{const rail=document.querySelector('#monRail');const row=document.querySelector('${hxRowSel}');const b=row.querySelector('.mon-body');
const items=[...b.querySelectorAll('.mon-step,.mon-thought,.mon-empty')];
let overlap=0;for(let i=1;i<items.length;i++){if(items[i].getBoundingClientRect().top<items[i-1].getBoundingClientRect().bottom-0.5)overlap++;}
const thoughts=[...b.querySelectorAll('.mon-thought')];
const squashed=thoughts.filter(t=>t.getBoundingClientRect().height<10||t.scrollHeight>t.clientHeight+1).length;
return JSON.stringify({railOver:rail.scrollWidth>rail.clientWidth+1,rowOver:row.scrollWidth>row.clientWidth+1,
bodyCapped:b.clientHeight<=301,bodyScrolls:b.scrollHeight>b.clientHeight+1,overlap,squashed,thoughts:thoughts.length})})()`));
check('rail/行无横向溢出', !G.railOver && !G.rowOver, JSON.stringify(G));
check('步骤体高度受限但内容滚动（不再压缩子行）', G.bodyCapped && G.bodyScrolls, JSON.stringify({ cap: G.bodyCapped, scroll: G.bodyScrolls }));
check('思考行保持自然行高（无半行裁切）', G.thoughts > 0 && G.squashed === 0, JSON.stringify({ thoughts: G.thoughts, squashed: G.squashed }));
check('相邻步骤/思考行无垂直叠压', G.overlap === 0, String(G.overlap));
await shot('115-mon-rail-overflow');
// 节点保留：行/头部图标/首步节点跨步骤追加保持同一（动画不重放 = 不抖）
await ev(`(()=>{const r=document.querySelector('${hxRowSel}');window.__monRow=r;window.__monSvg=r.querySelector('.mon-head svg');window.__monStep0=r.querySelector('.mon-step');return true})()`);
const nA = await ev(railN);
await waitFor(`${railN}>${nA}||${bIdle}`, 30000, 400);
check('步骤追加后行/图标/首步节点保持同一（增量渲染）', await ev(`(()=>{const r=document.querySelector('${hxRowSel}');return r===window.__monRow&&r.querySelector('.mon-head svg')===window.__monSvg&&r.querySelector('.mon-step')===window.__monStep0})()`));
// 滚动跟随：贴底 → 新步骤后仍贴底；上滚阅读 → 原位恢复不跳顶
await ev(`(()=>{const b=document.querySelector('${hxRowSel} .mon-body');b.scrollTop=b.scrollHeight;return true})()`);
const nB = await ev(railN);
await waitFor(`${railN}>${nB}||${bIdle}`, 30000, 400);
check('贴底时新步骤自动跟随到底', await ev(`(()=>{const b=document.querySelector('${hxRowSel} .mon-body');return b.scrollHeight-b.clientHeight-b.scrollTop<4})()`));
await ev(`(()=>{const b=document.querySelector('${hxRowSel} .mon-body');b.scrollTop=0;return true})()`);
const nC = await ev(railN);
await waitFor(`${railN}>${nC}||${bIdle}`, 30000, 400);
check('上滚阅读时新步骤不打断（原位恢复）', await ev(`(()=>{const b=document.querySelector('${hxRowSel} .mon-body');return b.scrollTop<4})()`));

const bDone = await waitFor(chainIdleFor('永不收尾演练（上下文账目）'), 240000, 1000);
check('长循环收敛到 12 步 cap（demo 步序确定）', bDone);
const B = JSON.parse(await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;const D=window.PolyChatDebug;
return JSON.stringify({tools:s.filter(x=>x.tool).length,last:s[s.length-1].k,ctxSteps:s.filter(x=>x.k==='ctx').length,
fedTools:s.filter(x=>x.tool&&x.fed>0).length,fedRecorded:s.filter(x=>x.tool&&x.fed!=null).length,inTools:s.filter(x=>x.tool&&x.in>0).length,
fedPhases:s.filter(x=>x.k==='phase'&&x.fed>0).length,base:(r.hxCtx||{}).demo||0,ctx:D.hxCtxOf(r,'demo'),
head:(document.querySelector('.round:last-child .hx-head .hx-sub')||{}).textContent||''})})()`));
check('工具步 12 / cap 收尾 / demo 无上下文收尾分隔（enforcement 跳过）', B.tools === 12 && B.last === 'cap' && B.ctxSteps === 0, JSON.stringify({ tools: B.tools, last: B.last, ctxSteps: B.ctxSteps }));
check('每个工具步都记录回复长 in 与喂入账目 fed（9 步回灌 + 3 步并入摘要/未回灌记 0）', B.fedRecorded === 12 && B.fedTools === 9 && B.inTools === 12, JSON.stringify({ recorded: B.fedRecorded, fed: B.fedTools, in: B.inTools }));
check('阶段续跑消息也计入喂入账目', B.fedPhases === 2, String(B.fedPhases));
check('精简协议基准长度已记录（300–1000 字）且累计账目 > 基准', B.base > 300 && B.base < 1000 && B.ctx > B.base, JSON.stringify({ base: B.base, ctx: B.ctx }));
check('头部显示上下文用量 x/24k 字', /上下文 \d+(\.\d+)?k\/24k 字/.test(B.head) && B.head.includes('12/12 步'), B.head);
check('账目持久化到会话存档（fed/in/基准）', await ev(`(()=>{const ss=JSON.parse(localStorage.getItem('pc.sessions'));const s=ss.find(x=>x.id===localStorage.getItem('pc.activeSession').replace(/"/g,''));const r=s.rounds[s.rounds.length-1];return r.hx.demo[0].fed>0&&r.hx.demo[0].in>0&&(r.hxCtx||{}).demo>300})()`));
await shotSteps('113-hx-ctx-account');

// ---------- C. 手动续跑硬上限：resumes>=2 隐藏续跑按钮（渲染层） ----------
const C = JSON.parse(await ev(`(()=>{const r=${lastRound};const orig=r.hx.demo.slice();
const s=r.hx.demo;s.pop();s.push({k:'resume',phase:4,text:'手动续跑：追加 4 步预算（阶段 4）。'},{k:'resume',phase:5,text:'手动续跑：追加 4 步预算（阶段 5）。'},{k:'cap',text:'达到总步数上限 20 步（5 阶段 × 4 步），循环结束。'});
window.PolyChatDebug.renderHxSteps(r,'demo');
const hidden=!document.querySelector('.round:last-child .hx-steps [data-hxresume]');
const head=(document.querySelector('.round:last-child .hx-head .hx-sub')||{}).textContent||'';
r.hx.demo=orig;window.PolyChatDebug.renderHxSteps(r,'demo');window.PolyChatDebug.persistHistory();
const back=!!document.querySelector('.round:last-child .hx-steps [data-hxresume]');
return JSON.stringify({hidden,head,back,restored:r.hx.demo.length===orig.length&&r.hx.demo[r.hx.demo.length-1].k==='cap'})})()`));
check('续跑硬上限：2 次续跑后隐藏「继续循环」按钮', C.hidden === true);
check('头部预算按续跑扩为 12/20 步 · 阶段 5/5', C.head.includes('12/20 步') && C.head.includes('阶段 5/5'), C.head);
check('还原后按钮恢复且步骤原样（渲染测试不污染数据）', C.back === true && C.restored === true);
await shotSteps('114-hx-resume-hardcap');

// ---------- D. 还原真实数据 ----------
await ev(`(()=>{const S=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(S).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
const F = JSON.parse(await ev(`(()=>{const ss=JSON.parse(localStorage.getItem('pc.sessions')||'[]');return JSON.stringify({rounds:JSON.parse(localStorage.getItem('pc.history')||'[]').length,sessions:ss.length,joined:localStorage.getItem('pc.joined'),focused:localStorage.getItem('pc.focused'),def:localStorage.getItem('pc.defaultPrimary'),settings:localStorage.getItem('pc.settings'),active:localStorage.getItem('pc.activeSession')})})()`));
check('还原后轮数/会话数与快照一致', F.rounds === hist0 && F.sessions === sess0, JSON.stringify(F));
check('还原后参与/聚焦/默认采用/设置/当前会话与快照一致', F.joined === joined0 && F.focused === focused0 && F.def === def0 && F.settings === set0 && F.active === act0);
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
process.exit(fail ? 1 : 0);