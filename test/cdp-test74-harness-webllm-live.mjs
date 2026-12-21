// 套件 74：真实 WebLLM 指导下的 Harness 循环实测（显式 opt-in，不进默认离线回归）。
// 用法：POLYCHAT_LIVE_WEBLLM=1 node test/cdp-test74-harness-webllm-live.mjs
//   前置：本机运行带 --remote-debugging-port 的 PolyChat 开发实例（默认 9222）且目标站点已登录。
//   可选环境变量：CDP_PORT=9222、LIVE_SITES=doubao,deepseek、LIVE_CASES=answer-table,tool-guide,search-table,agent-tool。
// 安全约束：先快照 pc.*，结束后原样写回并 reload 校验；每个用例先在站点开新对话（newSession），不覆盖旧会话；
//           只做只读工具（fs.list/fs.read），不触发写入/执行批准；站点侧新建的对话记录会保留（需在站点手动清理）。
import fs from 'node:fs';
import path from 'node:path';

if (process.env.POLYCHAT_LIVE_WEBLLM !== '1') {
  console.log('SKIP | 真实 WebLLM 实测需显式开启：POLYCHAT_LIVE_WEBLLM=1');
  process.exit(0);
}

const PORT = Number(process.env.CDP_PORT || 9222);
const SITES = (process.env.LIVE_SITES || 'doubao,deepseek').split(',').map((s) => s.trim()).filter(Boolean);
const CASES = new Set((process.env.LIVE_CASES || 'answer-table,tool-guide,search-table,agent-tool').split(',').map((s) => s.trim()).filter(Boolean));
const WAIT_MS = Number(process.env.LIVE_WAIT_MS || 240000);
const SHOTS = path.resolve('test/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => {
  for (let i = 0; ; i++) {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (!r.exceptionDetails) return r.result.value;
    if (i >= tries - 1) throw new Error(expr.slice(0, 80) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 320));
    await sleep(700);
  }
};
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 25 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {}
    if (!page) await sleep(700);
  }
  if (!page) throw new Error('找不到 PolyChat 页面 target（端口 ' + PORT + '）');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onclose = () => { const ps = [...pending.values()]; pending.clear(); ps.forEach((fn) => fn({ error: { message: 'WS_CLOSED' } })); };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 1200)); };
  await send('Runtime.enable'); await send('Page.enable');
}
const shot = async (n) => { try { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')); } catch (_) {} };
const waitFor = async (expr, ms = 30000, step = 800) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev('location.reload(); true').catch(() => {}), sleep(4000)]); await sleep(4000); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getRT === 'function'`, 25000); await sleep(1000); };
let pass = 0, fail = 0, skipped = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + (typeof x === 'string' ? x : JSON.stringify(x)) : '')); };

const lastRound = `(()=>{const h=window.PolyChatDebug.getHistory();return h[h.length-1]})()`;
const roundExpr = (site) => `(()=>{const r=${lastRound};const x=(r&&r.replies&&r.replies[${JSON.stringify(site)}])||{};const s=(r&&r.hx&&r.hx[${JSON.stringify(site)}])||[];return JSON.stringify({prompt:r&&r.prompt,status:x.status,error:x.error||'',source:x.source||'',finishSignal:x.finishSignal||'',complete:x.complete,cutKind:x.cutKind||'',thinkLen:(x.thinkText||'').length,body:x.text||'',answer:x.answerText||'',steps:s.map(v=>({k:v.k,tool:v.tool,perm:v.perm,ok:v.obs?!!v.obs.ok:undefined,text:v.text||'',say:v.say||'',thought:v.thought||'',source:v.source||'',finishSignal:v.finishSignal||'',complete:v.complete,fed:v.fed}))})})()`;

async function waitSiteReady(site, ms = 45000) {
  return waitFor(`(()=>{const rt=window.PolyChatDebug.getRT()[${JSON.stringify(site)}];return !!(rt&&rt.wv&&rt.ready)})()`, ms, 1000);
}
async function openFreshChat(site) {
  if (!await waitSiteReady(site)) { console.log('SKIP | ' + site + ' 未连接/未就绪（请确认已登录并已连接该站点）'); skipped++; return false; }
  await waitFor(`(()=>{const rt=window.PolyChatDebug.getRT()[${JSON.stringify(site)}];return !!(rt&&!rt.busy)})()`, 20000, 500);
  const r = await ev(`(()=>{try{const rt=window.PolyChatDebug.getRT()[${JSON.stringify(site)}];if(!rt||!rt.wv)return 'NO_WV';const p=PROVIDERS.find(x=>x.id===${JSON.stringify(site)});if(typeof newSession!=='function')return 'NO_FN';return newSession(p,true)?'OK':'BUSY';}catch(e){return 'ERR:'+e.message}})()`);
  if (r !== 'OK') { console.log('SKIP | ' + site + ' 无法开启新对话：' + r); skipped++; return false; }
  await sleep(1500);
  const ok = await waitFor(`(()=>{const rt=window.PolyChatDebug.getRT()[${JSON.stringify(site)}];return !!(rt&&rt.wv&&rt.ready&&rt.state!=='loading')})()`, 45000, 800);
  if (!ok) { console.log('ERROR | ' + site + ' 新对话未就绪'); return false; }
  await sleep(800);
  return true;
}

async function runAggregate(site, prompt, timeoutMs) {
  await waitFor(`(()=>{const D=window.PolyChatDebug;return !D.isBusy()&&D.getHxActive().length===0})()`, 30000, 600);
  await ev(`window.PolyChatDebug.sendPrompt(${JSON.stringify(prompt)}, [], [${JSON.stringify(site)}]); true`);
  const idle = `(()=>{const r=${lastRound};if(!r||r.prompt!==${JSON.stringify(prompt)})return false;const x=r.replies&&r.replies[${JSON.stringify(site)}];if(!x||x.status==='streaming'||x.status==='pending')return false;const s=(r.hx&&r.hx[${JSON.stringify(site)}])||[];const l=s[s.length-1];return !!l&&['final','cap','stop','plain','error'].indexOf(l.k)>=0&&window.PolyChatDebug.getHxActive().length===0&&!window.PolyChatDebug.isBusy()})()`;
  const done = await waitFor(idle, timeoutMs, 1500);
  const data = JSON.parse(await ev(roundExpr(site)));
  data.done = done;
  return data;
}

let snap = null;
try {
  await connectCDP();
  await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getRT === 'function'`, 25000);
  snap = JSON.parse(await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return JSON.stringify(o)})()`));
  fs.writeFileSync(path.resolve('test/.pre-74-live-backup.json'), JSON.stringify(snap));
  // 基线归一：只连待测站点、开启 Harness、关闭共享上下文与记忆注入、网页协议大脑
  await ev(`(()=>{const s=JSON.parse(localStorage.getItem('pc.settings')||'{}');s.hx=true;s.ctx=false;localStorage.setItem('pc.settings',JSON.stringify(s));localStorage.setItem('pc.memAuto','false');localStorage.setItem('pc.joined',JSON.stringify(${JSON.stringify(SITES)}));localStorage.setItem('pc.focused',${JSON.stringify(SITES[0])});localStorage.removeItem('pc.brain');return true})()`);
  await reload();
  await ev(`(()=>{const h=document.querySelector('#hxToggle');if(h&&!h.checked)h.click();const c=document.querySelector('#ctxToggle');if(c&&c.checked)c.click();const m=document.querySelector('#memToggle');if(m&&m.checked)m.click();const t=document.querySelector('#timeoutSel');if(t)t.value='180';return true})()`);
  await sleep(600);

  for (const site of SITES) {
    const live = await waitSiteReady(site, 45000);
    if (!live) { check(site + ' 已连接就绪', false, '站点未就绪，跳过该站点实测'); skipped++; continue; }
    check(site + ' 已连接就绪', true);

    if (CASES.has('answer-table')) {
      const prompt = '请直接回答，不要调用任何工具：用一张两列表格比较 LLM 与 JEPA，并分别用一句话说明核心差异（150 字以内）。';
      if (await openFreshChat(site)) {
        const d = await runAggregate(site, prompt, WAIT_MS);
        const steps = d.steps || [];
        const fin = steps[steps.length - 1] || {};
        const repairs = steps.filter((s) => s.k === 'repair');
        const tools = steps.filter((s) => s.tool);
        const body = String(d.body || '');
        console.log('[' + site + '/answer-table] status=' + d.status + ' steps=' + steps.map((s) => s.tool || s.k).join(',') + ' source=' + d.source + ' complete=' + d.complete + ' len=' + body.length);
        check(site + ' 直答：收敛为终答（final 收尾、无截断/上限）', d.done && d.status === 'done' && fin.k === 'final', JSON.stringify({ status: d.status, ks: steps.map((s) => s.tool || s.k), err: d.error }));
        check(site + ' 直答：未调用任何工具', tools.length === 0, tools.map((s) => s.tool).join(','));
        check(site + ' 直答：输出含管道表', /^\s*\|.+\|\s*$/m.test(body) && /\|\s*:?-{2,}/.test(body), body.slice(0, 180));
        check(site + ' 直答：无 [[FINAL]]/协议提示词/思考前缀泄漏', !/\[\[FINAL\]\]/.test(body) && !/\[\[POLYCHAT-AGENT\]\]/.test(body) && !/【第一步】/.test(body) && !/^(已思考|Thinking|搜索到)/.test(body.trim()), body.slice(0, 120));
        check(site + ' 直答：统一回复契约字段完整', ['sse', 'dom'].includes(fin.source) && typeof fin.complete === 'boolean' && !!fin.finishSignal && fin.source === d.source && fin.complete === d.complete, JSON.stringify({ fin: { k: fin.k, source: fin.source, complete: fin.complete, finish: fin.finishSignal }, reply: { source: d.source, complete: d.complete } }));
        check(site + ' 直答：未因协议格式反复重试（repair ≤ 1）', repairs.length <= 1, 'repairs=' + repairs.length + ' ' + JSON.stringify(repairs.map((r) => (r.text || '').slice(0, 80))));
        await shot('122-live-' + site + '-answer');
      }
    }

    if (CASES.has('tool-guide')) {
      const prompt = '必须使用本机工具完成：先调用 fs.list 查看工作区顶层，再调用 fs.read 读取 polychat/package.json，然后用一句话告诉我项目名和版本号。只读工具无需批准，不要请求批准，不要修改任何文件。';
      if (await openFreshChat(site)) {
        const d = await runAggregate(site, prompt, WAIT_MS);
        const steps = d.steps || [];
        const tools = steps.filter((s) => s.tool);
        const names = tools.map((s) => s.tool);
        const fin = steps[steps.length - 1] || {};
        const body = String(d.body || '');
        console.log('[' + site + '/tool-guide] status=' + d.status + ' steps=' + steps.map((s) => s.tool || s.k).join(',') + ' perms=' + tools.map((s) => s.perm).join(',') + ' body=' + body.slice(0, 140));
        check(site + ' 工具引导：调用 fs.list 与 fs.read', names.includes('fs.list') && names.includes('fs.read'), names.join(','));
        check(site + ' 工具引导：只读工具自动批准且观察成功', tools.length >= 2 && tools.every((s) => s.perm === 'auto' && s.ok === true), JSON.stringify(tools.map((s) => ({ t: s.tool, p: s.perm, ok: s.ok }))));
        check(site + ' 工具引导：终答给出项目名与版本', d.done && d.status === 'done' && fin.k === 'final' && /polychat/i.test(body) && /1\.0\.2/.test(body), body.slice(0, 180));
        check(site + ' 工具引导：无写入/执行步骤', !steps.some((s) => s.tool === 'fs.write' || s.tool === 'shell.exec'), steps.filter((s) => s.tool).map((s) => s.tool).join(','));
        check(site + ' 工具引导：工具步带统一契约与喂入账目', tools.every((s) => ['sse', 'dom'].includes(s.source) && typeof s.complete === 'boolean' && typeof s.fed === 'number' && s.fed > 0), JSON.stringify(tools.map((s) => ({ tool: s.tool, src: s.source, complete: s.complete, fed: s.fed }))));
        await shot('123-live-' + site + '-tool');
      }
    }

    if (CASES.has('search-table') && site === 'deepseek') {
      const prompt = '请搜索并梳理 2026 年 AGI 领域的主要进展与争议，用一张两列表格列出「方向 / 代表观点」，控制在 350 字以内。';
      if (await openFreshChat(site)) {
        const d = await runAggregate(site, prompt, Math.max(WAIT_MS, 300000));
        const steps = d.steps || [];
        const fin = steps[steps.length - 1] || {};
        const body = String(d.body || '');
        console.log('[deepseek/search-table] status=' + d.status + ' steps=' + steps.map((s) => s.tool || s.k).join(',') + ' source=' + d.source + ' complete=' + d.complete + ' thinkLen=' + d.thinkLen + ' len=' + body.length);
        check('deepseek 搜索长答：收敛为终答', d.done && d.status === 'done' && fin.k === 'final', JSON.stringify({ status: d.status, ks: steps.map((s) => s.tool || s.k), err: d.error }));
        check('deepseek 搜索长答：正文不含思考/搜索过程前缀', !/^(已思考|深度思考|正在搜索|搜索到|Thinking)/.test(body.trim()) && !body.includes('搜索到 27 个网页'), body.slice(0, 140));
        check('deepseek 搜索长答：含管道表', /^\s*\|.+\|\s*$/m.test(body) && /\|\s*:?-{2,}/.test(body), body.slice(0, 180));
        check('deepseek 搜索长答：回复契约标记完成且与步骤一致', d.complete === true && ['sse', 'dom'].includes(d.source) && fin.source === d.source && fin.complete === d.complete, JSON.stringify({ source: d.source, complete: d.complete, finish: d.finishSignal, stepSource: fin.source }));
        await shot('124-live-deepseek-search');
      }
    }

    if (CASES.has('agent-tool')) {
      const prompt = '必须使用本机工具：先调用 fs.list 查看工作区顶层，然后用一句话告诉我你在顶层看到的一个条目。只读工具无需批准，不要请求批准。';
      if (await openFreshChat(site)) {
        await ev(`(()=>{
          const b=document.getElementById('agBrain'); if(b){b.value=${JSON.stringify(site)};b.dispatchEvent(new Event('change',{bubbles:true}));}
          const t=document.getElementById('agTimeout'); if(t){t.value='180';t.dispatchEvent(new Event('change',{bubbles:true}));}
          const m=document.getElementById('agMode'); if(m){m.value='auto';m.dispatchEvent(new Event('change',{bubbles:true}));}
          const ar=document.getElementById('agAutoRead'); if(ar&&!ar.checked)ar.click();
          const env=document.getElementById('agEnv'); if(env&&env.checked)env.click();
          const mem=document.getElementById('agMem'); if(mem&&mem.checked)mem.click();
          document.querySelector('.tab[data-tab="agent"]').click();
          const g=document.getElementById('agGoal'); g.value=${JSON.stringify(prompt)}; g.dispatchEvent(new Event('input',{bubbles:true}));
          return true;
        })()`);
        await sleep(500);
        const prevRunId = await ev(`(()=>{const r=window.PolyChatDebug.getAgentRuns()[0];return r?r.id:''})()`);
        await ev(`document.getElementById('agRun').click(); true`);
        const done = await waitFor(`(()=>{const r=window.PolyChatDebug.getAgentRuns()[0];return !!r&&r.goal===${JSON.stringify(prompt)}&&r.id!==${JSON.stringify(prevRunId)}&&r.status!=='running'})()`, Math.max(WAIT_MS, 300000), 1500);
        const run = JSON.parse(await ev(`(()=>{const r=window.PolyChatDebug.getAgentRuns()[0];if(!r)return JSON.stringify({});return JSON.stringify({id:r.id,goal:r.goal,status:r.status,brain:r.brain,steps:(r.steps||[]).map(s=>({k:s.k,tool:s.tool,perm:s.perm,ok:s.obs?!!s.obs.ok:undefined,text:s.text||'',source:s.source||'',finishSignal:s.finishSignal||'',complete:s.complete,fed:s.fed}))})})()`));
        const steps = run.steps || [];
        const tools = steps.filter((s) => s.tool);
        const fin = steps.find((s) => s.k === 'final') || {};
        console.log('[' + site + '/agent-tool] status=' + run.status + ' steps=' + steps.map((s) => s.tool || s.k).join(',') + ' brain=' + run.brain);
        check(site + ' Agent：真实 WebLLM 驱动循环收敛终答', done && run.status === 'done' && !!fin.text, JSON.stringify({ status: run.status, ks: steps.map((s) => s.tool || s.k) }));
        check(site + ' Agent：调用 fs.list 且只读自动批准', tools.some((s) => s.tool === 'fs.list' && s.perm === 'auto' && s.ok === true), JSON.stringify(tools.map((s) => ({ t: s.tool, p: s.perm, ok: s.ok }))));
        check(site + ' Agent：步骤与聚合同 schema（source/complete/fed）', tools.length > 0 && tools.every((s) => ['sse', 'dom'].includes(s.source) && typeof s.complete === 'boolean' && typeof s.fed === 'number') && typeof fin.complete === 'boolean' && fin.complete === true, JSON.stringify(tools.map((s) => ({ tool: s.tool, src: s.source, complete: s.complete, fed: s.fed }))));
        await shot('125-live-' + site + '-agent');
      }
    }
  }
  const fatalErrs = errs.filter((e) => !/GUEST_VIEW_MANAGER_CALL/.test(e));
  if (errs.length !== fatalErrs.length) console.log('WARN | 忽略页面切换期间 Electron guest IPC 瞬时异常 ×' + (errs.length - fatalErrs.length));
  check('实时实测无应用控制台异常', fatalErrs.length === 0, fatalErrs.slice(0, 3).join(' | '));
} catch (e) {
  console.log('ERROR | ' + (e && e.stack || e));
  fail++;
} finally {
  try {
    if (snap) {
      await ev(`(()=>{const S=${JSON.stringify(snap)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(S).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
      await reload();
      const after = JSON.parse(await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return JSON.stringify(o)})()`));
      const keys = new Set([...Object.keys(snap), ...Object.keys(after)]);
      let same = true;
      for (const k of keys) if (snap[k] !== after[k]) { same = false; break; }
      check('还原：结束后 pc.* 与运行前快照逐键一致', same, same ? '' : 'keys=' + keys.size);
    }
  } catch (e) { console.log('RESTORE_ERR | ' + (e && e.message)); fail++; }
  try { ws && ws.close(); } catch (_) {}
  console.log('==== ' + pass + ' passed, ' + fail + ' failed' + (skipped ? ', ' + skipped + ' skipped' : '') + ' ====');
  process.exit(fail ? 1 : 0);
}
