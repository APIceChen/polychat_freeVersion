// 套件 66（本机路径定位）：Harness/Agent 终答、观察、参数里的本机绝对路径可点击定位；
// 工具步头有「定位」chip；右键菜单提供打开/复制/文件信息；主进程 IPC 只读且有打开白名单。
// 安全约束：只读本地文件（package.json / electron.exe 仅做拒绝校验），不点击任何会弹资源管理器的链接。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const PORT = Number(process.env.CDP_PORT || 9349);
const PROFILE = path.resolve('test/.tmp-66');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child = null, ws = null, mid = 0; const pending = new Map(); const errs = [];

const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result));
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 220));
  return r.result.value;
};
const tryEval = async (e) => { try { return await ev(e); } catch (_) { return undefined; } };
const waitFor = async (expr, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await tryEval(expr)) return true; await sleep(300); } return false; };

function killTree() {
  try { if (child && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) {}
  try {
    const out = spawnSync('netstat', ['-ano'], { encoding: 'utf8' }).stdout || '';
    const line = out.split('\n').find((l) => l.includes('127.0.0.1:' + PORT) && l.includes('LISTENING'));
    if (line) { const pid = line.trim().split(/\s+/).pop(); if (pid && pid !== '0') spawnSync('taskkill', ['/PID', pid, '/T', '/F'], { stdio: 'ignore' }); }
  } catch (_) {}
}

let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const FILE = 'D:/北京象新力项目/个人文档/创意开发/polychat/package.json';

try {
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  fs.mkdirSync(PROFILE, { recursive: true });
  child = spawn(ELECTRON, ['.', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + PORT], { cwd: ROOT, stdio: 'ignore' });
  child.on('exit', () => {});
  let page = null;
  for (let i = 0; i < 40 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {}
    if (!page) await sleep(500);
  }
  if (!page) throw new Error('找不到 PolyChat 页面 target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onclose = () => { const ps = [...pending.values()]; pending.clear(); ps.forEach((fn) => fn({ error: { message: 'WS_CLOSED' } })); };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
  await send('Runtime.enable'); await send('Page.enable');
  check('实例启动', await waitFor(`!!window.PolyChatDebug && typeof linkifyLocalPaths === 'function' && !!window.polychat.localPath`));
  await sleep(500);

  // 0) 开发热刷新后主进程未更新的情形：错误要给出重启指引，而不是「未知错误」
  const ipcErr = JSON.parse(await ev(`JSON.stringify(localPathErrInfo(new Error("Error invoking remote method 'path-reveal': Error: No handler registered for 'path-reveal'")))`));
  check('处理器未注册 → 提示 Ctrl+Shift+R 重启', ipcErr.miss === true && /Ctrl\+Shift\+R/.test(ipcErr.error || ''), JSON.stringify(ipcErr));
  const ipcErr2 = JSON.parse(await ev(`JSON.stringify(localPathErrInfo(new Error('boom')))`));
  check('其它 IPC 错误透传原文', ipcErr2.miss !== true && ipcErr2.error === 'boom', JSON.stringify(ipcErr2));

  // 1) 纯文本路径识别：引号含空格 / 裸路径裁尾标点 / 代码块不铺链接
  const pure = JSON.parse(await ev(`(()=>{const d=document.createElement('div');d.id='tmp-fl';d.innerHTML='<pre><code>D:/q/w.js</code></pre><p>写到 "D:\\\\Program Files\\\\测试 文件.txt" ，以及 D:/a/b.svg。再来 C:/x/y</p>';document.body.appendChild(d);linkifyLocalPaths(d);const sp=[...d.querySelectorAll('.filelink')];return JSON.stringify({n:sp.length,paths:sp.map(x=>x.dataset.path),code:!!d.querySelector('code .filelink')})})()`));
  check('引号空格路径 / 裸路径裁尾标点 / 代码块跳过', pure.n === 3 && pure.paths.indexOf('D:\\Program Files\\测试 文件.txt') >= 0 && pure.paths.indexOf('D:/a/b.svg') >= 0 && pure.paths.indexOf('C:/x/y') >= 0 && pure.code === false, JSON.stringify(pure));

  // 2) Harness 步骤轨：final/obs/args 路径可点击 + fs.write/fs.read 有「定位」chip
  await ev(`(()=>{const r={id:'fl66',ts:'10:00',prompt:'路径定位测试',hx:{},replies:{demo:{status:'done',text:'终答',html:'<p>终答</p>'}}};
    r.hx.demo=[
      {k:'tool',tool:'fs.write',args:{path:${JSON.stringify(FILE)},content:'x'},perm:'approved',obs:{ok:true,ms:12,preview:'已写入 ' + ${JSON.stringify(FILE)}}},
      {k:'tool',tool:'fs.read',args:{path:${JSON.stringify(FILE)}},obs:{ok:true,ms:8,preview:'ok'}},
      {k:'tool',tool:'shell.exec',args:{cmd:'node a.js'},obs:{ok:true,ms:30,preview:'done'}},
      {k:'final',text:'已生成文件：' + ${JSON.stringify(FILE)} + '\\n可用右键查看文件信息。'}
    ];
    window.PolyChatDebug.getHistory().push(r);renderRound(r,true);renderHxSteps(r,'demo');return true})()`);
  await sleep(600);
  const sx = JSON.parse(await ev(`(()=>{const card=document.querySelector('.round[data-rid="fl66"] .rcard[data-pid="demo"]');
    const chip=[...card.querySelectorAll('.filechip')];
    const fin=[...card.querySelectorAll('details.ag-step.final .filelink')];
    const obs=[...card.querySelectorAll('.ag-obs .filelink')];
    const args=[...card.querySelectorAll('.ag-args .filelink')];
    return JSON.stringify({chips:chip.length,chipTitle:(chip[0]||{}).title||'',chipPath:(chip[0]||{}).dataset?chip[0].dataset.filepath:'',
      fin:fin.length,finPath:(fin[0]||{}).dataset?fin[0].dataset.path:'',obs:obs.length,args:args.length,
      detailsOpen:[...card.querySelectorAll('details.ag-step')].map(d=>d.open)})})()`));
  check('fs.write / fs.read 步头各一个「定位」chip', sx.chips === 2 && /写入/.test(sx.chipTitle) && sx.chipPath === FILE, JSON.stringify(sx));
  check('终答里的绝对路径可点击', sx.fin >= 1 && sx.finPath === FILE, JSON.stringify(sx));
  check('观察与参数里的路径也可点击', sx.obs >= 1 && sx.args >= 2, JSON.stringify({ obs: sx.obs, args: sx.args }));
  check('折叠默认态不被打乱', sx.detailsOpen[0] === false && sx.detailsOpen[1] === false, JSON.stringify(sx.detailsOpen));

  // 3) 右键菜单：定位 / 打开 / 复制 / 文件信息（只开菜单，不执行）
  await ev(`(()=>{const d=document.querySelector('.round[data-rid="fl66"] details.ag-step.final');if(d)d.open=true;return true})()`);
  await ev(`(()=>{const el=document.querySelector('.round[data-rid="fl66"] details.ag-step.final .filelink');el.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:260,clientY:260}));return true})()`);
  await sleep(250);
  const menu = JSON.parse(await ev(`(()=>{const m=document.getElementById('ctxMenu');return JSON.stringify({hidden:m.hidden,labels:[...m.querySelectorAll('.ctx-label')].map(x=>x.textContent)})})()`));
  check('右键菜单含定位/打开/复制/文件信息', menu.hidden === false && menu.labels.some((t) => /资源管理器/.test(t)) && menu.labels.some((t) => /默认应用/.test(t)) && menu.labels.some((t) => /复制路径/.test(t)) && menu.labels.some((t) => /文件信息/.test(t)), JSON.stringify(menu));
  await ev(`(()=>{document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));return true})()`);
  await sleep(150);
  check('点击空白关闭菜单', (await ev(`document.getElementById('ctxMenu').hidden`)) === true);

  // 4) 主进程只读 IPC：相对路径按工作区解析；不存在报错；可执行文件拒绝“打开”
  //    默认工作区 = 应用目录的上级（main.js: path.resolve(__dirname,'..')），据此构造相对路径
  const REL = path.relative(path.dirname(ROOT), path.join(ROOT, 'package.json')).replace(/\\/g, '/');
  const EXE = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe').replace(/\\/g, '/');
  const info = JSON.parse(await ev(`window.polychat.localPath.info(${JSON.stringify(REL)}).then(r=>JSON.stringify(r))`));
  check('文件信息：相对路径按工作区解析', info.ok === true && info.dir === false && info.size > 0 && /package\.json$/i.test(info.path), JSON.stringify({ ...info, path: info.path }));
  const miss = JSON.parse(await ev(`window.polychat.localPath.info('C:/no/such/file_zz66.txt').then(r=>JSON.stringify(r))`));
  check('不存在路径返回错误', miss.ok === false && /不存在/.test(miss.error || ''), JSON.stringify(miss));
  const exe = JSON.parse(await ev(`window.polychat.localPath.open(${JSON.stringify(EXE)}).then(r=>JSON.stringify(r))`));
  check('可执行文件禁止“打开”，仅允许定位', exe.ok === false && /不允许启动/.test(exe.error || ''), JSON.stringify(exe));
  check('本地路径 API 只读（无写入通道）', (await ev(`typeof window.polychat.localPath.write === 'undefined' && typeof window.polychat.localPath.remove === 'undefined'`)) === true);

  // 清理 mock
  await ev(`(()=>{const h=window.PolyChatDebug.getHistory();const i=h.findIndex(x=>x.id==='fl66');if(i>=0)h.splice(i,1);const round=document.querySelector('.round[data-rid="fl66"]');if(round)round.remove();const d=document.getElementById('tmp-fl');if(d)d.remove();return true})()`);
  check('清理 mock 轮次', await ev(`!document.querySelector('.round[data-rid="fl66"]') && !document.getElementById('tmp-fl')`));
  check('全程无控制台异常', errs.length === 0, errs.slice(0, 2).join(' | '));
  console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
} catch (e) {
  console.log('ERROR | ' + (e && e.message));
  fail++;
  console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
} finally {
  try { ws && ws.close(); } catch (_) {}
  killTree();
  await sleep(500);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}
