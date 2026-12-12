// 套件 19：会话关联（本地会话 ID ↔ 网页侧会话 ID，每站可多条）。
// 安全约束：导航 / 发送 / 抓取 / Agent 仅用本地演示站点；DeepSeek 仅做本地手动关联解析与只读历史枚举，
//           绝不导航或发送到真实站点会话；起始全量快照 pc.*，结束写回并 reload 校验用户真实数据完好。
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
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
const clickTab = async (t) => { await ev(`(()=>{const e=document.querySelector('.tab[data-tab="${t}"]');if(e)e.click();return true})()`); await sleep(600); };
const undoToast = async () => { const ok = await realClick('#toastZone .toast:last-child button'); await sleep(500); return ok; };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getBindings === 'function'`, 25000); await sleep(1200); };
const setVal = async (sel, v) => ev(`(()=>{const i=document.querySelector(${JSON.stringify(sel)});i.value=${JSON.stringify(v)};i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
const closeBind = async () => { await ev(`(()=>{const s=document.querySelector('#bindScrim');if(s&&!s.hidden)document.querySelector('#bindClose').click();return true})()`); await sleep(350); };
await connectCDP();
await reload();

// 0. 全量快照 pc.*（结束原样写回）；清掉历史残留运行脚本
const clean0 = await ev(`window.polychat.harness.exec({cmd:"node -e \\"require('fs').rmSync('.pc-run',{recursive:true,force:true})\\""})`);
check('沙箱内清理残留运行脚本', clean0.ok === true, clean0.error);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-19-backup.json'), JSON.stringify(S));
const joined0 = S['pc.joined'], focused0 = S['pc.focused'];
const hist0 = (() => { const ss = JSON.parse(S['pc.sessions'] || '[]'); const act = JSON.parse(S['pc.activeSession'] || 'null'); const a = ss.find((s) => s.id === act) || ss[0]; return a ? (a.rounds || []).length : JSON.parse(S['pc.history'] || '[]').length; })(); // 以当前会话 rounds 为准（pc.history 只是镜像，可能滞后）
const mem0 = JSON.parse(S['pc.memory'] || '[]').length;
console.log('snapshot: rounds=' + hist0 + ' joined=' + joined0 + ' keys=' + Object.keys(S).length);
const sid1 = await ev(`window.PolyChatDebug.getActiveSession()`);
const sess0 = S['pc.sessions'] ? JSON.parse(S['pc.sessions']).length : 1;
const bind0 = await ev(`window.PolyChatDebug.getBindings().length`);
if (bind0) await ev(`(()=>{const s=window.PolyChatDebug.getSessions().find(x=>x.id===${JSON.stringify(sid1)});s.bindings.length=0;window.PolyChatDebug.persistHistory();return true})()`);
check('起始真实会话无关联（基线干净）', await ev(`window.PolyChatDebug.getBindings().length`) === 0);

// ---------- A. 关联模型（纯本地状态，合成 info，不触碰真实站点） ----------
const DS_URL = 'https://chat.deepseek.com/a/chat/s/248fff75-50d2-4f97-901c-4906ff75a0e8';
const DS_CID = '248fff75-50d2-4f97-901c-4906ff75a0e8';
const bA = await ev(`window.PolyChatDebug.bindConversation('deepseek',{cid:${JSON.stringify(DS_CID)},url:${JSON.stringify(DS_URL)},title:'DeepSeek 主会话'},${JSON.stringify(sid1)})`);
check('关联合成 DeepSeek 会话返回绑定对象', !!bA && bA.pid === 'deepseek' && bA.cid === DS_CID && bA.url === DS_URL, JSON.stringify(bA).slice(0, 120));
const bB = await ev(`window.PolyChatDebug.bindConversation('deepseek',{cid:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',url:'https://chat.deepseek.com/a/chat/s/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',title:'DeepSeek 第二会话'},${JSON.stringify(sid1)})`);
check('同一站点可关联多条', await ev(`window.PolyChatDebug.getBindings().filter(b=>b.pid==='deepseek').length`) === 2);
const dup = await ev(`window.PolyChatDebug.bindConversation('deepseek',{cid:${JSON.stringify(DS_CID)},url:${JSON.stringify(DS_URL)},title:'重复'},${JSON.stringify(sid1)})`);
check('重复 pid+cid 去重（返回既有、不新增）', dup && dup.id === bA.id && await ev(`window.PolyChatDebug.getBindings().filter(b=>b.pid==='deepseek').length`) === 2);
const bK = await ev(`window.PolyChatDebug.bindConversation('kimi',{cid:'11111111-2222-3333-4444-555555555555',url:'https://www.kimi.com/chat/11111111-2222-3333-4444-555555555555',title:'Kimi 会话'},${JSON.stringify(sid1)})`);
check('跨站点关联独立计数', !!bK && await ev(`window.PolyChatDebug.getBindings().length`) === 3);
const def0 = await ev(`window.PolyChatDebug.getBindings().find(b=>b.pid==='deepseek').id`);
check('首条为该站点默认关联', def0 === bA.id, def0 + ' vs ' + bA.id);
await ev(`window.PolyChatDebug.defaultBindingFirst(${JSON.stringify(bB.id)},${JSON.stringify(sid1)})`);
const def1 = await ev(`window.PolyChatDebug.getBindings().find(b=>b.pid==='deepseek').id`);
check('设默认把目标移到该站点组首位', def1 === bB.id, def1);
check('设默认不影响其它站点顺序', await ev(`window.PolyChatDebug.getBindings().find(b=>b.pid==='kimi').id`) === bK.id);
// 解绑 + 撤销（恢复到原索引）
await ev(`window.PolyChatDebug.unbindConversation(${JSON.stringify(bA.id)},${JSON.stringify(sid1)})`);
check('解绑后数量减少', await ev(`window.PolyChatDebug.getBindings().length`) === 2);
check('解绑产生可撤销 toast', await ev(`!!document.querySelector('#toastZone .toast:last-child button')`));
await undoToast();
const restored = await ev(`window.PolyChatDebug.getBindings()`);
check('撤销恢复被解绑关联', restored.length === 3 && restored.some((b) => b.id === bA.id), JSON.stringify(restored.map((b) => b.cid.slice(0, 8))));
// 会话隔离
const sid2 = await ev(`window.PolyChatDebug.newSessionAgg().id`);
await sleep(500);
check('新会话关联为空（隔离）', await ev(`window.PolyChatDebug.getBindings(${JSON.stringify(sid2)}).length`) === 0);
check('旧会话关联不受新会话影响', await ev(`window.PolyChatDebug.getBindings(${JSON.stringify(sid1)}).length`) === 3);
await ev(`window.PolyChatDebug.bindConversation('demo',{cid:'demo-iso',url:'',title:'隔离演示'},${JSON.stringify(sid2)})`);
check('关联落在指定会话而非当前', await ev(`window.PolyChatDebug.getBindings(${JSON.stringify(sid2)}).length`) === 1 && await ev(`window.PolyChatDebug.getBindings(${JSON.stringify(sid1)}).length`) === 3);
// 持久化：重载后绑定仍在
await ev(`window.PolyChatDebug.switchSession(${JSON.stringify(sid1)})`); await sleep(600);
await reload();
const persist = await ev(`(()=>{const stored=JSON.parse(localStorage.getItem('pc.sessions')||'[]').find(s=>s.id===${JSON.stringify(sid1)});const live=window.PolyChatDebug.getBindings(${JSON.stringify(sid1)});return JSON.stringify({stored:(stored.bindings||[]).length,live:live.length,cids:live.map(b=>b.cid.slice(0,8))})})()`);
const P = JSON.parse(persist);
check('重载后关联持久化（落盘 + 内存一致）', P.stored === 3 && P.live === 3, persist);

// ---------- B. 关联二级页 UI ----------
await ev(`window.PolyChatDebug.switchSession(${JSON.stringify(sid1)})`); await sleep(600);
check('会话条「会话关联」入口可见', await ev(`(()=>{const b=document.querySelector('#sessBindBtn');return !!b&&b.getBoundingClientRect().width>0})()`));
const badge = await ev(`(()=>{const c=document.querySelector('#sessBindCount');return JSON.stringify({hidden:c.hidden,txt:c.textContent})})()`);
const BG = JSON.parse(badge);
check('会话条关联徽标显示当前会话关联数', !BG.hidden && BG.txt === '3', badge);
check('真实点击打开关联二级页', await realClick('#sessBindBtn'));
await sleep(600);
const m0 = await ev(`(()=>{const q=s=>document.querySelector(s);return JSON.stringify({open:!q('#bindScrim').hidden,sid:q('#bindSid').textContent,sidOk:q('#bindSid').textContent===${JSON.stringify(sid1)},providers:q('#bindProviders').children.length,dsCount:(q('#bindProviders .bind-p[data-bp="deepseek"] b')||{}).textContent,sessOpts:q('#bindSession').options.length})})()`);
const M0 = JSON.parse(m0);
check('二级页本地 ID 正确 / 站点列表 / DeepSeek 关联数徽标', M0.open && M0.sidOk && M0.providers >= 9 && M0.dsCount === '2', m0);
const rows0 = await ev(`(()=>{const rows=[...document.querySelectorAll('#bindList .bind-row')];return JSON.stringify({n:rows.length,firstDef:rows[0].classList.contains('def'),firstPill:!!rows[0].querySelector('.pill.ok'),secondDefBtn:!!rows[1].querySelector('[data-bact="def"]'),acts:[...rows[0].querySelectorAll('[data-bact]')].map(b=>b.dataset.bact)})})()`);
const R0 = JSON.parse(rows0);
check('已关联列表渲染默认标记与行操作（打开/抓取/解绑）', R0.n === 2 && R0.firstDef && R0.firstPill && R0.secondDefBtn && R0.acts.includes('open') && R0.acts.includes('scrape') && R0.acts.includes('unbind'), rows0);
await shot('90-bind-list');
// 收起 / 展开 / 拖动方向 / 悬停稳定
check('点击边界箭头完全收起', await realClick('#bindEdge'));
check('收起后只剩边界箭头', await waitFor(`document.querySelector('#bindScrim').hidden && document.querySelector('#bindEdge').getAttribute('aria-expanded')==='false'`, 4000, 200));
check('再点箭头展开并恢复会话数据', await realClick('#bindEdge') && await waitFor(`!document.querySelector('#bindScrim').hidden && document.querySelector('#bindSid').textContent.length>3`, 5000, 200));
await sleep(400); // 等 dock 入场动画结束，再取边界坐标
const w0 = await ev(`Math.round(document.querySelector('#bindScrim').getBoundingClientRect().width)`);
const er = await ev(`(()=>{const b=document.querySelector('#bindEdge').getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+260}})()`);
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: er.x, y: er.y, button: 'left', clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: er.x + 60, y: er.y, button: 'left', buttons: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: er.x + 60, y: er.y, button: 'left', clickCount: 1 });
await sleep(500);
const w1 = await ev(`Math.round(document.querySelector('#bindScrim').getBoundingClientRect().width)`);
check('边界向右拖动后面板变宽（与鼠标同向）', w1 >= w0 + 50, JSON.stringify({ w0, w1 }));
const hov = async (x, y) => { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' }); await sleep(250); };
await hov(400, 400); const wa = await ev(`Math.round(document.querySelector('#bindScrim').getBoundingClientRect().width)`);
await hov(120, 300); const wb = await ev(`Math.round(document.querySelector('#bindScrim').getBoundingClientRect().width)`);
check('移入 / 移出关联面板不改变宽度', wa === w1 && wb === w1, JSON.stringify({ w1, wa, wb }));
// 切换站点 → Kimi 关联数
await realClick('#bindProviders .bind-p[data-bp="kimi"]'); await sleep(500);
check('切换站点刷新当前窗口/列表（Kimi 1 条）', await ev(`document.querySelectorAll('#bindList .bind-row').length===1 && document.querySelector('#bindProviders .bind-p[data-bp="kimi"]').classList.contains('on')`));
// 手动关联：真实 DeepSeek 链接格式 → 解析 cid（纯本地，不导航；用全新 cid 避免与 A 段去重）
const MAN_URL = 'https://chat.deepseek.com/a/chat/s/abcdef01-2345-6789-abcd-ef0123456789';
const MAN_CID = 'abcdef01-2345-6789-abcd-ef0123456789';
await realClick('#bindProviders .bind-p[data-bp="deepseek"]'); await sleep(400);
await setVal('#bindManual', MAN_URL);
check('真实点击手动关联（URL）', await realClick('#bindManualBtn'));
await sleep(500);
const man = await ev(`(()=>{const bs=window.PolyChatDebug.getBindings().filter(b=>b.pid==='deepseek');const m=bs.find(b=>b.cid===${JSON.stringify(MAN_CID)});return JSON.stringify({n:bs.length,has:!!m,cid:m&&m.cid,url:m&&m.url,manualTitle:!!(m&&m.title&&m.title.includes('手动关联')),inputCleared:document.querySelector('#bindManual').value===''})})()`);
const MAN = JSON.parse(man);
check('手动 URL 关联解析出正确 cid 且保留链接、清空输入', MAN.has && MAN.cid === MAN_CID && MAN.url === MAN_URL && MAN.manualTitle && MAN.inputCleared, man);
// 手动 bare cid → convPath 拼接 URL
await setVal('#bindManual', '99999999-8888-7777-6666-555555555555');
await realClick('#bindManualBtn'); await sleep(500);
const bare = await ev(`(()=>{const m=window.PolyChatDebug.getBindings().find(b=>b.cid==='99999999-8888-7777-6666-555555555555');return JSON.stringify({has:!!m,url:m&&m.url})})()`);
const BARE = JSON.parse(bare);
check('手动 bare cid 经 convPath 拼出 DeepSeek 链接', BARE.has && BARE.url === 'https://chat.deepseek.com/a/chat/s/99999999-8888-7777-6666-555555555555', bare);
// 元宝 bare cid 拒绝（需完整链接）
await realClick('#bindProviders .bind-p[data-bp="yuanbao"]'); await sleep(400);
const ybBefore = await ev(`window.PolyChatDebug.getBindings().filter(b=>b.pid==='yuanbao').length`);
await setVal('#bindManual', 'abc123bare');
await realClick('#bindManualBtn'); await sleep(400);
check('元宝 bare cid 被拒绝（需含 agent ID 的完整链接）', await ev(`window.PolyChatDebug.getBindings().filter(b=>b.pid==='yuanbao').length`) === ybBefore);
// 无效链接拒绝
await realClick('#bindProviders .bind-p[data-bp="deepseek"]'); await sleep(400);
const dsBefore = await ev(`window.PolyChatDebug.getBindings().filter(b=>b.pid==='deepseek').length`);
await setVal('#bindManual', 'https://chat.deepseek.com/');
await realClick('#bindManualBtn'); await sleep(400);
check('无会话 ID 的链接被拒绝', await ev(`window.PolyChatDebug.getBindings().filter(b=>b.pid==='deepseek').length`) === dsBefore);
// 行内「设默认」真实点击（把第二条设默认）
const secondId = await ev(`(()=>{const rows=[...document.querySelectorAll('#bindList .bind-row')];return rows[1].dataset.brow})()`);
check('真实点击行内「设默认」', await fxClick(`#bindList .bind-row[data-brow="${secondId}"] [data-bact="def"]`));
await sleep(500);
check('设默认后该行移到首位并带默认标记', await ev(`(()=>{const r=document.querySelector('#bindList .bind-row');return r.dataset.brow===${JSON.stringify(secondId)}&&r.classList.contains('def')})()`));
// 行内「解绑」真实点击 + 撤销
const unbindId = await ev(`document.querySelector('#bindList .bind-row:last-child').dataset.brow`);
const nBefore = await ev(`window.PolyChatDebug.getBindings().filter(b=>b.pid==='deepseek').length`);
check('真实点击行内「解绑」', await fxClick(`#bindList .bind-row[data-brow="${unbindId}"] [data-bact="unbind"]`));
await sleep(500);
check('解绑后 DeepSeek 关联数减少', await ev(`window.PolyChatDebug.getBindings().filter(b=>b.pid==='deepseek').length`) === nBefore - 1);
await undoToast();
check('撤销恢复行内解绑', await ev(`window.PolyChatDebug.getBindings().filter(b=>b.pid==='deepseek').length`) === nBefore);
await shot('91-bind-manual');
await closeBind();

// ---------- C. 导航确定性（仅演示站点） ----------
await clickTab('aggregate');
await ev(`window.PolyChatDebug.sendPrompt('关联导航验证：只回一句话', [], ['demo']);true`);
check('演示轮完成（连接演示窗口）', await waitFor(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];return r&&r.replies.demo&&r.replies.demo.status==='done'})()`, 40000));
const demoBase = await ev(`window.PolyChatDebug.getSiteUrl('demo')`);
check('取得演示窗口基址', typeof demoBase === 'string' && demoBase.includes('demo-site.html'), demoBase);
const navUrl = demoBase.split('#')[0].split('?')[0] + '?bind=probe19';
const bNav = await ev(`window.PolyChatDebug.bindConversation('demo',{cid:'demo-nav-19',url:${JSON.stringify(navUrl)},title:'导航验证会话'},${JSON.stringify(sid1)})`);
check('建立演示导航绑定（带查询标记）', !!bNav && bNav.url === navUrl, JSON.stringify(bNav).slice(0, 120));
// 用户档案里可能已有更早的 demo 关联；把本次导航绑定设为默认，后续发送/Agent 才确定走它
await ev(`window.PolyChatDebug.defaultBindingFirst(${JSON.stringify(bNav.id)}, ${JSON.stringify(sid1)})`);
const traceBefore = await ev(`window.PolyChatDebug.getBindTrace().length`);
await ev(`window.PolyChatDebug.ensureBindingNav('demo',window.PolyChatDebug.getBindings().find(b=>b.id===${JSON.stringify(bNav.id)}))`);
await sleep(1500);
const nav = await ev(`(()=>JSON.stringify({url:window.PolyChatDebug.getSiteUrl('demo'),trace:window.PolyChatDebug.getBindTrace()}))()`);
const NAV = JSON.parse(nav);
check('ensureBindingNav 确定性导航到关联链接', NAV.url.includes('?bind=probe19'), NAV.url);
check('导航写入 bindTrace', NAV.trace.length > traceBefore && NAV.trace.some((t) => t.includes('?bind=probe19')), JSON.stringify(NAV.trace.slice(-2)));
// 幂等：已在目标链接上则不再新增 trace
const traceMid = await ev(`window.PolyChatDebug.getBindTrace().length`);
await ev(`window.PolyChatDebug.ensureBindingNav('demo',window.PolyChatDebug.getBindings().find(b=>b.id===${JSON.stringify(bNav.id)}))`);
await sleep(800);
check('已在关联链接上时导航幂等（不重复 loadURL）', await ev(`window.PolyChatDebug.getBindTrace().length`) === traceMid);
// 集成路径：sendPrompt 自动进入关联会话且仍能完成
await ev(`window.PolyChatDebug.sendPrompt('关联后发送验证：只回一句话', [], ['demo']);true`);
check('关联后演示发送仍完成（导航钩子不破坏发送）', await waitFor(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];return r&&r.replies.demo&&r.replies.demo.status==='done'})()`, 40000));
// 演示站没有真实会话 ID（convInfo 固定 demo-local）；发送后会按设计跟随网页侧当前会话，
// 因此这里验证仍在演示站点且关联已对齐 demo-local，而不是强行保留测试用查询参数。
check('发送后跟随演示站点当前会话（demo-local）', await ev(`window.PolyChatDebug.getSiteUrl('demo').includes('demo-site.html') && window.PolyChatDebug.getBindings().some(b=>b.pid==='demo'&&b.cid==='demo-local')`));
// Agent 关联条反映绑定
await clickTab('agent');
await ev(`(()=>{const b=document.querySelector('#agBrain');b.value='demo';b.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
await sleep(600);
const agbar = await ev(`(()=>{const el=document.querySelector('#agBindBar');return JSON.stringify({shown:el&&!el.hidden,txt:el?el.textContent:'',manage:!!document.querySelector('#agBindManage')})})()`);
const AGB = JSON.parse(agbar);
check('Agent 关联条显示已关联演示会话 + 管理按钮', AGB.shown && AGB.txt.includes('已关联') && AGB.txt.includes('demo-local') && AGB.manage, agbar);
await shot('92-agent-bindbar');
check('Agent rail「会话关联」入口打开二级页', await realClick('#agBind'));
await sleep(600);
check('rail 入口打开的二级页定位到大脑站点（demo）', await ev(`!document.querySelector('#bindScrim').hidden && document.querySelector('#bindProviders .bind-p[data-bp="demo"]').classList.contains('on')`));
await closeBind();

// ---------- D. 接力二级选择关联会话（仅演示抓取） ----------
await clickTab('agent');
check('打开会话接力二级页', await realClick('#agRelay'));
await sleep(700);
await ev(`(()=>{const b=document.querySelector('#relaySourceSeg button[data-src="site"]');if(b)b.click();return true})()`);
await sleep(400);
await ev(`(()=>{const s=document.querySelector('#relaySite');s.value='demo';s.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
await waitFor(`!document.querySelector('#relayBindFld').hidden`, 15000);
const rel = await ev(`(()=>{const f=document.querySelector('#relayBindFld');const s=document.querySelector('#relayBind');return JSON.stringify({shown:f&&!f.hidden,opts:s.options.length,first:s.options[0].textContent,hasNav:[...s.options].some(o=>o.textContent.includes('导航验证会话'))})})()`);
const REL = JSON.parse(rel);
check('抓取来源显示关联会话二级下拉（含未指定 + 已关联）', REL.shown && REL.opts >= 2 && REL.first.includes('未指定') && REL.hasNav, rel);
// 选择导航绑定 → relayState.bindId
const navOptVal = await ev(`(()=>{const s=document.querySelector('#relayBind');const o=[...s.options].find(x=>x.textContent.includes('导航验证会话'));return o?o.value:''})()`);
await ev(`(()=>{const s=document.querySelector('#relayBind');s.value=${JSON.stringify(navOptVal)};s.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
await sleep(400);
check('选择关联会话写入 relayState.bindId', await ev(`window.PolyChatDebug.getRelayState().bindId`) === navOptVal);
// 演示抓取（安全）：确定性导航 + 抓取
check('真实点击抓取（演示）', await realClick('#relayScrape'));
const scraped = await waitFor(`window.PolyChatDebug.getRelayState().siteTexts.length>0 || !!document.querySelector('#toastZone .toast')`, 25000);
await sleep(1200);
const scr = await ev(`(()=>JSON.stringify({url:window.PolyChatDebug.getSiteUrl('demo'),texts:window.PolyChatDebug.getRelayState().siteTexts.length}))()`);
const SCR = JSON.parse(scr);
check('接力抓取经关联导航到演示链接', SCR.url.includes('?bind=probe19'), scr);
await shot('93-relay-bind-select');
await ev(`document.querySelector('#relayClose').click();true`); await sleep(400);
// 行内「抓取」直达接力（演示行）——会话条仅在聚合视图可见，先切回聚合
await clickTab('aggregate');
await realClick('#sessBindBtn'); await sleep(500);
await realClick('#bindProviders .bind-p[data-bp="demo"]'); await sleep(400);
const demoRow = await ev(`(()=>{const r=[...document.querySelectorAll('#bindList .bind-row')].find(x=>x.textContent.includes('导航验证会话'));return r?r.dataset.brow:''})()`);
check('演示关联行存在「抓取」操作', await ev(`!!document.querySelector('#bindList .bind-row[data-brow="${demoRow}"] [data-bact="scrape"]')`));
await fxClick(`#bindList .bind-row[data-brow="${demoRow}"] [data-bact="scrape"]`);
await sleep(800);
const viaRow = await ev(`(()=>JSON.stringify({bindHidden:document.querySelector('#bindScrim').hidden,relayOpen:!document.querySelector('#relayScrim').hidden,bindId:window.PolyChatDebug.getRelayState().bindId,site:window.PolyChatDebug.getRelayState().site}))()`);
const VR = JSON.parse(viaRow);
check('行内「抓取」关闭关联页、打开接力并预选该绑定', VR.bindHidden && VR.relayOpen && VR.bindId === demoRow && VR.site === 'demo', viaRow);
await ev(`document.querySelector('#relayClose').click();true`); await sleep(400);
// 行内「打开」导航（演示行，安全）
await clickTab('aggregate');
await realClick('#sessBindBtn'); await sleep(500);
await realClick('#bindProviders .bind-p[data-bp="demo"]'); await sleep(400);
await fxClick(`#bindList .bind-row[data-brow="${demoRow}"] [data-bact="open"]`);
await sleep(1500);
check('行内「打开」导航到关联演示会话并切到该站点标签', await ev(`window.PolyChatDebug.getSiteUrl('demo').includes('?bind=probe19') && (document.querySelector('.tab.active')||{}).dataset.tab==='demo'`));
await closeBind();

// ---------- E. 会话列表「关联」入口 + 恢复 ----------
await clickTab('aggregate');
check('打开会话历史二级页', await realClick('#sessHistBtn'));
await sleep(600);
check('会话行含「关联」操作', await ev(`!!document.querySelector('#sessList .sess-row[data-srow="${sid1}"] [data-sact="bind"]')`));
await realClick(`#sessList .sess-row[data-srow="${sid1}"] [data-sact="bind"]`);
await sleep(600);
check('会话行「关联」打开二级页并定位该会话', await ev(`!document.querySelector('#bindScrim').hidden && document.querySelector('#bindSid').textContent===${JSON.stringify(sid1)}`));
await closeBind();
await ev(`(()=>{const s=document.querySelector('#sessionScrim');if(s&&!s.hidden)document.querySelector('#sessClose').click();return true})()`); await sleep(400);
// 复制本地会话 ID
await realClick('#sessBindBtn'); await sleep(500);
check('真实点击复制本地会话 ID', await realClick('#bindSidCopy'));
await sleep(400);
check('复制产生成功 toast', await ev(`[...document.querySelectorAll('#toastZone .toast')].some(t=>t.textContent.includes('已复制'))`));
await closeBind();
// Esc 关闭
await realClick('#sessBindBtn'); await sleep(500);
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await sleep(400);
check('Esc 关闭关联二级页', await ev(`document.querySelector('#bindScrim').hidden`));

check('全程无控制台异常', errs.length === 0, errs.slice(0, 2).join(' ; '));
// 全量写回真实快照 + reload
await ev(`(s=>{const keep=new Set(Object.keys(s));for(let i=localStorage.length-1;i>=0;i--){const k=localStorage.key(i);if(k.startsWith('pc.')&&!keep.has(k))localStorage.removeItem(k);}Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));location.reload();return true})(${JSON.stringify(S)})`);
await sleep(6000);
try { ws.close(); } catch (_) {}
await connectCDP(); await sleep(2500);
const fin = await ev(`(()=>{const D=window.PolyChatDebug;return JSON.stringify({rounds:D.getHistory().length,ui:document.querySelectorAll('#thread .round').length,sessions:D.getSessions().length,bindings:D.getBindings().length,mem:D.getMemories().length,joined:localStorage.getItem('pc.joined'),focused:localStorage.getItem('pc.focused')})})()`);
const F = JSON.parse(fin);
check('恢复后历史/会话/记忆/加入站点完好且关联还原', F.rounds === hist0 && F.ui === hist0 && F.sessions === sess0 && F.bindings === bind0 && F.mem === mem0 && (F.joined || null) === (joined0 || null) && (F.focused || null) === (focused0 || null), fin);
const pcRun = await ev(`window.polychat.harness.list({path:'.pc-run'})`);
check('沙箱无残留运行脚本（空目录或不存在）', pcRun.ok ? (pcRun.entries || []).length === 0 : /ENOENT/.test(pcRun.error || ''), JSON.stringify(pcRun).slice(0, 120));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
ws.close();
process.exit(fail ? 1 : 0);