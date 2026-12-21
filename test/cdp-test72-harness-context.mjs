// 套件 72（Harness 上下文管家回归）：
//   ① Harness 轮未手动设主回复时，下一轮默认采纳上一轮终答（带上「上一轮已采纳的回答」）；
//   ② 轮次元信息与输入区采纳来源正确显示（不再误报“仅上一轮问题”）；
//   ③ Harness + 网页侧新会话：补发上一轮问答并重新包进协议，hxCtx 账目基准同步；
//   ④ hxProtocol 真正拼入关联记忆（Harness 网页协议不再丢记忆）；
//   ⑤ 截断上限：Harness 4000 字 / 普通 1600 字。
// 安全约束：仅本地演示站点（demo）；独立 profile 与调试端口；不触碰真实站点与用户档案。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const PORT = Number(process.env.CDP_PORT || 9350);
const PROFILE = path.resolve('test/.tmp-72');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child = null;
let ws = null, mid = 0; const pending = new Map(); const errs = [];

const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++mid;
  pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result));
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 220));
  return r.result.value;
};
const tryEval = async (expr) => { try { return await ev(expr); } catch (_) { return undefined; } };
const waitFor = async (expr, ms = 30000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await tryEval(expr)) return true; await sleep(300); }
  return false;
};

async function connectCDP() {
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
}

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
const lastRound = `(()=>{const h=window.PolyChatDebug.getHistory();return h[h.length-1]})()`;
const chainIdleFor = (text) => `(()=>{const r=${lastRound};if(!r||r.prompt!==${JSON.stringify(text)}||!r.hx||!r.replies.demo||r.replies.demo.status!=='done')return false;const s=r.hx.demo||[];const l=s[s.length-1];return !!l&&['final','cap','stop','plain','error'].indexOf(l.k)>=0&&window.PolyChatDebug.getHxActive().length===0&&!window.PolyChatDebug.isBusy()})()`;
const demoUsers = async () => {
  const raw = await ev(`window.PolyChatDebug.getRT().demo.wv.executeJavaScript("JSON.stringify(Array.from(document.querySelectorAll('#thread .msg.user')).map(x=>x.innerText))")`);
  return JSON.parse(raw || '[]');
};

try {
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  fs.mkdirSync(PROFILE, { recursive: true });
  child = spawn(ELECTRON, ['.', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + PORT, '--no-first-run'], {
    cwd: ROOT,
    env: { ...process.env, POLYCHAT_DEV_WATCH: '0', POLYCHAT_TEST_NO_VAULT: '1' },
    stdio: 'ignore'
  });
  child.on('exit', () => {});
  await connectCDP();
  check('实例启动', await waitFor(`!!window.PolyChatDebug && !!document.querySelector('#acctBtn')`));
  await sleep(1200);
  await ev(`(()=>{localStorage.setItem('pc.joined', JSON.stringify(['demo'])); localStorage.setItem('pc.focused', JSON.stringify('demo')); localStorage.removeItem('pc.defaultPrimary'); localStorage.removeItem('pc.brain'); return true})()`);
  await sleep(300);
  // 演示站默认即已勾选；等待连接就绪
  check('演示站点已连接就绪', await waitFor(`(()=>{const rt=window.PolyChatDebug.getRT().demo;return !!(rt&&rt.wv&&rt.ready&&window.PolyChatDebug.getSiteUrl('demo').includes('demo-site'))})()`, 25000));
  await sleep(1000);
  await ev(`(()=>{const hx=document.querySelector('#hxToggle'); hx.checked=true; const c=document.querySelector('#ctxToggle'); c.checked=true; const m=document.querySelector('#memToggle'); m.checked=true; document.querySelector('#timeoutSel').value='90'; return true})()`);
  // 写入一条全局记忆，供第 3 轮验证 Harness 网页协议真实注入记忆
  const imp = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.importMemoryText(JSON.stringify([{title:'暗号记忆', body:'记住暗号 MEMTOKEN-72 用于上下文验证'}])))`));
  check('测试记忆已导入', imp.added === 1, JSON.stringify(imp));
  await sleep(500);

  // ---------- 第 1 轮：Harness 首轮（无上一轮） ----------
  const prompt1 = '第一轮：巡检工作区并确认技术栈 HXCTX72-A';
  await ev(`window.PolyChatDebug.sendPrompt(${JSON.stringify(prompt1)}, [], ['demo']);true`);
  check('第 1 轮 Harness 完成', await waitFor(chainIdleFor(prompt1), 120000));
  const r1 = JSON.parse(await ev(`(()=>{const r=${lastRound};return JSON.stringify({ctx:!!r.ctx,ctxSrc:r.ctxSrc||'',primary:r.primary||'',body:r.replies.demo.text,lastStep:r.hx.demo[r.hx.demo.length-1].k,source:window.PolyChatDebug.ctxSourceOf(r),chip:(document.querySelector('#ctxSource')||{}).textContent||'',chipState:(document.querySelector('#ctxSource')||{}).dataset.state||''})})()`));
  check('第 1 轮完成终答且未设主回复', r1.lastStep === 'final' && r1.body.includes('巡检完成') && r1.primary === '', JSON.stringify({ primary: r1.primary, lastStep: r1.lastStep }));
  check('Harness 轮默认采纳终答（ctxSourceOf 回落）', r1.source === 'demo', r1.source);
  check('输入区采纳来源显示 Harness 终答', /演示站点/.test(r1.chip) && /Harness 终答/.test(r1.chip) && r1.chipState === 'on', r1.chip);

  // ---------- 第 2 轮：Harness 未手动设主回复 → 自动带上一轮终答 ----------
  const users1 = await demoUsers();
  const prompt2 = '第二轮：请复述刚才的项目结论 HXCTX72-B';
  await ev(`window.PolyChatDebug.sendPrompt(${JSON.stringify(prompt2)}, [], ['demo']);true`);
  check('第 2 轮 Harness 完成', await waitFor(chainIdleFor(prompt2), 120000));
  const users2 = await demoUsers();
  const proto2 = (users2.slice(users1.length))[0] || '';
  const r2 = JSON.parse(await ev(`(()=>{const r=${lastRound};return JSON.stringify({ctx:!!r.ctx,ctxSrc:r.ctxSrc||'',primary:r.primary||'',meta:(document.querySelector('.round:last-child .ub-meta')||{}).textContent||'',body:r.replies.demo.text})})()`));
  check('第 2 轮协议自动包含上一轮已采纳回答', proto2.includes('[[POLYCHAT-AGENT]]') && proto2.includes('【上下文 · 上一轮已采纳的回答】') && proto2.includes('巡检完成') && proto2.includes(prompt2), { hasAgent: proto2.includes('[[POLYCHAT-AGENT]]'), hasAdopt: proto2.includes('【上下文 · 上一轮已采纳的回答】'), hasFinal: proto2.includes('巡检完成') });
  check('第 2 轮未退回“仅上一轮问题”', !proto2.includes('【上下文 · 上一轮我的问题】'));
  check('ctxSrc 不再被清空（轮次记录采纳来源）', r2.ctx === true && r2.ctxSrc === 'demo', JSON.stringify({ ctx: r2.ctx, ctxSrc: r2.ctxSrc }));
  check('用户气泡元信息显示含共享上下文（采纳 演示站点）', /含共享上下文（采纳 演示站点）/.test(r2.meta) && /Harness 执行/.test(r2.meta), r2.meta);

  // ---------- 多站 Harness：每站优先采纳自己的上一轮终答 ----------
  const multi = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;const c=document.querySelector('#ctxToggle');const old=c.checked;c.checked=true;
    const fake={hx:{demo:[],x:[]},prompt:'p',replies:{demo:{status:'done',text:'DEMO-FINAL-AAA'},x:{status:'done',text:'X-FINAL-BBB'}}};
    const a=D.buildPayload('追问',[],fake,'demo').text; const b=D.buildPayload('追问',[],fake,'x').text;
    const srcA=D.ctxSourceOf(fake,'demo'), srcB=D.ctxSourceOf(fake,'x'); c.checked=old;
    return JSON.stringify({a,b,srcA,srcB});})()`));
  check('多站 Harness：每站上下文取自己的上一轮终答', multi.srcA === 'demo' && multi.srcB === 'x' && multi.a.includes('DEMO-FINAL-AAA') && !multi.a.includes('X-FINAL-BBB') && multi.b.includes('X-FINAL-BBB') && !multi.b.includes('DEMO-FINAL-AAA'), JSON.stringify({ srcA: multi.srcA, srcB: multi.srcB }));

  // ---------- 截断上限：Harness 4000 / 普通 1600 ----------
  const cap = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;const c=document.querySelector('#ctxToggle');const old=c.checked;c.checked=true;
    const fakeHx={hx:{demo:[]},prompt:'p',replies:{demo:{status:'done',text:'X'.repeat(5000)}}};
    const fakePlain={prompt:'p',primary:'demo',replies:{demo:{status:'done',text:'Y'.repeat(5000)}}};
    const a=D.buildPayload('探针',[],fakeHx).text; const b=D.buildPayload('探针',[],fakePlain).text; c.checked=old;
    return JSON.stringify({hxN:(a.match(/X/g)||[]).length,hxTrunc:a.includes('…(截断)'),plainN:(b.match(/Y/g)||[]).length,plainTrunc:b.includes('…(截断)')});})()`));
  check('采纳回答截断上限：Harness 4000 字 / 普通 1600 字', cap.hxN === 4000 && cap.hxTrunc && cap.plainN === 1600 && cap.plainTrunc, JSON.stringify(cap));

  // ---------- hxProtocol 记忆拼接 ----------
  const pm = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;const withMem=D.hxProtocol('测试问题','', '【记忆库 · 关联记忆】\\n- 暗号记忆：MEMTOKEN-72\\n', 4, 3); const noMem=D.hxProtocol('测试问题','','' , 4, 3); return JSON.stringify({ withMem, noMem });})()`));
  check('hxProtocol 拼入记忆段且位于问题之前', pm.withMem.includes('【背景记忆】') && pm.withMem.includes('MEMTOKEN-72') && pm.withMem.indexOf('【背景记忆】') < pm.withMem.indexOf('问题：') && pm.withMem.endsWith('测试问题'));
  check('无记忆时协议保持原样（无背景记忆段）', !pm.noMem.includes('【背景记忆】') && pm.noMem.endsWith('测试问题'));

  // ---------- 第 3 轮：Harness + 网页侧新会话 + 关联记忆 ----------
  const users2b = await demoUsers();
  const prompt3 = '第三轮：暗号记忆 MEMTOKEN-72 站点新会话后继续 HXCTX72-C';
  await ev(`(()=>{const u=window.PolyChatDebug.getSiteUrl('demo'); window.__origConvInfo72 = convInfoOf; convInfoOf = async () => ({cid:'demo-new-72', url:u, title:'新会话72', loggedIn:true}); RT.demo.manualNav = {url:u, ts:Date.now()}; return true})()`);
  await ev(`window.PolyChatDebug.sendPrompt(${JSON.stringify(prompt3)}, [], ['demo']);true`);
  check('第 3 轮 Harness 完成', await waitFor(chainIdleFor(prompt3), 120000));
  const users3 = await demoUsers();
  const proto3 = (users3.slice(users2b.length))[0] || '';
  const r3 = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;const h=D.getHistory();const r2=h[h.length-2], r3=h[h.length-1];const b=D.getHxBudget();
    const expect=D.hxProtocol(D.buildReseedPayload(r3.prompt,[],r2,'demo').text,'',r3.memLine||'',b.max,b.phases).length;
    return JSON.stringify({ctx:!!r3.ctx,ctxSrc:r3.ctxSrc||'',memLine:r3.memLine||'',hxCtx:r3.hxCtx&&r3.hxCtx.demo,expect,body:r3.replies.demo.text});})()`));
  const prevFinalOk = r2.body.includes('巡检完成');
  check('Harness 网页侧新会话：补发上一轮问答并重新包进协议', proto3.includes('[[POLYCHAT-AGENT]]') && proto3.includes('【上下文 · 上一轮问答（网页侧已新开会话，这里补发以便衔接）】') && proto3.includes('上一轮我的问题：') && proto3.includes(prompt2) && proto3.includes('上一轮回答（演示站点）：') && proto3.includes('巡检完成') && proto3.includes(prompt3), { hasAgent: proto3.includes('[[POLYCHAT-AGENT]]'), hasReseed: proto3.includes('上一轮问答（网页侧已新开会话'), hasPrevFinal: proto3.includes('巡检完成') });
  check('补发轮 ctxSrc 记录采纳来源', r3.ctx === true && r3.ctxSrc === 'demo', JSON.stringify({ ctx: r3.ctx, ctxSrc: r3.ctxSrc }));
  check('补发后 hxCtx 上下文账目基准与实际发送一致', prevFinalOk && r3.expect > 0 && r3.hxCtx === r3.expect, JSON.stringify({ got: r3.hxCtx, expect: r3.expect }));
  check('Harness 网页协议真实注入关联记忆', r3.memLine.includes('MEMTOKEN-72') && proto3.includes('【背景记忆】') && proto3.includes('MEMTOKEN-72'), { memLen: r3.memLine.length, inProto: proto3.includes('MEMTOKEN-72') });

  // ---------- 第 4 轮：纯 Markdown 终答直接放行（协议 v2：长文不再强套 JSON 包装） ----------
  const prompt4 = '自然语言直答演练：说明本项目的技术栈 PROSE72';
  await ev(`window.PolyChatDebug.sendPrompt(${JSON.stringify(prompt4)}, [], ['demo']);true`);
  check('第 4 轮 Harness 完成', await waitFor(chainIdleFor(prompt4), 120000));
  const r4 = JSON.parse(await ev(`(()=>{const r=${lastRound};const x=r.replies.demo||{};const s=r.hx.demo||[];const f=s[s.length-1]||{};return JSON.stringify({ks:s.map(x=>x.k),repairs:s.filter(x=>x.k==='repair').length,body:x.text,source:x.source,finishSignal:x.finishSignal,complete:x.complete,cutKind:x.cutKind,answerText:x.answerText,stepSource:f.source,stepFinish:f.finishSignal})})()`));
  check('纯 Markdown 直接作为终答放行（不再强制 JSON 包装/不浪费协议修复）', r4.repairs === 0 && r4.ks.join(',') === 'final' && r4.body.includes('PROSE72'), JSON.stringify({ ks: r4.ks, repairs: r4.repairs }));
  check('P0 ProviderReply 统一字段（DOM 兜底路径）', r4.source === 'dom' && r4.finishSignal === 'dom_stable' && r4.complete === true && r4.cutKind === '' && String(r4.answerText || '').includes('PROSE72') && r4.stepSource === 'dom' && r4.stepFinish === 'dom_stable', JSON.stringify({ source: r4.source, finish: r4.finishSignal, complete: r4.complete, cut: r4.cutKind, stepSource: r4.stepSource, stepFinish: r4.stepFinish }));
  const persistedP0 = JSON.parse(await ev(`(()=>{const h=JSON.parse(localStorage.getItem('pc.history')||'[]');const r=h[h.length-1];const x=(r.replies||{}).demo||{};return JSON.stringify({source:x.source,finishSignal:x.finishSignal,complete:x.complete,cutKind:x.cutKind,answerText:x.answerText})})()`));
  check('P0 字段随历史持久化', persistedP0.source === 'dom' && persistedP0.finishSignal === 'dom_stable' && persistedP0.complete === true && persistedP0.cutKind === '' && String(persistedP0.answerText || '').includes('PROSE72'), JSON.stringify(persistedP0));

  // ---------- 第 5 轮：半截长文触发补全提醒，[[FINAL]] 明文终答重答 ----------
  const prompt5 = '截断演练：生成长文并验证截断补全 CUT72';
  await ev(`window.PolyChatDebug.sendPrompt(${JSON.stringify(prompt5)}, [], ['demo']);true`);
  check('第 5 轮 Harness 完成（截断补全后收敛）', await waitFor(chainIdleFor(prompt5), 120000));
  const r5 = JSON.parse(await ev(`(()=>{const r=${lastRound};const s=(r.hx.demo||[]).filter(x=>x.k!=='mem');return JSON.stringify({ks:s.map(x=>x.k),repairs:s.filter(x=>x.k==='repair').length,body:r.replies.demo.text,step0:(s[0]||{}).text||''})})()`));
  check('末尾停在半句话触发一次截断补全提醒，并以 [[FINAL]] 明文重答', r5.ks.join(',') === 'repair,final' && r5.repairs === 1 && r5.body.includes('截断演练终答') && r5.body.includes('CUT72') && /截断/.test(r5.step0), JSON.stringify({ ks: r5.ks, repairs: r5.repairs, step0: (r5.step0 || '').slice(0, 80) }));

  // ---------- 共享上下文/补发优先使用脱思考正文（DeepSeek 思考块不挤占上下文与 4000 截断） ----------
  const cleanCtx = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;const c=document.querySelector('#ctxToggle');const old=c.checked;c.checked=true;
    const prev={hx:{deepseek:[]},prompt:'上问',replies:{deepseek:{status:'done',text:'> 很长的思考过程\\n\\n最终答案 CLEAN-ANSWER-72',answerText:'最终答案 CLEAN-ANSWER-72'}}};
    const a=D.buildPayload('追问',[],prev,'deepseek').text; const b=D.buildReseedPayload('追问',[],prev,'deepseek').text; c.checked=old;
    return JSON.stringify({a,b});})()`));
  check('共享上下文与网页侧补发优先取脱思考正文', cleanCtx.a.includes('CLEAN-ANSWER-72') && !cleanCtx.a.includes('很长的思考过程') && cleanCtx.b.includes('CLEAN-ANSWER-72') && !cleanCtx.b.includes('很长的思考过程'), JSON.stringify({ inA: cleanCtx.a.includes('CLEAN-ANSWER-72'), inB: cleanCtx.b.includes('CLEAN-ANSWER-72') }));

  await ev(`(()=>{if(window.__origConvInfo72) convInfoOf = window.__origConvInfo72; RT.demo.manualNav = null; return true})()`);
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
