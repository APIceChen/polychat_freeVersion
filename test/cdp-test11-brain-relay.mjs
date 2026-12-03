// 大脑压缩引擎（会话接力 · 免费 Web 大脑做摘要）测试
// 安全约束：大脑压缩与接力注入只用本地演示站点；失败路径用未登录的 Claude（发送前即被登录检查拦截，不会发消息）；
//           绝不向真实已登录站点发消息；运行前字节级备份真实 oauth.vault / profile.vault，结束后原样恢复。
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
const BK = path.resolve('test/.vault-backup');
fs.mkdirSync(BK, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
const waitFor = async (expr, ms = 90000, step = 700) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload(); 'ok'`).catch(() => {}), sleep(5000)]); await sleep(4000); await waitFor(`!!window.PolyChatDebug`, 20000); };
const realClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
  if (!r || r.w < 2 || r.h < 2) return false;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};
const setSel = (id, v) => ev(`(()=>{const s=document.getElementById(${JSON.stringify(id)});s.value=${JSON.stringify(v)};s.dispatchEvent(new Event('change',{bubbles:true}));return s.value})()`);
const relaySt = () => ev(`(()=>{const s=window.PolyChatDebug.getRelayState();return {engine:s.engine,brain:s.brain,brainStatus:s.brainStatus,brainError:s.brainError,brainLen:s.brainCapsule.length,ready:!!(s.stats&&s.stats.ready),raw:s.stats?s.stats.raw:0,out:s.stats?s.stats.out:0,capsule:s.capsule,targets:[...s.targets]}})()`);
const brainState = () => ev(`document.getElementById('relayBrainState').dataset.state`);

await connectCDP();

// 0. 备份真实保险箱与配置快照
const meta0 = await ev(`window.polychat.profilePath()`);
const UD = path.dirname(meta0.path);
const realOAuth = fs.existsSync(path.join(UD, 'oauth.vault')) ? fs.readFileSync(path.join(UD, 'oauth.vault')) : null;
const realProfile = fs.existsSync(path.join(UD, 'profile.vault')) ? fs.readFileSync(path.join(UD, 'profile.vault')) : null;
if (realOAuth) fs.writeFileSync(path.join(BK, 'oauth.vault'), realOAuth);
if (realProfile) fs.writeFileSync(path.join(BK, 'profile.vault'), realProfile);
const realJoined = await ev(`localStorage.getItem('pc.joined')`);
const realFocused = await ev(`localStorage.getItem('pc.focused')`);
const realAgBrain = await ev(`localStorage.getItem('pc.agBrain')`);
const realRunsRaw = await ev(`localStorage.getItem('pc.agentRuns')`);
const histLen0 = await ev(`window.PolyChatDebug.getHistory().length`);
check('真实保险箱已字节备份', !!realProfile);

await reload();
// 数据漂移适配：当前会话可能为空，临时切到轮数最多的会话做接力源（结束切回，不改用户当前会话）
const sidOrig = await ev(`window.PolyChatDebug.getActiveSession()`);
await ev(`(()=>{const D=window.PolyChatDebug;const best=D.getSessions().slice().sort((a,b)=>(b.rounds||[]).length-(a.rounds||[]).length)[0];if(best&&best.id!==D.getActiveSession())D.switchSession(best.id);D.getRelayState().session=D.getActiveSession();return true})()`);
await sleep(900);

// 1. 引擎分段：默认本地提取，控件显隐正确
check('真实点击「会话接力」可用', await realClick('#relayBtn'));
await sleep(500);
check('接力弹层打开', await ev(`!document.getElementById('relayScrim').hidden`));
check('引擎分段含两个选项', await ev(`document.querySelectorAll('#relayEngineSeg button').length`) === 2);
let st = await relaySt();
check('默认引擎为本地提取', st.engine === 'local');
check('本地控件可见 / 大脑控件隐藏', await ev(`!document.getElementById('relayLocalCtl').hidden && document.getElementById('relayBrainCtl').hidden`));
check('本地模式纪要就绪', st.ready && st.capsule.includes('【会话接力'));

// 2. 切到大脑压缩：未生成前注入禁用、预览给出引导
check('真实点击「大脑压缩」分段可用', await realClick('#relayEngineSeg button[data-eng=brain]'));
await sleep(300);
st = await relaySt();
check('引擎切换为大脑压缩', st.engine === 'brain');
check('大脑控件可见 / 本地控件隐藏', await ev(`!document.getElementById('relayBrainCtl').hidden && document.getElementById('relayLocalCtl').hidden`));
check('大脑下拉含全部站点', await ev(`document.getElementById('relayBrain').options.length`) >= 9);
check('未生成纪要时注入禁用', await ev(`document.getElementById('relayInject').disabled`));
check('预览引导生成大脑纪要', await ev(`document.getElementById('relayPreview').textContent.includes('生成大脑纪要')`));
check('统计条显示等待大脑', await ev(`document.getElementById('relayStats').textContent.includes('等待大脑')`));

// 3. 演示大脑生成纪要：generating → done，实时状态与预览
await setSel('relayBrain', 'demo');
await setSel('relayBrainTimeout', '60');
check('真实点击「生成大脑纪要」可用', await realClick('#relayBrainRun'));
await sleep(600);
check('生成中状态可见', (await brainState()) === 'generating');
check('生成中带旋转指示', await ev(`!!document.querySelector('#relayBrainState .spin')`));
check('生成中禁止切换引擎', await (async () => { await realClick('#relayEngineSeg button[data-eng=local]'); await sleep(200); return (await relaySt()).engine === 'brain'; })());
check('生成中注入仍禁用', await ev(`document.getElementById('relayInject').disabled`));
check('大脑纪要生成完成', await waitFor(`document.getElementById('relayBrainState').dataset.state==='done'`, 60000));
st = await relaySt();
check('纪要正文非空', st.brainLen > 0, st.brainLen + ' 字');
check('纪要不超过字数预算', st.brainLen <= 4000, st.brainLen + ' 字');
check('预览含演示大脑压缩标记', st.capsule.includes('演示大脑压缩'));
check('胶囊来源标注大脑压缩', st.capsule.includes('大脑压缩'));
check('统计条含大脑徽标与压缩率', await ev(`(()=>{const t=document.getElementById('relayStats').textContent;return t.includes('大脑 ·') && /压缩|无需压缩/.test(t)})()`));
check('生成后注入解禁', await ev(`!document.getElementById('relayInject').disabled`));
check('完成态无残留旋转指示', await ev(`!document.querySelector('#relayBrainState .spin')`));
await sleep(2200);
check('完成后计时器已停（状态稳定）', (await brainState()) === 'done');
check('按钮变为重新生成', await ev(`document.getElementById('relayBrainRun').textContent.includes('重新生成')`));
await shot('39-relay-brain');

// 4. 重复生成稳定（不重复计时器 / 不损坏状态）
check('再次真实点击生成可用', await realClick('#relayBrainRun'));
check('二次生成完成', await waitFor(`document.getElementById('relayBrainState').dataset.state==='done' && !document.querySelector('#relayBrainState .spin')`, 60000));
check('二次纪要仍就绪', (await relaySt()).ready);

// 5. 失败路径：未登录 Claude → failed + 回退入口，不产生历史轮
const histBeforeFail = await ev(`window.PolyChatDebug.getHistory().length`);
await setSel('relayBrain', 'claude');
check('换大脑后旧纪要作废', (await relaySt()).brainLen === 0 && (await brainState()) === 'idle');
check('失败演练点击生成可用', await realClick('#relayBrainRun'));
check('未登录大脑进入失败态', await waitFor(`document.getElementById('relayBrainState').dataset.state==='failed'`, 90000));
st = await relaySt();
check('失败原因可读（登录/受限/未加载）', /登录|受限|尚未加载|超时/.test(st.brainError), st.brainError);
check('回退按钮可见', await ev(`!document.getElementById('relayBrainFallback').hidden`));
check('失败时预览给出回退引导', await ev(`document.getElementById('relayPreview').textContent.includes('改用本地提取')`));
check('失败时注入禁用', await ev(`document.getElementById('relayInject').disabled`));
check('失败不产生历史轮', await ev(`window.PolyChatDebug.getHistory().length`) === histBeforeFail);
await shot('40-relay-brain-failed');

// 6. 一键回退本地提取
check('真实点击「改用本地提取」可用', await realClick('#relayBrainFallback'));
await sleep(300);
st = await relaySt();
check('回退后引擎为本地', st.engine === 'local');
check('回退后纪要立即就绪', st.ready && st.capsule.includes('【会话接力'));
check('回退后注入解禁', await ev(`!document.getElementById('relayInject').disabled`));

// 7. 回到大脑压缩（演示）→ 注入新会话
await realClick('#relayEngineSeg button[data-eng=brain]');
await setSel('relayBrain', 'demo');
check('回退后重新生成可用', await realClick('#relayBrainRun'));
check('重新生成完成', await waitFor(`document.getElementById('relayBrainState').dataset.state==='done'`, 60000));
await ev(`[...document.querySelectorAll('#relayTargets input[data-rt]')].forEach(i=>{ if(i.dataset.rt!=='demo' && i.checked) i.click(); if(i.dataset.rt==='demo' && !i.checked) i.click(); })`);
check('目标仅演示站点', await ev(`(()=>{const s=window.PolyChatDebug.getRelayState();return s.targets.size===1 && s.targets.has('demo')})()`));
const histBefore = await ev(`window.PolyChatDebug.getHistory().length`);
check('真实点击「开新会话并接力」可用', await realClick('#relayInject'));
check('注入后弹层关闭', await waitFor(`document.getElementById('relayScrim').hidden`, 8000));
check('大脑纪要接力轮完成', await waitFor(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];return !!r && r.relay && r.replies.demo && r.replies.demo.status==='done'})()`, 90000));
const relayRound = await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];return {id:r.id,keys:Object.keys(r.replies),echo:(r.replies.demo.text||'').slice(0,60)}})()`);
check('接力轮只发往演示站点', relayRound.keys.length === 1 && relayRound.keys[0] === 'demo', relayRound.keys.join(','));
check('演示站点收到大脑纪要胶囊', relayRound.echo.includes('【会话接力'), relayRound.echo);
check('历史新增一轮', await ev(`window.PolyChatDebug.getHistory().length`) === histBefore + 1);
await shot('41-relay-brain-injected');

// 8. Agent 工作台「大脑会话接力」预置：引擎=大脑、大脑=当前推理大脑（只验证预置，不运行真实站点）
await ev(`document.querySelector('.tab[data-tab=agent]').click()`); await sleep(400);
const agBrainVal = await ev(`document.getElementById('agBrain').value`);
check('真实点击「大脑会话接力」可用', await realClick('#agRelay'));
await sleep(400);
st = await relaySt();
check('预置引擎为大脑压缩', st.engine === 'brain');
check('预置大脑=工作台所选模型', st.brain === agBrainVal, st.brain + ' / ' + agBrainVal);
check('预置目标含该大脑', st.targets.includes(agBrainVal), st.targets.join(','));
const bs8 = await brainState();
check('预置不自动运行', bs8 !== 'generating', bs8);
await realClick('#relayClose');
await sleep(300);
check('弹层可关闭', await ev(`document.getElementById('relayScrim').hidden`));

// 9. 清理测试痕迹并恢复真实保险箱 / 配置
await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const i=h.findIndex(r=>r.id===${JSON.stringify(relayRound.id)});if(i>=0)h.splice(i,1);window.PolyChatDebug.persistHistory();return h.length})()`);
if (realRunsRaw !== null) await ev(`localStorage.setItem('pc.agentRuns', ${JSON.stringify(realRunsRaw)})`);
else await ev(`localStorage.removeItem('pc.agentRuns')`);
if (realAgBrain !== null) await ev(`localStorage.setItem('pc.agBrain', ${JSON.stringify(realAgBrain)})`);
await ev(`localStorage.setItem('pc.joined', ${JSON.stringify(realJoined)}); ${realFocused !== null ? `localStorage.setItem('pc.focused', ${JSON.stringify(realFocused)});` : ''} 'ok'`);
await sleep(700);
if (realOAuth) fs.writeFileSync(path.join(UD, 'oauth.vault'), realOAuth);
if (realProfile) fs.writeFileSync(path.join(UD, 'profile.vault'), realProfile);
await ev(`document.querySelector('.tab[data-tab=aggregate]').click()`);
// 切回用户原会话后再 reload，保证终检轮数基线一致
await ev(`(()=>{const D=window.PolyChatDebug;if(${JSON.stringify(sidOrig)}&&D.getActiveSession()!==${JSON.stringify(sidOrig)})D.switchSession(${JSON.stringify(sidOrig)});return true})()`);
await sleep(600);
await reload();
await sleep(2000);
const realSt = await ev(`window.polychat.oauthStatus()`);
check('真实 Gitea 关联完好', realSt.linked === true && realSt.sub === 'chenhuibin', realSt.sub);
check('真实参与配置未动', await ev(`localStorage.getItem('pc.joined')`) === realJoined);
check('真实聚焦配置未动', realFocused === null || await ev(`localStorage.getItem('pc.focused')`) === realFocused);
check('测试接力轮已清理', await ev(`window.PolyChatDebug.getHistory().length`) === histLen0);
check('真实运行历史未动', await ev(`localStorage.getItem('pc.agentRuns')`) === realRunsRaw);

console.log('\n控制台异常:', errs.length); errs.slice(0, 6).forEach((e) => console.log(' ', e));
check('全程无控制台异常', errs.length === 0);
console.log(`==== ${pass} passed, ${fail} failed ====`);
fs.rmSync(BK, { recursive: true, force: true });
ws.close(); process.exit(fail ? 1 : 0);