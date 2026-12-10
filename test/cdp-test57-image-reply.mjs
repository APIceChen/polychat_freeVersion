// 套件 57（含图片回复）：<picture> 包裹的站方图片必须继续净化，不能把 style/class/source 带进宿主；
// 空白 SVG 占位图必须移除；正文图片限高，避免一张图占满卡片导致文字不可见。
// 安全约束：只注入本地 mock 卡片，不发送消息、不改历史/设置。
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

const fixture = '<p>图片前文字</p><picture><source type="image/png" srcset="https://cdn.example/x.png 1x"><img src="https://cdn.example/x.png" alt="示意图" style="width:900px;height:600px;max-height:100%" class="site-image" loading="lazy" width="900" height="600"></picture><p>图片后文字</p><pre><code class="language-js">const x = 1;</code></pre><div><script>alert(1)</script><span>尾注</span></div>';
const san = JSON.parse(await ev(`(()=>{const s=sanitizeHtml(${JSON.stringify(fixture)});const d=new DOMParser().parseFromString(s,'text/html');const img=d.querySelector('img');return JSON.stringify({html:s,src:img&&img.getAttribute('src'),style:img&&img.getAttribute('style'),cls:img&&img.getAttribute('class'),loading:img&&img.getAttribute('loading'),width:img&&img.getAttribute('width'),source:d.querySelectorAll('source').length,code:!!d.querySelector('pre code'),text:d.body.textContent})})()`));
check('picture 内图片保留安全 src', !!san.src && /^https:\/\/cdn\.example\/x\.png$/.test(san.src), san.src);
check('图片 style/class/loading/width 不进入宿主', !san.style && !san.cls && !san.loading && !san.width, JSON.stringify({ style: san.style, cls: san.cls, loading: san.loading, width: san.width }));
check('source/script 被移除，正文与代码保留', san.source === 0 && san.code && /图片前文字/.test(san.text) && /图片后文字/.test(san.text) && /尾注/.test(san.text), JSON.stringify({ source: san.source, code: san.code, text: san.text.slice(0, 40) }));

const blank = JSON.parse(await ev(`(()=>{const s=sanitizeHtml('<p>正文</p><span><img src="data:image/svg+xml,%3csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20width=%27256%27%20height=%27192%27/%3e" alt=""></span>');return JSON.stringify({imgs:(new DOMParser().parseFromString(s,'text/html')).querySelectorAll('img').length,text:s})})()`));
check('空白 SVG 懒加载占位图被移除', blank.imgs === 0 && /正文/.test(blank.text), JSON.stringify(blank));

const colored = JSON.parse(await ev(`(()=>{const svg='<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#3366ff"/></svg>';const src='data:image/svg+xml,'+encodeURIComponent(svg);const s=sanitizeHtml('<p>有图</p><img src="'+src+'" alt="色块">');return JSON.stringify({imgs:(new DOMParser().parseFromString(s,'text/html')).querySelectorAll('img').length,hasSrc:s.includes('data:image/svg+xml')})})()`));
check('有实际图形的 SVG 图片保留', colored.imgs === 1 && colored.hasSrc, JSON.stringify(colored));

const mock = await ev(`(()=>{const svg='<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#3366ff"/></svg>';const src='data:image/svg+xml,'+encodeURIComponent(svg);const html='<p>图片前文字</p><picture><source type="image/png" srcset="https://cdn.example/x.png"><img src="'+src+'" alt="测试图" style="width:800px;height:600px;max-height:none" class="x"></picture><p>图片后文字</p>';const r={id:'tip57',ts:'10:00',prompt:'含图片回复测试',replies:{demo:{status:'done',text:'图片前文字 图片后文字',html}}};window.PolyChatDebug.getHistory().push(r);renderRound(r,true);return true})()`);
await sleep(700);
const card = JSON.parse(await ev(`(()=>{const c=document.querySelector('.round[data-rid="tip57"] .rcard');if(!c)return null;const b=c.querySelector('.rcard-body');const img=b.querySelector('img');const br=b.getBoundingClientRect(),ir=img?img.getBoundingClientRect():null,cs=img?getComputedStyle(img):null;return JSON.stringify({text:b.innerText,html:b.innerHTML.slice(0,300),img:ir&&{w:Math.round(ir.width),h:Math.round(ir.height)},maxH:cs&&cs.maxHeight,style:img&&img.getAttribute('style'),cls:img&&img.getAttribute('class'),bodyW:Math.round(br.width),bodyH:Math.round(br.height),scrollH:b.scrollHeight})})()`));
check('正文图片与前后文字同时存在', !!card && /图片前文字/.test(card.text) && /图片后文字/.test(card.text), card && card.text);
check('正文图片限高且不超卡片宽度', !!card && card.img && card.img.h <= 300 && card.img.w <= card.bodyW, card && JSON.stringify({ img: card.img, bodyW: card.bodyW, maxH: card.maxH }));
check('渲染后不残留站方内联尺寸/类名', !!card && !card.style && !card.cls, card && JSON.stringify({ style: card.style, cls: card.cls }));
await send('Page.captureScreenshot', { format: 'png' }).then((r) => { fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, '57-image-reply.png'), Buffer.from(r.data, 'base64')); }).catch(() => {});

await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const i=h.findIndex(r=>r.id==='tip57');if(i>=0)h.splice(i,1);const el=document.querySelector('.round[data-rid="tip57"]');if(el)el.remove();try{delete cardRefs['tip57'];}catch(_){}if(!document.querySelector('#hero'))restoreHero();syncConversationChrome();return true})()`);
await sleep(250);
check('清理 mock 卡片', await ev(`!document.querySelector('.round[data-rid="tip57"]')`));
check('全程无控制台异常', errs.length === 0, errs.slice(0, 2).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);