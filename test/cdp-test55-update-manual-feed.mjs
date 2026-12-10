// 套件 55（在线更新 · 手动源）：用户版/开发版都显示自定义源；开发版只检查版本不下载；
// 更新源地址只存在于输入框/主进程，不写进说明文案。使用本地临时 feed，不访问真实更新地址。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => { for (let i = 0; ; i++) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (!r.exceptionDetails) return r.result.value; if (i >= tries - 1) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); await sleep(500); } };
const waitFor = async (expr, ms = 8000, step = 250) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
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

const feed = http.createServer((req, res) => {
  if (req.url.split('?')[0] !== '/latest.yml') { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': 'text/yaml' });
  res.end("version: 9.9.9\nfiles:\n  - url: polychat-setup-9.9.9.exe\n    sha512: dGVzdA==\n    size: 1\npath: polychat-setup-9.9.9.exe\nsha512: dGVzdA==\nreleaseDate: '2026-12-10T00:00:00.000Z'\n");
});
await new Promise((r) => feed.listen(0, '127.0.0.1', r));
const feedUrl = 'http://127.0.0.1:' + feed.address().port;
console.log('local feed', feedUrl);

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(4500);
await waitFor(`!!window.PolyChatDebug`, 20000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-55-backup.json'), JSON.stringify(S));

await ev(`store.set('updateFeed','');store.set('acctMode','user');true`);
await ev(`document.querySelector('#aboutBtn').click();true`); await sleep(700);
const userAbout = JSON.parse(await ev(`(()=>{const row=document.querySelector('#aboutFeedRow'),inp=document.querySelector('#aboutFeed'),note=document.querySelector('#aboutUpdateNote');return JSON.stringify({open:!document.querySelector('#aboutScrim').hidden,rowHidden:row.hidden,input:inp.value,ph:inp.placeholder,note:note.textContent,dataHidden:document.querySelector('#aboutDataRow').hidden})})()`));
check('用户版显示自定义更新源且默认不暴露地址', userAbout.open && !userAbout.rowHidden && userAbout.input === '' && !/^https?:\/\//i.test(userAbout.ph) && !/^https?:\/\//i.test(userAbout.note) && userAbout.dataHidden, JSON.stringify(userAbout));

await ev(`document.querySelector('#aboutFeed').value=${JSON.stringify(feedUrl)};document.querySelector('#aboutFeed').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#aboutCheckUpdate').click();true`);
const got = await waitFor(`(async()=>{const s=await window.polychat.updateStatus();return s.status==='available'&&s.available&&s.available.version==='9.9.9'})()`, 10000);
await sleep(300);
const after = JSON.parse(await ev(`(()=>{const note=document.querySelector('#aboutUpdateNote'),dl=document.querySelector('#aboutDownloadUpdate');const st=window.polychat.updateStatus();return JSON.stringify({got:${got},note:note.textContent,dlHidden:dl.hidden,stored:store.get('updateFeed',''),clearHidden:document.querySelector('#aboutFeedClear').hidden})})()`));
check('源码运行手动源可检查到新版本且说明不暴露地址', after.got && /9\.9\.9/.test(after.note) && /源码运行仅检查/.test(after.note) && !/127\.0\.0\.1|https?:\/\//i.test(after.note) && after.dlHidden && after.stored === feedUrl && !after.clearHidden, JSON.stringify(after));

await ev(`accountLinked=true;store.set('acctMode','dev');document.querySelector('#aboutClose').click();document.querySelector('#aboutBtn').click();true`); await sleep(650);
const devAbout = JSON.parse(await ev(`(()=>{const row=document.querySelector('#aboutFeedRow'),inp=document.querySelector('#aboutFeed');return JSON.stringify({open:!document.querySelector('#aboutScrim').hidden,rowHidden:row.hidden,dataHidden:document.querySelector('#aboutDataRow').hidden,input:inp.value,ph:inp.placeholder})})()`));
check('开发版同样显示可编辑的自定义更新源', devAbout.open && !devAbout.rowHidden && !devAbout.dataHidden && devAbout.input === feedUrl && !/^https?:\/\//i.test(devAbout.ph), JSON.stringify(devAbout));

await ev(`document.querySelector('#aboutFeedClear').click();true`); await sleep(300);
const cleared = JSON.parse(await ev(`(()=>JSON.stringify({stored:store.get('updateFeed',''),input:document.querySelector('#aboutFeed').value,clearHidden:document.querySelector('#aboutFeedClear').hidden}))()`));
check('清除自定义源后回到内置/默认源，不残留地址', cleared.stored === '' && cleared.input === '' && cleared.clearHidden, JSON.stringify(cleared));

const blank = JSON.parse(await ev(`(async()=>{const r=await window.polychat.updateCheck();return JSON.stringify({ok:r.ok,error:r.error||'',status:r.state&&r.state.status})})()`));
check('源码运行留空不使用隐藏默认源并给出明确提示', blank.ok === false && /源码运行|未设置更新源/.test(blank.error) && blank.status === 'error', JSON.stringify(blank));

await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await send('Page.reload', { ignoreCache: true }); await sleep(3500);
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
feed.close();
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);
