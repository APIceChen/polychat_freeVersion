// 套件 67（供给执行层）：messages 保真（system/历史）、缓存按完整 messages、/v1/models 元数据、
// tools 头、真流式首 token、客户端 abort、跨站并发（注入第二个本地演示站 demo2）、单站串行、
// 站点会话上下文：连续对话复用只发增量 / 无关调用新建 / 超字数隔断 / 人工插队隔断；
// 031：显式会话头、assistant 改写、用户话术分叉、acked gap、提示词截断、超时部分返回、
//      trace JSONL/异常快照/脱敏、治理面板上下文指标。
// 安全约束：只用本地演示站点；不访问真实站点；trace 写到 test/.tmp-67-traces 并在结束时清理。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const PORT = Number(process.env.CDP_PORT || 9353);
const PROFILE = path.resolve('test/.tmp-67');
const TRACE_DIR = path.resolve('test/.tmp-67-traces');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child = null, ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (m, p = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (x) => x.error ? rej(new Error(JSON.stringify(x.error))) : res(x.result)); ws.send(JSON.stringify({ id, method: m, params: p })); });
const ev = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(e.slice(0, 80) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 240)); return r.result.value; };
const tryEval = async (e) => { try { return await ev(e); } catch (_) { return undefined; } };
const waitFor = async (expr, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await tryEval(expr)) return true; await sleep(300); } return false; };
function killTree() {
  try { if (child && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) {}
  try { const out = spawnSync('netstat', ['-ano'], { encoding: 'utf8' }).stdout || ''; const line = out.split('\n').find((l) => l.includes('127.0.0.1:' + PORT) && l.includes('LISTENING')); if (line) { const pid = line.trim().split(/\s+/).pop(); if (pid && pid !== '0') spawnSync('taskkill', ['/PID', pid, '/T', '/F'], { stdio: 'ignore' }); } } catch (_) {}
}
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
// 035 P1：供给/聚合走隐藏 Agent webview（#agentWebviewHost），捕获与注入都针对它，而非用户可见站点。
const guest = (pid, js) => `(()=>{const wv=document.querySelector('#agentWebviewHost webview');if(!wv)return Promise.resolve(false);return wv.executeJavaScript(${JSON.stringify(js)})})()`;
// 供给会为每次新会话重载站点页，webview 内的监听器会丢：挂 dom-ready 重装，确保重置后仍能抓到本次输入。
const CAP_JS = `(()=>{const i=document.querySelector('#chat-input');if(!i)return false;if(!window.__capOn){window.__capOn=true;window.__lastInput='';i.addEventListener('input',(e)=>{window.__lastInput=e.target.value;});}return true})()`;
// Agent webview 首次供给时才创建：用 MutationObserver 捕获插入并挂钩，保证第一次请求也能抓到。
const HOOK_JS = (js, flag) => `(()=>{
  const inject=(wv)=>{wv.addEventListener('dom-ready',()=>{wv.executeJavaScript(${JSON.stringify(js)}).catch(()=>{})});};
  if(!window['__obs_${flag}']){
    window['__obs_${flag}']=true;
    const hook=()=>{const wv=document.querySelector('#agentWebviewHost webview');if(!wv||wv['__${flag}Hooked'])return;wv['__${flag}Hooked']=true;inject(wv);};
    new MutationObserver(hook).observe(document.body,{childList:true,subtree:true});
    hook();
  }
  return true;
})()`;
const capInstall = (pid) => ev(HOOK_JS(CAP_JS, 'cap'));
const capLast = async (pid) => {
  for (let i = 0; i < 12; i++) {
    try { const v = await ev(guest(pid, `window.__lastInput||''`)); if (v) return v; } catch (_) {}
    await sleep(250);
  }
  return '';
};
// 截断演练：把演示站 40ms 的流式计时器放慢 10 倍（挂 dom-ready，供给重置后仍生效）
const SLOW_JS = `(()=>{if(!window.__slowOn){window.__slowOn=true;const si=window.setInterval;window.setInterval=(fn,ms)=>si(fn,ms===40?400:ms);}return true})()`;
const slowInstall = (pid) => ev(HOOK_JS(SLOW_JS, 'slow'));

async function connectPage() {
  let page = null;
  for (let i = 0; i < 40 && !page; i++) { try { const t = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {} if (!page) await sleep(500); }
  if (!page) throw new Error('找不到 PolyChat 页面 target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
  await send('Runtime.enable'); await send('Page.enable');
}

try {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  fs.mkdirSync(PROFILE, { recursive: true });
  fs.rmSync(TRACE_DIR, { recursive: true, force: true });
  child = spawn(ELECTRON, ['.', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + PORT], { cwd: ROOT, stdio: 'ignore', env: Object.assign({}, process.env, { POLYCHAT_SUPPLY_TRACE_DIR: TRACE_DIR }) });
  await connectPage();
  check('实例启动', await waitFor(`!!window.PolyChatDebug && typeof supplyPromptOf === 'function'`));
  await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));location.reload();true`).catch(() => {});
  await sleep(5000); try { ws.close(); } catch (_) {}
  await connectPage();
  await waitFor(`!!window.PolyChatDebug`, 20000);

  await ev(`(()=>{const p=PROVIDERS.find(x=>x.id==='demo');connect(p);return true})()`);
  check('演示站点就绪', await waitFor(`window.PolyChatDebug.getRT().demo.state==='ready'`, 30000));
  check('演示站输入捕获已安装', await capInstall('demo'));

  // 开启供给
  await ev(`window.polychat.mcpSupply(true)`);
  check('供给端点启动', await waitFor(`window.polychat.mcpStatus().then(s=>s.running&&s.port>0)`, 15000));
  const st = JSON.parse(await ev(`window.polychat.mcpStatus().then(s=>JSON.stringify(s))`));
  const H = { Authorization: 'Bearer ' + st.token, 'Content-Type': 'application/json' };
  const post = async (body, opts = {}) => {
    const t0 = Date.now();
    const r = await fetch('http://127.0.0.1:' + st.port + '/v1/chat/completions', { method: 'POST', headers: Object.assign({}, H, opts.headers || {}), body: JSON.stringify(body), signal: opts.signal });
    const firstAt = Date.now() - t0;
    const text = await r.text();
    return { status: r.status, headers: Object.fromEntries(r.headers.entries()), text, firstAt, total: Date.now() - t0 };
  };
  const comp = async (messages, extra, headers) => {
    const r = await post({ model: 'polychat-web', messages, ...(extra || {}) }, { headers });
    let json = null; try { json = JSON.parse(r.text); } catch (_) {}
    return { ...r, json };
  };
  const textOf = (r) => ((r.json || {}).choices || [{}])[0].message ? r.json.choices[0].message.content : '';

  // A. messages 保真
  const tag = 'SYS-' + Date.now();
  const cur = 'CUR-' + Date.now();
  const ctxMsgs = [{ role: 'system', content: tag + ' 你是测试助手' }, { role: 'user', content: '历史问题' }, { role: 'assistant', content: '历史回答 HIST-MARK' }, { role: 'user', content: cur }];
  const a1 = await comp(ctxMsgs);
  const sent1 = await capLast('demo');
  check('system 与历史进入网页提示词', a1.status === 200 && sent1.includes(tag) && sent1.includes('HIST-MARK') && sent1.includes(cur), JSON.stringify({ st: a1.status, sys: sent1.includes(tag), hist: sent1.includes('HIST-MARK'), cur: sent1.includes(cur) }));

  // A1b. 同一客户端会话延续：复用站点会话，只发新 user（不重复注入历史）
  const cont1 = '续问-' + Date.now();
  const a1b = await comp([...ctxMsgs, { role: 'assistant', content: textOf(a1) }, { role: 'user', content: cont1 }]);
  const sent1b = await capLast('demo');
  check('连续对话 → 复用网页会话且只发增量', a1b.status === 200 && a1b.headers['x-polychat-context'] === 'reuse' && a1b.headers['x-polychat-session-source'] === 'genesis' && !!a1b.headers['x-polychat-session'] && sent1b.trim() === cont1, JSON.stringify({ ctx: a1b.headers['x-polychat-context'], src: a1b.headers['x-polychat-session-source'], sent: sent1b.slice(0, 40) }));
  const cont2 = '再续-' + Date.now();
  const a1c = await comp([...ctxMsgs, { role: 'assistant', content: textOf(a1) }, { role: 'user', content: cont1 }, { role: 'assistant', content: textOf(a1b) }, { role: 'user', content: cont2 }]);
  const sent1c = await capLast('demo');
  check('多轮延续仍复用（第二轮增量）', a1c.status === 200 && a1c.headers['x-polychat-context'] === 'reuse' && sent1c.trim() === cont2, JSON.stringify({ ctx: a1c.headers['x-polychat-context'], sent: sent1c.slice(0, 40) }));

  // A1d. 无关新会话（system 不同、历史不连续）→ 新建网页会话并带完整上下文
  const newSys = 'SYS-NEW-' + Date.now();
  const a1d = await comp([{ role: 'system', content: newSys }, { role: 'user', content: '全新问题 ' + Date.now() }]);
  const sent1d = await capLast('demo');
  check('无关调用 → 新建网页会话（不串旧上下文）', a1d.status === 200 && a1d.headers['x-polychat-context'] === 'fresh' && a1d.headers['x-polychat-session-source'] === 'new' && sent1d.includes(newSys) && !sent1d.includes(cont2), JSON.stringify({ ctx: a1d.headers['x-polychat-context'], src: a1d.headers['x-polychat-session-source'], sys: sent1d.includes(newSys) }));

  const rawTag = 'RAW-' + Date.now();
  const a2 = await comp([{ role: 'user', content: rawTag }]);
  const sent2 = await capLast('demo');
  check('单条 user 原样发送（不做包装）', a2.status === 200 && sent2.trim() === rawTag, JSON.stringify({ sent: sent2.slice(0, 40) }));

  // B. 缓存：整包 messages 哈希
  const bSame = await comp(ctxMsgs);
  check('相同 messages → HIT', bSame.headers['x-polychat-cache'] === 'HIT', bSame.headers['x-polychat-cache']);
  const bSys = tag + ' 另一个系统提示';
  const bDiffMsgs = [{ role: 'system', content: bSys }, { role: 'user', content: cur }];
  const bDiff = await comp(bDiffMsgs);
  const sentB = await capLast('demo');
  check('同最后 user、不同 system → MISS 且提示词不同', bDiff.headers['x-polychat-cache'] === 'MISS' && sentB.includes('另一个系统提示') && !sentB.includes('HIST-MARK'), JSON.stringify({ c: bDiff.headers['x-polychat-cache'], sys: sentB.includes('另一个系统提示') }));

  // B1. 同一 system 下延续 → 复用
  const bCont = 'B续问-' + Date.now();
  const b1 = await comp([...bDiffMsgs, { role: 'assistant', content: textOf(bDiff) }, { role: 'user', content: bCont }]);
  const sentB1 = await capLast('demo');
  check('同 system 延续 → 复用且只发增量', b1.status === 200 && b1.headers['x-polychat-context'] === 'reuse' && sentB1.trim() === bCont, JSON.stringify({ ctx: b1.headers['x-polychat-context'] }));

  // B2. 站点侧累计上下文超过 pc.supplySessionChars → 自动新建会话，重发完整上下文
  await ev(`localStorage.setItem('pc.supplySessionChars','200');true`);
  const b2Msgs = [...bDiffMsgs, { role: 'assistant', content: textOf(bDiff) }, { role: 'user', content: bCont }, { role: 'assistant', content: textOf(b1) }, { role: 'user', content: '超限续问-' + Date.now() }];
  const b2 = await comp(b2Msgs);
  const sentB2 = await capLast('demo');
  await ev(`localStorage.removeItem('pc.supplySessionChars');true`);
  check('上下文超限 → 新建会话并带完整上下文', b2.status === 200 && b2.headers['x-polychat-context'] === 'fresh' && sentB2.includes(bSys), JSON.stringify({ ctx: b2.headers['x-polychat-context'], full: sentB2.includes(bSys) }));

  // B3. 隐藏 Agent 被其他通道（MCP 聚合等）用过 → 下一次供给不复用该站点会话
  await ev(`ART.demo.lastSendTs=Date.now()+5;true`);
  const b3 = await comp([...b2Msgs, { role: 'assistant', content: textOf(b2) }, { role: 'user', content: '人工打断后-' + Date.now() }]);
  const sentB3 = await capLast('demo');
  await ev(`ART.demo.lastSendTs=0;true`);
  check('其他通道用过 Agent 站点 → 新建会话', b3.status === 200 && b3.headers['x-polychat-context'] === 'fresh' && sentB3.includes(bSys), JSON.stringify({ ctx: b3.headers['x-polychat-context'] }));

  // C. models 元数据 + tools 头
  const mr = await fetch('http://127.0.0.1:' + st.port + '/v1/models', { headers: H });
  const mj = await mr.json();
  const md = mj.data[0] || {};
  check('/v1/models 能力与上下文元数据', md.id === 'polychat-web' && md.context_length >= 12000 && md.capabilities && md.capabilities.tools === true && md.capabilities.streaming === true && md.supports_tools === true, JSON.stringify(md));
  const tw = await comp([{ role: 'user', content: '工具头 ' + Date.now() }], { tools: [{ type: 'function', function: { name: 'x', description: 'test', parameters: { type: 'object', properties: {} } } }] });
  check('带 tools 请求 → X-Polychat-Tools: emulated', tw.status === 200 && tw.headers['x-polychat-tools'] === 'emulated', tw.headers['x-polychat-tools']);

  // D. 真流式：首 token 明显早于总时长
  const d0 = await post({ model: 'polychat-web', stream: true, messages: [{ role: 'user', content: '流式时序 ' + Date.now() }] });
  const ft = Number(d0.headers['x-polychat-first-token-ms']);
  check('SSE 真流式：首 token 头有值且早于收尾（context 头可见）', d0.status === 200 && ft > 0 && d0.firstAt < d0.total - 800 && d0.text.includes('[DONE]') && d0.headers['x-polychat-context'] === 'fresh', JSON.stringify({ ft, firstAt: d0.firstAt, total: d0.total, ctx: d0.headers['x-polychat-context'] }));

  // E. abort：客户端断开后下一请求仍成功
  const ac = new AbortController();
  const ab = fetch('http://127.0.0.1:' + st.port + '/v1/chat/completions', { method: 'POST', headers: H, signal: ac.signal, body: JSON.stringify({ model: 'polychat-web', stream: true, messages: [{ role: 'user', content: '中断测试 ' + Date.now() }] }) }).catch(() => null);
  await sleep(2500);
  ac.abort();
  await ab;
  await sleep(2500);
  const abAfter = await comp([{ role: 'user', content: '中断后恢复 ' + Date.now() }]);
  check('abort 后下一次请求成功', abAfter.status === 200 && !!(abAfter.json && abAfter.json.choices), abAfter.status);

  // F. 跨站并发（注入 demo2）
  await ev(`(()=>{const d=PROVIDERS.find(x=>x.id==='demo');if(!PROVIDERS.some(x=>x.id==='demo2')){PROVIDERS.push(Object.assign({},d,{id:'demo2',name:'演示2',short:'演2'}));RT.demo2={wv:null,ready:false,state:'off',busy:false,url:'',lastText:'',failCode:0};joined.add('demo2');connect(PROVIDERS.find(x=>x.id==='demo2'));}return true})()`);
  check('第二演示站就绪', await waitFor(`window.PolyChatDebug.getRT().demo2 && window.PolyChatDebug.getRT().demo2.state==='ready'`, 30000));
  await capInstall('demo2');
  const pA = '并发A-' + Date.now();
  const pB = '并发B-' + Date.now();
  const t0 = Date.now();
  const [rA, rB] = await Promise.all([
    comp([{ role: 'user', content: pA }]),
    comp([{ role: 'user', content: pB }])
  ]);
  const wall = Date.now() - t0;
  const siteA = rA.headers['x-polychat-site'], siteB = rB.headers['x-polychat-site'];
  const txtA = textOf(rA), txtB = textOf(rB);
  check('两路并发：不同站点', rA.status === 200 && rB.status === 200 && siteA && siteB && siteA !== siteB, JSON.stringify({ siteA, siteB, wall }));
  check('并发响应内容不串话', txtA.includes(pA) && !txtA.includes(pB) && txtB.includes(pB) && !txtB.includes(pA), JSON.stringify({ a: txtA.slice(0, 18), b: txtB.slice(0, 18) }));
  console.log('INFO 并发墙钟 ' + wall + 'ms');

  // G. 单站串行
  await ev(`(()=>{joined.delete('demo2');return true})()`);
  const q1 = '串行1-' + Date.now();
  const q2 = '串行2-' + Date.now();
  const g0 = Date.now();
  const [s1, s2] = await Promise.all([
    comp([{ role: 'user', content: q1 }]),
    comp([{ role: 'user', content: q2 }])
  ]);
  const wallS = Date.now() - g0;
  const t1 = textOf(s1), t2 = textOf(s2);
  check('单站两路：双双成功且内容隔离', s1.status === 200 && s2.status === 200 && t1.includes(q1) && !t1.includes(q2) && t2.includes(q2) && !t2.includes(q1), JSON.stringify({ w: wallS }));

  // H. 显式会话身份 / assistant 改写 / 用户分叉 / gap / 截断 / trace 账本
  const sid = 'ps_test_' + Date.now();
  const hSys = 'HSYS-' + Date.now();
  const hU1 = 'HU1-' + Date.now();
  const hU2 = 'HU2-' + Date.now();
  const hMsg1 = [{ role: 'system', content: hSys }, { role: 'user', content: hU1 }];
  const h1 = await comp(hMsg1, null, { 'X-Polychat-Session': sid });
  check('显式会话头被接受并回传', h1.status === 200 && h1.headers['x-polychat-session'] === sid && ['header', 'header_new'].includes(h1.headers['x-polychat-session-source']), JSON.stringify({ sid: h1.headers['x-polychat-session'], src: h1.headers['x-polychat-session-source'] }));
  const hMsg2 = [...hMsg1, { role: 'assistant', content: textOf(h1) + ' [客户端改写]' }, { role: 'user', content: hU2 }];
  const h2 = await comp(hMsg2, null, { 'X-Polychat-Session': sid });
  check('assistant 内容被改写仍按用户话术复用', h2.status === 200 && h2.headers['x-polychat-context'] === 'reuse' && h2.headers['x-polychat-session'] === sid, JSON.stringify({ ctx: h2.headers['x-polychat-context'], sid: h2.headers['x-polychat-session'] }));
  check('非流式响应回传站点会话 ID', !!(h2.headers['x-polychat-web-session'] && ['url', 'synthetic'].includes(h2.headers['x-polychat-web-session-source'])), JSON.stringify({ cid: h2.headers['x-polychat-web-session'], src: h2.headers['x-polychat-web-session-source'] }));
  const hU1e = hU1 + '（已编辑）';
  const hMsg3 = [{ role: 'system', content: hSys }, { role: 'user', content: hU1e }, { role: 'assistant', content: textOf(h1) }, { role: 'user', content: hU2 }];
  const h3 = await comp(hMsg3, null, { 'X-Polychat-Session': sid });
  const sentH3 = await capLast('demo');
  check('用户话术分叉 → 同 S 新建 Web 会话', h3.status === 200 && h3.headers['x-polychat-context'] === 'fresh' && h3.headers['x-polychat-session'] === sid && sentH3.includes(hSys), JSON.stringify({ ctx: h3.headers['x-polychat-context'], full: sentH3.includes(hSys) }));
  const hU3 = 'HU3-' + Date.now(), hU4 = 'HU4-' + Date.now();
  const hMsg4 = [...hMsg3, { role: 'assistant', content: textOf(h3) }, { role: 'user', content: hU3 }, { role: 'assistant', content: '跳过的缓存轮' }, { role: 'user', content: hU4 }];
  const h4 = await comp(hMsg4, null, { 'X-Polychat-Session': sid });
  check('Web 侧落后多轮（gap）→ 重建', h4.status === 200 && h4.headers['x-polychat-context'] === 'fresh' && h4.headers['x-polychat-session'] === sid, h4.headers['x-polychat-context']);
  const hU5 = 'HU5-' + Date.now();
  const hMsg5 = [...hMsg4, { role: 'assistant', content: textOf(h4) }, { role: 'user', content: hU5 }];
  const h5 = await comp(hMsg5, null, { 'X-Polychat-Session': sid });
  check('gap 重建后继续 → 恢复复用', h5.status === 200 && h5.headers['x-polychat-context'] === 'reuse', h5.headers['x-polychat-context']);

  await ev(`localStorage.setItem('pc.supplyMaxChars','1000');true`);
  const longMsgs = [{ role: 'system', content: 'LSYS-' + Date.now() + ' ' + 'S'.repeat(900) }];
  for (let i = 0; i < 10; i++) longMsgs.push({ role: 'user', content: '长历史用户' + i + '-' + 'U'.repeat(100) }, { role: 'assistant', content: '长历史助手' + i + '-' + 'A'.repeat(100) });
  longMsgs.push({ role: 'user', content: 'LAST-' + Date.now() });
  const ht = await comp(longMsgs);
  await ev(`localStorage.removeItem('pc.supplyMaxChars');true`);
  check('提示词截断 → 响应头可见', ht.status === 200 && ht.headers['x-polychat-prompt-truncated'] === '1', ht.headers['x-polychat-prompt-truncated']);

  const toAsk = 'TIMEOUT-' + Date.now() + ' ' + 'X'.repeat(3000);
  await slowInstall('demo');
  const to = await comp([{ role: 'user', content: toAsk }], { timeout_ms: 15000 });
  check('超时部分返回 → finish_reason=length + 截断头', to.status === 200 && !!(to.json && to.json.choices && to.json.choices[0].finish_reason === 'length') && to.headers['x-polychat-truncated'] === '1', JSON.stringify({ fr: to.json && to.json.choices && to.json.choices[0].finish_reason, tr: to.headers['x-polychat-truncated'] }));

  const traceFiles = fs.existsSync(TRACE_DIR) ? fs.readdirSync(TRACE_DIR).filter((f) => f.endsWith('.jsonl')) : [];
  const rawTrace = traceFiles.map((f) => fs.readFileSync(path.join(TRACE_DIR, f), 'utf8')).join('');
  const traceLines = rawTrace.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
  const recH2 = traceLines.find((r) => r.trace === h2.headers['x-polychat-trace-id']);
  check('trace 账本：会话/决策/cid 可定位', !!recH2 && recH2.thread === sid && recH2.session.source === 'header' && recH2.decision.mode === 'reuse' && recH2.web.acked_after === 2, JSON.stringify(recH2 && { thread: recH2.thread, src: recH2.session.source, mode: recH2.decision.mode, acked: recH2.web.acked_after }));
  check('trace 不含令牌', !rawTrace.includes(st.token));
  const recTrunc = traceLines.find((r) => r.trace === ht.headers['x-polychat-trace-id']);
  check('trace 记录提示词截断', !!recTrunc && recTrunc.req.prompt_truncated === true && recTrunc.req.dropped_messages > 0, JSON.stringify(recTrunc && recTrunc.req));
  check('截断异常快照落盘', fs.existsSync(path.join(TRACE_DIR, 'anomalies', ht.headers['x-polychat-trace-id'] + '.json')));
  const recTo = traceLines.find((r) => r.trace === to.headers['x-polychat-trace-id']);
  check('trace 记录超时部分返回', !!recTo && recTo.run.timeout_partial === true && recTo.flags.includes('timeout_partial') && fs.existsSync(path.join(TRACE_DIR, 'anomalies', to.headers['x-polychat-trace-id'] + '.json')), JSON.stringify(recTo && recTo.run));
  const ctxStats = JSON.parse(await ev(`window.polychat.mcpStatus().then(s=>JSON.stringify((s.supply_stats||{}).ctx||{}))`));
  check('治理指标：ctx 计数与最近 trace 可读', ctxStats.total > 0 && ctxStats.no_header > 0 && Array.isArray(ctxStats.recent) && ctxStats.recent.length > 0, JSON.stringify({ total: ctxStats.total, noHeader: ctxStats.no_header, recent: (ctxStats.recent || []).length }));
  await ev(`document.querySelector('#govBtn').click();true`);
  await sleep(700);
  const govTxt = await ev(`(()=>{const a=document.querySelector('#govCtx');const b=document.querySelector('#govCtxRecent');return (a?a.textContent:'')+' | '+(b?b.textContent:'')+' | '+(b?b.innerHTML:'');})()`);
  check('治理面板显示上下文与最近 trace', /复用|reuse/.test(govTxt) && /tr_/.test(govTxt), govTxt.slice(0, 160));
  await ev(`document.querySelector('#govClose').click();true`);

  // 清理
  await ev(`window.polychat.mcpSupply(false)`).catch(() => {});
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
  try { fs.rmSync(TRACE_DIR, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
}