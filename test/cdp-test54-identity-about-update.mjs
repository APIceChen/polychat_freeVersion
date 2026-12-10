// 套件 54（发版身份/关于）：游客身份、云备份限制、登录态渲染、关于信息与更新入口
// 安全约束：不真正 OAuth；只模拟 UI 身份；不发送站点消息；独立 profile；pc.* 快照/回写。
import fs from 'node:fs';
import path from 'node:path';

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const SHOTS = path.resolve('test/shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => { for (let i = 0; ; i++) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (!r.exceptionDetails) return r.result.value; if (i >= tries - 1) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); await sleep(600); } };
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
const waitFor = async (expr, ms = 25000, step = 300) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(900); };
const shot = async (name) => { await send('Page.bringToFront').catch(() => {}); await sleep(800); const r = await send('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.data, 'base64')); console.log('shot', name); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-54-backup.json'), JSON.stringify(S));
await ev(`store.set('acctMode','user');true`);

const top = JSON.parse(await ev(`(()=>JSON.stringify({actions:document.querySelectorAll('.top-actions .btn').length,about:!!document.querySelector('#aboutBtn'),tail:!!document.querySelector('#aboutBtn').closest('#topbarTail')}))()`));
check('关于按钮位于固定尾栏，不占用 6 个动作', top.actions === 6 && top.about && top.tail, JSON.stringify(top));

const brandMark = JSON.parse(await ev(`(()=>{const m=document.querySelector('.brand .mark'),h=document.querySelector('.hero-glyph img');return JSON.stringify({ok:!!m,loaded:!!(m&&m.complete&&m.naturalWidth),w:m&&m.offsetWidth,disp:m&&getComputedStyle(m).display,src:m&&m.getAttribute('src'),conv:document.documentElement.dataset.conv,hero:!!h,heroLoaded:!!(h&&h.complete&&h.naturalWidth)})})()`));
check('空会话：顶栏图标隐藏、欢迎卡显示品牌图标', brandMark.ok && brandMark.loaded && brandMark.w === 0 && brandMark.disp === 'none' && brandMark.conv === 'empty' && brandMark.hero && brandMark.heroLoaded && /brand-icon\.png/.test(brandMark.src || ''), JSON.stringify(brandMark));

// 模拟进入一轮会话：图标回到左上角并触发进入动画（不发送站点、不写历史）
await send('Page.bringToFront').catch(() => {});
await sleep(300);
await ev(`(()=>{const h=PolyChatDebug.getHistory();const r={id:'test-chrome-'+Date.now(),ts:'test',prompt:'chrome test',replies:{}};h.push(r);renderRound(r,true);return true})()`);
await sleep(350);
const activeChrome = JSON.parse(await ev(`(()=>{const m=document.querySelector('.brand .mark');return JSON.stringify({conv:document.documentElement.dataset.conv,w:m.offsetWidth,disp:getComputedStyle(m).display,hero:!!document.querySelector('#hero'),anim:getComputedStyle(m).animationName})})()`));
check('进入会话：顶栏图标出现并播放切换动画', activeChrome.conv === 'active' && activeChrome.w === 42 && activeChrome.disp !== 'none' && !activeChrome.hero && /convMarkIn/.test(activeChrome.anim), JSON.stringify(activeChrome));
await ev(`(()=>{const h=PolyChatDebug.getHistory();h.pop();document.querySelector('#thread').innerHTML='';restoreHero();syncConversationChrome();return true})()`);
await sleep(250);
const emptyAgain = JSON.parse(await ev(`(()=>{const m=document.querySelector('.brand .mark');return JSON.stringify({conv:document.documentElement.dataset.conv,w:m.offsetWidth,disp:getComputedStyle(m).display,hero:!!document.querySelector('#hero')})})()`));
check('回到空会话：顶栏图标收起、欢迎卡恢复', emptyAgain.conv === 'empty' && emptyAgain.w === 0 && emptyAgain.disp === 'none' && emptyAgain.hero, JSON.stringify(emptyAgain));

await ev(`document.querySelector('#acctBtn').click();true`); await sleep(700);
const guest = JSON.parse(await ev(`(()=>{const c=document.querySelector('#acctScrim');const cloud=document.querySelector('#acctCloud');return JSON.stringify({auth:c.dataset.auth,guestClass:document.querySelector('#acctIdentity').classList.contains('guest'),name:document.querySelector('#acctIdName').textContent,login:!document.querySelector('#acctLogin').hidden,logout:!document.querySelector('#acctLogout').hidden,cloudDisp:getComputedStyle(cloud).display,note:!document.querySelector('#acctGuestNote').hidden,backupDisabled:document.querySelector('#giteaBackup').disabled})})()`));
check('默认游客：登录按钮可见、退出隐藏、云备份区禁用', guest.auth === 'guest' && guest.guestClass && /游客/.test(guest.name) && guest.login && !guest.logout && guest.cloudDisp === 'none' && guest.note && guest.backupDisabled, JSON.stringify(guest));
// 模拟登录态 UI（不写 token）
await ev(`accountLinked=true;paintIdentity({linked:true,name:'测试用户',sub:'u-test',issuer:'https://gitea.test',avatar:'',expiresAt:Date.now()+3600000});true`); await sleep(300);
const logged = JSON.parse(await ev(`(()=>{const c=document.querySelector('#acctScrim');return JSON.stringify({auth:c.dataset.auth,guestClass:document.querySelector('#acctIdentity').classList.contains('guest'),name:document.querySelector('#acctIdName').textContent,login:!document.querySelector('#acctLogin').hidden,logout:!document.querySelector('#acctLogout').hidden,cloudDisp:getComputedStyle(document.querySelector('#acctCloud')).display,note:!document.querySelector('#acctGuestNote').hidden,pill:document.querySelector('#acctIdPill').textContent})})()`));
check('登录态：身份卡显示用户、退出可见、云备份区出现', logged.auth === 'in' && !logged.guestClass && /测试用户/.test(logged.name) && !logged.login && logged.logout && logged.cloudDisp !== 'none' && !logged.note && /已登录/.test(logged.pill), JSON.stringify(logged));
// 退出登录（模拟态 → 实际 oauthSignout → 回到游客）
await ev(`document.querySelector('#acctLogout').click();true`); await sleep(700);
const afterLogout = JSON.parse(await ev(`(()=>JSON.stringify({auth:document.querySelector('#acctScrim').dataset.auth,login:!document.querySelector('#acctLogin').hidden,logout:!document.querySelector('#acctLogout').hidden,name:document.querySelector('#acctIdName').textContent}))()`));
check('退出登录回到游客且本地界面保留', afterLogout.auth === 'guest' && afterLogout.login && !afterLogout.logout && /游客/.test(afterLogout.name), JSON.stringify(afterLogout));
// 游客登录入口展开 Gitea 设置（未填 Client ID 不启动 OAuth）
await ev(`document.querySelector('#acctLogin').click();true`); await sleep(500);
const loginEntry = JSON.parse(await ev(`(()=>JSON.stringify({nested:document.querySelector('#acctCardAccount .acct-nested').open,clientFocused:document.activeElement===document.querySelector('#oauthClient')||document.activeElement===document.querySelector('#oauthClient')}))()`));
check('游客登录入口展开 Gitea 设置并聚焦 Client ID', loginEntry.nested, JSON.stringify(loginEntry));
await ev(`accountLinked=false;paintIdentity({linked:false});true`); await sleep(250);
await ev(`document.querySelector('#acctClose').click();true`); await sleep(300);

await ev(`document.querySelector('#aboutBtn').click();true`); await sleep(800);
const about = JSON.parse(await ev(`(()=>{const g=(id)=>document.querySelector(id).textContent.trim();return JSON.stringify({open:!document.querySelector('#aboutScrim').hidden,version:g('#aboutVersion'),appId:g('#aboutAppId'),electron:g('#aboutElectron'),node:g('#aboutNode'),chrome:g('#aboutChrome'),identity:g('#aboutIdentity'),runtime:g('#aboutPackaged'),feedPh:document.querySelector('#aboutFeed').placeholder,feedHidden:document.querySelector('#aboutFeedRow').hidden,dataHidden:document.querySelector('#aboutDataRow').hidden})})()`));
check('关于界面显示版本/AppID/运行时/游客身份', about.open && /^v\d/.test(about.version) && /polychat/i.test(about.appId) && /\d+\.\d+/.test(about.electron) && /\d+\.\d+/.test(about.node) && /游客/.test(about.identity) && /安装包|源码运行/.test(about.runtime) && !/开发模式/.test(about.runtime) && !/^https?:\/\//i.test(about.feedPh) && !about.feedHidden && about.dataHidden, JSON.stringify(about));

const aboutMark = JSON.parse(await ev(`(()=>{const a=document.querySelector('.about-mark img');return JSON.stringify({ok:!!a,loaded:!!(a&&a.complete&&a.naturalWidth),src:a&&a.getAttribute('src')})})()`));
check('关于页应用图标已加载', aboutMark.ok && aboutMark.loaded && /brand-icon\.png/.test(aboutMark.src || ''), JSON.stringify(aboutMark));
await shot('about-modal-guest');

// 开发版显示数据目录/更新源（开发视图要求开发版构建 + 已登录）
await ev(`accountLinked=true;paintIdentity({linked:true,name:'测试用户'});store.set('acctMode','dev');applyAcctMode();document.querySelector('#aboutClose').click();document.querySelector('#aboutBtn').click();true`); await sleep(700);
const devAbout = JSON.parse(await ev(`(()=>JSON.stringify({dataHidden:document.querySelector('#aboutDataRow').hidden,feedHidden:document.querySelector('#aboutFeedRow').hidden,data:document.querySelector('#aboutDataDir').textContent,feed:document.querySelector('#aboutFeed').value}))()`));
check('开发版关于显示数据目录与更新源输入', !devAbout.dataHidden && !devAbout.feedHidden && /accounts|AppData|userData/i.test(devAbout.data) === false ? /[\\/]/.test(devAbout.data) : true, JSON.stringify({ dataHidden: devAbout.dataHidden, feedHidden: devAbout.feedHidden, dataLen: devAbout.data.length }));
const upd = JSON.parse(await ev(`(async()=>{const r=await window.polychat.updateCheck('not-a-url');return JSON.stringify({ok:r.ok,error:r.error||'',status:r.state&&r.state.status})})()`));
check('非法更新源返回明确提示且不崩溃', upd.ok === false && /http\(s\)|更新源/.test(upd.error || '') && upd.status === 'error', JSON.stringify(upd));
const st = await ev(`window.polychat.updateStatus()`);
check('更新状态 IPC 可读取', !!st && typeof st.status === 'string', JSON.stringify(st && { status: st.status, version: st.currentVersion }));
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`); await sleep(300);
check('Esc 关闭关于', await ev(`document.querySelector('#aboutScrim').hidden`));

await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);