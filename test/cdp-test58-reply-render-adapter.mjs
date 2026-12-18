// 套件 58（回复渲染适配底座）：通用净化 + 站点 hook（豆包过程行 chip）；
// 屏幕渲染与 PNG 使用同一适配；未注册站点自动回退通用底座。仅注入 mock，不发送消息/不改历史。
import fs from 'node:fs';
import path from 'node:path';

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const SHOTS = path.resolve('test/shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 60) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 260)); return r.result.value; };
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 30 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:' + CDP_PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {}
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

await connectCDP();
await sleep(1000);

const fixture = '<div><div><div>搜索 2 个关键词，参考 9 篇资料</div><div><span><span><img src="data:image/svg+xml,%3csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20width=%27256%27%20height=%27192%27/%3e" alt=""></span><img src="https://cdn.example/x.png" alt="图" style="width:900px;max-height:100%" class="site"></span></div></div><p>正文开始</p><p>正文结束</p></div>';
const san = JSON.parse(await ev(`(()=>{const d=new DOMParser().parseFromString(sanitizeHtml(${JSON.stringify(fixture)},'doubao'),'text/html');return JSON.stringify({chip:d.querySelectorAll('.reply-process').length,chipText:(d.querySelector('.reply-process')||{}).textContent||'',text:d.body.textContent,imgs:[...d.querySelectorAll('img')].map(i=>({src:(i.getAttribute('src')||'').slice(0,40),style:i.getAttribute('style'),cls:i.getAttribute('class')}))})})()`));
check('豆包搜索提示条不进入正文', san.chip === 0 && !/搜索 2 个关键词/.test(san.text) && /正文开始/.test(san.text), JSON.stringify({ chip: san.chip, text: san.text.slice(0, 80) }));
check('正文完整且提示条不重复', !/搜索 2 个关键词/.test(san.text) && /正文开始/.test(san.text) && /正文结束/.test(san.text), san.text.slice(0, 80));
check('图片占位移除且站方样式不进入宿主', san.imgs.length === 1 && san.imgs[0].src === 'https://cdn.example/x.png' && !san.imgs[0].style && !san.imgs[0].cls, JSON.stringify(san.imgs));

const base = JSON.parse(await ev(`(()=>{const d=new DOMParser().parseFromString(sanitizeHtml(${JSON.stringify(fixture)},'demo'),'text/html');return JSON.stringify({chip:d.querySelectorAll('.reply-process').length,text:d.body.textContent})})()`));
check('未注册站点回退通用底座（不误加 chip）', base.chip === 0 && /搜索 2 个关键词/.test(base.text), JSON.stringify({ chip: base.chip }));

const png = JSON.parse(await ev(`(async()=>{const h=await window.PolyChatDebug.buildPngBodyHtml({html:${JSON.stringify(fixture)},text:'fixture'},'doubao');return JSON.stringify({chip:/reply-process/.test(h),text:/正文开始/.test(h)})})()`));
check('PNG 导出也不带搜索提示条', png.text && !png.chip, JSON.stringify(png));

await ev(`(()=>{const svg='<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#3366ff"/></svg>';const img='data:image/svg+xml,'+encodeURIComponent(svg);const html='<div><div><div>搜索 2 个关键词，参考 9 篇资料</div><img src="'+img+'" alt="测试图"></div><p>正文开始</p><p>正文结束</p></div>';const r={id:'adapter58',ts:'10:20',prompt:'适配测试',replies:{doubao:{status:'done',text:'搜索 2 个关键词，参考 9 篇资料 正文开始 正文结束',html}}};window.PolyChatDebug.getHistory().push(r);renderRound(r,true);return true})()`);
await sleep(700);
const card = JSON.parse(await ev(`(()=>{const c=document.querySelector('.round[data-rid="adapter58"] .rcard');if(!c)return null;const b=c.querySelector('.rcard-body');const img=b.querySelector('img');return JSON.stringify({adapter:b.dataset.renderAdapter,chip:b.querySelectorAll('.reply-process').length,chipText:(b.querySelector('.reply-process')||{}).textContent||'',text:b.innerText,imgH:img?Math.round(img.getBoundingClientRect().height):0})})()`));
check('卡片不渲染搜索提示条', !!card && card.adapter === 'doubao' && card.chip === 0 && !/搜索 2 个关键词/.test(card.text), card && JSON.stringify({ adapter: card.adapter, chip: card.chip, text: card.text.slice(0, 40) }));
check('卡片正文与图片同时可读', !!card && /正文开始/.test(card.text) && /正文结束/.test(card.text) && card.imgH > 50 && card.imgH <= 300, card && JSON.stringify({ imgH: card.imgH, text: card.text.slice(0, 40) }));

await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const i=h.findIndex(r=>r.id==='adapter58');if(i>=0)h.splice(i,1);const el=document.querySelector('.round[data-rid="adapter58"]');if(el)el.remove();try{delete cardRefs['adapter58'];}catch(_){}if(!document.querySelector('#hero'))restoreHero();syncConversationChrome();return true})()`);
await sleep(250);
check('清理 mock 卡片', await ev(`!document.querySelector('.round[data-rid="adapter58"]')`));
check('全程无控制台异常', errs.length === 0, errs.slice(0, 2).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);