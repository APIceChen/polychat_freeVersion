// 套件 28：#34 协议抗站点差异 —— ① 站点能力边界/批准语义/回复图片下载三条约束 ② 代码块壳污染（json 前缀+编辑按钮+行号槽）解析回退
//           ③ 终答里「请求批准」判违约 → 语义提醒 → fs.write 决策 → 批准闸门真的触发 → 观察带【回复图片】URL → 撤销清理。
// 安全约束：发送仅用本地演示站点（joined 临时改为 ['demo']）；执行只走 Harness 沙箱（fs.list 只读 + fs.write 演练后即撤销）；
//           不触达任何真实登录站点；起始快照全部 pc.* localStorage，结束写回并 reload 校验用户真实数据完好。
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
const fxClick = async (sel) => { await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return false;const d=el.closest('details');if(d&&!d.open){const s=d.querySelector('summary');if(s)s.click();}el.scrollIntoView({block:'center',behavior:'instant'});return !!el})()`); await sleep(250); return realClick(sel); };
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
// 批前硬重载：确保加载最新 src（协议/解析/演示夹具本轮均有改动）
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-28-backup.json'), JSON.stringify(S));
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

// ---------- A. 协议三条新约束 + 解析回退 + 图片抽取（静态面） ----------
const A = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;const b=D.getHxBudget();const goal='把站点生成的图片下载到工作区';
const p=D.hxProtocol(goal,'环境快照：{}\\n','',b.max,b.phases);
const qw='json{"thought":"这就为您生成图片并保存到工作区，请稍等。","tool":"shell.exec","args":{"cmd":"echo正在为您生成图片并保存至工作区，请稍等..."}\\n编辑\\n1\\n}';
const split='我先看一下工作区。\\n\`\`\`json\\n{"thought":"列目录","tool":"fs.list",\\n编辑\\n1\\n"args":{"path":"."}}\\n\`\`\`';
const gutter='\`\`\`json\\n1\\n{\\n2\\n  "thought": "列目录",\\n3\\n  "tool": "fs.list",\\n4\\n  "args": { "path": "." }\\n5\\n}\\n\`\`\`';
const okFence='\`\`\`json\\n{"thought":"看结构","tool":"fs.list","args":{"path":"."}}\\n\`\`\`';
const okRaw='{"thought":"按原样 Windows 路径巡检目录。","tool":"fs.list","args":{"path":"D:\\\\北京象新力项目\\\\个人文档\\\\创意开发\\\\polychat"}}';
const okMulti='{"thought":"x","tool":"fs.write","args":{"path":"a.txt","content":"line1\\\\n7\\\\nline2"}}';
const html='<p>图片已生成</p><img src="https://cdn.example.com/a.png"><img src="data:image/png;base64,AAAA"><img src="https://cdn.example.com/a.png"><img src="https://cdn.example.com/b.jpg"><img src="https://cdn.example.com/c.jpg"><img src="https://cdn.example.com/d.jpg">';
const apr=D.hxApprovalRepairMsg('图片已生成，请批准以下写入路径：polychat/test/x.png',['https://cdn.example.com/a.png']);
const rep=D.hxRepairMsg('x'.repeat(900));
return JSON.stringify({p,apr,repLen:rep.length,rep,
qw:D.parseAgentDecision(qw),split:D.parseAgentDecision(split),gutter:D.parseAgentDecision(gutter),
okFence:D.parseAgentDecision(okFence),okRaw:D.parseAgentDecision(okRaw),okMulti:D.parseAgentDecision(okMulti),
prose:D.parseAgentDecision('好的，我先看看工作区……让我整理一下思路。'),half:D.parseAgentDecision('{"thought":"只有思考"}'),
imgs:D.hxImgsOf(html),noImgs:D.hxImgsOf('<p>纯文本</p>')})})()`));
check('协议含【站点能力边界】：禁用站点自带技能/生图，超能力如实 final', A.p.includes('【站点能力边界】') && A.p.includes('禁止使用聊天站点自带的技能/工具') && A.p.includes('AI 生图') && A.p.includes('不要臆造已执行'));
check('协议含【批准语义】：闸门只由 tool 决策触发，禁止散文请求批准', A.p.includes('【批准语义】') && A.p.includes('禁止在 final 或散文里请求批准') && A.p.includes('只会让任务停摆'));
check('协议含【回复图片下载】：fs.write 脚本 + shell.exec node 两步', A.p.includes('【回复图片下载】') && A.p.includes('【回复图片】') && A.p.includes('fs.writeFileSync') && A.p.includes('node 相对路径.js'));
check('原有契约/预算/目标位置未被新约束破坏', A.p.includes('输出契约') && A.p.includes('3 阶段 / 12 步') && A.p.endsWith('目标：把站点生成的图片下载到工作区'));
check('千问实盘壳污染样本解析出 shell.exec（不再 repair×2→plain）', !!A.qw && A.qw.tool === 'shell.exec', JSON.stringify(A.qw));
check('裂壳样本（散文+代码块+行号插在字段间）解析出 fs.list', !!A.split && A.split.tool === 'fs.list' && A.split.args.path === '.', JSON.stringify(A.split));
check('逐行行号槽样本解析出 fs.list', !!A.gutter && A.gutter.tool === 'fs.list', JSON.stringify(A.gutter));
check('常规 fenced / 非法转义 Windows 路径解析不回归', (A.okFence || {}).tool === 'fs.list' && (A.okRaw || {}).tool === 'fs.list');
check('多行字符串里的数字行不被噪声清洗误删', (A.okMulti || {}).args && A.okMulti.args.content === 'line1\n7\nline2', JSON.stringify((A.okMulti || {}).args));
check('纯 prose / 半成品仍判违约（清洗不放宽契约）', A.prose === null && A.half === null);
check('图片抽取：只取 http(s)、去重、最多 3 个', A.imgs.length === 3 && A.imgs[0] === 'https://cdn.example.com/a.png' && A.imgs[2] === 'https://cdn.example.com/c.jpg', JSON.stringify(A.imgs));
check('无图回复返回空数组（演示站点其余演练步序不变）', A.noImgs.length === 0);
check('批准语义修复消息：前缀 + 闸门解释 + 下载两步 + 图片行', A.apr.startsWith('[[PROTOCOL-REPAIR]]') && A.apr.includes('批准闸门只会在你输出 tool 决策后自动弹出') && A.apr.includes('fs.write') && A.apr.includes('shell.exec') && A.apr.includes('【回复图片】https://cdn.example.com/a.png'));
check('违约提醒带反原生工具约束且长度仍受控（<500）', A.rep.includes('勿用站点自带技能替本机执行') && A.repLen < 500, 'len=' + A.repLen);

// ---------- B. 代码块壳污染端到端：首命中解析成功，零协议重试 ----------
const bText = '裂壳演练（Harness 代码块壳污染）';
check('真实点击发送裂壳演练', await sendUi(bText));
check('裂壳循环收敛到终答', await waitFor(chainIdleFor(bText), 90000, 800));
const B = JSON.parse(await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;return JSON.stringify({ks:s.map(x=>x.k),tools:s.filter(x=>x.tool).map(x=>x.tool),perms:s.filter(x=>x.tool).map(x=>x.perm),repairs:s.filter(x=>x.k==='repair').length,body:r.replies.demo.text,divs:document.querySelectorAll('.round:last-child .hx-steps .hx-div.repair').length,head:(document.querySelector('.round:last-child .hx-head .hx-sub')||{}).textContent||''})})()`));
check('步骤轨 = fs.list → 终答（零修复分隔条）', B.ks.join(',') === 'tool,final' && B.repairs === 0 && B.divs === 0, JSON.stringify(B.ks));
check('只读工具自动执行（无需批准）', B.tools.join(',') === 'fs.list' && B.perms.join(',') === 'auto', JSON.stringify(B.perms));
check('终答如实汇报壳污染被清洗', B.body.includes('裂壳演练完成') && B.body.includes('噪声清洗'), B.body.slice(0, 80));
check('头部计数 1/12 步（未浪费重试）', B.head.includes('阶段 1/3') && B.head.includes('1/12 步'), B.head);
await shotSteps('118-hx-gutter-recovery');

// ---------- C. 批准语义端到端：终答请求批准 → 语义提醒 → 工具决策 → 闸门触发 ----------
const cText = '批准语义演练（Harness 批准散文）';
check('真实点击发送批准语义演练', await sendUi(cText));
const cPend = await waitFor(`!!document.querySelector('.round:last-child .hx-steps [data-hxperm="yes"]')`, 90000, 500);
check('批准闸门真的弹出（不再在 final 处静默收尾）', cPend);
const C0 = JSON.parse(await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;const t=s.filter(x=>x.tool)[0]||{};const rep=s.filter(x=>x.k==='repair')[0]||{};return JSON.stringify({ks:s.map(x=>x.k),tool:t.tool,perm:t.perm,path:(t.args||{}).path,repText:rep.text||'',repFed:rep.fed||0,hasFinalYet:s.some(x=>x.k==='final'),btns:document.querySelectorAll('.round:last-child .hx-steps [data-hxperm]').length})})()`));
check('违约步在前：终答请求批准被判违约并发语义提醒', C0.ks.join(',') === 'repair,tool' && C0.hasFinalYet === false && /终答中请求批准/.test(C0.repText), JSON.stringify({ ks: C0.ks, repText: C0.repText }));
check('语义提醒计入喂入账目（不占工具步）', C0.repFed > 200, String(C0.repFed));
check('大脑改为输出 fs.write 下载脚本决策（待批准）', C0.tool === 'fs.write' && C0.perm === 'pending' && C0.path === 'polychat/test/demo-download.js' && C0.btns === 2, JSON.stringify({ tool: C0.tool, perm: C0.perm, path: C0.path }));
await shotSteps('119-hx-approval-gate');
check('真实点击「批准」', await fxClick('.round:last-child .hx-steps [data-hxperm="yes"]'));
check('批准后循环继续并收敛终答', await waitFor(chainIdleFor(cText), 90000, 800));
const C = JSON.parse(await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;const t=s.filter(x=>x.tool)[0]||{};return JSON.stringify({ks:s.map(x=>x.k),perm:t.perm,ok:!!(t.obs&&t.obs.ok),undo:!!(t.obs&&t.obs.undoId),undoBtn:!!document.querySelector('.round:last-child .hx-steps [data-hxundo]'),body:r.replies.demo.text,repairs:s.filter(x=>x.k==='repair').length,act:window.PolyChatDebug.getActivity().filter(a=>a.label==='Harness 循环').map(a=>a.state),head:(document.querySelector('.round:last-child .hx-head .hx-sub')||{}).textContent||''})})()`));
check('步骤轨 = 语义修复 → fs.write（已批准）→ 终答', C.ks.join(',') === 'repair,tool,final' && C.perm === 'approved' && C.ok === true, JSON.stringify({ ks: C.ks, perm: C.perm, ok: C.ok }));
check('只发 1 次语义提醒即恢复（未耗尽预算）', C.repairs === 1, String(C.repairs));
check('观察回灌带上【回复图片】URL（下载链路可用）', C.body.includes('观察含回复图片URL：是'), C.body.slice(-90));
check('终答汇报批准语义修复全过程', C.body.includes('批准语义演练完成') && C.body.includes('用户批准'), C.body.slice(0, 80));
check('终态 ok（不再挂琥珀待批准）+ 1/12 步', C.act.includes('ok') && C.head.includes('1/12 步'), JSON.stringify({ act: C.act, head: C.head }));
check('写入步骤持久化（含批准态与 undoId）', await ev(`(()=>{const ss=JSON.parse(localStorage.getItem('pc.sessions'));const s=ss.find(x=>x.id===localStorage.getItem('pc.activeSession').replace(/"/g,''));const r=s.rounds[s.rounds.length-1];const t=r.hx.demo.filter(x=>x.tool)[0];return t.perm==='approved'&&!!(t.obs&&t.obs.undoId)&&r.hx.demo.some(x=>x.k==='repair')})()`));
await shotSteps('120-hx-approval-done');
// 清理：撤销演练写入，工作区不留文件
check('真实点击「撤销写入」清理演练脚本', await fxClick('.round:last-child .hx-steps [data-hxundo]'));
check('撤销后演练脚本已从工作区消失', await ev(`(async()=>{const r=await window.polychat.harness.read({path:'polychat/test/demo-download.js'});const b=document.querySelector('.round:last-child .hx-steps [data-hxundo]');return (!r.ok)&&b&&b.disabled&&b.textContent==='已撤销'})()`));

// ---------- D. 还原真实数据 ----------
await ev(`(()=>{const S=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(S).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
const F = JSON.parse(await ev(`(()=>{const ss=JSON.parse(localStorage.getItem('pc.sessions')||'[]');return JSON.stringify({rounds:JSON.parse(localStorage.getItem('pc.history')||'[]').length,sessions:ss.length,joined:localStorage.getItem('pc.joined'),focused:localStorage.getItem('pc.focused'),def:localStorage.getItem('pc.defaultPrimary'),settings:localStorage.getItem('pc.settings'),active:localStorage.getItem('pc.activeSession')})})()`));
check('还原后轮数/会话数与快照一致', F.rounds === hist0 && F.sessions === sess0, JSON.stringify(F));
check('还原后参与/聚焦/默认采用/设置/当前会话与快照一致', F.joined === joined0 && F.focused === focused0 && F.def === def0 && F.settings === set0 && F.active === act0);
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
process.exit(fail ? 1 : 0);