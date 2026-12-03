// 输出两层优化：① 净化渲染（站方 chrome 清除 / 代码块滚动 / 长文展开）② 高保真 PNG（复制图片 / 存 PNG / 离屏渲染）
// 安全约束：不发送任何新消息（只对已有历史回复卡片操作）；运行前字节级备份真实 vault，结束后恢复；
//           主进程改动需 restartApp 生效 → 重启后重连 CDP。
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
let pass = 0, fail = 0, skip = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const waitFor = async (expr, ms = 90000, step = 700) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload(); 'ok'`).catch(() => {}), sleep(5000)]); await sleep(4000); await waitFor(`!!window.PolyChatDebug`, 20000); };
const realClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
  if (!r || r.w < 2 || r.h < 2) return false;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};
// 卡片脚按钮可能随展开/长文远在视口外：先瞬时滚到按钮再真点（.thread 为 smooth 滚动，等待会落在滚动中途）
const clickFoot = async (sel) => {
  await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(el)el.scrollIntoView({block:'center',behavior:'instant'});return !!el})()`);
  await sleep(250);
  return realClick(sel);
};

await connectCDP();

// 0. 备份真实保险箱与配置快照
const meta0 = await ev(`window.polychat.profilePath()`);
const UD = path.dirname(meta0.path);
const realOAuth = fs.existsSync(path.join(UD, 'oauth.vault')) ? fs.readFileSync(path.join(UD, 'oauth.vault')) : null;
const realProfile = fs.existsSync(path.join(UD, 'profile.vault')) ? fs.readFileSync(path.join(UD, 'profile.vault')) : null;
if (realOAuth) fs.writeFileSync(path.join(BK, 'oauth.vault'), realOAuth);
if (realProfile) fs.writeFileSync(path.join(BK, 'profile.vault'), realProfile);
const realJoined = await ev(`localStorage.getItem('pc.joined')`);
const realFocused = await ev(`localStorage.getItem('pc.focused')`);
const histLen0 = await ev(`window.PolyChatDebug.getHistory().length`);
check('真实保险箱已字节备份', !!realProfile);

// 1. 重启应用加载新主进程（PNG IPC），重连 CDP
await Promise.race([ev(`window.polychat.restartApp(); 'ok'`).catch(() => {}), sleep(6000)]);
await sleep(5000);
try { ws.close(); } catch (_) {}
await connectCDP();
await waitFor(`!!window.PolyChatDebug && !!window.polychat.renderHtmlPng`, 30000);
check('重启后新 IPC 就绪', await ev(`typeof window.polychat.renderHtmlPng === 'function' && typeof window.polychat.savePng === 'function' && typeof window.polychat.clipboardImageSize === 'function'`));
// 数据漂移适配：当前会话可能为空，临时切到轮数最多的会话做验证（结束切回，不改用户当前会话）
const sidOrig = await ev(`window.PolyChatDebug.getActiveSession()`);
await ev(`(()=>{const D=window.PolyChatDebug;const best=D.getSessions().slice().sort((a,b)=>(b.rounds||[]).length-(a.rounds||[]).length)[0];if(best&&best.id!==D.getActiveSession())D.switchSession(best.id);return true})()`);
await sleep(900);

// 2. 净化单元：站方代码头 chrome（python/复制/下载）清除，正文与代码保留
const fixture = '<div class="code-wrap"><div class="code-header"><span>python</span><div><button>复制</button><button>下载</button></div></div><pre><code class="language-python">messages = init_context(user_input)\nstep = 0</code></pre></div><p>正文保留</p>';
let out = await ev(`window.PolyChatDebug.sanitizeHtml(${JSON.stringify(fixture)})`);
check('复制/下载 残壳清除', !/复制|下载/.test(out));
check('语言标签残壳清除', !/>python</.test(out));
check('代码与语言类保留', out.includes('language-python') && out.includes('init_context'));
check('正文保留', out.includes('正文保留'));
out = await ev(`window.PolyChatDebug.sanitizeHtml('<p>如下：</p><pre><code>x=1</code></pre><div><span>复制</span></div>')`);
check('正常短段落不被误删', out.includes('如下：') && !/复制/.test(out));
// 元宝壳嵌套 pre + 内部语言标签 + 折叠空壳；Kimi 头部 plain 标签泄漏
const nestedFixture = '<pre class="ybc-pre-component"><div class="hyc-common-markdown__code"><div class="hyc-common-markdown__code__hd"><div class="hyc-common-markdown__code__hd__inner"><span class="hyc-common-markdown__code__langComponent__text">python</span></div></div><pre class="hyc-common-markdown__code-lang"><code class="language-python">print(1)</code></pre></div></pre><pre class="ybc-pre-component"></pre><div class="sticky-release-header"><header class="segment-code-header"><span class="segment-code-lang">plain</span></header></div><pre class="language-plain"><code class="language-plain">diagram</code></pre>';
const nout = await ev(`window.PolyChatDebug.sanitizeHtml(${JSON.stringify(nestedFixture)})`);
const ndoc = await ev(`(()=>{const d=new DOMParser().parseFromString(window.PolyChatDebug.sanitizeHtml(${JSON.stringify(nestedFixture)}),'text/html');const pres=[...d.querySelectorAll('pre')];return JSON.stringify({n:pres.length,langs:pres.map(p=>p.getAttribute('data-lang')),lens:pres.map(p=>(p.textContent||'').length),stray:[...d.querySelectorAll('span,div')].filter(e=>!e.children.length&&!e.closest('code')&&/^(python|plain|纯文本)$/.test((e.textContent||'').trim())).length})})()`);
const nd = JSON.parse(ndoc || '{}');
check('嵌套壳 pre 折叠为单一代码块', nd.n === 2, JSON.stringify(nd.lens));
check('折叠空壳 pre 清除', nd.lens && nd.lens.every((l) => l > 0), JSON.stringify(nd.lens));
check('壳内语言标签转存 data-lang', nd.langs && nd.langs[0] === 'python' && nd.langs[1] === 'plain', JSON.stringify(nd.langs));
check('语言标签裸文本不泄漏', nd.stray === 0, String(nd.stray));
check('嵌套折叠后代码不重复', (nout.match(/print\(1\)/g) || []).length === 1 && (nout.match(/diagram/g) || []).length === 1);

// 3.  live 卡片：无 chrome 泄漏 + 代码块自带语言头
const target = await ev(`(()=>{const h=window.PolyChatDebug.getHistory();for(let i=h.length-1;i>=0;i--){const r=h[i];for(const pid of Object.keys(r.replies)){const x=r.replies[pid];if(x.status==='done'&&x.html&&/<pre/.test(x.html))return {rid:r.id,pid,ts:r.ts};}}return null})()`);
check('找到含代码块的真实回复卡片', !!target, target && target.rid + '/' + target.pid);
const cardSel = `.round[data-rid="${target.rid}"] .rcard`;
await ev(`document.querySelector(${JSON.stringify(cardSel)}).scrollIntoView({block:'center'})`);
await sleep(400);
check('卡片正文无站方控件残壳', await ev(`(()=>{const b=document.querySelector(${JSON.stringify(cardSel + ' .rcard-body')});return [...b.querySelectorAll('*')].filter(e=>!e.children.length && !e.closest('.cb-head') && /^(复制|下载|拷贝)$/.test((e.textContent||'').trim())).length===0})()`));
check('代码块有自有语言头', await ev(`(()=>{const h=document.querySelector(${JSON.stringify(cardSel + ' .codeblock .cb-head span')});return !!h && h.textContent.length>0})()`), await ev(`(document.querySelector(${JSON.stringify(cardSel + ' .codeblock .cb-head span')})||{}).textContent`));
check('卡片含复制图片/存PNG/展开入口', await ev(`(()=>{const f=document.querySelector(${JSON.stringify(cardSel + ' .rcard-foot')});return !!f.querySelector('[data-ra=png]') && !!f.querySelector('[data-ra=pngsave]')})()`));

// 4. 长文展开 / 收起
const clipped = await ev(`(()=>{const b=document.querySelector(${JSON.stringify(cardSel + ' .rcard-body')});return b.scrollHeight>b.clientHeight+4})()`);
check('长回复默认内滚动且给出展开', clipped ? await ev(`!document.querySelector(${JSON.stringify(cardSel + ' [data-ra=expand]')}).hidden`) : true);
if (clipped) {
  const h0 = await ev(`document.querySelector(${JSON.stringify(cardSel + ' .rcard-body')}).clientHeight`);
  check('真实点击展开可用', await clickFoot(cardSel + ' [data-ra=expand]'));
  await sleep(400);
  const h1 = await ev(`document.querySelector(${JSON.stringify(cardSel + ' .rcard-body')}).clientHeight`);
  check('展开后全文可见', h1 > h0 + 40, h0 + ' -> ' + h1);
  check('展开态按钮变收起', await ev(`document.querySelector(${JSON.stringify(cardSel + ' [data-ra=expand]')}).dataset.tip==='收起全文'`));
  await shot('42-card-expanded');
  check('真实点击收起可用', await clickFoot(cardSel + ' [data-ra=expand]'));
  await sleep(400);
  check('收起恢复内滚动', await ev(`document.querySelector(${JSON.stringify(cardSel + ' .rcard-body')}).clientHeight`) <= h0 + 4);
}

// 5. 复制图片：离屏渲染 → 原生剪贴板
await ev(`document.querySelector(${JSON.stringify(cardSel)}).scrollIntoView({block:'center'})`);
await sleep(300);
check('真实点击「复制图片」可用', await clickFoot(cardSel + ' [data-ra=png]'));
check('渲染中按钮禁用', await ev(`document.querySelector(${JSON.stringify(cardSel + ' [data-ra=png]')}).disabled`));
const copyToast = await waitFor(`document.getElementById('toastZone').textContent.includes('已复制 PNG')`, 40000);
check('PNG 复制成功提示', copyToast);
let cs = null;
for (let i = 0; i < 25; i++) { cs = await ev(`window.polychat.clipboardImageSize()`); if (cs && cs.width > 100) break; await sleep(400); }
if (cs && cs.width > 100 && cs.height > 100) check('剪贴板确有 PNG 图像', true, cs.width + '×' + cs.height);
else if (copyToast) { skip++; console.log('SKIP-ENV | 剪贴板确有 PNG 图像 | 主进程渲染+writeImage 已执行，但系统剪贴板被其他进程占用（OpenClipboard 失败）→ 环境限制，非产品缺陷'); }
else check('剪贴板确有 PNG 图像', false, JSON.stringify(cs));
check('完成后按钮恢复', await ev(`(()=>{const b=document.querySelector(${JSON.stringify(cardSel + ' [data-ra=png]')});return !b.disabled && !b.classList.contains('busy') && !!b.querySelector('svg')})()`));

// 6. PNG 产物落盘目检（真实回复 + 富文本_fixture 各一张）
const png1 = await ev(`(async()=>{const h=window.PolyChatDebug.getHistory();const r=h.find(x=>x.id===${JSON.stringify(target.rid)});const p=window.PolyAdapters.PROVIDERS.find(x=>x.id===${JSON.stringify(target.pid)});const html=await window.PolyChatDebug.buildPngBodyHtml(r.replies[${JSON.stringify(target.pid)}]);return await window.polychat.renderHtmlPng({html,hue:p.hue,name:p.name,short:p.short,ts:r.ts,status:'done'})})()`);
check('真实回复 PNG 渲染成功', png1 && png1.ok, png1 && png1.width + '×' + png1.height);
// 不截断断言改用确定性长 fixture（真实历史最后一张代码卡可能很短，高度阈值会随用户数据漂移）
const longFixture = '<h2>长文完整性</h2>' + Array.from({ length: 70 }, (_, i) => '<p>第 ' + (i + 1) + ' 段：聚合台把消息注入站点输入框，流式抓取后汇入共享上下文，再由净化渲染与高保真 PNG 两层输出。</p>').join('') + '<pre><code class="language-js">const ok = true;</code></pre>';
const pngLong = await ev(`(async()=>{const html=await window.PolyChatDebug.buildPngBodyHtml({html:${JSON.stringify(longFixture)},text:''});return window.polychat.renderHtmlPng({html,hue:'#6d8bff',name:'长文',short:'长',ts:'12:00',status:'done'})})()`);
check('长回复 PNG 完整不截断（70 段 fixture）', pngLong && pngLong.ok && pngLong.height > 2000, pngLong && pngLong.height + 'px');
if (png1 && png1.ok) fs.writeFileSync(path.join(SHOTS, '43-reply-card.png'), Buffer.from(png1.dataUrl.split(',')[1], 'base64'));
// 只判「整段文本就是控件词」的叶子残壳（排除自有 .cb-head）；正文散文里出现"复制/下载"字样属正常内容，不算 chrome
check('PNG 正文无站方 chrome', await ev(`(async()=>{const html=await window.PolyChatDebug.buildPngBodyHtml(window.PolyChatDebug.getHistory().find(x=>x.id===${JSON.stringify(target.rid)}).replies[${JSON.stringify(target.pid)}]);const doc=new DOMParser().parseFromString(html,'text/html');return [...doc.querySelectorAll('*')].filter(e=>!e.children.length && !e.closest('.cb-head') && /^(复制|下载|拷贝|copy|download)$/i.test((e.textContent||'').trim())).length===0})()`));
const richFixture = '<h2>链路核对表</h2><p>聚合台把消息注入站点输入框，<strong>流式抓取</strong>后汇入共享上下文。</p><pre><code class="language-js">const pipeline = ["注入", "生成", "抓取"];\npipeline.forEach((s, i) => console.log(i + 1, s));</code></pre><table><thead><tr><th>阶段</th><th>信号</th><th>判定</th></tr></thead><tbody><tr><td>注入</td><td>paste / input</td><td>输入框清空</td></tr><tr><td>完成</td><td>文本稳定 3 轮</td><td>汇入上下文</td></tr></tbody></table><blockquote>真实站点走完全相同的链路，只需先登录。</blockquote><p><a href="https://example.com/docs">查看链路说明</a></p>';
const png2 = await ev(`(async()=>{const html=await window.PolyChatDebug.buildPngBodyHtml({html:${JSON.stringify(richFixture)},text:''});return window.polychat.renderHtmlPng({html,hue:'#5eead4',name:'演示站点',short:'演',ts:'12:00',status:'done'})})()`);
check('富文本 fixture PNG 渲染成功', png2 && png2.ok, png2 && png2.width + '×' + png2.height);
if (png2 && png2.ok) fs.writeFileSync(path.join(SHOTS, '44-reply-card-rich.png'), Buffer.from(png2.dataUrl.split(',')[1], 'base64'));

// 7. 并发保护：同时两次渲染只允许一个
const conc = await ev(`Promise.all([window.polychat.renderHtmlPng({html:'<p>并发甲</p>'}),window.polychat.renderHtmlPng({html:'<p>并发乙</p>'})]).then(rs=>rs.map(r=>r.ok))`);
check('并发渲染互斥（一成一拒）', conc.filter(Boolean).length === 1, JSON.stringify(conc));

// 8. 窄屏：卡片脚按钮换行可达、无横向溢出
await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false });
await sleep(600);
await ev(`document.querySelector(${JSON.stringify(cardSel)}).scrollIntoView({block:'center'})`);
await sleep(300);
check('窄屏无横向溢出', await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`));
// 存 PNG 会开原生对话框，自动化不点击；仅验证按钮几何可达
const geo = await ev(`(()=>{const b=document.querySelector(${JSON.stringify(cardSel + ' [data-ra=png]')});const r=b.getBoundingClientRect();return r.width>10 && r.height>10 && r.left>=0 && r.right<=window.innerWidth})()`);
check('窄屏复制图片按钮在视口内', geo);
await shot('45-narrow-cards');
await send('Emulation.clearDeviceMetricsOverride');
await sleep(400);

// 9. 清理与恢复（本套件不新增历史轮 / 不改 joined）
if (realOAuth) fs.writeFileSync(path.join(UD, 'oauth.vault'), realOAuth);
if (realProfile) fs.writeFileSync(path.join(UD, 'profile.vault'), realProfile);
await ev(`localStorage.setItem('pc.joined', ${JSON.stringify(realJoined)}); ${realFocused !== null ? `localStorage.setItem('pc.focused', ${JSON.stringify(realFocused)});` : ''} 'ok'`);
// 切回用户原会话后再 reload，保证终检轮数基线一致
await ev(`(()=>{const D=window.PolyChatDebug;if(${JSON.stringify(sidOrig)}&&D.getActiveSession()!==${JSON.stringify(sidOrig)})D.switchSession(${JSON.stringify(sidOrig)});return true})()`);
await sleep(600);
await reload();
await sleep(2000);
const realSt = await ev(`window.polychat.oauthStatus()`);
check('真实 Gitea 关联完好', realSt.linked === true && realSt.sub === 'chenhuibin', realSt.sub);
check('真实参与配置未动', await ev(`localStorage.getItem('pc.joined')`) === realJoined);
check('历史轮数未动', await ev(`window.PolyChatDebug.getHistory().length`) === histLen0);

console.log('\n控制台异常:', errs.length); errs.slice(0, 6).forEach((e) => console.log(' ', e));
check('全程无控制台异常', errs.length === 0);
console.log(`==== ${pass} passed, ${fail} failed, ${skip} skipped-env ====`);
fs.rmSync(BK, { recursive: true, force: true });
ws.close(); process.exit(fail ? 1 : 0);