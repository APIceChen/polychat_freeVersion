// MVP ①：聚合卡片代码块「本机运行」入口回归。
// 安全约束：不向任何真实站点发送消息；变更只发生在临时 fixture 容器 + harnessRoot/.pc-run 脚本（结束全部撤销）；
//           不重启主进程（仅 reload 渲染进程），不动 vault / joined / focused / 历史。
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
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
const shot = async (n) => { for (let i = 0; i < 4; i++) { for (const opts of [{ format: 'png' }, { format: 'png', captureBeyondViewport: true }]) { try { const r = await send('Page.captureScreenshot', opts); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); return; } catch (_) { await sleep(500); } } await sleep(700); } };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const waitFor = async (expr, ms = 30000, step = 400) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const realClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
  if (!r || r.w < 2 || r.h < 2) return false;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};
// fixture 自身可滚动：先瞬时滚到元素再真点，避免坐标落在滚动区外
const fxClick = async (sel) => {
  await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(el)el.scrollIntoView({block:'center',behavior:'instant'});return !!el})()`);
  await sleep(200);
  return realClick(sel);
};

await connectCDP();
const joined0 = await ev(`localStorage.getItem('pc.joined')`);
const focused0 = await ev(`localStorage.getItem('pc.focused')`);
let histLen0 = await ev(`window.PolyChatDebug.getHistory().length`);

// 1. reload 渲染进程加载新代码（主进程 Harness IPC 已存在，无需重启）
await Promise.race([ev(`location.reload(); 'ok'`).catch(() => {}), sleep(5000)]);
await sleep(4000);
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getRunResults === 'function'`, 25000);
check('reload 后运行入口调试钩子就绪', await ev(`typeof window.PolyChatDebug.getRunResults === 'function'`));
// 数据漂移适配：临时切到轮数最多的会话（含代码块回复），重取基线轮数
const sidOrig = await ev(`window.PolyChatDebug.getActiveSession()`);
await ev(`(()=>{const D=window.PolyChatDebug;const best=D.getSessions().slice().sort((a,b)=>(b.rounds||[]).length-(a.rounds||[]).length)[0];if(best&&best.id!==D.getActiveSession())D.switchSession(best.id);return true})()`);
await sleep(900);
histLen0 = await ev(`window.PolyChatDebug.getHistory().length`);
// 清掉历史残留脚本（.pc-run 仅存本功能自产脚本）：用白名单 node 在沙箱内删除，保证 created/撤销语义确定
const clean0 = await ev(`window.polychat.harness.exec({cmd:"node -e \\"require('fs').rmSync('.pc-run',{recursive:true,force:true})\\""})`);
check('沙箱内清理残留运行脚本', clean0.ok === true, clean0.error);

// 2. 真实历史卡片：代码块头出现运行图标，语言映射正确（只读，不点击）
const target = await ev(`(()=>{const h=window.PolyChatDebug.getHistory();for(let i=h.length-1;i>=0;i--){const r=h[i];for(const pid of Object.keys(r.replies)){const x=r.replies[pid];if(x.status==='done'&&x.html&&/<pre/.test(x.html))return {rid:r.id,pid};}}return null})()`);
check('找到含代码块的真实回复卡片', !!target, target && target.rid + '/' + target.pid);
const cardSel = `.round[data-rid="${target.rid}"] .rcard[data-pid="${target.pid}"]`;
const realMap = await ev(`(()=>{const c=document.querySelector(${JSON.stringify(cardSel)});if(!c)return null;const RUN={python:1,py:1,python3:1,js:1,javascript:1,node:1};return [...c.querySelectorAll('.codeblock')].map(w=>{const lang=(w.querySelector('.cb-head span')||{}).textContent||'';const b=w.querySelector('.cb-run');return {lang,has:!!b,dis:b?b.disabled:null,expect:!RUN[lang.toLowerCase()]}})})()`);
check('真实卡片每个代码块都有运行图标', !!realMap && realMap.length > 0 && realMap.every((x) => x.has), JSON.stringify(realMap));
check('语言映射：python/js 可跑，其余禁用', !!realMap && realMap.every((x) => x.dis === x.expect), JSON.stringify(realMap));

// 3. fixture 容器（固定悬浮，测完移除）：js / python / bash / 无语言 / 报错 js
const fixtureHtml = '<pre><code class="language-js">console.log(6 * 7)</code></pre><pre><code class="language-python">print(1 + 1)</code></pre><pre><code class="language-bash">echo hi</code></pre><pre><code>plain text</code></pre><pre><code class="language-js">throw new Error("boom")</code></pre>';
await ev(`(()=>{const old=document.getElementById('pcRunFixture');if(old)old.remove();const d=document.createElement('div');d.id='pcRunFixture';d.style.cssText='position:fixed;left:24px;top:90px;width:540px;max-height:70vh;overflow:auto;z-index:9999;background:#10141f;border:1px solid #232b40;border-radius:12px;padding:14px;box-shadow:0 18px 50px rgba(0,0,0,.6)';const b=document.createElement('div');b.className='rcard-body';d.appendChild(b);document.body.appendChild(d);window.PolyChatDebug.renderReplyBody(b,{html:${JSON.stringify(fixtureHtml)},text:'fixture',status:'done'});return true})()`);
await sleep(300);
const F = '#pcRunFixture .codeblock';
const st = await ev(`(()=>{const ws=[...document.querySelectorAll(${JSON.stringify(F)})];return ws.map((w,i)=>{const b=w.querySelector('.cb-run');return {i,lang:(w.querySelector('.cb-head span')||{}).textContent,dis:b.disabled,tip:b.getAttribute('data-tip')}})})()`);
check('fixture 5 个代码块装饰完成', st.length === 5, JSON.stringify(st.map((x) => x.lang)));
check('js/python 运行钮可用', st[0].dis === false && st[1].dis === false);
check('bash/无语言 运行钮禁用且提示原因', st[2].dis === true && st[3].dis === true && /不支持/.test(st[2].tip) && /不支持/.test(st[3].tip), st[2].tip);

// 4. 取消路径：审批条出现 → 取消 → 条移除、未写文件、无结果记录
check('真实点击运行钮出现审批条', await fxClick(F + ':nth-of-type(1) .cb-run') && await waitFor(`!!document.querySelector('#pcRunFixture .cb-ask')`, 5000));
const askInfo = await ev(`(()=>{const a=document.querySelector('#pcRunFixture .cb-ask');return {txt:a.textContent,cmd:(a.querySelector('code:last-of-type')||{}).textContent,rel:(a.querySelector('code')||{}).textContent}})()`);
check('审批条展示完整命令与沙箱说明', /node \.pc-run\/pc-/.test(askInfo.cmd) && /15s/.test(askInfo.txt), askInfo.cmd);
check('审批条有 批准执行/取消', await ev(`(()=>{const a=document.querySelector('#pcRunFixture .cb-ask');return !!a.querySelector('.cb-go')&&!!a.querySelector('.cb-no')})()`));
await shot('60-run-approve');
check('真实点击取消可用', await fxClick('#pcRunFixture .cb-ask .cb-no'));
await sleep(300);
check('取消后审批条移除', await ev(`!document.querySelector('#pcRunFixture .cb-ask')`));
const readCancelled = await ev(`window.polychat.harness.read({path:${JSON.stringify(askInfo.rel)}})`);
check('取消未写入任何脚本', readCancelled.ok === false, readCancelled.error);
check('取消无执行结果记录', await ev(`window.PolyChatDebug.getRunResults().length`) === 0);

// 5. 批准路径：node 执行 → 成功面板 + stdout 42 + 文件确已写入（每次执行唯一文件名，需重取本次 rel）
check('再次点击运行并批准', await fxClick(F + ':nth-of-type(1) .cb-run') && await waitFor(`!!document.querySelector('#pcRunFixture .cb-ask .cb-go')`, 5000));
const rel2 = await ev(`(document.querySelector('#pcRunFixture .cb-ask code')||{}).textContent`);
check('批准本次执行', await fxClick('#pcRunFixture .cb-ask .cb-go'));
check('成功结果面板出现', await waitFor(`!!document.querySelector('#pcRunFixture .cb-res.ok')`, 25000));
const res1 = await ev(`(()=>{const p=document.querySelector('#pcRunFixture .cb-res');return {head:p.querySelector('.cb-res-head span').textContent,out:(p.querySelector('.cb-res-out')||{}).textContent,hasUndo:!!([...p.querySelectorAll('.cb-res-acts button')].find(b=>b.textContent==='撤销写入'))}})()`);
check('stdout 含 42 且退出码 0', /42/.test(res1.out) && /退出码 0/.test(res1.head), JSON.stringify(res1));
check('结果面板提供撤销写入', res1.hasUndo);
const readFile = await ev(`window.polychat.harness.read({path:${JSON.stringify(rel2)}})`);
check('脚本确已写入沙箱 .pc-run', readFile.ok === true && readFile.content.includes('6 * 7'), readFile.path);
check('执行后运行钮恢复可用', await ev(`!document.querySelector(${JSON.stringify(F + ':nth-of-type(1) .cb-run')}).disabled`));
await shot('61-run-result');

// 6. 撤销写入：文件删除、按钮变已撤销
check('真实点击撤销写入', await fxClick('#pcRunFixture .cb-res-acts button'));
await waitFor(`(()=>{const b=[...document.querySelectorAll('#pcRunFixture .cb-res-acts button')].find(x=>x.textContent==='已撤销');return !!b})()`, 8000);
const readUndone = await ev(`window.polychat.harness.read({path:${JSON.stringify(rel2)}})`);
check('撤销后脚本已删除', readUndone.ok === false, readUndone.error);

// 7. 重渲染回挂：结果面板随 runResults 恢复，关闭后清除
await ev(`(()=>{const b=document.querySelector('#pcRunFixture .rcard-body');window.PolyChatDebug.renderReplyBody(b,{html:${JSON.stringify(fixtureHtml)},text:'fixture',status:'done'});return true})()`);
await sleep(300);
check('重渲染后结果面板回挂', await ev(`(()=>{const p=document.querySelector('#pcRunFixture .cb-res.ok');return !!p&&/42/.test(p.textContent)})()`));
check('真实点击关闭清除结果', await fxClick('#pcRunFixture .cb-res-acts button:last-child') && await ev(`!document.querySelector('#pcRunFixture .cb-res') && window.PolyChatDebug.getRunResults().length === 0`));

// 8. 失败路径：throw → 红面板 + stderr + 非零退出码（随后撤销）
check('运行报错代码并批准', await fxClick(F + ':nth-of-type(5) .cb-run') && await waitFor(`!!document.querySelector('#pcRunFixture .cb-ask .cb-go')`, 5000) && await fxClick('#pcRunFixture .cb-ask .cb-go'));
check('失败结果面板出现', await waitFor(`!!document.querySelector('#pcRunFixture .cb-res.bad')`, 25000));
const res2 = await ev(`(()=>{const p=document.querySelector('#pcRunFixture .cb-res.bad');return {head:p.querySelector('.cb-res-head span').textContent,err:(p.querySelector('.cb-res-err')||{}).textContent,errN:p.querySelectorAll('.cb-res-err').length}})()`);
check('失败面板含 boom 与非零退出码', /boom/.test(res2.err) && !/退出码 0/.test(res2.head), res2.head);
check('错误堆栈不重复展示（error 与 stderr 合一）', res2.errN === 1, String(res2.errN));
await shot('62-run-fail');
const undoIds = await ev(`window.PolyChatDebug.getRunResults().map(([k,v])=>v.undoId).filter(Boolean)`);
for (const id of undoIds) await ev(`window.polychat.harness.undo(${JSON.stringify(id)})`);
check('失败脚本已撤销清理', await ev(`window.polychat.harness.list({path:'.pc-run'}).then(r=>!r.ok||r.entries.every(e=>!/^pc-/.test(e.name)))`));

// 9. python 可用性（条件执行：机器无 python 则只验按钮态）
const pyVer = await ev(`window.polychat.harness.exec({cmd:'python --version'})`);
if (pyVer.ok) {
  check('python 代码批准执行', await fxClick(F + ':nth-of-type(2) .cb-run') && await waitFor(`!!document.querySelector('#pcRunFixture .cb-ask .cb-go')`, 5000) && await fxClick('#pcRunFixture .cb-ask .cb-go'));
  check('python 结果面板成功且输出 2', await waitFor(`(()=>{const ps=[...document.querySelectorAll('#pcRunFixture .cb-res.ok')];return ps.some(p=>/退出码 0/.test(p.textContent)&&/2/.test((p.querySelector('.cb-res-out')||{}).textContent||''))})()`, 25000));
  const ids2 = await ev(`window.PolyChatDebug.getRunResults().map(([k,v])=>v.undoId).filter(Boolean)`);
  for (const id of ids2) await ev(`window.polychat.harness.undo(${JSON.stringify(id)})`);
} else {
  check('python 不在本机（跳过实跑，按钮态已验）', true, pyVer.error);
}

// 10. 沙箱越狱拒绝（只读探针，不落盘）
const jail = await ev(`window.polychat.harness.write({path:'../pc-jail-probe.txt',content:'x'})`);
check('沙箱拒绝越界写入', jail.ok === false && /沙箱/.test(jail.error), jail.error);

// 11. 窄屏：fixture 与按钮无横向溢出
await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false });
await sleep(500);
check('窄屏无横向溢出', await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`));
check('窄屏运行钮在视口内', await ev(`(()=>{const b=document.querySelector(${JSON.stringify(F + ':nth-of-type(1) .cb-run')});const r=b.getBoundingClientRect();return r.width>10&&r.left>=0&&r.right<=window.innerWidth})()`));
await send('Emulation.clearDeviceMetricsOverride');
await sleep(300);

// 12. 清理 fixture + 校验真实数据未动
await ev(`(()=>{const d=document.getElementById('pcRunFixture');if(d)d.remove();return true})()`);
const left = await ev(`window.PolyChatDebug.getRunResults().map(([k,v])=>v.undoId).filter(Boolean)`);
for (const id of left) await ev(`window.polychat.harness.undo(${JSON.stringify(id)})`);
check('fixture 已移除', await ev(`!document.getElementById('pcRunFixture')`));
check('历史轮数未动', await ev(`window.PolyChatDebug.getHistory().length`) === histLen0);
// 切回用户原会话，不改用户当前会话
await ev(`(()=>{const D=window.PolyChatDebug;if(${JSON.stringify(sidOrig)}&&D.getActiveSession()!==${JSON.stringify(sidOrig)})D.switchSession(${JSON.stringify(sidOrig)});return true})()`);
await sleep(600);
check('参与配置未动', await ev(`localStorage.getItem('pc.joined')`) === joined0 && await ev(`localStorage.getItem('pc.focused')`) === focused0);
const realSt = await ev(`window.polychat.oauthStatus()`);
check('真实 Gitea 关联完好', realSt.linked === true && realSt.sub === 'chenhuibin', realSt.sub);
await shot('63-after-run-cleanup');

console.log('\n控制台异常:', errs.length); errs.slice(0, 6).forEach((e) => console.log(' ', e));
check('全程无控制台异常', errs.length === 0);
console.log(`==== ${pass} passed, ${fail} failed ====`);
ws.close(); process.exit(fail ? 1 : 0);