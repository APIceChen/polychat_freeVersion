// 套件 81：MultiAgent 配置轨满高无外滚、帮助图标与二级引导页（离线）
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = Number(process.env.CDP_PORT || 9222);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => {
  for (let i = 0; ; i++) {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (!r.exceptionDetails) return r.result.value;
    if (i >= tries - 1) throw new Error(expr.slice(0, 80) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
    await sleep(500);
  }
};
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 25 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {}
    if (!page) await sleep(700);
  }
  if (!page) throw new Error('找不到 PolyChat 页面 target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onclose = () => { const ps = [...pending.values()]; pending.clear(); ps.forEach((fn) => fn({ error: { message: 'WS_CLOSED' } })); };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const fn = pending.get(m.id); pending.delete(m.id); fn(m); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
  await send('Runtime.enable'); await send('Page.enable');
}
const waitFor = async (expr, ms = 30000, step = 250) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const shot = async (n) => { try { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); } catch (_) {} };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + (typeof x === 'string' ? x : JSON.stringify(x)) : '')); };

const railProbe = `(()=>{
  const rail=document.querySelector('.ma-rail');
  const list=document.querySelector('#maAgents');
  const mv=document.querySelector('#multiView');
  const rr=rail.getBoundingClientRect(), mr=mv.getBoundingClientRect();
  const cs=getComputedStyle(rail), ls=getComputedStyle(list);
  return JSON.stringify({
    railH:Math.round(rr.height), viewH:Math.round(mr.height),
    topDiff:Math.round(rr.top-mr.top), bottomDiff:Math.round(mr.bottom-mr.bottom),
    scrollH:rail.scrollHeight, clientH:rail.clientHeight,
    overflowY:cs.overflowY, overflowX:cs.overflowX,
    listOverflow:ls.overflowY, listScrollH:list.scrollHeight, listClientH:list.clientHeight,
    members:list.children.length,
    hints:document.querySelectorAll('.ma-rail .ma-hint, .ma-rail .ma-note, .ma-rail .ma-rail-note').length
  });
})()`;
const modalProbe = `(()=>{
  const sc=document.querySelector('#maHelpScrim');
  const cs=sc&&getComputedStyle(sc);
  return JSON.stringify({
    open:!!sc&&!sc.hidden, display:cs?cs.display:'',
    cards:document.querySelectorAll('#maHelpScrim .ma-guide-card').length,
    steps:document.querySelectorAll('#maHelpScrim .ma-guide-flow span').length,
    activeCards:[...document.querySelectorAll('#maHelpScrim .ma-guide-card.on')].map(x=>x.dataset.maguide),
    activeSteps:[...document.querySelectorAll('#maHelpScrim .ma-guide-flow span.on')].map(x=>x.dataset.maguide),
    title:(document.querySelector('#maHelpTitle')||{}).textContent||'',
    now:(document.querySelector('#maGuideFlowNow')||{}).textContent||'',
    text:sc?sc.textContent:''
  });
})()`;
const blockProbe = `(()=>{
  const out={};
  document.querySelectorAll('.ma-rail > .ma-rail-block').forEach((b)=>{
    const cs=getComputedStyle(b), help=b.querySelector('.ma-help-btn'), hs=help?getComputedStyle(help):null;
    out[b.dataset.mablock]={opacity:+cs.opacity, filter:cs.filter, bg:cs.backgroundColor, shadow:cs.boxShadow, helpOpacity:hs?+hs.opacity:-1, helpPointer:hs?hs.pointerEvents:''};
  });
  return JSON.stringify(Object.assign({blocks:Object.keys(out).length}, out));
})()`;
const hoverBlock = async (key) => {
  const q = JSON.parse(await ev(`(()=>{const b=document.querySelector('.ma-rail-block[data-mablock="${key}"]');if(!b)return 'null';const r=b.getBoundingClientRect();return JSON.stringify({x:Math.round(r.left+42),y:Math.round(r.top+14),fx:Math.round(r.left+r.width/2),fy:Math.round(r.top+r.height/2)})})()`));
  const p = key === 'foot' ? { x: q.fx, y: q.fy } : { x: q.x, y: q.y };
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await sleep(360);
  return p;
};
const mouseOut = async () => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 900, y: 430 });
  await sleep(340);
};

await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getMultiState === 'function'`, 25000);
await sleep(500);
await ev(`document.querySelector('.tab[data-tab="multi"]').click(); true`);
await sleep(350);
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 760, deviceScaleFactor: 1, mobile: false });
await sleep(350);

const R1 = JSON.parse(await ev(railProbe));
check('配置轨满高贴合视窗（1280×760）', R1.topDiff === 0 && R1.bottomDiff === 0 && Math.abs(R1.railH - R1.viewH) <= 1, R1);
check('配置轨无外部滚动条：overflow 限制且 scrollHeight 不超出', R1.overflowY === 'hidden' && R1.scrollH <= R1.clientH + 1, { overflowY: R1.overflowY, scrollH: R1.scrollH, clientH: R1.clientH });
check('仅成员列表内部滚动（细滚动条 overflow auto）', R1.listOverflow === 'auto' && R1.members >= 7 && R1.listScrollH > R1.listClientH, { members: R1.members, listOverflow: R1.listOverflow, listScrollH: R1.listScrollH, listClientH: R1.listClientH });
check('长提示段落已从配置轨移除', R1.hints === 0, R1.hints);

const HP = JSON.parse(await ev(`(()=>{
  const bs=[...document.querySelectorAll('.ma-rail [data-mahelp]')];
  return JSON.stringify({ n:bs.length, keys:bs.map(b=>b.dataset.mahelp), icons:bs.every(b=>!!b.querySelector('svg')), tips:bs.every(b=>!!b.dataset.tip && b.classList.contains('ibtn')), open:!document.querySelector('#maHelpScrim').hidden });
})()`));
check('配置轨提供 ? 图标入口（成员/方式/参数/引导）', HP.n === 4 && HP.keys.join(',') === 'members,flow,params,run' && HP.icons && HP.tips, HP);
check('引导弹层默认关闭', HP.open === false);

await mouseOut();
const D0 = JSON.parse(await ev(blockProbe));
check('四个区块默认清晰，辅助 ? 入口全部隐藏', D0.blocks === 4 && ['members', 'flow', 'params', 'foot'].every((k) => D0[k].opacity >= .99 && D0[k].helpOpacity === 0 && D0[k].helpPointer === 'none'), D0);
await shot('81-rail-default');

await hoverBlock('members');
const H1 = JSON.parse(await ev(blockProbe));
check('悬停成员区块：当前保持清晰并轻微高亮，其余三块渐隐置灰', H1.members.opacity >= .99 && H1.members.filter === 'none' && H1.members.shadow !== 'none' && ['flow', 'params', 'foot'].every((k) => H1[k].opacity <= .5 && H1[k].opacity >= .2 && H1[k].filter !== 'none'), H1);
check('悬停时仅当前区块 ? 入口显现，其他区块 ? 隐藏', H1.members.helpOpacity >= .99 && H1.members.helpPointer === 'auto' && ['flow', 'params', 'foot'].every((k) => H1[k].helpOpacity === 0), { members: H1.members, flow: H1.flow });

await hoverBlock('flow');
const H2 = JSON.parse(await ev(blockProbe));
check('焦点切到协作方式区块：单区块聚焦与辅助入口跟随', H2.flow.opacity >= .99 && H2.flow.filter === 'none' && H2.flow.shadow !== 'none' && H2.members.opacity <= .5 && H2.flow.helpOpacity >= .99 && H2.flow.helpPointer === 'auto' && H2.members.helpOpacity === 0, { flow: H2.flow, members: H2.members });
await shot('81-rail-hover');

await mouseOut();
const H3 = JSON.parse(await ev(blockProbe));
check('移出配置轨后全部区块恢复清晰且 ? 入口隐藏', ['members', 'flow', 'params', 'foot'].every((k) => H3[k].opacity >= .99 && H3[k].filter === 'none' && H3[k].helpOpacity === 0 && H3[k].helpPointer === 'none'), H3);

await hoverBlock('flow');
await ev(`document.querySelector('.ma-rail [data-mahelp="flow"]').click(); true`);
await sleep(250);
const M1 = JSON.parse(await ev(modalProbe));
check('? 打开二级引导页并按分区定位高亮', M1.open && M1.title.includes('MultiAgent 使用引导') && M1.cards === 4 && M1.steps === 4 && M1.activeCards.join(',') === 'flow' && M1.activeSteps.join(',') === 'flow', { open: M1.open, activeCards: M1.activeCards, activeSteps: M1.activeSteps });
check('引导页承接原长说明（角色/并行/工具批准/执行路径）', ['Orchestrator', 'Specialist', '并行', '只读工具', '执行路径'].every((k) => M1.text.includes(k)));
check('引导页显示当前协作方式与参数摘要', M1.now.includes('当前选择：串行接力') && M1.now.includes('最多 4 轮'), M1.now);
await shot('81-rail-guide');

await ev(`document.querySelector('#maHelpClose').click(); true`);
await sleep(150);
check('关闭按钮关闭引导页', await ev(`document.querySelector('#maHelpScrim').hidden`));

await hoverBlock('foot');
const HF = JSON.parse(await ev(blockProbe));
check('悬停底部动作区：引导入口显现且其他区块置灰', HF.foot.opacity >= .99 && HF.foot.shadow !== 'none' && HF.foot.helpOpacity >= .99 && HF.foot.helpPointer === 'auto' && HF.flow.opacity <= .5 && HF.members.opacity <= .5, { foot: HF.foot, flow: HF.flow, members: HF.members });
await ev(`document.querySelector('#maGuideOpen').click(); true`);
await sleep(150);
const M2 = JSON.parse(await ev(modalProbe));
check('底部 ? 打开运行引导分区', M2.open && M2.activeCards.join(',') === 'run' && M2.activeSteps.join(',') === 'run', M2.activeCards);
await ev(`document.querySelector('#maHelpFill').click(); true`);
await sleep(150);
const FILL = JSON.parse(await ev(`JSON.stringify({hidden:document.querySelector('#maHelpScrim').hidden, goal:document.querySelector('#maGoal').value, focused:document.activeElement===document.querySelector('#maGoal')})`));
check('引导页可填入示例目标并关闭弹层', FILL.hidden && FILL.goal.includes('Node.js') && FILL.goal.includes('待办') && FILL.focused, FILL);
await ev(`document.querySelector('#maGoal').value=''; true`);

await ev(`document.querySelector('.ma-rail [data-mahelp="params"]').click(); true`);
await sleep(120);
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); true`);
await sleep(120);
check('Esc 关闭引导弹层', await ev(`document.querySelector('#maHelpScrim').hidden`));

await ev(`document.querySelector('.ma-rail [data-mahelp="members"]').click(); true`);
await sleep(120);
await ev(`document.querySelector('#maHelpScrim').click(); true`);
await sleep(120);
check('点击遮罩关闭引导弹层', await ev(`document.querySelector('#maHelpScrim').hidden`));

// 切换为手动编排 + 开启工具：无关参数收起、引导摘要跟随当前配置
await ev(`document.querySelector('#maFlow [data-maflow="manual"]').click(); true`);
await sleep(200);
const MAN = JSON.parse(await ev(`(()=>{const mt=document.querySelector('#maMaxTurnsWrap'),pr=document.querySelector('#maParamRow'),ts=document.querySelector('#maToolStepsRow');return JSON.stringify({maxHidden:mt.hidden,paramSingle:pr.classList.contains('single'),orchHidden:document.querySelector('#maOrchWrap').hidden,tsHidden:ts.hidden})})()`));
check('手动编排：最大轮次隐藏，Orchestrator 显示，单步超时占满行', MAN.maxHidden && MAN.paramSingle && !MAN.orchHidden && MAN.tsHidden, MAN);
await ev(`document.querySelector('#maTools').click(); true`);
await sleep(200);
check('开启本机工具后才显示每轮工具步数', await ev(`!document.querySelector('#maToolStepsRow').hidden`));
await ev(`document.querySelector('.ma-rail [data-mahelp="flow"]').click(); true`);
await sleep(150);
const M3 = JSON.parse(await ev(modalProbe));
check('引导页摘要跟随当前流程与工具设置', M3.now.includes('手动编排') && M3.now.includes('Specialist 串行') && M3.now.includes('工具 2 步'), M3.now);
await ev(`document.querySelector('#maHelpOk').click(); true`);
await sleep(120);

await send('Emulation.setDeviceMetricsOverride', { width: 1180, height: 680, deviceScaleFactor: 1, mobile: false });
await sleep(350);
await mouseOut();
const R2 = JSON.parse(await ev(railProbe));
check('最小视窗（1180×680）下配置轨仍满高且不出现外部滚动', R2.topDiff === 0 && R2.bottomDiff === 0 && R2.overflowY === 'hidden' && R2.scrollH <= R2.clientH + 1 && R2.listOverflow === 'auto', R2);
await shot('81-rail-compact');

await ev(`(()=>{const f=document.querySelector('#maFlow [data-maflow="relay"]');f.click();const t=document.querySelector('#maTools');if(t.checked)t.click();const c=document.querySelector('#maClear');if(c)c.click();const g=document.querySelector('#maGoal');g.value='';return true})()`);
await send('Emulation.clearDeviceMetricsOverride');
await sleep(200);
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log(`\n==== ${pass} passed, ${fail} failed ====\n`);
process.exit(fail ? 1 : 0);
