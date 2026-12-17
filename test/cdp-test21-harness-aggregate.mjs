// 套件 21：聚合 Harness 循环 —— 提问 → LLM 查询命令 → 本机沙箱执行 → 观察回灌 → 终答。
// 安全约束：发送仅用本地演示站点（joined 临时改为 ['demo']）；执行只走 Harness 沙箱白名单；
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
const fxClick = async (sel) => { await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return false;const d=el.closest('details');if(d&&!d.open){const s=d.querySelector('summary');if(s)s.click();}el.scrollIntoView({block:'center',behavior:'instant'});return !!el})()`); await sleep(250); return realClick(sel); };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(1200); };
const lastRound = `(()=>{const h=window.PolyChatDebug.getHistory();return h[h.length-1]})()`;
// 终态判定：runProvider 收尾 await 期间 status 已 done 但 hx 尚未起步，仅看 status+hxActive 会误判完成
// 发送后必须等新轮真正入列（sendPrompt 先 await hxEnvLine 再 push），否则会在上一轮终态上误判完成
const chainIdleFor = (text) => `(()=>{const r=${lastRound};if(!r||r.prompt!==${JSON.stringify(text)}||!r.hx||!r.replies.demo||r.replies.demo.status!=='done')return false;const s=r.hx.demo||[];const l=s[s.length-1];return !!l&&['final','cap','stop','plain','error'].indexOf(l.k)>=0&&window.PolyChatDebug.getHxActive().length===0})()`;
const sendUi = async (text) => {
  await ev(`(()=>{const i=document.querySelector('#promptInput');i.value=${JSON.stringify(text)};i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  await sleep(200);
  return realClick('#sendBtn');
};
await connectCDP();
await reload();
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-21-backup.json'), JSON.stringify(S));
const hist0 = JSON.parse(S['pc.history'] || '[]').length;
const sess0 = S['pc.sessions'] ? JSON.parse(S['pc.sessions']).length : 1;
const joined0 = S['pc.joined'] ?? null, focused0 = S['pc.focused'] ?? null, def0 = S['pc.defaultPrimary'] ?? null, set0 = S['pc.settings'] ?? null, act0 = S['pc.activeSession'] ?? null;
console.log('snapshot: rounds=' + hist0 + ' keys=' + Object.keys(S).length);
// 基线归一：用户可能已开启 Harness（settings.hx=true），先运行时复位为关，保证「点击开启→持久化→重启保持」流程确定；结束按快照恢复真实设置
await ev(`(()=>{const t=document.querySelector('#hxToggle');if(t)t.checked=false;return true})()`);

// ---------- A. composer 开关：存在 / 可点 / 持久化 ----------
const a0 = await ev(`(()=>{const i=document.querySelector('#hxToggle');const l=i.closest('.switch');const b=l.getBoundingClientRect();const s=document.querySelector('#sendBtn').getBoundingClientRect();return JSON.stringify({exists:!!i,checked:i.checked,vis:b.width>40&&b.height>10,send:s.width>40,label:l.textContent.trim()})})()`);
const A0 = JSON.parse(a0);
check('Harness 执行开关存在且可见（发送按钮不受挤压）', A0.exists && A0.vis && A0.send, a0);
check('开关归一后为关闭（复位用户已开启状态）', A0.checked === false && A0.label.includes('Harness'), a0);
check('真实点击开关标签可开启', await realClick('.hx-switch'));
await sleep(300);
check('开启后写入 settings 持久化', await ev(`document.querySelector('#hxToggle').checked && JSON.parse(localStorage.getItem('pc.settings')).hx===true`));
await reload();
check('重启后开关保持开启', await ev(`document.querySelector('#hxToggle').checked===true`));
// 演示站点独占参与聚合：所有发送只落在本地模拟站
await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));localStorage.removeItem('pc.brain');true`); // 基线归一：用户常配 Ollama 大脑时 hx 会走 AI 路径，演示脚本断言须临时回 web（结束全量恢复）
await reload();
check('演示站点已连接就绪', await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('demo-site')`, 20000));
await sleep(1500);

// ---------- B. 只读查询命令：自动执行 → 回灌 → 终答 ----------
check('真实点击发送 Harness 提问', await sendUi('巡检工作区并确认技术栈（Harness 聚合）'));
const bDone = await waitFor(chainIdleFor('巡检工作区并确认技术栈（Harness 聚合）'), 90000, 800);
check('Harness 循环完成（命令→执行→回灌→终答）', bDone);
const b0 = await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;const card=document.querySelector('.round:last-child .rcard[data-pid="demo"]');const fin=card.querySelector('.hx-steps details.final');return JSON.stringify({hx:!!r.hx,meta:document.querySelector('.round:last-child .ub-meta').textContent,n:s.length,tools:s.map(x=>x.tool||x.k),perm0:s[0].perm,obs0:s[0].obs&&s[0].obs.ok,body:r.replies.demo.text,bodyShown:getComputedStyle(card.querySelector('.rcard-body')).display!=='none',bodyText:card.querySelector('.rcard-body').textContent,stepsDom:card.querySelectorAll('.hx-steps .ag-step').length,finalOut:!!(fin&&fin.querySelector('.ag-final')),finalOpen:!!(fin&&fin.open),head:(document.querySelector('.round:last-child .hx-head')||{}).textContent||'',autoPill:!!document.querySelector('.round:last-child .hx-steps .pill.info')})})()`);
const B0 = JSON.parse(b0);
check('轮次标记 Harness 且用户气泡带徽标', B0.hx && B0.meta.includes('Harness 执行'), b0);
check('步骤轨 = fs.list → fs.read → 终答（3 步）', B0.n === 3 && B0.tools.join(',') === 'fs.list,fs.read,final', b0);
check('只读工具自动执行（无需批准）且观察成功', B0.perm0 === 'auto' && B0.obs0 === true, b0);
check('回复正文收敛为终答（不再糊大段 JSON）', B0.body.includes('巡检完成') && !B0.body.includes('```'), b0);
check('卡内时间线渲染 2 工具步 + 折叠终答步 + HARNESS 头 + 自动徽标', B0.stepsDom === 3 && B0.finalOut === true && B0.finalOpen === false && B0.head.includes('HARNESS') && B0.autoPill, b0);
check('终答进气泡（气泡可见且含终答正文）', B0.bodyShown === true && /巡检完成/.test(B0.bodyText), b0);
check('底部状态栏记录 Harness 循环完成', await ev(`window.PolyChatDebug.getActivity().some(a=>a.label==='Harness 循环'&&a.state==='ok')`));
check('步骤轨持久化到会话存档', await ev(`(()=>{const ss=JSON.parse(localStorage.getItem('pc.sessions'));const s=ss.find(x=>x.id===localStorage.getItem('pc.activeSession').replace(/"/g,''));const r=s.rounds[s.rounds.length-1];return !!r.hx&&r.hx.demo.length===3})()`));
check('导出 Markdown 含 Harness 步骤轨迹', await ev(`window.PolyChatDebug.buildExportMarkdown().includes('Harness 步骤 1：fs.list · 自动 · 观察成功')`));
await shot('101-hx-auto-loop');

// ---------- C. 写入命令：卡内批准 → 执行 → 撤销 ----------
check('真实点击发送写入演练', await sendUi('写入演练笔记（Harness）'));
const cPend = await waitFor(`!!document.querySelector('.round:last-child .hx-steps [data-hxperm="yes"]')`, 60000, 500);
check('写入步骤进入待批准（执行前闸门不变）', cPend);
check('待批准徽标与状态栏等待态可见', await ev(`!!document.querySelector('.round:last-child .hx-steps .pill.warn') && window.PolyChatDebug.getActivity().some(a=>a.label==='Harness 循环'&&a.state==='wait')`));
const cLen0 = await ev(`${lastRound}.hx.demo.length`);
await fxClick('.round:last-child .rcard-foot [data-ra="retry"]');
await sleep(400);
check('待批准期间重试被守卫拦截（步骤与状态不变）', await ev(`(()=>{const r=${lastRound};return r.hx.demo.length===${cLen0}&&r.replies.demo.status==='done'&&window.PolyChatDebug.getHxActive().length===1})()`));
await shot('102-hx-approval');
check('真实点击「批准」', await fxClick('.round:last-child .hx-steps [data-hxperm="yes"]'));
const cDone = await waitFor(chainIdleFor('写入演练笔记（Harness）'), 60000, 800);
check('批准后循环完成', cDone);
const c0 = await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;return JSON.stringify({perm:s[0].perm,ok:s[0].obs&&s[0].obs.ok,undo:!!s[0].obs.undoId,undoBtn:!!document.querySelector('.round:last-child .hx-steps [data-hxundo]'),body:r.replies.demo.text})})()`);
const C0 = JSON.parse(c0);
check('写入已批准且观察成功（文件真实落盘）', C0.perm === 'approved' && C0.ok === true && C0.undo, c0);
check('终答汇报写入完成', C0.body.includes('写入演练完成'), c0);
check('真实点击「撤销写入」删除沙箱文件', await fxClick('.round:last-child .hx-steps [data-hxundo]'));
await sleep(600);
check('撤销后本次写入内容已消失且按钮置灰', await ev(`(async()=>{const st=${lastRound}.hx.demo[0];const r=await window.polychat.harness.read({path:'polychat/test/agent-sandbox-note.md'});const b=document.querySelector('.round:last-child .hx-steps [data-hxundo]');return b.disabled&&b.textContent==='已撤销'&&(!r.ok||r.content!==st.args.content)})()`));

// ---------- D. 拒绝路径：观察回灌失败 → 大脑如实终答 ----------
check('真实点击发送第二次写入演练', await sendUi('写入演练笔记（Harness 拒绝路径）'));
await waitFor(`!!document.querySelector('.round:last-child .hx-steps [data-hxperm="no"]')`, 60000, 500);
check('真实点击「拒绝」', await fxClick('.round:last-child .hx-steps [data-hxperm="no"]'));
const dDone = await waitFor(chainIdleFor('写入演练笔记（Harness 拒绝路径）'), 60000, 800);
check('拒绝后循环仍收敛到终答', dDone);
check('拒绝步骤标记已拒绝 + 观察失败 + 终答如实汇报', await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;return s[0].perm==='denied'&&s[0].obs.ok===false&&r.replies.demo.text.includes('被拒绝')})()`));

// ---------- E. 只读命令自动执行（shell.exec 白名单内查询） ----------
check('真实点击发送命令演练', await sendUi('命令演练（Harness）'));
const eDone = await waitFor(chainIdleFor('命令演练（Harness）'), 60000, 800);
check('命令循环完成', eDone);
check('shell.exec 只读命令自动执行且终答含真实版本', await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;return s[0].tool==='shell.exec'&&s[0].perm==='auto'&&s[0].obs.ok===true&&/Node v\\d+/.test(r.replies.demo.text)})()`));

// ---------- F. 停止循环 ----------
check('真实点击发送巡检（用于停止）', await sendUi('巡检工作区（Harness 停止演练）'));
const fStop = await waitFor(`!!document.querySelector('.round:last-child .hx-steps [data-hxstop]')`, 60000, 300);
check('循环中可见「停止循环」', fStop);
check('真实点击停止', await fxClick('.round:last-child .hx-steps [data-hxstop]'));
const fDone = await waitFor(`window.PolyChatDebug.getHxActive().length===0`, 60000, 500);
check('停止后循环退出且留停止步骤', fDone && await ev(`(()=>{const s=${lastRound}.hx.demo;return s[s.length-1].k==='stop'})()`));

// ---------- G. 协议违约：约束提醒重输出 → 提醒用尽才降级普通回复 ----------
check('真实点击发送顽固违约演练', await sendUi('顽固 prose 演练（Harness）'));
const gDone = await waitFor(chainIdleFor('顽固 prose 演练（Harness）'), 90000, 800);
check('顽固违约循环仍收敛（不会卡死）', gDone);
const g0 = await ev(`(()=>{const r=${lastRound};const s=r.hx.demo;return JSON.stringify({repairs:s.filter(x=>x.k==='repair').length,last:s[s.length-1].k,body:r.replies.demo.text,divs:document.querySelectorAll('.round:last-child .hx-steps .hx-div.repair').length,plainErr:!!document.querySelector('.round:last-child .hx-steps .ag-step.err .ag-final')})})()`);
const G0 = JSON.parse(g0);
check('两次约束提醒后落 plain 且正文保留 prose', G0.repairs === 2 && G0.last === 'plain' && G0.body.includes('自然语言'), g0);
check('提醒分隔条渲染 2 条 + plain 以失败样式呈现', G0.divs === 2 && G0.plainErr, g0);

// ---------- H. 关闭开关：恢复普通聚合 ----------
check('真实点击开关关闭', await realClick('.hx-switch'));
await sleep(300);
check('关闭写入 settings', await ev(`!document.querySelector('#hxToggle').checked && JSON.parse(localStorage.getItem('pc.settings')).hx===false`));
check('真实点击发送普通问题', await sendUi('普通问候（非 Harness）'));
const hDone = await waitFor(`(()=>{const r=${lastRound};return r.prompt==='普通问候（非 Harness）'&&r.replies.demo&&r.replies.demo.status==='done'&&window.PolyChatDebug.getHxActive().length===0})()`, 60000, 800);
check('普通轮完成且无 Harness 标记', hDone && await ev(`(()=>{const r=${lastRound};return !r.hx&&r.replies.demo.text.includes('DemoMind')&&!document.querySelector('.round:last-child .hx-steps')})()`));

// ---------- I. 还原真实数据 ----------
await ev(`(()=>{const S=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(S).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
const F = await ev(`(()=>{const ss=JSON.parse(localStorage.getItem('pc.sessions')||'[]');return JSON.stringify({rounds:JSON.parse(localStorage.getItem('pc.history')||'[]').length,sessions:ss.length,joined:localStorage.getItem('pc.joined'),focused:localStorage.getItem('pc.focused'),def:localStorage.getItem('pc.defaultPrimary'),settings:localStorage.getItem('pc.settings'),active:localStorage.getItem('pc.activeSession')})})()`);
const F0 = JSON.parse(F);
check('还原后轮数/会话数与快照一致', F0.rounds === hist0 && F0.sessions === sess0, F);
check('还原后参与/聚焦/默认采用/设置/当前会话与快照一致', F0.joined === joined0 && F0.focused === focused0 && F0.def === def0 && F0.settings === set0 && F0.active === act0, F);
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
process.exit(fail ? 1 : 0);