// 协议修复（非法转义/尾逗号/无代码块）+ 会话接力（导出→压缩→注入新会话）测试
// 安全约束：Agent 大脑与接力注入只用本地演示站点，绝不向真实已登录站点发消息；
//           运行前字节级备份真实 oauth.vault / profile.vault，结束后原样恢复。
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
const lastRun = () => ev(`window.PolyChatDebug.getAgentRuns()[0]`);
const waitSettled = (ms = 120000) => waitFor(`(()=>{const r=window.PolyChatDebug.getAgentRuns()[0];return !!r && r.status!=='running'})()`, ms);
const setSteps = async (n) => {
  let cur = await ev(`parseInt(document.getElementById('agStepsVal').textContent,10)`);
  while (cur !== n) { await ev(`document.getElementById('agSteps${cur > n ? 'Down' : 'Up'}').click()`); cur += cur > n ? -1 : 1; await sleep(120); }
};
const setRange = (id, v) => ev(`(()=>{const el=document.getElementById(${JSON.stringify(id)});el.value=${v};el.dispatchEvent(new Event('input',{bubbles:true}));return el.value})()`);
const relaySt = () => ev(`(()=>{const s=window.PolyChatDebug.getRelayState();return {raw:s.stats?s.stats.raw:0,out:s.stats?s.stats.out:0,blocks:s.stats?s.stats.blocks:0,ratio:s.stats?s.stats.ratio:0,capsule:s.capsule,source:s.source,rounds:s.rounds,keepCode:s.keepCode}})()`);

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

// 1. 协议解析修复：单元级
const P = (s) => ev(`window.PolyChatDebug.parseAgentDecision(${JSON.stringify(s)})`);
const badPath = String.raw`{"thought":"先巡检 polychat 目录结构，了解项目文件组成","tool":"fs.list","args":{"path":"D:\北京象新力项目\个人文档\创意开发\polychat"}}`;
let d = await P(badPath);
check('截图原案：无代码块+非法转义路径可解析', !!(d && d.tool === 'fs.list' && d.args.path.includes('北京象新力')), d && d.args && d.args.path);
d = await P('```json\n' + badPath + '\n```');
check('同案套代码块也可解析', !!(d && d.tool === 'fs.list'));
d = await P(String.raw`{"thought":"x","tool":"fs.list","args":{"path":"polychat",},}`);
check('尾逗号可修复', !!(d && d.tool === 'fs.list' && d.args.path === 'polychat'));
d = await P(String.raw`{"tool":"fs.list","args":{"path":"polychat\"}}`);
check('字符串末尾反斜杠可修复', !!(d && d.tool === 'fs.list' && d.args.path === 'polychat\\'));
d = await P('{"thought":"a\\nb","final":"ok"}');
check('合法转义不被破坏', !!(d && d.thought === 'a\nb' && d.final === 'ok'));
d = await P('好的，我来看看。\n```json\n{"final":"done"}\n```');
check('散文+代码块提取终答', !!(d && d.final === 'done'));
d = await P('今天天气不错，适合出门。');
check('纯散文返回 null', d === null);

// 2. 端到端：演示大脑输出非法转义 Windows 路径，循环应零协议重试完成
await ev(`document.querySelector('.tab[data-tab=agent]').click()`); await sleep(500);
await ev(`(()=>{const s=document.getElementById('agBrain');s.value='demo';s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
await setSteps(4);
await ev(`document.getElementById('agGoal').value = ${JSON.stringify('反斜杠演练：巡检 D:\\北京象新力项目\\个人文档\\创意开发\\polychat 目录 winpath')}`);
await ev(`document.getElementById('agRun').click()`);
check('反斜杠演练完成', await waitSettled());
let run = await lastRun();
check('演练状态 done', run.status === 'done', run.status);
check('首步即 fs.list（无协议重试）', run.steps[0] && run.steps[0].tool === 'fs.list' && run.steps[0].obs && run.steps[0].obs.ok, JSON.stringify(run.steps.map((s) => s.tool || s.k)));
check('无「未能解析」异常步', !run.steps.some((s) => s.k === 'error' && /未能解析/.test(s.text || '')));
check('路径反斜杠被还原执行', !!(run.steps[0].args.path || '').includes('\\北京象新力'), run.steps[0].args.path);
const fin = run.steps.find((s) => s.k === 'final');
check('终答确认修复生效', !!(fin && /反斜杠演练完成/.test(fin.text)), fin && fin.text.slice(0, 50));
await shot('38-agent-winpath');

// 3. 会话接力弹层：控件与实时预览
check('真实点击「会话接力」可用', await realClick('#relayBtn'));
await sleep(500);
check('接力弹层打开', await ev(`!document.getElementById('relayScrim').hidden`));
const ctl = await ev(`['relayBudget','relayMode','relayRoundsDown','relayRoundsUp','relayCopy','relayExport','relayInject','relayClose'].filter(id=>{const el=document.getElementById(id);return el && el.getClientRects().length>0}).length + ['relayKeepCode','relayDedupe','relayKeepAtts','relayNewSession'].filter(id=>{const el=document.getElementById(id).closest('label');return el && el.getClientRects().length>0}).length`);
check('常驻控件 ≥ 7', ctl >= 7, ctl + ' 个');
let st = await relaySt();
check('默认源为聚合记录且有内容', st.source === 'history' && st.raw > 0, '原文 ' + st.raw + ' 字');
check('预览渲染纪要', await ev(`document.getElementById('relayPreview').textContent.includes('【会话接力')`));
check('统计条渲染压缩率', await ev(`/压缩|无需压缩/.test(document.getElementById('relayStats').textContent)`));
await shot('36-relay-modal');

// 4. 压缩控件实时生效
await setRange('relayBudget', 1200);
let stSmall = await relaySt();
check('小预算截断生效', stSmall.out <= 1400, stSmall.out + ' 字');
await setRange('relayBudget', 10000);
let stBig = await relaySt();
check('大预算保留更多内容', stBig.out >= stSmall.out, stSmall.out + ' -> ' + stBig.out);
await setRange('relayBudget', 4000);
await ev(`(()=>{const s=document.getElementById('relayMode');s.value='answers';s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
check('仅回复模式不含提问', await ev(`!document.getElementById('relayPreview').textContent.includes(' 问: ')`));
await ev(`(()=>{const s=document.getElementById('relayMode');s.value='questions';s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
check('仅提问模式含问不含答', await ev(`(()=>{const t=document.getElementById('relayPreview').textContent;return t.includes(' 问: ') && !t.includes('[DeepSeek]')})()`));
await ev(`(()=>{const s=document.getElementById('relayMode');s.value='balanced';s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
await ev(`document.getElementById('relayRoundsUp').click()`);
st = await relaySt();
check('轮次步进器限制为 1 轮', st.rounds === 1 && st.blocks === 1, st.blocks + ' 块');
await ev(`document.getElementById('relayRoundsDown').click()`);
check('步进器回到全部', (await relaySt()).rounds === 0);
await ev(`document.getElementById('relayKeepCode').click()`);
check('代码块开关生效', (await relaySt()).keepCode === false);
await ev(`document.getElementById('relayKeepCode').click()`);

// 5. 站点网页源：抓取演示站点回复
check('真实点击「站点网页」分段可用', await realClick('#relaySourceSeg button[data-src=site]'));
check('抓取后网页回复入预览', await waitFor(`document.getElementById('relayPreview').textContent.includes('回复 1')`, 30000));
check('站点源控件显隐正确', await ev(`!document.getElementById('relaySiteFld').hidden && !document.getElementById('relayScrape').hidden && document.getElementById('relayRoundsRow').hidden`));
await realClick('#relaySourceSeg button[data-src=history]');
await sleep(400);
check('切回聚合记录源', (await relaySt()).source === 'history');

// 6. 目标只勾演示站点 → 注入新会话
await ev(`[...document.querySelectorAll('#relayTargets input[data-rt]')].forEach(i=>{ if(i.dataset.rt!=='demo' && i.checked) i.click(); if(i.dataset.rt==='demo' && !i.checked) i.click(); })`);
check('目标仅演示站点', await ev(`(()=>{const s=window.PolyChatDebug.getRelayState();return s.targets.size===1 && s.targets.has('demo')})()`));
check('新会话开关默认开', await ev(`document.getElementById('relayNewSession').checked`));
const histBefore = await ev(`window.PolyChatDebug.getHistory().length`);
check('真实点击「开新会话并接力」可用', await realClick('#relayInject'));
check('注入后弹层关闭', await waitFor(`document.getElementById('relayScrim').hidden`, 8000));
check('接力轮完成（演示站点回复）', await waitFor(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];return !!r && r.relay && r.replies.demo && r.replies.demo.status==='done'})()`, 90000));
const relayRound = await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];return {id:r.id,keys:Object.keys(r.replies),prompt:r.prompt,echo:(r.replies.demo.text||'').slice(0,60)}})()`);
check('接力轮只发往演示站点', relayRound.keys.length === 1 && relayRound.keys[0] === 'demo', relayRound.keys.join(','));
check('演示站点收到纪要胶囊', relayRound.echo.includes('【会话接力'), relayRound.echo);
check('聚合线渲染接力标记', await ev(`document.getElementById('thread').textContent.includes('会话接力')`));
check('接力轮滚入视野', await ev(`(()=>{const t=document.getElementById('thread');const rs=t.querySelectorAll('.round');const last=rs[rs.length-1];const a=t.getBoundingClientRect(),b=last.getBoundingClientRect();return b.top<a.bottom && b.bottom>a.top})()`));
check('历史新增一轮', await ev(`window.PolyChatDebug.getHistory().length`) === histBefore + 1);
await shot('37-relay-injected');

// 7. 清理测试痕迹并恢复真实保险箱 / 配置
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