// 套件 13：① Kimi 思考占位不再被误收尾（fixture + 真实只读探针）② 图标功能栏 + Tooltip ③ 主回复/默认采用上下文
// 安全约束：真实站点只读探针，不发送任何消息；发送仅走本地演示站点；vault 字节备份/恢复；历史快照恢复。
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
const realClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
  if (!r || r.w < 2 || r.h < 2) return false;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};
const clickFoot = async (sel) => {
  await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(el)el.scrollIntoView({block:'center',behavior:'instant'});return !!el})()`);
  await sleep(250);
  return realClick(sel);
};
const hover = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;el.scrollIntoView({block:'center',behavior:'instant'});const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`);
  if (!r) return false;
  await sleep(250);
  const b2 = await ev(`(()=>{const b=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b2.x - 4, y: b2.y - 4 });
  await sleep(120);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b2.x, y: b2.y });
  await sleep(300);
  return true;
};

await connectCDP();

// 0. 备份
const meta0 = await ev(`window.polychat.profilePath()`);
const UD = path.dirname(meta0.path);
const realOAuth = fs.existsSync(path.join(UD, 'oauth.vault')) ? fs.readFileSync(path.join(UD, 'oauth.vault')) : null;
const realProfile = fs.existsSync(path.join(UD, 'profile.vault')) ? fs.readFileSync(path.join(UD, 'profile.vault')) : null;
if (realOAuth) fs.writeFileSync(path.join(BK, 'oauth.vault'), realOAuth);
if (realProfile) fs.writeFileSync(path.join(BK, 'profile.vault'), realProfile);
const snap = await ev(`({joined:localStorage.getItem('pc.joined'),focused:localStorage.getItem('pc.focused'),def:localStorage.getItem('pc.defaultPrimary'),history:localStorage.getItem('pc.history'),settings:localStorage.getItem('pc.settings'),sessions:localStorage.getItem('pc.sessions'),activeSession:localStorage.getItem('pc.activeSession')})`);
const histLen0 = await ev(`window.PolyChatDebug.getHistory().length`);
check('真实保险箱已字节备份', !!realProfile);

// 1. 重启加载新渲染代码
await Promise.race([ev(`window.polychat.restartApp(); 'ok'`).catch(() => {}), sleep(6000)]);
await sleep(5000);
await connectCDP();
check('重启后新代码就绪', await waitFor(`!!window.PolyChatDebug && !!window.PolyChatDebug.buildPayload`, 20000));
// 数据漂移适配：当前会话可能为空，临时切到轮数最多的会话做验证（结束由快照恢复回原会话）
const sidOrig = await ev(`window.PolyChatDebug.getActiveSession()`);
await ev(`(()=>{const D=window.PolyChatDebug;const best=D.getSessions().slice().sort((a,b)=>(b.rounds||[]).length-(a.rounds||[]).length)[0];if(best&&best.id!==D.getActiveSession())D.switchSession(best.id);return true})()`);
await sleep(900);

// 2. Kimi 思考占位 fixture：在主页面内临时把 document 查询路由到离屏 fixture 容器，同步执行 guestPoll 后立即还原（只读、不发消息）
const fixture = async (html, pid = 'kimi') => ev(`(()=>{
  const box=document.createElement('div');box.style.cssText='position:fixed;left:-9999px;top:0;width:900px';box.innerHTML=${JSON.stringify(html)};document.body.appendChild(box);
  const rq=document.querySelector.bind(document), ra=document.querySelectorAll.bind(document);
  document.querySelector=s=>box.querySelector(s); document.querySelectorAll=s=>box.querySelectorAll(s);
  let out; try{ out=window.PolyAdapters.guestPoll(window.PolyAdapters.PROVIDERS.find(p=>p.id===${JSON.stringify(pid)})); }
  finally { document.querySelector=rq; document.querySelectorAll=ra; box.remove(); }
  return out;
})()`);
const fA = await fixture('<div class="segment-assistant"><div class="toolcall-container thinking-container block-container"><div>正在思考</div></div></div>');
check('思考阶段占位不被当作回复', fA && fA.text === '', JSON.stringify(fA && fA.text));
check('思考阶段标记为生成中', fA && fA.generating === true);
const fB = await fixture('<div class="segment-assistant"><div class="thinking-container">思考已完成</div><div class="markdown-container"><p>沙箱通过 Namespace 与 Cgroup 实现隔离。</p></div></div>');
check('思考完成后抓到 markdown 正文', fB && /Namespace/.test(fB.text || ''), (fB && fB.text || '').slice(0, 30));
check('思考完成后不再标记生成中', fB && fB.generating === false);
const fC = await fixture('<div class="segment-assistant"><div class="markdown-container">正在思考</div></div>');
check('markdown 内纯占位词同样过滤', fC && fC.text === '' && fC.generating === true);
const fD = await fixture('<div class="segment-assistant"><div class="markdown-container"><div>正在思考</div><div>思考中</div></div></div>');
check('多行纯占位同样过滤且标记生成中', fD && fD.text === '' && fD.generating === true, JSON.stringify(fD && fD.text));
const fE = await fixture('<div class="segment-assistant"><div class="markdown-container">思考中\n\n沙箱通过 Namespace 实现隔离。</div></div>');
check('含真实正文的多行文本不被误过滤', fE && /Namespace/.test(fE.text || '') && fE.generating === false);
// 搜索阶段：空 markdown 骨架 + 进度词（Kimi 曾据此把「正在执行/搜索 30 个网页」误收尾）
const fF = await fixture('<div class="segment-assistant"><div class="process-flow"><div class="process-flow__status">正在执行</div><div class="process-flow__status">搜索 30 个网页</div></div><div class="markdown-container"></div></div>');
check('空 markdown 骨架+搜索进度不被当作回复', fF && fF.text === '', JSON.stringify(fF && fF.text));
check('搜索阶段标记为生成中', fF && fF.generating === true);
const fG = await fixture('<div class="segment-assistant"><div class="markdown-container"><div>正在执行</div><div>搜索 30 个网页</div></div></div>');
check('进度词正文同样过滤且生成中', fG && fG.text === '' && fG.generating === true, JSON.stringify(fG && fG.text));
const fJ = await fixture('<div class="segment-assistant"><div class="process-flow"><div class="process-flow__status">搜索确认Qoder、Trae定位</div></div><div class="markdown-container"><p>大方向你说对了，Harness 是闸门。</p></div></div>');
check('搜索完成后含进度头仍抓到正文', fJ && /Harness/.test(fJ.text || '') && fJ.generating === false, (fJ && fJ.text || '').slice(0, 24));
// 元宝：末节点为空表格工具条 / 代码块头不得劫持「最新回复」（曾导致卡生成中或只抓到代码片段）
const ybHtml = '<div class="agent-chat__conv--ai"><div class="agent-chat__speech-text"><div class="hyc-common-markdown hyc-common-markdown-style"><p>这个问题问得很精准，Harness 是闸门。</p><div class="hyc-common-markdown__code"><div class="hyc-common-markdown__code__hd">纯文本</div><div class="hyc-common-markdown__code-lan">用户意图 ↓ Agent</div></div><div class="hyc-common-markdown__table-wrapper">产品 Agent 自主度</div><div class="hyc-common-markdown__table-actions-sticky"></div></div></div></div>';
const fH = await fixture(ybHtml, 'yuanbao');
check('元宝末节点空工具条不劫持回复', fH && /Harness 是闸门/.test(fH.text || ''), JSON.stringify((fH && fH.text || '').slice(0, 24)));
check('元宝正文含代码与表格而非片段', fH && /用户意图/.test(fH.text || '') && /产品/.test(fH.text || ''));
check('元宝空闲态不标记生成中', fH && fH.generating === false);
// 图片收敛：blob: 转 data:、相对路径补绝对、懒加载提升、https 保留原 URL
const fixtureInline = async (html, pid = 'yuanbao') => ev(`(async()=>{
  const box=document.createElement('div');box.style.cssText='position:fixed;left:-9999px;top:0;width:900px';
  const u=URL.createObjectURL(new Blob([new Uint8Array([137,80,78,71,13,10,26,10])],{type:'image/png'}));
  box.innerHTML=${JSON.stringify(html)}.split('__BLOB__').join(u);document.body.appendChild(box);
  const rq=document.querySelector.bind(document), ra=document.querySelectorAll.bind(document);
  document.querySelector=s=>box.querySelector(s); document.querySelectorAll=s=>box.querySelectorAll(s);
  let out; try{ out=await window.PolyAdapters.guestInlineImages(window.PolyAdapters.PROVIDERS.find(p=>p.id===${JSON.stringify(pid)})); }
  finally { document.querySelector=rq; document.querySelectorAll=ra; box.remove(); URL.revokeObjectURL(u); }
  return out;
})()`);
const fK = await fixtureInline('<div class="agent-chat__speech-text"><p>正文</p><img src="__BLOB__"></div>');
check('blob 图片 guest 内转 data URL', fK && /data:image\/png;base64,/.test(fK.html || '') && fK.inlined === 1, JSON.stringify(fK && fK.inlined));
const fL = await fixtureInline('<div class="agent-chat__speech-text"><p>正文</p><img src="/img/a.png"></div>');
check('相对路径补绝对', fL && !/src="\/img/.test(fL.html || '') && /src="[^"]+\/img\/a.png"/.test(fL.html || '') && fL.resolved >= 1);
const fM = await fixtureInline('<div class="agent-chat__speech-text"><p>正文</p><img src="https://cdn.example/x.png"></div>');
check('https 远程图保留原 URL 不膨胀存储', fM && /src="https:\/\/cdn.example\/x.png"/.test(fM.html || '') && fM.inlined === 0);
const fN = await fixtureInline('<div class="agent-chat__speech-text"><p>正文</p><img src="" data-src="https://cdn.example/lazy.png"></div>');
check('懒加载 data-src 提升为 src', fN && /src="https:\/\/cdn.example\/lazy.png"/.test(fN.html || ''));
await ev(`(()=>{const f=document.getElementById('pcFixture');if(f)f.remove();return true})()`);

// 4. 图标功能栏 + Tooltip
const cardSel = await ev(`(()=>{const h=window.PolyChatDebug.getHistory();for(let i=h.length-1;i>=0;i--){const pid=Object.keys(h[i].replies).find(k=>h[i].replies[k].status==='done'&&(h[i].replies[k].text||'').length>200);if(pid)return '.round[data-rid="'+h[i].id+'"] .rcard:nth-child('+(Object.keys(h[i].replies).indexOf(pid)+1)+')';}return null})()`);
check('找到真实回复卡片', !!cardSel, cardSel);
const footInfo = await ev(`(()=>{const f=document.querySelector(${JSON.stringify(cardSel + ' .rcard-foot')});const bs=[...f.querySelectorAll('button')];return {n:bs.length,allIcon:bs.every(b=>b.classList.contains('ibtn')&&b.querySelector('svg')&&b.dataset.tip&&b.getAttribute('aria-label')),noText:bs.every(b=>!(b.textContent||'').trim()),h:f.getBoundingClientRect().height}})()`);
check('功能栏全部为图标按钮且带 Tooltip/aria', footInfo && footInfo.allIcon && footInfo.noText, footInfo && footInfo.n + ' 个');
check('功能栏单行不拉伸（<=40px）', footInfo && footInfo.h <= 40, footInfo && Math.round(footInfo.h) + 'px');
await hover(cardSel + ' [data-ra=png]');
const tipOp = await waitFor(`getComputedStyle(document.querySelector(${JSON.stringify(cardSel + ' [data-ra=png]')}),'::after').opacity==='1'`, 3000, 200) ? '1' : await ev(`getComputedStyle(document.querySelector(${JSON.stringify(cardSel + ' [data-ra=png]')}),'::after').opacity`);
check('悬停显示 Tooltip', tipOp === '1', tipOp);
const tipTxt = await ev(`document.querySelector(${JSON.stringify(cardSel + ' [data-ra=png]')}).dataset.tip`);
check('Tooltip 文案为中文功能说明', /PNG/.test(tipTxt || ''), tipTxt);
await shot('46-icon-foot-tooltip');
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });

// 5. 主回复 / 默认采用（发送仅演示站点）
// 基线归一：用户可能已开启 Harness 执行（hx 轮不携带共享上下文，ctxSrc 恒空），本套验证普通 ctx 机制，先关开关（仅运行时，不改持久化设置；结束快照恢复）
await ev(`(()=>{const t=document.querySelector('#hxToggle');if(t)t.checked=false;return true})()`);
// 基线归一：用户真实状态可能已设默认采用（数据依赖，非回归），先清空以确定性验证机制；结束按快照恢复真实 def
await ev(`window.PolyChatDebug.setDefaultPrimary('')`);
check('初始无默认采用', (await ev(`window.PolyChatDebug.getDefaultPrimary()`)) === '');
// 站点卡已移入「链接窗口」二级页：先打开弹层再点星标
await ev(`document.querySelector('#linkWinBtn').click()`); await sleep(400);
check('链接窗口二级页打开（站点卡在弹层内）', await ev(`!document.querySelector('#linkScrim').hidden && !!document.querySelector('#linkScrim .pcard[data-pid="demo"]')`));
await clickFoot('.pcard[data-pid="demo"] [data-act="defprimary"]');
await sleep(300);
check('侧栏星标的默认采用可设定', (await ev(`window.PolyChatDebug.getDefaultPrimary()`)) === 'demo');
check('默认采用星标点亮', await ev(`document.querySelector('.pcard[data-pid="demo"] [data-act="defprimary"]').classList.contains('on')`));
await ev(`document.querySelector('#linkClose').click()`); await sleep(300);
await ev(`window.PolyChatDebug.sendPrompt('主回复机制验证一：简述沙箱隔离', [], ['demo'])`);
check('演示轮一完成', await waitFor(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];return r&&r.replies.demo&&r.replies.demo.status==='done'})()`, 60000));
check('默认采用自动落定本轮主回复', await ev(`(()=>{const h=window.PolyChatDebug.getHistory();return h[h.length-1].primary==='demo'})()`));
check('主回复徽标可见', await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const c=document.querySelector('.round[data-rid="'+h[h.length-1].id+'"] .rcard');return c.classList.contains('primary')&&!c.querySelector('[data-role="rprimary"]').hidden})()`));
const chip1 = await ev(`(()=>{const e=document.getElementById('ctxSource');return {s:e.dataset.state,t:e.textContent}})()`);
check('上下文来源chip显示采纳', chip1 && chip1.s === 'on' && /演示站点/.test(chip1.t), chip1 && chip1.t);
await shot('47-primary-badge');
await ev(`window.PolyChatDebug.sendPrompt('主回复机制验证二：继续补充', [], ['demo'])`);
check('演示轮二完成', await waitFor(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];return r&&r.replies.demo&&r.replies.demo.status==='done'})()`, 60000));
const ctx2 = await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];const p=window.PolyChatDebug.buildPayload('探针问题',[],h[h.length-2]);return {src:r.ctxSrc,hasAdopt:/上一轮已采纳的回答/.test(p.text),noCompare:!/仅供对照/.test(p.text),single:!/\\[Kimi 的回复\\]|\\[DeepSeek 的回复\\]/.test(p.text)}})()`);
check('下一轮上下文只采纳主回复', ctx2 && ctx2.src === 'demo' && ctx2.hasAdopt, JSON.stringify(ctx2));
check('不再注入多模型对照参考', ctx2 && ctx2.noCompare && ctx2.single);
// 手动选定 / 取消（真实历史卡片，只改 primary 标记，结束后恢复历史快照）
const manSel = await ev(`(()=>{const h=window.PolyChatDebug.getHistory();for(let i=h.length-1;i>=0;i--){const pid=Object.keys(h[i].replies).find(k=>k!=='demo'&&h[i].replies[k].status==='done'&&(h[i].replies[k].text||'').length>200);if(pid)return {rid:h[i].id,pid,idx:Object.keys(h[i].replies).indexOf(pid)+1};}return null})()`);
if (manSel) {
  const sel = '.round[data-rid="' + manSel.rid + '"] .rcard:nth-child(' + manSel.idx + ') [data-ra="primary"]';
  check('真实点击星标记为主回复', await clickFoot(sel));
  await sleep(300);
  check('手动主回复生效', await ev(`window.PolyChatDebug.getHistory().find(r=>r.id===${JSON.stringify(manSel.rid)}).primary===${JSON.stringify(manSel.pid)}`));
  const pay = await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h.find(x=>x.id===${JSON.stringify(manSel.rid)});const p=window.PolyChatDebug.buildPayload('探针',[],r);return {adopt:/上一轮已采纳的回答/.test(p.text),src:p.ctxSrc}})()`);
  check('手动主回复成为上下文来源', pay && pay.adopt && pay.src === manSel.pid, JSON.stringify(pay));
  check('再次点击取消主回复', await clickFoot(sel));
  await sleep(300);
  check('取消后 primary 清空', await ev(`!window.PolyChatDebug.getHistory().find(r=>r.id===${JSON.stringify(manSel.rid)}).primary`));
} else check('找到可手动选定的真实卡片', false);
// 关闭共享上下文 → chip off 且不再注入
await ev(`(()=>{const t=document.getElementById('ctxToggle');t.checked=false;t.dispatchEvent(new Event('change'));return true})()`);
const chipOff = await ev(`document.getElementById('ctxSource').dataset.state`);
check('关闭上下文chip为off', chipOff === 'off', chipOff);
const payOff = await ev(`(()=>{const h=window.PolyChatDebug.getHistory();return window.PolyChatDebug.buildPayload('探针',[],h[h.length-1]).text})()`);
check('关闭后不注入任何上下文', payOff === '探针');
await ev(`(()=>{const t=document.getElementById('ctxToggle');t.checked=true;t.dispatchEvent(new Event('change'));return true})()`);
// 取消默认采用（再次打开链接窗口二级页）
await ev(`document.querySelector('#linkWinBtn').click()`); await sleep(400);
await clickFoot('.pcard[data-pid="demo"] [data-act="defprimary"]');
await sleep(300);
check('默认采用可取消', (await ev(`window.PolyChatDebug.getDefaultPrimary()`)) === '');
await ev(`document.querySelector('#linkClose').click()`); await sleep(300);
await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const r=h[h.length-1];if(r.primary)window.PolyChatDebug.setPrimary(r,r.primary);return true})()`);
await sleep(300);
const chipIdle = await ev(`(()=>{const e=document.getElementById('ctxSource');return e.dataset.state})()`);
check('无主回复时chip提示仅携带上一轮问题', chipIdle === 'idle', chipIdle);
await shot('48-ctx-chip');

// 6. 清理：恢复历史/配置/保险箱
await ev(`(s=>{localStorage.setItem('pc.history',s.history);if(s.joined!==null)localStorage.setItem('pc.joined',s.joined);if(s.focused!==null)localStorage.setItem('pc.focused',s.focused);if(s.def===null)localStorage.removeItem('pc.defaultPrimary');else localStorage.setItem('pc.defaultPrimary',s.def);if(s.settings!==null)localStorage.setItem('pc.settings',s.settings);if(s.sessions===null)localStorage.removeItem('pc.sessions');else localStorage.setItem('pc.sessions',s.sessions);if(s.activeSession===null)localStorage.removeItem('pc.activeSession');else localStorage.setItem('pc.activeSession',s.activeSession);return true})(${JSON.stringify(snap)})`);
if (realOAuth) fs.writeFileSync(path.join(UD, 'oauth.vault'), realOAuth);
if (realProfile) fs.writeFileSync(path.join(UD, 'profile.vault'), realProfile);
await Promise.race([ev(`location.reload(); 'ok'`).catch(() => {}), sleep(5000)]);
await sleep(4000);
await waitFor(`!!window.PolyChatDebug`, 20000);
check('历史轮数恢复', (await ev(`window.PolyChatDebug.getHistory().length`)) === histLen0, histLen0 + ' 轮');
check('真实参与配置未动', (await ev(`localStorage.getItem('pc.joined')`)) === snap.joined);
const realSt = await ev(`window.polychat.oauthStatus()`);
check('真实 Gitea 关联完好', realSt.linked === true && realSt.sub === 'chenhuibin', realSt.sub);
check('全程无控制台异常', errs.length === 0, errs.length + ' 条');
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
process.exit(fail ? 1 : 0);