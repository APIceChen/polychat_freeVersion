// 路线② MVP：聚合回复 → Agent 循环桥接回归。
// 安全约束：不向任何真实站点发送消息（循环大脑仅用本地演示站点）；桥接只种子化目标不自动运行；
//           结束恢复 pc.agentRuns / pc.agBrain / pc.agOpts / pc.agSteps 快照；不动 vault / joined / focused / 历史。
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 60) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 250)); return r.result.value; };
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 25 && !page; i++) {
    try {
      const targets = await (await fetch('http://127.0.0.1:9222/json')).json();
      page = targets.find((t) => t.type === 'page' && t.url.includes('index.html'));
    } catch (_) {}
    if (!page) await sleep(800);
  }
  if (!page) throw new Error('找不到 PolyChat 页面 target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onclose = () => { const ps = [...pending.values()]; pending.clear(); ps.forEach((fn) => fn({ error: { message: 'WS_CLOSED' } })); };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 250));
  };
  await send('Runtime.enable'); await send('Page.enable');
}
const shot = async (n) => { for (let i = 0; i < 4; i++) { for (const opts of [{ format: 'png' }, { format: 'png', captureBeyondViewport: true }]) { try { const r = await send('Page.captureScreenshot', opts); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); return; } catch (_) { await sleep(500); } } await sleep(700); } };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const waitFor = async (expr, ms = 40000, step = 400) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const realClick = async (sel) => {
  await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(el)el.scrollIntoView({block:'center',behavior:'instant'});return !!el})()`);
  await sleep(220);
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
  if (!r || r.w < 2 || r.h < 2) return false;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};

await connectCDP();
const snap = await ev(`JSON.stringify({runs:localStorage.getItem('pc.agentRuns'),brain:localStorage.getItem('pc.agBrain'),opts:localStorage.getItem('pc.agOpts'),steps:localStorage.getItem('pc.agSteps'),joined:localStorage.getItem('pc.joined'),focused:localStorage.getItem('pc.focused')})`);
const S = JSON.parse(snap);
const histLen0 = await ev(`window.PolyChatDebug.getHistory().length`);
const runs0 = await ev(`window.PolyChatDebug.getAgentRuns().length`);

// 1. reload 加载桥接代码
await Promise.race([ev(`location.reload(); 'ok'`).catch(() => {}), sleep(5000)]);
await sleep(4000);
await waitFor(`!!window.PolyChatDebug && !!document.getElementById('agImport')`, 25000);
check('reload 后桥接入口就绪', await ev(`!!document.getElementById('agImport')`));
// 数据漂移适配：当前会话可能为空，临时切到轮数最多的会话做验证（结束切回，不改用户当前会话）
const sidOrig = await ev(`window.PolyChatDebug.getActiveSession()`);
await ev(`(()=>{const D=window.PolyChatDebug;const best=D.getSessions().slice().sort((a,b)=>(b.rounds||[]).length-(a.rounds||[]).length)[0];if(best&&best.id!==D.getActiveSession())D.switchSession(best.id);return true})()`);
await sleep(900);

// 2. 真实已完成卡片脚有「送入 Agent 循环」图标（只读检查）
const target = await ev(`(()=>{const norm=s=>s.replace(/[^\\p{L}\\p{N}]/gu,'');const h=window.PolyChatDebug.getHistory();for(let i=h.length-1;i>=0;i--){const r=h[i];for(const pid of Object.keys(r.replies)){const x=r.replies[pid];if(x.status==='done'&&(x.text||'').length>40){const n=norm(x.text||'');if(n.length>=16)return {rid:r.id,pid,needle:n.slice(0,16)};}}}return null})()`);
check('找到可以桥接的真实回复', !!target, target && target.rid + '/' + target.pid);
const cardSel = `.round[data-rid="${target.rid}"] .rcard[data-pid="${target.pid}"]`;
check('卡片脚含 agent 图标按钮', await ev(`(()=>{const b=document.querySelector(${JSON.stringify(cardSel + ' [data-ra=agent]')});return !!b&&!!b.querySelector('svg')&&!!b.getAttribute('data-tip')&&!b.textContent.trim()})()`));

// 3. 真实点击桥接：切到 Agent 工作台 + 种子目标 + 预选大脑 + 来源条 + 不自动运行
await ev(`document.querySelector('.tab[data-tab="aggregate"]').click(); 'ok'`);
await sleep(350);
check('真实点击送入 Agent 循环', await realClick(cardSel + ' [data-ra=agent]'));
await sleep(600);
check('切换到 Agent 工作台', await ev(`document.getElementById('agentView').classList.contains('active') && document.querySelector('.tab[data-tab="agent"]').classList.contains('active')`));
const seedInfo = await ev(`(()=>{const g=document.getElementById('agGoal').value;const o=document.getElementById('agOrigin');const norm=s=>s.replace(/[^\\p{L}\\p{N}]/gu,'');return {head:g.slice(0,40),hasSnippet:norm(g).includes(${JSON.stringify(target.needle)}),len:g.length,brain:document.getElementById('agBrain').value,origin:o&&!o.hidden?o.textContent:''}})()`);
check('目标已种子化（来源抬头 + 回复正文）', seedInfo.head.startsWith('【聚合回复种子 ·') && seedInfo.hasSnippet && seedInfo.len > 80, seedInfo.head);
check('大脑预选为该回复站点', seedInfo.brain === target.pid, seedInfo.brain);
check('来源条展示站点与时间', seedInfo.origin.includes('来源：聚合回复') && seedInfo.origin.includes('清除来源'), seedInfo.origin.slice(0, 60));
check('桥接不自动运行', await ev(`window.PolyChatDebug.getAgentRuns().length`) === runs0 && await ev(`!document.getElementById('agDot').classList.contains('running')`));
check('任务指令含审批与代码评估约束', await ev(`(()=>{const g=document.getElementById('agGoal').value;return g.includes('经我批准')&&g.includes('先评估再决定是否运行')})()`));
await shot('66-bridge-seed');

// 4. 清除来源：目标未改动则一并清空
check('真实点击清除来源', await realClick('#agOrigin .ag-origin-x'));
await sleep(300);
check('来源条隐藏且目标清空', await ev(`document.getElementById('agOrigin').hidden && document.getElementById('agGoal').value === ''`));

// 5. 工作台侧入口：从聚合导入回复（最近一轮主回复/首条完成）
check('真实点击从聚合导入回复', await realClick('#agImport'));
await sleep(500);
check('导入后目标与来源条就绪', await ev(`(()=>{const g=document.getElementById('agGoal').value;const o=document.getElementById('agOrigin');return g.startsWith('【聚合回复种子 ·')&&o&&!o.hidden})()`));

// 6. 手动改动目标 → 来源标注自动失效
await ev(`(()=>{const g=document.getElementById('agGoal');g.value='手动改写的目标';g.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
await sleep(300);
check('改动目标后来源条自动清除', await ev(`document.getElementById('agOrigin').hidden`));

// 7. 桥接 + 演示大脑跑完整循环（confirm 模式，两次只读批准）
await ev(`document.querySelector('.tab[data-tab="aggregate"]').click(); 'ok'`);
await sleep(350);
check('再次桥接真实回复', await realClick(cardSel + ' [data-ra=agent]'));
await sleep(400);
await ev(`(()=>{document.getElementById('agGoal').value='巡检工作区目录并总结（bridge-demo）';const b=document.getElementById('agBrain');b.value='demo';b.dispatchEvent(new Event('change',{bubbles:true}));const m=document.getElementById('agMode');m.value='confirm';m.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
check('真实点击运行启动循环', await realClick('#agRun'));
check('第一步审批条出现且文案为读取', await waitFor(`(()=>{const p=document.querySelector('#agTimeline .ag-perm');return !!p&&p.textContent.includes('读取本机文件')})()`, 30000));
await shot('67-bridge-approve');
check('真实点击批准第一步', await realClick('#agTimeline .ag-perm [data-perm="yes"]'));
check('第二步审批条出现', await waitFor(`document.querySelectorAll('#agTimeline .ag-perm').length >= 1 && !!document.querySelector('#agTimeline .ag-step.pending .ag-perm')`, 30000));
check('真实点击批准第二步', await realClick('#agTimeline .ag-step.pending .ag-perm [data-perm="yes"]'));
check('循环到达终答', await waitFor(`document.getElementById('agDot').classList.contains('done')`, 40000));
const run1 = await ev(`(()=>{const r=window.PolyChatDebug.getAgentRuns()[0];return {brain:r.brain,status:r.status,steps:r.steps.length,perm:r.steps.map(s=>s.perm),obs:r.steps.filter(s=>s.obs).map(s=>s.obs.ok),final:(r.steps.find(s=>s.k==='final')||{}).text||'',origin:r.origin}})()`);
check('演示大脑 3 步完成且观察全 ok', run1.brain === 'demo' && run1.status === 'done' && run1.steps === 3 && run1.obs.every(Boolean), JSON.stringify({ s: run1.status, n: run1.steps, obs: run1.obs }));
check('两步均经用户批准', run1.perm.filter((p) => p === 'approved').length === 2, JSON.stringify(run1.perm));
check('终答含巡检结论', /巡检完成/.test(run1.final), run1.final.slice(0, 40));
check('运行记录携带聚合来源', !!run1.origin && run1.origin.pid === target.pid && run1.origin.rid === target.rid, JSON.stringify(run1.origin));
await shot('68-bridge-run');

// 8. 拒绝路径：首步拒绝 → 观察失败回灌 → 大脑如实终答（不执行任何工具）
await ev(`(()=>{document.getElementById('agGoal').value='巡检工作区目录（bridge-deny）';return true})()`);
check('拒绝路径启动循环', await realClick('#agRun'));
check('拒绝路径审批条出现', await waitFor(`!!document.querySelector('#agTimeline .ag-step.pending .ag-perm')`, 30000));
check('真实点击拒绝', await realClick('#agTimeline .ag-step.pending .ag-perm [data-perm="no"]'));
check('拒绝后循环收尾', await waitFor(`document.getElementById('agDot').classList.contains('done') || document.getElementById('agDot').classList.contains('failed')`, 40000));
const run2 = await ev(`(()=>{const r=window.PolyChatDebug.getAgentRuns()[0];return {status:r.status,perm:r.steps[0].perm,obsOk:r.steps[0].obs&&r.steps[0].obs.ok,final:(r.steps.find(s=>s.k==='final')||{}).text||''}})()`);
check('首步记为 denied 且观察失败', run2.perm === 'denied' && run2.obsOk === false, JSON.stringify(run2));
check('大脑收到拒绝反馈并如实终答', /拒绝|失败/.test(run2.final), run2.final.slice(0, 40));

// 9. 恢复快照与真实数据校验
await ev(`(s=>{if(s.runs!==null)localStorage.setItem('pc.agentRuns',s.runs);else localStorage.removeItem('pc.agentRuns');if(s.brain!==null)localStorage.setItem('pc.agBrain',s.brain);else localStorage.removeItem('pc.agBrain');if(s.opts!==null)localStorage.setItem('pc.agOpts',s.opts);else localStorage.removeItem('pc.agOpts');if(s.steps!==null)localStorage.setItem('pc.agSteps',s.steps);else localStorage.removeItem('pc.agSteps');return true})(${JSON.stringify(S)})`);
await ev(`document.querySelector('.tab[data-tab="aggregate"]').click(); 'ok'`);
// 切回用户原会话后再 reload，保证终检轮数基线一致
await ev(`(()=>{const D=window.PolyChatDebug;if(${JSON.stringify(sidOrig)}&&D.getActiveSession()!==${JSON.stringify(sidOrig)})D.switchSession(${JSON.stringify(sidOrig)});return true})()`);
await sleep(600);
await Promise.race([ev(`location.reload(); 'ok'`).catch(() => {}), sleep(5000)]);
await sleep(5000);
await waitFor(`!!window.PolyChatDebug`, 25000);
check('运行历史恢复原状', await ev(`window.PolyChatDebug.getAgentRuns().length`) === runs0, String(runs0));
check('大脑选择恢复原状', await ev(`localStorage.getItem('pc.agBrain')`) === S.brain);
check('历史轮数未动', await ev(`window.PolyChatDebug.getHistory().length`) === histLen0);
check('参与/聚焦配置未动', await ev(`localStorage.getItem('pc.joined')`) === S.joined && await ev(`localStorage.getItem('pc.focused')`) === S.focused);
const realSt = await ev(`window.polychat.oauthStatus()`);
check('真实 Gitea 关联完好', realSt.linked === true && realSt.sub === 'chenhuibin', realSt.sub);
await shot('69-bridge-restored');

console.log('\n控制台异常:', errs.length); errs.slice(0, 6).forEach((e) => console.log(' ', e));
check('全程无控制台异常', errs.length === 0);
console.log(`==== ${pass} passed, ${fail} failed ====`);
ws.close(); process.exit(fail ? 1 : 0);