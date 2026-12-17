// 豆包实盘冒烟（用户授权）：隔离 profile 下尝试真实豆包；未登录则 SKIP，不误判失败。
// 用法：node test/run-cdp.mjs real-doubao-smoke.mjs
import fs from 'node:fs';
import path from 'node:path';
const PORT = Number(process.env.CDP_PORT || 9222);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 2) => { for (let i = 0; ; i++) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (!r.exceptionDetails) return r.result.value; if (i >= tries - 1) throw new Error(expr.slice(0, 80) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); await sleep(800); } };
const waitFor = async (expr, ms = 30000, step = 800) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
async function connect() {
  let page = null;
  for (let i = 0; i < 25 && !page; i++) { try { const t = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {} if (!page) await sleep(700); }
  if (!page) throw new Error('找不到 PolyChat 页面');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
  await send('Runtime.enable'); await send('Page.enable');
}
function state() { return `(()=>{const rt=(window.PolyChatDebug.getRT().doubao)||{};return JSON.stringify({state:rt.state||'',ready:!!rt.ready,url:(rt.wv?rt.wv.getURL():'')||'',auth:rt.auth||''})})()`; }
await connect();
// 归一：只连豆包、Harness 开、网页协议大脑；隔离 profile，不改用户数据
await ev(`(()=>{localStorage.setItem('pc.joined',JSON.stringify(['doubao']));localStorage.setItem('pc.focused',JSON.stringify('doubao'));localStorage.setItem('pc.settings',JSON.stringify({hx:true}));localStorage.removeItem('pc.brain');return true})()`);
await send('Page.reload', { ignoreCache: true });
await sleep(3000);
try { ws.close(); } catch (_) {}
await connect();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getRT==='function'`, 25000);
let st = {};
for (let i = 0; i < 40; i++) { st = JSON.parse(await ev(state())); if (st.state === 'ready' || st.state === 'login') break; await sleep(1500); }
console.log('豆包状态: ' + JSON.stringify(st));
if (st.state !== 'ready') {
  console.log('SKIP：豆包未就绪（隔离 profile 需登录或页面不可达）');
  console.log('URL=' + st.url + ' state=' + st.state + ' auth=' + st.auth);
  process.exit(0);
}
console.log('发送一条 Harness 只读任务（fs.list）…');
const goal = '用 fs.list 查看工作区顶层，选一个真实存在的条目，用一句话中文总结。不要请求批准。';
try { await ev(`window.PolyChatDebug.sendPrompt(${JSON.stringify(goal)},[],['doubao'])`); } catch (e) { console.log('SEND_ERR ' + e.message); }
const ok = await waitFor(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];if(!r||r.prompt.indexOf('fs.list')<0)return false;const x=r.replies&&r.replies.doubao;return !!x&&(x.status==='done'||x.status==='failed')&&window.PolyChatDebug.getHxActive().length===0})()`, 180000, 1500);
const R = JSON.parse(await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];const x=(r&&r.replies&&r.replies.doubao)||{};const s=(r&&r.hx&&r.hx.doubao)||[];return JSON.stringify({status:x.status,error:x.error||'',text:String(x.text||'').slice(0,500),ks:s.map(v=>v.k||v.tool||''),tools:s.filter(v=>v.tool).map(v=>v.tool),perm:s.filter(v=>v.perm).map(v=>v.perm),head:((document.querySelector('.round:last-child .hx-head .hx-sub')||{}).textContent||'')})})()`));
console.log('结果: ' + JSON.stringify(R, null, 2));
console.log('控制台异常: ' + errs.length);
console.log(ok && R.status === 'done' && R.tools.includes('fs.list') ? 'DOUBAO_SMOKE_PASS' : 'DOUBAO_SMOKE_FAIL');
process.exit(ok && R.status === 'done' && R.tools.includes('fs.list') ? 0 : 1);
