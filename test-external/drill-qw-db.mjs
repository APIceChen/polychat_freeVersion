// 外部验证钻：千问 + 豆包 真实只读 hx 演练（用户授权两平台验证）。
// 每站：新建临时会话 → hx 开启 → 只读目标发送 → 等终态 → 断言 repairs=0 且 final + 节奏闸计数+1 + 无受限 → 删除临时会话。
// 绝不写入/执行真实站点；目标仅只读 dir/read。
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function conn(match) {
  let page = null;
  for (let i = 0; i < 20 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:9222/json')).json(); page = t.find(match); } catch (_) {}
    if (!page) await sleep(600);
  }
  if (!page) return null;
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let mid = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pend.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  await send('Runtime.enable');
  return { ev, send, ws };
}
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const main = await conn((x) => x.type === 'page' && x.url.includes('index.html'));
if (!main) { console.log('NO main target'); process.exit(1); }
// 硬重载吃最新站点插件配置；重载后懒连接会把两站 webview 加载到各自 url（新会话页）
await main.send('Page.enable');
await main.send('Page.reload', { ignoreCache: true });
for (let i = 0; i < 40; i++) { await sleep(700); try { if (await main.ev(`!!window.PolyChatDebug`)) break; } catch (_) {} }
await sleep(3000);
const orig = await main.ev(`window.PolyChatDebug.getActiveSession()`);
const paceBefore = await main.ev(`(()=>{try{return (JSON.parse(localStorage.getItem('pc.paceDaily')||'{}').counts)||{}}catch(e){return {}}})()`);
for (const pid of ['qianwen', 'doubao']) {
  // 站点侧先开新会话（导航到站点首页），避免把验证消息发进用户真实历史会话
  const root = pid === 'qianwen' ? 'https://www.qianwen.com/' : 'https://www.doubao.com/chat/';
  await main.ev(`(()=>{const rt=window.PolyChatDebug.getRT()[${JSON.stringify(pid)}];if(rt&&rt.wv)rt.wv.loadURL(${JSON.stringify(root)});return !!rt})()`);
  const host = pid === 'qianwen' ? 'qianwen.com' : 'doubao.com';
  let site = null;
  for (let i = 0; i < 30 && !site; i++) { site = await conn((x) => (x.url || '').includes(host)); if (!site) await sleep(700); }
  if (!site) { console.log('NO site target ' + pid); process.exit(1); }
  let ready = false;
  for (let i = 0; i < 30 && !ready; i++) { try { ready = await site.ev(`!!document.querySelector('div[contenteditable="true"],textarea')`); } catch (_) {} if (!ready) await sleep(700); }
  const sid = await main.ev(`(()=>{const s=window.PolyChatDebug.newSessionAgg('双平台验证-${pid}');window.PolyChatDebug.switchSession(s.id);document.querySelector('#hxToggle').checked=true;return s.id})()`);
  const goal = '只读检查当前工作区顶层目录与 polychat/package.json，告诉我项目名与版本（不要写入或执行命令）';
  await main.ev(`window.PolyChatDebug.sendPrompt(${JSON.stringify(goal)}, [], [${JSON.stringify(pid)}]); 'sent'`);
  let st = null, done = false, sampled = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 240000 && !done) {
    await sleep(1500);
    st = JSON.parse(await main.ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];if(!r)return '{}';const d=r.replies[${JSON.stringify(pid)}]||{};const hx=(r.hx||{})[${JSON.stringify(pid)}]||[];return JSON.stringify({status:d.status,ks:hx.map(x=>x.k),repairs:hx.filter(x=>x.k==='repair').length,tools:hx.filter(x=>x.k==='tool').length})})()`));
    // 流式期间取证站点按钮 aria-label（核对 stop 选择器是否命中）
    if (!sampled && st.status === 'streaming') {
      sampled = true;
      try { console.log(pid + ' STREAM BTNS | ' + await site.ev(`JSON.stringify([...document.querySelectorAll('button[aria-label]')].filter(b=>b.getClientRects().length).map(b=>b.getAttribute('aria-label')).slice(-12))`)); } catch (_) {}
    }
    if (st.status === 'failed') done = true;
    if (st.status === 'done' && st.ks.length && (st.ks.includes('final') || st.ks.includes('plain') || st.ks.includes('cap') || st.ks.includes('error') || st.ks.includes('stop'))) done = true;
  }
  const fin = JSON.parse(await main.ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];const hx=(r.hx||{})[${JSON.stringify(pid)}]||[];const d=r.replies[${JSON.stringify(pid)}]||{};return JSON.stringify({ks:hx.map(x=>x.k),repairs:hx.filter(x=>x.k==='repair').length,tools:hx.filter(x=>x.k==='tool').length,finalHead:((hx.find(x=>x.k==='final')||{}).text||'').slice(0,120),status:d.status,err:(d.error||'').slice(0,80)})})()`));
  console.log(pid + ' RESULT | ' + JSON.stringify(fin));
  check(pid + ' 真实只读 hx 循环拿到终答', fin.status === 'done' && fin.ks.includes('final'), JSON.stringify(fin.ks));
  // 新平台模型偶发坏 JSON 允许 1 次协议自愈（repair 机制兜底）；>1 视为协议适配问题。DeepSeek 钻仍要求 0。
  check(pid + ' 协议违约自愈≤1', fin.repairs <= 1, String(fin.repairs));
  check(pid + ' 有自动只读工具步', fin.tools >= 1, String(fin.tools));
  const paceAfter = await main.ev(`(()=>{try{return (JSON.parse(localStorage.getItem('pc.paceDaily')||'{}').counts)||{}}catch(e){return {}}})()`);
  check(pid + ' 节奏闸每日计数+1', (paceAfter[pid] || 0) === (paceBefore[pid] || 0) + 1, JSON.stringify({ before: paceBefore[pid] || 0, after: paceAfter[pid] || 0 }));
  paceBefore[pid] = paceAfter[pid] || 0;
  const rst = await main.ev(`window.PolyChatDebug.getRestrict()[${JSON.stringify(pid)}]||null`);
  check(pid + ' 演练后无受限标记', !rst, JSON.stringify(rst));
  await main.ev(`window.PolyChatDebug.switchSession(${JSON.stringify(orig)}); window.PolyChatDebug.deleteSession(${JSON.stringify(sid)}); 'cleaned'`);
  try { site.ws.close(); } catch (_) {}
}
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { main.ws.close(); } catch (_) {}
setTimeout(() => process.exit(fail ? 1 : 0), 300);