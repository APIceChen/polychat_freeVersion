// 套件 14：① Tooltip 不再被卡片裁切（几何量测）② 历史思考占位回复 stale 标记 + 站点就绪后只读自动修复（问题原文严格校验，取最新匹配轮，绝不配反）③ 侧栏站点名完整 + 参与聚合开关 Tooltip
// 安全约束：全程不发送任何消息；修复走 guestTurns 只读抓取。历史变化 = 预期内的占位修复（不恢复历史快照）；vault 字节备份兜底；joined/focused/默认采用/设置 不改动并终检。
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
const shot = async (n) => { for (let i = 0; i < 4; i++) { try { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); return; } catch (_) { await sleep(900); } } };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const waitFor = async (expr, ms = 90000, step = 700) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const hover = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;el.scrollIntoView({block:'center',behavior:'instant'});return true})()`);
  if (!r) return false;
  await sleep(250);
  const b = await ev(`(()=>{const b=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x - 4, y: b.y - 4 });
  await sleep(120);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x, y: b.y });
  await sleep(350);
  return true;
};
// 伪元素 Tooltip 的绝对几何：button rect + computed left/top + transform 平移
const tipRect = (sel) => ev(`(()=>{
  const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;
  const cs=getComputedStyle(el,'::after');const b=el.getBoundingClientRect();
  const m=new DOMMatrixReadOnly(cs.transform==='none'?'':cs.transform);
  const L=parseFloat(cs.left)||0,T=parseFloat(cs.top)||0,W=parseFloat(cs.width),H=parseFloat(cs.height);
  return {opacity:cs.opacity,left:b.left+1+L+m.e,top:b.top+1+T+m.f,right:b.left+1+L+m.e+W,bottom:b.top+1+T+m.f+H,tip:el.dataset.tip};
})()`);

await connectCDP();

// 0. 兜底备份（本套件不改动 joined/默认采用/设置；历史变化为预期修复）
const meta0 = await ev(`window.polychat.profilePath()`);
const UD = path.dirname(meta0.path);
const realOAuth = fs.existsSync(path.join(UD, 'oauth.vault')) ? fs.readFileSync(path.join(UD, 'oauth.vault')) : null;
const realProfile = fs.existsSync(path.join(UD, 'profile.vault')) ? fs.readFileSync(path.join(UD, 'profile.vault')) : null;
if (realOAuth) fs.writeFileSync(path.join(BK, 'oauth.vault'), realOAuth);
if (realProfile) fs.writeFileSync(path.join(BK, 'profile.vault'), realProfile);
const snap = await ev(`({joined:localStorage.getItem('pc.joined'),focused:localStorage.getItem('pc.focused'),def:localStorage.getItem('pc.defaultPrimary'),settings:localStorage.getItem('pc.settings')})`);
let histLen0 = await ev(`window.PolyChatDebug.getHistory().length`);
check('真实保险箱已字节备份', !!realProfile);

// 1. 重启加载新代码
await Promise.race([ev(`window.polychat.restartApp(); 'ok'`).catch(() => {}), sleep(6000)]);
await sleep(5000);
await connectCDP();
check('重启后新代码就绪', await waitFor(`!!window.PolyChatDebug && !!window.PolyChatDebug.repairStale`, 20000));
// 数据漂移适配：临时切到轮数最多的会话（含待修复的 Kimi 占位轮），重取基线轮数
const sidOrig = await ev(`window.PolyChatDebug.getActiveSession()`);
await ev(`(()=>{const D=window.PolyChatDebug;const best=D.getSessions().slice().sort((a,b)=>(b.rounds||[]).length-(a.rounds||[]).length)[0];if(best&&best.id!==D.getActiveSession())D.switchSession(best.id);return true})()`);
await sleep(900);
histLen0 = await ev(`window.PolyChatDebug.getHistory().length`);

// 2. 历史占位回复被标记 stale（修复前收尾的两条 Kimi）；若站点就绪极快可能已修复完成
const staleIds = ['r1796171103501', 'r1796172682487'];
const pipe = await ev(`(()=>{const h=window.PolyChatDebug.getHistory();return ${JSON.stringify(staleIds)}.map(id=>{const r=h.find(x=>x.id===id);if(!r||!r.replies.kimi)return 'missing';const x=r.replies.kimi;return x.status==='stale'?'stale':(x.status==='done'&&(x.text||'').length>200?'repaired':'bad:'+x.status+':'+(x.text||'').slice(0,8))})})()`);
check('历史占位回复进入修复管线（stale 或已修复）', pipe.every((s) => s === 'stale' || s === 'repaired'), JSON.stringify(pipe));
const staleNow = await ev(`document.querySelectorAll('.rcard.stale').length`);
if (staleNow > 0) {
  check('stale 卡片渲染待更新提示', await ev(`!!document.querySelector('.rcard.stale .stale-note')`));
  check('stale 状态文案为待更新', await ev(`(()=>{const e=document.querySelector('.rcard.stale [data-role="rst"]');return !!e&&/待更新/.test(e.textContent)})()`));
  await shot('50-stale-notice');
} else console.log('SKIP | stale 提示目检（站点就绪极快，已直接修复）');

// 3. 站点就绪后只读自动修复（不发送消息）
check('Kimi 就绪后自动只读修复完成', await waitFor(`window.PolyChatDebug.getHistory().every(r=>!r.replies.kimi||r.replies.kimi.status!=='stale')`, 75000));
const rep = await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const rs=h.filter(r=>r.replies.kimi&&r.replies.kimi.status==='done');const last2=rs.slice(-2);return last2.map(r=>({len:(r.replies.kimi.text||'').length,head:(r.replies.kimi.text||'').slice(0,18)}))})()`);
check('修复后两条 Kimi 均为完整正文', rep.length === 2 && rep.every((x) => x.len > 200), JSON.stringify(rep));
// 轮次内容对应校验：沙箱轮必须是沙箱讲解，图片轮必须是「图片内容原样输出」，绝不能配反
const corr = await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const g=id=>{const r=h.find(x=>x.id===id);return r&&r.replies.kimi?(r.replies.kimi.text||''):''};const sb=g('r1796171103501'),im=g('r1796172682487');return {sbHead:sb.slice(0,16),imHead:im.slice(0,16),sbOk:/沙箱|sandbox|Namespace/i.test(sb)&&!/^图片内容原样输出/.test(sb),imOk:/^图片内容原样输出/.test(im),diff:sb!==im}})()`);
check('沙箱轮正文为沙箱讲解（非图片答案）', corr.sbOk, corr.sbHead);
check('图片轮正文为图片原样输出', corr.imOk, corr.imHead);
check('两轮正文互不相同（未配反/未重复）', corr.diff);
check('修复后无占位词残留', await ev(`window.PolyChatDebug.getHistory().every(r=>Object.values(r.replies).every(x=>!/^(正在思考|思考中)$/.test((x.text||'').trim())))`));
check('修复未新增/删除历史轮', (await ev(`window.PolyChatDebug.getHistory().length`)) === histLen0, histLen0 + ' 轮');
await sleep(600);
await shot('51-stale-repaired');

// 4. Tooltip 几何：悬停各按钮，提示框完整落在卡片内（不再裁切）
const cardSel = await ev(`(()=>{const h=window.PolyChatDebug.getHistory();for(let i=h.length-1;i>=0;i--){const pid=Object.keys(h[i].replies).find(k=>h[i].replies[k].status==='done'&&(h[i].replies[k].text||'').length>200);if(pid)return '.round[data-rid="'+h[i].id+'"] .rcard:nth-child('+(Object.keys(h[i].replies).indexOf(pid)+1)+')';}return null})()`);
check('找到真实回复卡片', !!cardSel, cardSel);
check('卡片 overflow 为 visible', (await ev(`getComputedStyle(document.querySelector(${JSON.stringify(cardSel)})).overflow`)) === 'visible');
for (const act of ['primary', 'png', 'retry', 'expand']) {
  const sel = cardSel + ' [data-ra="' + act + '"]';
  const vis = await ev(`(()=>{const b=document.querySelector(${JSON.stringify(sel)});return !!b&&getComputedStyle(b).display!=='none'})()`);
  if (!vis) { console.log('SKIP | ' + act + ' 按钮当前隐藏'); continue; }
  await hover(sel);
  await waitFor(`getComputedStyle(document.querySelector(${JSON.stringify(sel)}),'::after').opacity==='1'`, 2500, 200) || await hover(sel);
  const tr = await tipRect(sel);
  const cr = await ev(`(()=>{const b=document.querySelector(${JSON.stringify(cardSel)}).getBoundingClientRect();return {l:b.left,r:b.right,t:b.top,b:b.bottom}})()`);
  const inside = tr && tr.opacity === '1' && tr.left >= cr.l - 0.5 && tr.right <= cr.r + 0.5 && tr.top >= cr.t - 0.5;
  check('Tooltip 完整可见不裁切 · ' + act, inside, tr && JSON.stringify({ op: tr.opacity, l: Math.round(tr.left), r: Math.round(tr.right), cardL: Math.round(cr.l), cardR: Math.round(cr.r) }));
  if (act === 'primary') await shot('52-tooltip-fixed');
}
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });

// 5. 链接窗口站点卡：站点名不再被挤断 + 参与聚合开关 Tooltip
await ev(`document.querySelector('.pcard[data-pid="deepseek"]').click()`);
await sleep(500);
// 卡片本体点击会聚焦并关闭二级页：重新打开链接窗口以便真实测量与悬停
await ev(`document.querySelector('#linkWinBtn').click()`); await sleep(400);
const nameFit = await ev(`(()=>{const e=document.querySelector('.pcard[data-pid="deepseek"] .pname');return {sw:e.scrollWidth,cw:e.clientWidth,txt:e.textContent.trim()}})()`);
check('聚焦侧栏 DeepSeek 名称完整', nameFit && nameFit.sw <= nameFit.cw + 1, JSON.stringify(nameFit));
check('参与聚合文字收进 Tooltip', await ev(`getComputedStyle(document.querySelector('.pcard[data-pid="deepseek"] .pjoin span')).display==='none'`));
await hover('.pcard[data-pid="deepseek"] .pjoin');
await waitFor(`getComputedStyle(document.querySelector('.pcard[data-pid="deepseek"] .pjoin'),'::after').opacity==='1'`, 2500, 200) || await hover('.pcard[data-pid="deepseek"] .pjoin');
const pj = await tipRect('.pcard[data-pid="deepseek"] .pjoin');
const pc = await ev(`(()=>{const b=document.querySelector('.pcard[data-pid="deepseek"]').getBoundingClientRect();return {l:b.left,r:b.right,t:b.top,b:b.bottom}})()`);
check('开关 Tooltip 完整落在站点卡内', pj && pj.opacity === '1' && pj.left >= pc.l - 0.5 && pj.right <= pc.r + 0.5 && pj.top >= pc.t - 0.5 && pj.bottom <= pc.b + 0.5, pj && JSON.stringify({ l: Math.round(pj.left), t: Math.round(pj.top) }));
await shot('53-sidebar-join-tip');
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
await ev(`(()=>{const s=document.querySelector('#linkScrim');if(s&&!s.hidden)document.querySelector('#linkClose').click();return true})()`); await sleep(300);
// 回到聚合视图
await ev(`document.querySelector('.tab[data-tab="aggregate"]').click()`);
await sleep(400);

// 切回用户原会话，不改用户当前会话
await ev(`(()=>{const D=window.PolyChatDebug;if(${JSON.stringify(sidOrig)}&&D.getActiveSession()!==${JSON.stringify(sidOrig)})D.switchSession(${JSON.stringify(sidOrig)});return true})()`);
await sleep(600);
// 6. 终检：真实配置未动
check('真实参与配置未动', (await ev(`localStorage.getItem('pc.joined')`)) === snap.joined);
check('默认采用未动', (await ev(`localStorage.getItem('pc.defaultPrimary')`)) === snap.def);
const realSt = await ev(`window.polychat.oauthStatus()`);
check('真实 Gitea 关联完好', realSt.linked === true && realSt.sub === 'chenhuibin', realSt.sub);
check('全程无控制台异常', errs.length === 0, errs.length + ' 条');
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
process.exit(fail ? 1 : 0);