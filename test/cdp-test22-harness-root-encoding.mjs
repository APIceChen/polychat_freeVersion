// 套件 22：Harness 工作区可配置 + 持久化 + 控制台输出编码（去乱码）。
// 安全约束：不发送任何消息；仅 harness IPC 与只读 DOM 断言；结束恢复原工作区与全量 pc.* 快照。
import fs from 'node:fs';
import path from 'node:path';
const SHOTS = path.resolve('test/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 40 && !page; i++) {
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
const shot = async (n) => { for (let i = 0; i < 4; i++) { for (const opt of [{ format: 'png' }, { format: 'png', captureBeyondViewport: true }]) { try { const r = await send('Page.captureScreenshot', opt); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); return; } catch (_) {} } await sleep(800); } console.log('SHOT MISS ' + n); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const waitFor = async (expr, ms = 15000, step = 400) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const realClick = async (sel) => {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const b=el.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height}})()`);
  if (!r || r.w < 2 || r.h < 2) return false;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  return true;
};
const restart = async () => { await Promise.race([ev(`window.polychat.restartApp();true`).catch(() => {}), sleep(4000)]); await sleep(6000); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 30000); await sleep(1200); };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(1200); };
await connectCDP();

// 0. 全量快照 pc.*，结束原样写回
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-22-backup.json'), JSON.stringify(S));
const root0 = (await ev(`window.polychat.harness.root()`)).root;
console.log('snapshot: root0=' + root0 + ' keys=' + Object.keys(S).length);

// 重启以加载主进程改动（exec 编码 + 工作区持久化）
await restart();

// ---------- A. 聚合输入栏工作区控件 ----------
const a0 = await ev(`(()=>{const b=document.querySelector('#hxRootBtn');const l=document.querySelector('#hxRootLabel');const r=b?b.getBoundingClientRect():null;return JSON.stringify({btn:!!b,visible:!!r&&r.width>2&&r.height>2,label:l?l.textContent:null,title:b?b.title:null})})()`);
const A0 = JSON.parse(a0);
check('聚合输入栏存在工作区按钮且可见', A0.btn && A0.visible, a0);
check('工作区标签已渲染当前根目录', !!A0.label && A0.label !== '—' && A0.title.includes('沙箱'), a0);
const rootNow = (await ev(`window.polychat.harness.root()`)).root;
check('重启后工作区与快照前一致（默认未漂移）', rootNow === root0, rootNow);
await shot('103-hx-root-chip');

// ---------- B. 控制台输出去乱码 ----------
const ex = await ev(`window.polychat.harness.exec({cmd:"dir"})`);
check('dir 执行成功', ex.ok === true, ex.error);
const moj = /[\uFFFD]/.test(ex.stdout || '');
const hasCn = /目录|卷|驱动器|字节/.test(ex.stdout || '');
check('dir 输出无  乱码', !moj, (ex.stdout || '').slice(0, 80));
check('dir 输出中文可读（GBK 正确解码）', hasCn, (ex.stdout || '').slice(0, 80));
const ex2 = await ev(`window.polychat.harness.exec({cmd:"node --version"})`);
check('ASCII 命令输出不受编码回退影响', ex2.ok === true && /^v\d+/.test((ex2.stdout || '').trim()), ex2.stdout);

// ---------- C. 工作区可配置 + 沙箱边界随之移动 ----------
const testRoot = path.resolve('test');
const set1 = await ev(`window.polychat.harness.setRoot(${JSON.stringify(testRoot)})`);
check('setRoot 切换到 test 目录成功', set1.ok === true && set1.root === testRoot, JSON.stringify(set1));
const ls1 = await ev(`window.polychat.harness.list({path:"."})`);
check('切换后 fs.list 读到新工作区内容', ls1.ok === true && ls1.entries.some((e) => /cdp-test22/.test(e.name)), JSON.stringify(ls1.entries && ls1.entries.slice(0, 3)));
const jail = await ev(`window.polychat.harness.list({path:".."})`);
check('沙箱边界随新工作区：越界 .. 被拒绝', jail.ok === false && /越出工作区/.test(jail.error || ''), jail.error);
const jailRead = await ev(`window.polychat.harness.read({path:"../package.json"})`);
check('越界读取被拒绝', jailRead.ok === false, jailRead.error);
const sys1 = await ev(`window.polychat.harness.sysInfo()`);
check('sysInfo.workspace 反映新工作区', sys1.info.workspace === testRoot, sys1.info.workspace);

// ---------- D. 工作区持久化（重启保持） ----------
await restart();
const rootAfter = (await ev(`window.polychat.harness.root()`)).root;
check('重启后工作区保持为 test 目录（持久化生效）', rootAfter === testRoot, rootAfter);
const labelAfter = await ev(`document.querySelector('#hxRootLabel').textContent`);
check('重启后输入栏标签同步新工作区', labelAfter === 'test', labelAfter);

// ---------- E. 恢复原工作区 + 快照 ----------
const setBack = await ev(`window.polychat.harness.setRoot(${JSON.stringify(root0)})`);
check('恢复原工作区成功', setBack.ok === true && setBack.root === root0, JSON.stringify(setBack));
await ev(`(()=>{const S=${JSON.stringify(S)};for(const k of Object.keys(localStorage)){if(k.startsWith('pc.')&&!(k in S))localStorage.removeItem(k);}for(const k of Object.keys(S))localStorage.setItem(k,S[k]);return true})()`);
await reload();
const fin = await ev(`(()=>{const D=window.PolyChatDebug;const ss=D.getSessions();const act=D.getActiveSession();const a=ss.find(s=>s.id===act);return JSON.stringify({sessions:ss.length,active:act,rounds:(a.rounds||[]).length,joined:localStorage.getItem('pc.joined'),focused:localStorage.getItem('pc.focused')})})()`);
const F = JSON.parse(fin);
const rootFin = (await ev(`window.polychat.harness.root()`)).root;
check('恢复后工作区回到原根目录', rootFin === root0, rootFin);
check('恢复后会话/轮数/参与配置完好', F.sessions === JSON.parse(S['pc.sessions'] || '[]').length && F.rounds === (JSON.parse(S['pc.sessions'] || '[]').find((s) => s.id === F.active) || { rounds: [] }).rounds.length && F.joined === (S['pc.joined'] ?? null) && F.focused === (S['pc.focused'] ?? null), fin);
check('运行期无渲染异常', errs.length === 0, errs.slice(0, 2).join(' | '));
await shot('104-hx-root-restored');

console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
process.exit(fail ? 1 : 0);