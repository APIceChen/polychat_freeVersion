// Agent 工作台（Harness 循环）测试：感知 + 沙箱工具 + 批准闸门 + 观察回灌 + 过程控制
// 安全约束：只用本地演示站点当大脑，绝不向真实已登录站点发消息；
//           运行前字节级备份真实 oauth.vault / profile.vault，结束后原样恢复。
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
const BK = path.resolve('test/.vault-backup');
fs.mkdirSync(BK, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- CDP（支持应用重启后重连） ----
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 60) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 250)); return r.result.value; };
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 20 && !page; i++) {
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
const shot = async (n) => { for (let i = 0; i < 4; i++) { try { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); return; } catch (_) { await sleep(900); } } };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const waitFor = async (expr, ms = 90000, step = 800) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const lastRun = () => ev(`window.PolyChatDebug.getAgentRuns()[0]`);
const waitSettled = (ms = 120000) => waitFor(`(()=>{const r=window.PolyChatDebug.getAgentRuns()[0];return !!r && r.status!=='running'})()`, ms);
const startRun = async (goal) => {
  await ev(`document.getElementById('agGoal').value = ${JSON.stringify(goal)}`);
  await ev(`document.getElementById('agRun').click()`);
  await sleep(500);
};
const setSteps = async (n) => {
  let cur = await ev(`parseInt(document.getElementById('agStepsVal').textContent,10)`);
  while (cur !== n) { await ev(`document.getElementById('agSteps${cur > n ? 'Down' : 'Up'}').click()`); cur += cur > n ? -1 : 1; await sleep(120); }
};
const clickIf = async (sel) => {
  const has = await ev(`!!document.querySelector(${JSON.stringify(sel)})`);
  if (has) await ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
  return has;
};

await connectCDP();

// 0. 备份真实保险箱与参与配置
const meta0 = await ev(`window.polychat.profilePath()`);
const UD = path.dirname(meta0.path);
const realOAuth = fs.existsSync(path.join(UD, 'oauth.vault')) ? fs.readFileSync(path.join(UD, 'oauth.vault')) : null;
const realProfile = fs.existsSync(path.join(UD, 'profile.vault')) ? fs.readFileSync(path.join(UD, 'profile.vault')) : null;
if (realOAuth) fs.writeFileSync(path.join(BK, 'oauth.vault'), realOAuth);
if (realProfile) fs.writeFileSync(path.join(BK, 'profile.vault'), realProfile);
const realJoined = await ev(`localStorage.getItem('pc.joined')`);
check('真实保险箱已字节备份', !!realProfile);

// 1. 重启应用加载新的主进程 Harness IPC
await Promise.race([ev(`window.polychat.restartApp()`).catch(() => {}), sleep(6000)]);
await sleep(8000);
await connectCDP();
const harnessUp = await waitFor(`!!(window.polychat && window.polychat.harness && window.PolyChatDebug)`, 20000);
const si = harnessUp ? await ev(`window.polychat.harness.sysInfo()`) : null;
check('重启后 Harness IPC 可用', !!(si && si.ok && si.info && si.info.workspace), si && si.info && si.info.node);
const ROOT = si.info.workspace;
const notePath = path.join(ROOT, 'polychat', 'test', 'agent-sandbox-note.md');
if (fs.existsSync(notePath)) fs.unlinkSync(notePath);

// 2. Agent 工作台入口与控制轨
await ev(`document.querySelector('.tab[data-tab=agent]').click()`); await sleep(600);
check('Agent 视图激活', await ev(`document.getElementById('agentView').classList.contains('active')`));
const ctlCount = await ev(`['agBrain','agPickRoot','agStepsDown','agStepsUp','agTimeout','agMode','agObsCap','agAutoRead','agEnv','agRun','agStop','agExport'].filter(id=>{const el=document.getElementById(id);return el && el.getClientRects().length>0}).length`);
check('常驻控制 ≥ 7 个', ctlCount >= 7, ctlCount + ' 个');
check('大脑默认演示站点', await ev(`document.getElementById('agBrain').value`) === 'demo');
check('沙箱根目录已显示', await ev(`document.getElementById('agRoot').textContent.length > 3`));
await shot('29-agent-empty');

// 3. 沙箱与白名单（直接 IPC 验证，不经过 LLM）
const esc = await ev(`window.polychat.harness.read({path:'../../Windows/win.ini'})`);
check('越界路径被沙箱拒绝', esc.ok === false && /沙箱拒绝/.test(esc.error || ''), esc.error);
const wl = await ev(`window.polychat.harness.exec({cmd:'cmd /c dir'})`);
check('非白名单命令被拒绝', wl.ok === false && /白名单拒绝/.test(wl.error || ''), wl.error);
const pipe = await ev(`window.polychat.harness.exec({cmd:'node --version | more'})`);
check('管道串联符被拒绝', pipe.ok === false && /白名单拒绝/.test(pipe.error || ''));

// 4. 巡检循环：fs.list → fs.read → final（只读自动批准）
await ev(`document.getElementById('agDemoGoal').click()`);
const runningSeen = await waitFor(`(()=>{const r=window.PolyChatDebug.getAgentRuns()[0];return !!r && r.status==='running'})()`, 15000);
await shot('30-agent-running');
check('巡检循环已启动', runningSeen);
check('巡检循环完成', await waitSettled());
let run = await lastRun();
check('巡检状态 done', run.status === 'done', run.status);
const tools = run.steps.map((s) => s.tool).filter(Boolean);
check('巡检经过 fs.list 与 fs.read', tools.includes('fs.list') && tools.includes('fs.read'), tools.join(','));
const fin = run.steps.find((s) => s.k === 'final');
check('终答含项目信息', !!(fin && /polychat/i.test(fin.text)), fin && fin.text.slice(0, 60));
check('只读步骤自动批准', run.steps.filter((s) => s.tool).every((s) => s.perm === 'auto'));
check('时间线卡片渲染', await ev(`document.querySelectorAll('#agTimeline .ag-step').length`) === run.steps.length);
check('终答卡片可见', await ev(`!!document.querySelector('#agTimeline .ag-final')`));
const md = await ev(`window.PolyChatDebug.buildAgentMarkdown(window.PolyChatDebug.getAgentRuns()[0])`);
check('轨迹导出含步骤与终答', md.includes('## 步骤') && md.includes('终答') && md.includes('fs.list'));
await shot('31-agent-done');

// 5. 写入循环：批准闸门 → 执行 → 撤销
await startRun('写入演练：在工作区创建一份演练笔记 write-demo');
check('写入步骤弹出批准卡', await waitFor(`!!document.querySelector('#agTimeline .ag-perm')`, 60000));
check('待批准状态可见', await ev(`!!document.querySelector('#agTimeline .ag-step.pending')`));
await shot('32-agent-permission');
await clickIf('#agTimeline .ag-perm [data-perm=yes]');
check('批准后循环完成', await waitSettled());
run = await lastRun();
const wStep = run.steps.find((s) => s.tool === 'fs.write');
check('写入获批且执行成功', !!(wStep && wStep.perm === 'approved' && wStep.obs && wStep.obs.ok), wStep && wStep.obs && wStep.obs.preview.slice(0, 80));
check('演练笔记已落盘', fs.existsSync(notePath));
check('撤销按钮可见', await ev(`!!document.querySelector('#agTimeline [data-undo]')`));
await clickIf('#agTimeline [data-undo]'); await sleep(900);
check('撤销后文件删除', !fs.existsSync(notePath));
check('撤销按钮置灰', await ev(`(()=>{const b=document.querySelector('#agTimeline [data-undo]');return !!b && b.disabled})()`));

// 6. 拒绝路径：大脑收到拒绝观察并如实终答
await startRun('写入演练：再创建一份演练笔记 write-demo');
check('再次弹出批准卡', await waitFor(`!!document.querySelector('#agTimeline .ag-perm')`, 60000));
await clickIf('#agTimeline .ag-perm [data-perm=no]');
check('拒绝后循环完成', await waitSettled());
run = await lastRun();
const dStep = run.steps.find((s) => s.tool === 'fs.write');
check('拒绝标记与失败观察', !!(dStep && dStep.perm === 'denied' && dStep.obs && !dStep.obs.ok));
check('拒绝未落盘', !fs.existsSync(notePath));
const dFin = run.steps.find((s) => s.k === 'final');
check('终答如实反映拒绝', !!(dFin && /拒绝/.test(dFin.text)), dFin && dFin.text.slice(0, 60));

// 7. 命令循环：白名单内 node --version
await startRun('命令演练：确认本机 Node 版本 exec-demo');
check('命令步骤弹出批准卡', await waitFor(`!!document.querySelector('#agTimeline .ag-perm')`, 60000));
await clickIf('#agTimeline .ag-perm [data-perm=yes]');
check('命令循环完成', await waitSettled());
run = await lastRun();
const eStep = run.steps.find((s) => s.tool === 'shell.exec');
check('命令执行成功且回灌版本', !!(eStep && eStep.obs && eStep.obs.ok && /v\d+\.\d+\.\d+/.test(eStep.obs.preview)), eStep && eStep.obs && eStep.obs.preview.slice(0, 100));

// 8. 越界循环：沙箱拒绝作为观察回灌，大脑据此终答
await startRun('越界演练：尝试读取工作区之外的系统文件 escape-demo');
check('越界循环完成', await waitSettled());
run = await lastRun();
const xStep = run.steps.find((s) => s.tool === 'fs.read');
check('越界读取被沙箱拦截并回灌', !!(xStep && xStep.obs && !xStep.obs.ok && /沙箱拒绝/.test(xStep.obs.preview)));
const xFin = run.steps.find((s) => s.k === 'final');
check('越界终答确认边界有效', !!(xFin && /拒绝|边界/.test(xFin.text)));

// 9. 过程控制：步数上限 / 中途停止
await setSteps(1);
await startRun('巡检工作区目录结构并总结技术栈');
check('步数上限触发', await waitSettled());
run = await lastRun();
check('capped 状态且仅 1 个工具步 + cap 显式步骤', run.status === 'capped' && run.steps.filter((s) => s.tool).length === 1 && (run.steps[run.steps.length - 1] || {}).k === 'cap', run.status + '/' + run.steps.length);
await setSteps(6);
await startRun('巡检工作区目录结构并总结技术栈');
await waitFor(`(()=>{const r=window.PolyChatDebug.getAgentRuns()[0];return !!r && r.status==='running'})()`, 15000);
await sleep(2500);
await ev(`document.getElementById('agStop').click()`);
check('停止后退出循环', await waitSettled(30000));
run = await lastRun();
check('stopped 状态', run.status === 'stopped', run.status);
check('停止后运行按钮恢复', await ev(`!document.getElementById('agRun').disabled`));

// 10. 运行历史：持久化 / 回看 / 删除
const runsBefore = await ev(`window.PolyChatDebug.getAgentRuns().length`);
check('历史条数合理', runsBefore >= 7, runsBefore + ' 条');
await Promise.race([ev(`location.reload(); 'ok'`).catch(() => {}), sleep(5000)]);
await sleep(4000);
await waitFor(`!!window.PolyChatDebug`, 20000);
await ev(`document.querySelector('.tab[data-tab=agent]').click()`); await sleep(500);
const runsAfter = await ev(`window.PolyChatDebug.getAgentRuns().length`);
check('历史跨刷新持久化', runsAfter === runsBefore, runsBefore + ' -> ' + runsAfter);
check('历史列表渲染', await ev(`document.querySelectorAll('#agHistList .hist-run').length`) === runsAfter);
await ev(`(()=>{const r=window.PolyChatDebug.getAgentRuns().find(x=>x.steps.length>0);if(!r)return null;const el=document.querySelector('#agHistList .hist-run[data-run='+r.id+']');if(el)el.click();return r.id})()`); await sleep(500);
check('历史回看渲染时间线', await ev(`document.querySelectorAll('#agTimeline .ag-step').length > 0`));
await shot('33-agent-history');
await clickIf('#agHistList .hist-run .hist-del'); await sleep(500);
check('历史删除生效', await ev(`window.PolyChatDebug.getAgentRuns().length`) === runsAfter - 1);

// 11. 清理测试痕迹并恢复真实保险箱
await ev(`['pc.agentRuns','pc.agOpts','pc.agSteps','pc.agBrain'].forEach(k=>localStorage.removeItem(k)); 'ok'`);
if (fs.existsSync(notePath)) fs.unlinkSync(notePath);
if (realOAuth) fs.writeFileSync(path.join(UD, 'oauth.vault'), realOAuth);
if (realProfile) fs.writeFileSync(path.join(UD, 'profile.vault'), realProfile);
await ev(`document.querySelector('.tab[data-tab=aggregate]').click()`);
await Promise.race([ev(`location.reload(); 'ok'`).catch(() => {}), sleep(5000)]);
await sleep(4500);
await waitFor(`!!window.PolyChatDebug`, 20000);
const realSt = await ev(`window.polychat.oauthStatus()`);
check('真实 Gitea 关联完好', realSt.linked === true && realSt.sub === 'chenhuibin', realSt.sub);
check('真实参与配置未动', await ev(`localStorage.getItem('pc.joined')`) === realJoined);
check('测试运行记录已清理', await ev(`window.PolyChatDebug.getAgentRuns().length`) === 0);

console.log('\n控制台异常:', errs.length); errs.slice(0, 6).forEach((e) => console.log(' ', e));
check('全程无控制台异常', errs.length === 0);
console.log(`==== ${pass} passed, ${fail} failed ====`);
fs.rmSync(BK, { recursive: true, force: true });
ws.close(); process.exit(fail ? 1 : 0);