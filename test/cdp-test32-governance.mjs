// 套件 32（todo-004 / FR-5）：治理看板端到端 —— demo-only
//   ① 面板真实点击上屏（三桶卡/供给缓存行/站点健康表/封禁复盘）
//   ② 三桶账本由 banCalls 派生（manual→交互 / supply+mcp:*→外部 / hx+agent→计划），只记账不封顶
//   ③ 供给缓存统计：同 prompt MISS→HIT，mcp-status.supply_stats 与面板文案一致
//   ④ 站点健康：连续失败 ≥3 降权 → 供给路由跳过该站（defaultPrimary 也让位）；健康表明示
//   ⑤ 封禁复盘面板：banForensics 夹具出现事件/画像/文件路径；文件即删
//   ⑥ 节奏闸可配：默认不封死；pc.paceDailyCap=2 时第 3 轮被拦
// 安全约束：joined 临时 ['demo'(+kimi 未连接夹具)]；模拟只走 demo/主进程；pc.* 全量快照/回写；结束恢复供给开关。
import fs from 'node:fs';
import path from 'node:path';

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
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const waitFor = async (expr, ms = 20000, step = 400) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(1000); };
const realClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
  if (!r || r.w < 2 || r.h < 2) return false;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};
const fxClick = async (sel) => { await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(el)el.scrollIntoView({block:'center',behavior:'instant'});return !!el})()`); await sleep(200); return realClick(sel); };
const shot = async (n) => { for (let i = 0; i < 4; i++) { try { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.resolve('test/shots', n + '.png'), Buffer.from(r.data, 'base64')); return; } catch (_) {} await sleep(800); } };

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-32-backup.json'), JSON.stringify(S));
const st0 = JSON.parse(await ev(`window.polychat.mcpStatus().then(s=>JSON.stringify(s))`));
await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));localStorage.removeItem('pc.sessBindsOpen');true`);
await reload();
check('演示站点已连接就绪', await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('demo-site')`, 20000));
await sleep(1000);

// ---------- A. 看板真实点击上屏 ----------
check('真实点击「治理」打开看板', await fxClick('#govBtn'));
check('看板四张账本卡 + 供给行 + 健康表 + 复盘区上屏', await waitFor(`(()=>{const s=document.querySelector('#govScrim');return s&&!s.hidden&&!!document.querySelector('#govUi')&&!!document.querySelector('#govSupply')&&!!document.querySelector('#govHealth')&&!!document.querySelector('#govBans')})()`, 10000, 300));
check('本地会话行显示左侧会话 ID 与轮数', await waitFor(`(()=>{const t=document.querySelector('#govCtxLocal').textContent;const sid=JSON.parse(localStorage.getItem('pc.activeSession')||'""');return !!sid&&t.includes(sid)&&/轮|尚无发送/.test(t)})()`, 8000, 300));
check('左侧当前会话默认收起 cid，仅显示关联入口', await ev(`(()=>{const b=document.querySelector('#sessCurBinds');return !!b&&b.hidden&&document.querySelectorAll('#sessCurBinds [data-curbind]').length>0&&!document.querySelector('#sessBindsBar').hidden})()`));
check('点「关联 N」展开 cid 明细，再点收起', await ev(`(()=>{const t=document.querySelector('#sessBindsToggle');t.click();const o=!document.querySelector('#sessCurBinds').hidden;t.click();const c=document.querySelector('#sessCurBinds').hidden;return o&&c})()`));
check('看板「关联…」收起看板并在同屏打开关联面板', await ev(`(()=>{document.querySelector('#govBind').click();const govClosed=document.querySelector('#govScrim').hidden;const dock=document.querySelector('#bindScrim');const on=!dock.hidden&&getComputedStyle(dock).position!=='fixed'&&dock.getBoundingClientRect().width>340;const all=document.querySelector('#bindAllBtn');const b=all.getBoundingClientRect();const hit=document.elementFromPoint(b.left+b.width/2,b.top+b.height/2);const top=!!hit&&all.contains(hit);const edge=!!document.querySelector('#bindEdge');dock.hidden=true;document.querySelector('#govScrim').hidden=false;return govClosed&&on&&top&&edge})()`));
check('节奏闸文案默认「不封顶」明示', await ev(`document.querySelector('#govPaceNote').textContent.includes('不封顶')`));
await sleep(500); // 等 fade/rise 动画收尾再截屏，否则弹层呈半透明中间帧
await shot('128-gov-panel');

// ---------- B. 供给缓存统计（MISS→HIT 与面板一致） ----------
const TOKEN = st0.token;
let supplyOn = st0.supply;
if (!supplyOn) { await ev(`window.polychat.mcpSupply(true)`); await sleep(800); supplyOn = true; }
const PORT2 = (JSON.parse(await ev(`window.polychat.mcpStatus().then(s=>JSON.stringify(s))`))).port;
const comp = async (p) => {
  const r = await fetch('http://127.0.0.1:' + PORT2 + '/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'polychat-web', messages: [{ role: 'user', content: p }] }) });
  return { status: r.status, cache: r.headers.get('x-polychat-cache'), site: r.headers.get('x-polychat-site'), json: await r.json().catch(() => null) };
};
const q = '套件32缓存夹具 ' + Date.now() + '：一句话回答';
const b1 = await comp(q);
const b2 = await comp(q);
check('同一 prompt 两次供给调用 MISS→HIT', b1.status === 200 && b1.cache === 'MISS' && b2.status === 200 && b2.cache === 'HIT', JSON.stringify({ a: b1.cache, b: b2.cache }));
const stStats = JSON.parse(await ev(`window.polychat.mcpStatus().then(s=>JSON.stringify(s.supply_stats))`));
check('主进程 supply_stats 计数（hit/miss/cache_size/queue）', stStats.hit >= 1 && stStats.miss >= 1 && stStats.cache_size >= 1 && typeof stStats.queue_avg_ms === 'number', JSON.stringify(stStats));
await fxClick('#govRefresh');
check('面板供给行含命中率/HIT/排队/缓存条数', await waitFor(`(()=>{const t=document.querySelector('#govSupply').textContent;return /命中率/.test(t)&&/HIT/.test(t)&&/排队均值/.test(t)&&/缓存/.test(t)})()`, 8000, 300), await ev(`document.querySelector('#govSupply').textContent`));

// ---------- C. 三桶账本：只记账不封顶 ----------
await ev(`localStorage.removeItem('pc.banCalls');true`);
await ev(`(()=>{const D=window.PolyChatDebug;['manual','supply','mcp:aggregate','hx','agent'].forEach((s,i)=>D.paceCountRound('demo',s,'套件32桶夹具'+i));return true})()`);
await fxClick('#govRefresh');
const C = JSON.parse(await ev(`JSON.stringify({ui:document.querySelector('#govUi').textContent,ext:document.querySelector('#govExt').textContent,plan:document.querySelector('#govPlan').textContent,total:document.querySelector('#govTotal').textContent,buckets:window.PolyChatDebug.govBuckets()})`));
check('三桶派生：manual→交互 1 / supply+mcp:*→外部 2 / hx+agent→计划 2 / 合计 5', C.ui === '1' && C.ext === '2' && C.plan === '2' && C.total === '5' && C.buckets.total === 5, JSON.stringify(C));
check('桶映射纯函数（mcp:image→ext / 未知→plan）', await ev(`window.PolyChatDebug.govBucketOf('mcp:image')==='ext'&&window.PolyChatDebug.govBucketOf('other')==='plan'`));

// ---------- D. 站点健康：连续失败 ≥3 → 供给降权跳过（defaultPrimary 让位） ----------
await ev(`(()=>{localStorage.setItem('pc.siteHealth',JSON.stringify({kimi:{fail:3,lastError:'套件32夹具：未连接',ts:Date.now(),downUntil:Date.now()+3600000}}));localStorage.setItem('pc.joined',JSON.stringify(['kimi','demo']));window.PolyChatDebug.setDefaultPrimary('kimi');return true})()`);
const dq = '套件32降权夹具 ' + Date.now() + '：一句话回答';
const d1 = await comp(dq);
check('降权站点被跳过：defaultPrimary=kimi 仍落 demo', d1.status === 200 && d1.site === 'demo', JSON.stringify({ st: d1.status, site: d1.site }));
await fxClick('#govRefresh');
check('健康表明示 kimi 降权/失败', await waitFor(`(()=>{const row=[...document.querySelectorAll('#govHealth .gov-site')].find((el)=>el.textContent.includes('kimi'));if(!row)return false;const tip=[...row.querySelectorAll('[data-tip]')].map((el)=>el.getAttribute('data-tip')||'').join(' ');return row.textContent.includes('降权')&&/连续失败/.test(tip)})()`, 8000, 300), (await ev(`document.querySelector('#govHealth').textContent`)).slice(0, 120));
await ev(`(()=>{localStorage.removeItem('pc.siteHealth');localStorage.setItem('pc.joined',JSON.stringify(['demo']));window.PolyChatDebug.setDefaultPrimary(null);return true})()`);

// ---------- E. 封禁复盘面板（FR-2a 展示层） ----------
const fr = JSON.parse(await ev(`window.PolyChatDebug.banForensics('demo','套件32复盘夹具',Date.now()+100000).then((r)=>JSON.stringify(r))`));
await fxClick('#govRefresh');
const E = JSON.parse(await ev(`JSON.stringify({txt:document.querySelector('#govBans').textContent,note:document.querySelector('#govBanNote').textContent})`));
check('复盘面板出现事件（时间/站点/命中/解禁）', E.txt.includes('套件32复盘夹具') && E.txt.includes('demo'), E.txt.slice(0, 90));
check('复盘项含调用、来源桶与请求指纹', /调用/.test(E.txt) && /来源桶/.test(E.txt) && /请求指纹/.test(E.txt) && !E.txt.includes('画像文件'), E.txt.slice(0, 120));
check('画像路径只留在复制按钮', await ev(`(()=>{const b=document.querySelector('#govBans [data-govcopy]');return !!b&&b.dataset.govcopy.includes('ban-forensics')})()`));
check('banLog 计数文案更新', /共 \d+ 起/.test(E.note), E.note);
const fpath = path.resolve('..', fr.event.file);
if (fs.existsSync(fpath)) fs.rmSync(fpath);
else { for (const f of fs.readdirSync('docs/ban-forensics')) if (f.includes('ban-demo') && fs.statSync(path.join('docs/ban-forensics', f)).mtimeMs > Date.now() - 120000) fs.rmSync(path.join('docs/ban-forensics', f)); }
check('复盘夹具文件已清理', !fs.existsSync(fpath));

// ---------- F. 节奏闸：默认不封死 / 可配上限 ----------
const F = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;const before=D.paceGuard('demo',true);localStorage.setItem('pc.paceDailyCap','2');const s=JSON.parse(localStorage.getItem('pc.paceDaily')||'{"counts":{}}');const used=s.counts.demo||0;const after=used>=2?D.paceGuard('demo',true):null;localStorage.removeItem('pc.paceDailyCap');const back=D.paceGuard('demo',true);return JSON.stringify({before,used,after,back,left:D.paceDailyLeft('demo')})})()`));
check('默认不封死（未配 cap 时 guard=true）', F.before === true && F.back === true && F.left >= 9999, JSON.stringify(F));
check('pc.paceDailyCap=2 且已用 ≥2 → guard=false（上限可配生效）', F.used >= 2 && F.after === false, JSON.stringify({ used: F.used, after: F.after }));

// ---------- G. 还原 ----------
await ev(`document.querySelector('#govScrim').hidden=true`);
if (!st0.supply) { await ev(`window.polychat.mcpSupply(false)`); await sleep(600); }
await ev(`(()=>{const S=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(S).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
const R = JSON.parse(await ev(`(()=>JSON.stringify({joined:localStorage.getItem('pc.joined'),cap:localStorage.getItem('pc.paceDailyCap'),health:localStorage.getItem('pc.siteHealth')}))()`));
check('还原后 joined/cap/health 与快照一致', String(R.joined) === String(S['pc.joined'] || 'null') && String(R.cap) === String(S['pc.paceDailyCap'] || 'null') && String(R.health) === String(S['pc.siteHealth'] || 'null'), JSON.stringify(R));
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
setTimeout(() => process.exit(fail ? 1 : 0), 300);
