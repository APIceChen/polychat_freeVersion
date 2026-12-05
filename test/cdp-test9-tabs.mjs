// 标签条横向滚动 + 懒启动（只打开参与聚合站点）测试
// 安全约束：只连接站点、绝不向任何真实站点发消息；
//           运行前字节级备份真实 oauth.vault / profile.vault，结束后原样恢复。
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
const BK = path.resolve('test/.vault-backup');
fs.mkdirSync(BK, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- CDP ----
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
const waitFor = async (expr, ms = 60000, step = 600) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload(); 'ok'`).catch(() => {}), sleep(5000)]); await sleep(4000); await waitFor(`!!window.PolyChatDebug`, 20000); };
// 真实鼠标点击（命中测试）：取元素中心派发 mousePressed/Released
const realClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
  if (!r || r.w < 2 || r.h < 2) return false;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};
const tabIds = () => ev(`[...document.querySelectorAll('#tabs .tab')].map(t=>t.dataset.tab)`);
const scrollState = () => ev(`(()=>{const t=document.getElementById('tabs'),b=document.getElementById('tabbar');return {sl:t.scrollLeft,max:t.scrollWidth-t.clientWidth,sw:t.scrollWidth,cw:t.clientWidth,left:b.classList.contains('can-left'),right:b.classList.contains('can-right'),ld:document.getElementById('tabScrollL').disabled,rd:document.getElementById('tabScrollR').disabled}})()`);

await connectCDP();

// 0. 备份真实保险箱与参与/聚焦配置
const meta0 = await ev(`window.polychat.profilePath()`);
const UD = path.dirname(meta0.path);
const realOAuth = fs.existsSync(path.join(UD, 'oauth.vault')) ? fs.readFileSync(path.join(UD, 'oauth.vault')) : null;
const realProfile = fs.existsSync(path.join(UD, 'profile.vault')) ? fs.readFileSync(path.join(UD, 'profile.vault')) : null;
if (realOAuth) fs.writeFileSync(path.join(BK, 'oauth.vault'), realOAuth);
if (realProfile) fs.writeFileSync(path.join(BK, 'profile.vault'), realProfile);
const realJoined = await ev(`localStorage.getItem('pc.joined')`);
const realFocused = await ev(`localStorage.getItem('pc.focused')`);
check('真实保险箱已字节备份', !!realProfile);

// 1. 懒启动：刷新后只打开「参与聚合」站点
await reload();
await sleep(2500); // 等待错峰连接完成
const joinedArr = JSON.parse(realJoined || '["demo"]');
let ids = await tabIds();
check('启动标签 = 聚合 + Agent + 本地大脑 + 参与站点', ids.length === 3 + joinedArr.length && ids[0] === 'aggregate' && ids[1] === 'agent' && ids[2] === 'brain' && joinedArr.every((id) => ids.includes(id)), ids.join(','));
const unjoined = await ev(`(()=>{const j=new Set(JSON.parse(localStorage.getItem('pc.joined')||'[]'));return [...document.querySelectorAll('.pcard')].map(c=>c.dataset.pid).filter(id=>!j.has(id))})()`);
check('未参与站点未自动连接', await ev(`(()=>{const j=new Set(JSON.parse(localStorage.getItem('pc.joined')||'[]'));return [...document.querySelectorAll('.pcard')].every(c=>j.has(c.dataset.pid)||!c.classList.contains('connected'))})()`), unjoined.join(','));
const offCard = unjoined[0] || 'claude';
check('未连接卡片显示「未连接」+「连接」', await ev(`(()=>{const c=document.querySelector('.pcard[data-pid=${JSON.stringify(offCard)}]');return !!c && c.querySelector('[data-role=state]').textContent.includes('未连接') && !!c.querySelector('[data-act=connect]')})()`));
check('全宽标签条位于布局上方且不重叠', await ev(`(()=>{const b=document.getElementById('tabbar').getBoundingClientRect(),l=document.querySelector('.layout').getBoundingClientRect();return b.bottom<=l.top+1 && b.width>=l.width-1})()`));
await shot('35-tabs-lazy');

// 2. 手动打开 / 关闭标签（卡片本体点击 → 聚焦后可见「连接」按钮）；站点卡在链接窗口二级页内
await ev(`document.querySelector('#linkWinBtn').click()`); await sleep(400);
check('真实点击卡片本体可用', await realClick(`.pcard[data-pid=${JSON.stringify(offCard)}] .pname`));
check('手动打开后出现标签', await waitFor(`!!document.querySelector('.tab[data-tab=${JSON.stringify(offCard)}]')`, 8000));
await sleep(400);
check('真实点击标签 × 关闭可用', await realClick(`.tab[data-tab=${JSON.stringify(offCard)}] .tclose`));
check('关闭后标签移除、卡片回到未连接', await waitFor(`!document.querySelector('.tab[data-tab=${JSON.stringify(offCard)}]') && !document.querySelector('.pcard[data-pid=${JSON.stringify(offCard)}]').classList.contains('connected')`, 8000));
await ev(`document.querySelector('#linkWinBtn').click()`); await sleep(400);
check('聚焦卡片显示「连接」按钮', await ev(`(()=>{const b=document.querySelector('.pcard[data-pid=${JSON.stringify(offCard)}] [data-act=connect]');return !!b && b.getClientRects().length>0})()`));
check('真实点击「连接」按钮可用', await realClick(`.pcard[data-pid=${JSON.stringify(offCard)}] [data-act=connect]`));
check('「连接」后标签重新出现', await waitFor(`!!document.querySelector('.tab[data-tab=${JSON.stringify(offCard)}]')`, 8000));
await ev(`(()=>{const b=document.querySelector('.tab[data-tab=${JSON.stringify(offCard)}] .tclose');if(b)b.click()})()`);
await sleep(600);

// 3. 勾选参与聚合 → 自动打开标签；取消勾选保留已有连接
const joinTarget = unjoined.includes('kimi') ? 'kimi' : offCard;
await ev(`document.querySelector('.pcard[data-pid=${JSON.stringify(joinTarget)}] input[data-act=join]').click()`);
check('勾选参与后自动打开标签', await waitFor(`!!document.querySelector('.tab[data-tab=${JSON.stringify(joinTarget)}]')`, 8000));
await ev(`document.querySelector('.pcard[data-pid=${JSON.stringify(joinTarget)}] input[data-act=join]').click()`);
await sleep(600);
check('取消勾选不强制断开', await ev(`!!document.querySelector('.tab[data-tab=${JSON.stringify(joinTarget)}]')`));
check('参与配置已还原', await ev(`localStorage.getItem('pc.joined')`) === realJoined);
await ev(`(()=>{const b=document.querySelector('.tab[data-tab=${JSON.stringify(joinTarget)}] .tclose');if(b)b.click()})()`);
await sleep(600);

// 4. 全部连接（显式批量操作）→ 溢出与滚动
await ev(`document.getElementById('connectAllBtn').click()`);
check('全部连接后 12 个标签（含本地大脑）', await waitFor(`document.querySelectorAll('#tabs .tab').length===12`, 20000), (await tabIds()).join(','));
await sleep(1200);
// 若当前窗口足够宽未溢出，用视口仿真收窄到 1000px 强制溢出
let emulated = false;
let st = await scrollState();
if (st.max <= 0) { await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false }); emulated = true; await sleep(700); st = await scrollState(); }
check('多标签时横向溢出', st.max > 0, `scrollWidth=${st.sw} clientWidth=${st.cw}`);
check('右侧渐隐 + 右按钮可用 / 左按钮禁用', st.right && !st.rd && !st.left && st.ld, JSON.stringify(st));
check('真实点击右滚动按钮可用', await realClick('#tabScrollR'));
await sleep(800);
let st2 = await scrollState();
check('右按钮点击后滚动生效', st2.sl > st.sl, `${st.sl} -> ${st2.sl}`);
check('左侧渐隐出现 + 左按钮解禁', st2.left && !st2.ld);
// 真实滚轮：纵向滚轮映射为横向滚动
const tr = await ev(`(()=>{const b=document.getElementById('tabs').getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`);
await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: tr.x, y: tr.y, deltaX: 0, deltaY: 240 });
await sleep(500);
let st3 = await scrollState();
check('滚轮横向滚动生效', st3.sl > st2.sl, `${st2.sl} -> ${st3.sl}`);
check('真实点击左滚动按钮可用', await realClick('#tabScrollL'));
await sleep(800);
let st4 = await scrollState();
check('左按钮点击后回滚生效', st4.sl < st3.sl, `${st3.sl} -> ${st4.sl}`);
await shot('34-tabs-overflow');
// 滚到最右：最后一个标签完整可达
await ev(`(()=>{const t=document.getElementById('tabs');t.scrollLeft=t.scrollWidth})()`);
await sleep(600);
const endSt = await scrollState();
check('滚到末端右按钮禁用、渐隐消失', endSt.rd && !endSt.right);
check('末端标签完整可见', await ev(`(()=>{const t=document.getElementById('tabs'),last=t.querySelector('.tab:last-child');const a=t.getBoundingClientRect(),b=last.getBoundingClientRect();return b.right<=a.right+2 && b.left>=a.left-2})()`));
// 激活远端标签 → 自动入视；再点聚合 → 滚回起点
const lastId = (await tabIds()).slice(-1)[0];
await ev(`document.querySelector('.tab[data-tab=${JSON.stringify(lastId)}]').click()`);
await sleep(900);
check('切换远端标签自动入视', await ev(`(()=>{const t=document.getElementById('tabs'),el=t.querySelector('.tab[data-tab=${JSON.stringify(lastId)}]');const a=t.getBoundingClientRect(),b=el.getBoundingClientRect();return b.right<=a.right+2 && b.left>=a.left-2})()`));
check('远端标签视图激活', await ev(`document.querySelector('.wv-wrap[data-pid=${JSON.stringify(lastId)}]').classList.contains('active')`));
await ev(`document.querySelector('.tab[data-tab=aggregate]').click()`);
await sleep(900);
check('切回聚合自动滚回起点', await ev(`(()=>{const t=document.getElementById('tabs'),el=t.querySelector('.tab[data-tab=aggregate]');const a=t.getBoundingClientRect(),b=el.getBoundingClientRect();return b.left>=a.left-2 && b.left<=a.left+10 && b.right<=a.right+2})()`));
check('页面无横向溢出', await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`));
if (emulated) { await send('Emulation.clearDeviceMetricsOverride'); await sleep(600); }

// 5. 刷新后懒启动规则持久
await reload();
await sleep(2500);
ids = await tabIds();
check('刷新后仍只打开参与站点', ids.length === 3 + joinedArr.length && joinedArr.every((id) => ids.includes(id)), ids.join(','));

// 6. 清理测试痕迹并恢复真实保险箱 / 聚焦
await ev(`localStorage.setItem('pc.joined', ${JSON.stringify(realJoined)}); ${realFocused !== null ? `localStorage.setItem('pc.focused', ${JSON.stringify(realFocused)});` : ''} 'ok'`);
await sleep(600);
if (realOAuth) fs.writeFileSync(path.join(UD, 'oauth.vault'), realOAuth);
if (realProfile) fs.writeFileSync(path.join(UD, 'profile.vault'), realProfile);
await ev(`document.querySelector('.tab[data-tab=aggregate]').click()`);
await reload();
await sleep(2000);
const realSt = await ev(`window.polychat.oauthStatus()`);
check('真实 Gitea 关联完好', realSt.linked === true && realSt.sub === 'chenhuibin', realSt.sub);
check('真实参与配置未动', await ev(`localStorage.getItem('pc.joined')`) === realJoined);
check('真实聚焦配置未动', realFocused === null || await ev(`localStorage.getItem('pc.focused')`) === realFocused);
ids = await tabIds();
check('恢复后启动标签正确', ids.length === 3 + joinedArr.length, ids.join(','));

console.log('\n控制台异常:', errs.length); errs.slice(0, 6).forEach((e) => console.log(' ', e));
check('全程无控制台异常', errs.length === 0);
console.log(`==== ${pass} passed, ${fail} failed ====`);
fs.rmSync(BK, { recursive: true, force: true });
ws.close(); process.exit(fail ? 1 : 0);