// 套件 23：Harness 支持度增强 —— ① 协议提示词/约束语 ② 违约提醒重输出 ③ 任务拆解·阶段续跑 ④ 总步数封顶 ⑤ 续跑中可停止。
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
// 截图前把步骤轨顶到视口上部：先关掉 #thread 平滑滚动（否则在途 smooth 动画会覆盖 instant 定位）
const shotSteps = async (n) => {
  await ev(`(()=>{const th=document.querySelector('#thread');const el=document.querySelector('.round:last-child .hx-steps');if(!th||!el)return false;th.style.scrollBehavior='auto';const tr=th.getBoundingClientRect(),er=el.getBoundingClientRect();th.scrollTop+=(er.top-tr.top)-30;return true})()`);
  await sleep(400); await shot(n);
  await ev(`(()=>{const th=document.querySelector('#thread');if(th)th.style.scrollBehavior='';return true})()`);
};
const reload = async () => { try { await send('Page.reload', { ignoreCache: true }); } catch (_) {} await sleep(3500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(1200); };
const lastRound = `(()=>{const h=window.PolyChatDebug.getHistory();return h[h.length-1]})()`;
// 终态判定：runProvider 收尾 await 期间 status 已 done 但 hx 尚未起步，仅看 status+hxActive 会误判完成
// 发送后必须等新轮真正入列：sendPrompt 先 await hxEnvLine 再 push round，
// 立即轮询 chainIdle 会在上一轮（已终态）上误判完成 → 读到尚未建 hx.demo 的新轮而崩溃。
const chainIdleFor = (text) => `(()=>{const r=${lastRound};if(!r||r.prompt!==${JSON.stringify(text)}||!r.hx||!r.replies.demo||r.replies.demo.status!=='done')return false;const s=r.hx.demo||[];const l=s[s.length-1];return !!l&&['final','cap','stop','plain','error'].indexOf(l.k)>=0&&window.PolyChatDebug.getHxActive().length===0})()`;
const sendUi = async (text) => {
  await ev(`(()=>{const i=document.querySelector('#promptInput');i.value=${JSON.stringify(text)};i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  await sleep(200);
  return realClick('#sendBtn');
};
await connectCDP();
await reload();
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-23-backup.json'), JSON.stringify(S));
const hist0 = (() => { const ss = JSON.parse(S['pc.sessions'] || '[]'); const act = JSON.parse(S['pc.activeSession'] || 'null'); const a = ss.find((s) => s.id === act) || ss[0]; return a ? (a.rounds || []).length : JSON.parse(S['pc.history'] || '[]').length; })();
const sess0 = S['pc.sessions'] ? JSON.parse(S['pc.sessions']).length : 1;
const joined0 = S['pc.joined'] ?? null, focused0 = S['pc.focused'] ?? null, def0 = S['pc.defaultPrimary'] ?? null, set0 = S['pc.settings'] ?? null, act0 = S['pc.activeSession'] ?? null;
console.log('snapshot: rounds=' + hist0 + ' keys=' + Object.keys(S).length);
// 基线归一：本套件需要 Harness 开启，直接写 settings 后 reload（结束按快照恢复真实设置）
await ev(`(()=>{const s=JSON.parse(localStorage.getItem('pc.settings')||'{}');s.hx=true;localStorage.setItem('pc.settings',JSON.stringify(s));return true})()`);
await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));localStorage.removeItem('pc.brain');true`); // 基线归一：临时回 web 大脑（结束全量恢复）
await reload();
check('Harness 开关已开启（基线归一）', await ev(`document.querySelector('#hxToggle').checked===true`));
check('演示站点已连接就绪', await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('demo-site')`, 20000));
await sleep(1500);

// ---------- A. 提示词 / 约束语：输出契约、白名单、路径规则、阶段预算 ----------
const A = JSON.parse(await ev(`(async()=>{const D=window.PolyChatDebug;const b=D.getHxBudget();const goal='巡检工作区并确认技术栈';const p=D.hxProtocol(goal,'环境快照：{}\\n','' ,b.max,b.phases);const w=D.hxProtocol(goal,'环境快照：{}\\n','',6);const guide=D.hxGuideText();const rep=D.hxRepairMsg('x'.repeat(900));const steps=[{tool:'fs.list',args:{path:'.'},obs:{ok:true,preview:'x'.repeat(3000)}},{tool:'fs.read',args:{path:'polychat/package.json'},obs:{ok:true,preview:'y'.repeat(3000)}}];const con=D.hxContinueMsg(goal,steps,2);const env=await D.hxEnvLine();return JSON.stringify({b,p,w,rep,con,env,guide,digest:D.hxDigest(steps)})})()`));
check('步数预算：每阶段 4 步 × 3 阶段 = 12 步，提醒上限 2 次', A.b.max === 4 && A.b.phases === 3 && A.b.total === 12 && A.b.repair === 2, JSON.stringify(A.b));
check('协议头 + 输出契约 + 只输出一个 JSON 代码块', A.p.includes('[[POLYCHAT-AGENT]] v1') && A.p.includes('输出契约') && A.p.includes('只输出一个 JSON 代码块') && A.p.includes('块外不要有任何文字'));
check('首轮只有输出规范和原问题，工具手册不在里面', A.p.includes('```json') && A.p.includes('"tool":"harness.guide"') && A.p.includes('"final":"给用户的终答纯文本"') && !A.p.includes('环境快照') && !A.p.includes('【可用工具】') && A.p.length < 900, 'len=' + A.p.length);
check('工具手册在 harness.guide 回调里', ['node', 'npm', 'npx', 'git', 'python', 'pip', 'dir', 'ls', 'pwd'].every((x) => A.guide.includes(x)) && A.guide.includes('cmd 内禁止') && A.guide.includes('【本机执行环境】') && A.guide.includes('python 脚本.py') && A.guide.includes('【执行分级】') && /Python：/.test(A.env));
check('路径规则在回调里：相对工作区 + 正斜杠 + 越界拒绝 + 切换工作区', A.guide.includes('正斜杠') && A.guide.includes('越出工作区会被沙箱拒绝') && A.guide.includes('「工作区」'));
check('合法 JSON 转义约束（双引号/反斜杠/换行）齐备', A.p.includes('\\"') && A.p.includes('\\\\') && A.p.includes('\\n'));
check('聚合模式声明阶段续跑预算且问题在末尾', A.p.includes('[[CONTINUE]]') && A.p.includes('3 阶段 / 12 步') && A.p.endsWith('问题：巡检工作区并确认技术栈'));
check('工作台模式（无阶段）只声明单阶段上限', A.w.includes('最多 6 步') && !A.w.includes('[[CONTINUE]]'));
check('违约提醒消息：前缀 + 重输出契约 + 原文截断', A.rep.startsWith('[[PROTOCOL-REPAIR]]') && A.rep.includes('且仅输出一个') && A.rep.length < 500, 'len=' + A.rep.length);
check('续跑消息：前缀 + 压缩摘要 + 不重复已成功步骤 + 目标在末尾', A.con.startsWith('[[CONTINUE]]') && A.con.includes('已完成步骤摘要') && A.con.includes('不要重复已成功的步骤') && A.con.endsWith('目标：巡检工作区并确认技术栈'));
check('摘要确实压缩（6000 字观察压到千字内）', A.digest.includes('fs.list') && A.digest.includes('fs.read') && A.digest.length < 700 && A.con.length < 1200, 'digestLen=' + A.digest.length + ' conLen=' + A.con.length);

// ---------- B. 输出不稳定：违约 → 约束提醒 → 合法决策 → 终答 ----------
check('真实点击发送不稳定输出演练', await sendUi('协议修复演练（Harness 不稳定）'));
const bDone = await waitFor(chainIdleFor('协议修复演练（Harness 不稳定）'), 90000, 800);
check('违约后循环仍收敛到终答（不再直接死掉）', bDone);
const B = JSON.parse(await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;return JSON.stringify({ks:s.map(x=>x.k),tools:s.filter(x=>x.tool).map(x=>x.tool),repairs:s.filter(x=>x.k==='repair').length,body:r.replies.demo.text,divs:document.querySelectorAll('.round:last-child .hx-steps .hx-div.repair').length,head:(document.querySelector('.round:last-child .hx-head .hx-sub')||{}).textContent||'',act:window.PolyChatDebug.getActivity().filter(a=>a.label==='Harness 循环').map(a=>a.state)})})()`));
check('步骤轨 = 协议修复 → fs.list → 终答', B.ks.join(',') === 'repair,tool,final' && B.tools.join(',') === 'fs.list', JSON.stringify(B.ks));
check('提醒只发 1 次即恢复（未耗尽预算）', B.repairs === 1, JSON.stringify(B));
check('终答如实汇报修复过程', B.body.includes('协议修复演练完成') && B.body.includes('PROTOCOL-REPAIR'), B.body.slice(0, 90));
check('卡内渲染琥珀色修复分隔条 + 阶段/总步数头', B.divs === 1 && B.head.includes('阶段 1/3') && B.head.includes('1/12 步'), B.head);
check('修复不占用工具步预算（仍只 1 步工具）', B.tools.length === 1 && B.act.includes('ok'), JSON.stringify(B.act));
check('修复步骤持久化到会话存档', await ev(`(()=>{const ss=JSON.parse(localStorage.getItem('pc.sessions'));const s=ss.find(x=>x.id===localStorage.getItem('pc.activeSession').replace(/"/g,''));const r=s.rounds[s.rounds.length-1];return r.hx.demo.some(x=>x.k==='repair')})()`));
await shotSteps('105-hx-protocol-repair');

// ---------- C. 任务拆解：阶段 1 走满 4 步 → 压缩续跑 → 阶段 2 终答 ----------
check('真实点击发送任务拆解演练', await sendUi('任务拆解演练（Harness）'));
const cDone = await waitFor(chainIdleFor('任务拆解演练（Harness）'), 120000, 800);
check('拆解循环完成（跨阶段续跑）', cDone);
const C = JSON.parse(await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;const ph=s.filter(x=>x.k==='phase');const card=document.querySelector('.round:last-child .rcard[data-pid="demo"]');const fin=card.querySelector('.hx-steps details.final');const bodyEl=card.querySelector('.rcard-body');const stepsEl=card.querySelector('.hx-steps');return JSON.stringify({n:s.length,ks:s.map(x=>x.k),tools:s.filter(x=>x.tool).map(x=>x.tool),phases:ph.map(x=>x.phase),phaseText:ph[0]&&ph[0].text,perms:s.filter(x=>x.tool).map(x=>x.perm),body:r.replies.demo.text,bodyShown:getComputedStyle(bodyEl).display!=='none',bodyAfterSteps:!!(stepsEl&&bodyEl&&(stepsEl.compareDocumentPosition(bodyEl)&Node.DOCUMENT_POSITION_FOLLOWING)),head:(document.querySelector('.round:last-child .hx-head .hx-sub')||{}).textContent||'',divs:document.querySelectorAll('.round:last-child .hx-steps .hx-div.phase').length,stepsDom:card.querySelectorAll('.hx-steps .ag-step').length,finalOut:!!(fin&&fin.querySelector('.ag-final')),finalOpen:!!(fin&&fin.open),md:window.PolyChatDebug.buildExportMarkdown()})})()`));
check('阶段 1 执行 4 步：fs.list → fs.read → fs.read → shell.exec', C.tools.join(',') === 'fs.list,fs.read,fs.read,shell.exec', JSON.stringify(C.tools));
check('步数用尽后落阶段标记并进入阶段 2 终答', C.phases.join(',') === '2' && C.ks.join(',') === 'tool,tool,tool,tool,phase,final' && C.n === 6, JSON.stringify({ phases: C.phases, ks: C.ks, n: C.n }));
check('阶段标记说明压缩了多少步上下文', /已压缩 4 步上下文/.test(C.phaseText || '') && /阶段 2\/3/.test(C.phaseText || ''), C.phaseText);
check('只读步骤全程自动执行（无需批准）', C.perms.slice(0, 4).every((x) => x === 'auto'), JSON.stringify(C.perms));
check('终答汇报拆解与续跑过程', C.body.includes('任务拆解演练完成') && C.body.includes('CONTINUE'), C.body.slice(0, 90));
check('头部显示阶段 2/3 · 4/12 步（不再是 4 步硬上限）', C.head.includes('阶段 2/3') && C.head.includes('4/12 步'), C.head);
check('卡内渲染阶段分隔条、4 工具步 + 折叠终答步齐备', C.divs === 1 && C.stepsDom === 5 && C.finalOut === true && C.finalOpen === false, JSON.stringify({ divs: C.divs, stepsDom: C.stepsDom, finalOut: C.finalOut, finalOpen: C.finalOpen }));
const nums = await ev(`[...document.querySelectorAll('.round:last-child .hx-steps .ag-idx,.round:last-child .hx-steps .hx-div-idx')].map((e)=>Number(e.textContent))`);
check('步骤序号连续，阶段分隔条也占用编号', nums.length === 6 && nums.every((n, i) => n === i + 1), JSON.stringify(nums));
const divStyle = JSON.parse(await ev(`(()=>{const d=document.querySelector('.round:last-child .hx-steps .hx-div.phase');return JSON.stringify({text:d.querySelector('span:last-child').textContent,idx:d.querySelector('.hx-div-idx').textContent,align:getComputedStyle(d).alignItems})})()`));
check('阶段分隔条文案精简，换行时序号/标签垂直居中', divStyle.text === '压缩 4 步上下文后继续' && divStyle.idx === '5' && divStyle.align === 'center', JSON.stringify(divStyle));
check('终答内容进气泡（步骤折叠不挡正文）', C.bodyShown === true && C.bodyAfterSteps === true && !!(C.body || '').length, JSON.stringify({ shown: C.bodyShown, afterSteps: C.bodyAfterSteps, len: (C.body || '').length }));
check('导出 Markdown 含阶段续跑轨迹', C.md.includes('Harness 步骤 5：phase') && C.md.includes('进入阶段 2/3 继续拆解任务'));
check('拆解步骤轨持久化（6 步含阶段标记）', await ev(`(()=>{const ss=JSON.parse(localStorage.getItem('pc.sessions'));const s=ss.find(x=>x.id===localStorage.getItem('pc.activeSession').replace(/"/g,''));const r=s.rounds[s.rounds.length-1];return r.hx.demo.length===6&&r.hx.demo.some(x=>x.k==='phase')})()`));
await shotSteps('106-hx-phase-continue');

// ---------- D. 永不收尾：总步数封顶 12 步（3 阶段），不再 4 步就断 ----------
check('真实点击发送永不收尾演练', await sendUi('永不收尾演练（Harness）'));
const dDone = await waitFor(chainIdleFor('永不收尾演练（Harness）'), 240000, 1000);
check('长循环最终收敛（封顶退出）', dDone);
const D = JSON.parse(await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;return JSON.stringify({tools:s.filter(x=>x.tool).length,phases:s.filter(x=>x.k==='phase').map(x=>x.phase),last:s[s.length-1].k,capText:s[s.length-1].text,n:s.length,head:(document.querySelector('.round:last-child .hx-head .hx-sub')||{}).textContent||''})})()`));
check('工具步达到 12 步（4×3），远超原 4 步上限', D.tools === 12, JSON.stringify(D));
check('两个阶段标记（2、3）后触发总上限 cap', D.phases.join(',') === '2,3' && D.last === 'cap' && D.n === 15, JSON.stringify({ phases: D.phases, last: D.last, n: D.n }));
check('上限文案说明总步数与后续出路', /总步数上限 12 步/.test(D.capText) && D.capText.includes('Agent 工作台'), D.capText);
check('头部计数停在阶段 3/3 · 12/12 步', D.head.includes('阶段 3/3') && D.head.includes('12/12 步'), D.head);
await shotSteps('107-hx-total-cap');

// ---------- E. 续跑过程中仍可停止 ----------
check('真实点击发送长循环（用于停止）', await sendUi('永不收尾演练（Harness 停止）'));
const eStop = await waitFor(`!!document.querySelector('.round:last-child .hx-steps [data-hxstop]')`, 60000, 300);
check('循环中可见「停止循环」', eStop);
check('真实点击停止', await fxClick('.round:last-child .hx-steps [data-hxstop]'));
const eDone = await waitFor(`window.PolyChatDebug.getHxActive().length===0`, 60000, 500);
check('停止后循环退出且留停止步骤', eDone && await ev(`(()=>{const s=${lastRound}.hx.demo;return s[s.length-1].k==='stop'})()`));
check('停止后不再继续续跑（步数冻结）', await ev(`(()=>{const n=${lastRound}.hx.demo.length;return new Promise(res=>setTimeout(()=>res(${lastRound}.hx.demo.length===n),2500))})()`));

// ---------- G. 终答富文本 + 增量渲染（修抖动 / 修格式） ----------
const G = JSON.parse(await ev(`(()=>{const md=window.PolyChatDebug.mdToHtml;const h=md('## 标题\\n\\n|a|b|\\n|--|--|\\n|1|2|\\n\\n\`\`\`js\\nlet x=1;\\n\`\`\`\\n\\n- 条目\\n');const bad=md('<img src=x onerror=alert(1)> <script>alert(1)<\/script>');const c=window.PolyChatDebug.getHistory().slice(-3)[0];const card=document.querySelector('.round[data-rid="'+c.id+'"]');return JSON.stringify({h2:h.includes('<h2>'),table:h.includes('<table>'),pre:h.includes('<pre>'),li:h.includes('<li>'),safe:!/<img|<script/i.test(bad),bodyHtml:c.replies.demo.html,cardTable:card.querySelectorAll('.rcard-body.rich table').length,cardH2:card.querySelectorAll('.rcard-body.rich h2').length,finalRich:card.querySelectorAll('.hx-steps .ag-final.rich h2').length})})()`));
check('mdToHtml 渲染标题/表格/代码块/列表', G.h2 && G.table && G.pre && G.li, JSON.stringify(G).slice(0, 120));
check('mdToHtml 转义原生 HTML（注入安全）', G.safe);
check('拆解终答回复卡走富文本（h2 + 表格落地）', G.bodyHtml.includes('<h2>') && G.bodyHtml.includes('<table>') && G.cardTable === 1 && G.cardH2 >= 1, JSON.stringify({ cardTable: G.cardTable, cardH2: G.cardH2 }));
check('步骤轨终答同样富文本（不再原样糊 ## 与 |）', G.finalRich >= 1, String(G.finalRich));
const G2 = await ev(`(()=>{const c=window.PolyChatDebug.getHistory().slice(-3)[0];const card=document.querySelector('.round[data-rid="'+c.id+'"]');const el=card.querySelector('.hx-steps .ag-step');window.PolyChatDebug.renderHxSteps(c,'demo');window.PolyChatDebug.renderHxSteps(c,'demo');return el===card.querySelector('.hx-steps .ag-step')&&el.isConnected})()`);
check('重渲染步骤轨保留既有节点（不全量重建、不重放动画）', G2 === true);
check('增量外壳 display:contents 不占布局', await ev(`(()=>{const s=document.querySelector('.hx-slot');return !!s&&getComputedStyle(s).display==='contents'})()`));
await ev(`(()=>{const c=window.PolyChatDebug.getHistory().slice(-3)[0];const th=document.querySelector('#thread');const el=document.querySelector('.round[data-rid="'+c.id+'"] .rcard-body');if(!th||!el)return false;th.style.scrollBehavior='auto';const tr=th.getBoundingClientRect(),er=el.getBoundingClientRect();th.scrollTop+=(er.top-tr.top)-20;return true})()`);
await sleep(400); await shot('108-hx-final-rich');
await ev(`(()=>{const th=document.querySelector('#thread');if(th)th.style.scrollBehavior='';return true})()`);

// ---------- F. 还原真实数据 ----------
await ev(`(()=>{const S=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(S).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
const F = JSON.parse(await ev(`(()=>{const ss=JSON.parse(localStorage.getItem('pc.sessions')||'[]');return JSON.stringify({rounds:JSON.parse(localStorage.getItem('pc.history')||'[]').length,sessions:ss.length,joined:localStorage.getItem('pc.joined'),focused:localStorage.getItem('pc.focused'),def:localStorage.getItem('pc.defaultPrimary'),settings:localStorage.getItem('pc.settings'),active:localStorage.getItem('pc.activeSession')})})()`));
check('还原后轮数/会话数与快照一致', F.rounds === hist0 && F.sessions === sess0, JSON.stringify(F));
check('还原后参与/聚焦/默认采用/设置/当前会话与快照一致', F.joined === joined0 && F.focused === focused0 && F.def === def0 && F.settings === set0 && F.active === act0, JSON.stringify({ F, exp: { joined: joined0, focused: focused0, def: def0, settings: set0, active: act0 } }));
check('历史 Harness 终答启动自愈为富文本（与 mdToHtml 同源）', await ev(`(()=>{const h=JSON.parse(localStorage.getItem('pc.history')||'[]');for(const rd of h){if(!rd.hx)continue;for(const pid of Object.keys(rd.replies||{})){const st=rd.hx[pid]||[];const last=st[st.length-1];const r=rd.replies[pid];if(last&&last.k==='final'&&r&&r.status==='done'&&r.html!==window.PolyChatDebug.mdToHtml(last.text))return false}}return true})()`));
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
process.exit(fail ? 1 : 0);