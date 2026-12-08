// 套件 15：元宝引用徽章 → 自有引用 chip；破图兜底；宿主 CSP 放行 https 图；PNG 通道一致。
// 安全约束：只读 + 本地渲染，不向真实站点发送任何消息；不改 vault / 历史。
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CDP_PORT = Number(process.env.CDP_PORT || 9222);
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 60) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 250)); return r.result.value; };
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 25 && !page; i++) {
    try {
      const targets = await (await fetch('http://127.0.0.1:' + CDP_PORT + '/json')).json();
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
const waitFor = async (expr, ms = 12000, step = 500) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const realClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
  if (!r || r.w < 2 || r.h < 2) return false;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};
await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 20000);
// 数据漂移适配②：chip 点击断言硬编码 yuanbao 标签；用户 joined 可能不含 yuanbao（新增站点后改过参与列表）。
// 临时把 yuanbao 并入 joined 并硬重载保证标签存在；结束还原 joined 再重载（不改用户参与列表）。
const joinedOrig = await ev(`localStorage.getItem('pc.joined')||'[]'`);
await ev(`(()=>{const j=JSON.parse(localStorage.getItem('pc.joined')||'[]');if(!j.includes('yuanbao')){j.push('yuanbao');localStorage.setItem('pc.joined',JSON.stringify(j));}return true})()`);
await send('Page.reload', { ignoreCache: true });
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 20000);
await sleep(1500);
// 数据漂移适配：当前会话可能为空，临时切到轮数最多的会话做验证（结束切回，不改用户当前会话）
const sidOrig = await ev(`window.PolyChatDebug.getActiveSession()`);
await ev(`(()=>{const D=window.PolyChatDebug;const best=D.getSessions().slice().sort((a,b)=>(b.rounds||[]).length-(a.rounds||[]).length)[0];if(best&&best.id!==D.getActiveSession())D.switchSession(best.id);return true})()`);
await sleep(900);

const REF_HTML = '<div class="hyc-common-markdown__ref-list__trigger" data-idx-list="2,5,9"><div class="hyc-common-markdown__ref-list__item hyc-common-markdown__ref-list__item--merged"><img src="https://hy-openapi-pulbic.hunyuan.tencent.com/app/icon/search_guide/icon_link_260624.png" class="hyc-common-markdown__ref-list__item__icon"></div></div>';
// 1. 净化层：引用徽章转 chip
const s1 = await ev(`window.PolyChatDebug.sanitizeHtml('<p>这就是本地版缩略图。</p>${REF_HTML.replace(/'/g, "\\'")}<h2>二、最小工具集</h2>')`);
check('引用徽章转为自有 chip', /class="pc-ref"/.test(s1 || '') && /pc-ref-n">2,5,9</.test(s1 || ''), (s1 || '').slice(0, 80));
check('chip 不再含远程图标 img', !/icon_link/.test(s1 || '') && !/<img/.test(s1 || ''));
check('chip 前后正文保留', /这就是本地版缩略图/.test(s1 || '') && /二、最小工具集/.test(s1 || ''));
const s2 = await ev(`window.PolyChatDebug.sanitizeHtml('<div class="hyc-common-markdown__ref-list__item"><img src="https://x/y.png"></div>')`);
check('单引用 item 也转 chip（无编号）', /class="pc-ref"/.test(s2 || '') && !/pc-ref-n/.test(s2 || ''));
const s3 = await ev(`window.PolyChatDebug.sanitizeHtml('<p>a</p><img src="https://cdn.example/x.png" alt="图">')`);
check('https 内容图保留 src', /src="https:\/\/cdn.example\/x.png"/.test(s3 || ''));
const s4 = await ev(`window.PolyChatDebug.sanitizeHtml('<p>a</p><img src="blob:https://yuanbao.tencent.com/abc">')`);
check('历史 blob src 被净化剥离（交由兜底 chip）', !/blob:/.test(s4 || ''));
// 2. 渲染层：破图兜底
await ev(`(()=>{const b=document.createElement('div');b.id='pc15body';document.body.appendChild(b);window.PolyChatDebug.renderReplyBody(b,{status:'done',text:'t',html:'<p>正文</p><img src="https://127.0.0.1:9/nope.png" alt="示意图">'});return true})()`);
const fbOk = await waitFor(`(()=>{const b=document.getElementById('pc15body');return !!b.querySelector('.img-fallback')&&!b.querySelector('img')})()`, 8000);
check('加载失败图片替换为占位 chip', fbOk);
const fbTip = await ev(`(()=>{const s=document.querySelector('#pc15body .img-fallback');return s?s.getAttribute('data-tip')+'|'+s.dataset.src+'|'+s.textContent:''})()`);
check('占位 chip 带提示与原文地址', /图片未能加载/.test(fbTip || '') && /127\.0\.0\.1:9\/nope.png/.test(fbTip || '') && /示意图/.test(fbTip || ''), fbTip);
await ev(`(()=>{const b=document.getElementById('pc15body');window.PolyChatDebug.renderReplyBody(b,{status:'done',text:'t',html:'<p>正文</p>${REF_HTML.replace(/'/g, "\\'")}'});return true})()`);
check('渲染层引用 chip 带来源提示', await ev(`(()=>{const s=document.querySelector('#pc15body .pc-ref');return !!s&&/引用来源 2,5,9/.test(s.getAttribute('data-tip')||'')})()`));
await ev(`(()=>{const b=document.getElementById('pc15body');if(b)b.remove();return true})()`);
// 3. 真实历史轮：聚合区无破图、有 chip
await ev(`(()=>{const t=document.querySelector('.tab[data-tab="aggregate"]');if(t)t.click();return true})()`);
await sleep(1200);
const refN = await ev(`document.querySelectorAll('#thread .pc-ref').length`);
check('历史元宝轮渲染出引用 chip', refN > 0, refN + ' 个');
const imgsOk = await waitFor(`(()=>{const is=[...document.querySelectorAll('#thread img')];return is.length===0||is.every(i=>i.complete&&i.naturalWidth>0)})()`, 10000);
check('聚合区无破图（全部加载成功或已兜底）', imgsOk);
check('远程引用图标不再出现在聚合区', await ev(`!document.querySelector('#thread img[src*="icon_link"]')`));
// 4. chip 交互：Tooltip + 点击跳站点
const chipSel = '#thread .pc-ref';
await ev(`(()=>{const el=document.querySelector(${JSON.stringify(chipSel)});if(el)el.scrollIntoView({block:'center',behavior:'instant'});return !!el})()`);
await sleep(400);
const hb = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(chipSel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`);
if (hb) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hb.x, y: hb.y });
  await sleep(350);
  let tipOn = await ev(`getComputedStyle(document.querySelector(${JSON.stringify(chipSel)}),'::after').opacity==='1'`);
  if (!tipOn) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hb.x - 3, y: hb.y - 3 }); await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hb.x, y: hb.y }); await sleep(350); tipOn = await ev(`getComputedStyle(document.querySelector(${JSON.stringify(chipSel)}),'::after').opacity==='1'`); }
  check('chip 悬停 Tooltip 可见', tipOn);
  const clamp = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(chipSel)});const body=el.closest('.rcard-body');const br=body.getBoundingClientRect(),er=el.getBoundingClientRect();const dx=parseFloat(el.style.getPropertyValue('--tip-dx'))||0;const tw=parseFloat(getComputedStyle(el,'::after').width)||0;const left=er.left-br.left+er.width/2+dx-tw/2;const right=left+tw;return JSON.stringify({dx,left:Math.round(left),right:Math.round(right),w:Math.round(br.width),up:el.hasAttribute('data-tip-up')})})()`);
  const cl = JSON.parse(clamp || '{}');
  check('Tooltip 水平 clamp 不越卡片边界', cl.left >= -1 && cl.right <= cl.w + 1, clamp);
  await shot('56-refs-chips');
  await realClick(chipSel);
  await sleep(900);
  check('点击 chip 切到对应站点', await ev(`(document.querySelector('.tab.active')||{}).dataset?.tab==='yuanbao'`));
  await ev(`(()=>{const t=document.querySelector('.tab[data-tab="aggregate"]');if(t)t.click();return true})()`);
  await sleep(600);
} else check('chip 悬停 Tooltip 可见', false, 'no chip rect');
// 5. PNG 通道一致
const pngHtml = await ev(`(async()=>{const h=window.PolyChatDebug.getHistory();for(let i=h.length-1;i>=0;i--){const r=h[i].replies&&h[i].replies.yuanbao;if(r&&r.status==='done'&&r.html){const b=await window.PolyChatDebug.buildPngBodyHtml(r);if(/pc-ref/.test(b))return b;}}return ''})()`);
check('PNG body 含引用 chip 无远程图标', /pc-ref/.test(pngHtml || '') && !/icon_link/.test(pngHtml || ''));
const pngRes = await ev(`window.polychat.renderHtmlPng({html:${JSON.stringify(pngHtml || '<p>空</p>')},hue:'#00c4b3',name:'腾讯元宝',short:'YB',ts:'10:51',status:'done'})`);
check('离屏 PNG 渲染成功', pngRes && pngRes.ok && pngRes.width > 400, pngRes && pngRes.width + 'x' + pngRes.height);
check('无控制台异常', errs.length === 0, errs.slice(0, 2).join(' ; '));
// 切回用户原会话，不改用户当前会话
await ev(`(()=>{const D=window.PolyChatDebug;if(${JSON.stringify(sidOrig)}&&D.getActiveSession()!==${JSON.stringify(sidOrig)})D.switchSession(${JSON.stringify(sidOrig)});return true})()`);
await sleep(600);
// 还原用户参与列表（临时并入的 yuanbao 移除）并重载生效
await ev(`localStorage.setItem('pc.joined', ${JSON.stringify(joinedOrig)}); true`);
await send('Page.reload', { ignoreCache: true });
await waitFor(`!!window.PolyChatDebug`, 20000);
await sleep(1200);
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
ws.close();
process.exit(fail ? 1 : 0);