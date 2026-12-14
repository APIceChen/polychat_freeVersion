// 套件 68（032）：供给端点 OpenAI tool calling 翻译层。
// 覆盖：/v1/models 能力、非流式单调用、tool 结果回传、tool_choice:none、prose 修复一次、
// 解析失败降级、多调用、流式 tool_calls、缓存绕过、超长工具结果保留用户请求、content-only 终答、
// 无控制台异常。
// 安全约束：只用本地演示站点；不访问真实站点；trace 写 test/.tmp-68-traces 并清理。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const PORT = Number(process.env.CDP_PORT || 9354);
const PROFILE = path.resolve('test/.tmp-68');
const TRACE_DIR = path.resolve('test/.tmp-68-traces');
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

async function connectPage() {
  let page = null;
  for (let i = 0; i < 40 && !page; i++) { try { const t = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {} if (!page) await sleep(500); }
  if (!page) throw new Error('找不到 PolyChat 页面 target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
  await send('Runtime.enable'); await send('Page.enable');
}

const TOOLS = [{
  type: 'function',
  function: {
    name: 'read', description: 'Read a file from the workspace',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
  }
}];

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
  await ev(`window.polychat.mcpSupply(true)`);
  check('供给端点启动', await waitFor(`window.polychat.mcpStatus().then(s=>s.running&&s.port>0)`, 15000));
  const st = JSON.parse(await ev(`window.polychat.mcpStatus().then(s=>JSON.stringify(s))`));
  const H = { Authorization: 'Bearer ' + st.token, 'Content-Type': 'application/json' };
  const post = async (body, opts = {}) => {
    const r = await fetch('http://127.0.0.1:' + st.port + '/v1/chat/completions', { method: 'POST', headers: Object.assign({}, H, opts.headers || {}), body: JSON.stringify(body) });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch (_) {}
    return { status: r.status, headers: Object.fromEntries(r.headers.entries()), text, json };
  };
  const comp = (messages, extra, opts) => post({ model: 'polychat-web', messages, ...(extra || {}) }, opts);

  // A. models 能力
  const mr = await fetch('http://127.0.0.1:' + st.port + '/v1/models', { headers: H });
  const mj = await mr.json();
  const cap = (mj.data || [])[0] || {};
  check('/v1/models 声明 tools 能力', mr.status === 200 && cap.supports_tools === true && cap.capabilities && cap.capabilities.tools === true && cap.context_length >= 12000, JSON.stringify({ st: mr.status, tools: cap.supports_tools, ctx: cap.context_length }));

  // B. 非流式单工具
  const a = await comp([{ role: 'user', content: 'TOOLTEST-READ 请读取 polychat/package.json' }], { tools: TOOLS, tool_choice: 'auto' });
  const a0 = (a.json && a.json.choices && a.json.choices[0]) || {};
  const am = a0.message || {};
  const ac = (am && am.tool_calls && am.tool_calls[0]) || {};
  let aargs = {}; try { aargs = JSON.parse((ac.function || {}).arguments || '{}'); } catch (_) {}
  check('非流式返回单个 tool_call', a.status === 200 && a0.finish_reason === 'tool_calls' && (ac.function || {}).name === 'read' && aargs.path === 'polychat/package.json', JSON.stringify({ st: a.status, fin: a0.finish_reason, call: ac.function }));
  check('工具响应 headers/缓存绕过', a.headers['x-polychat-tools'] === 'emulated' && a.headers['x-polychat-tool-calls'] === '1' && a.headers['x-polychat-cache'] === 'BYPASS', JSON.stringify({ tools: a.headers['x-polychat-tools'], calls: a.headers['x-polychat-tool-calls'], cache: a.headers['x-polychat-cache'] }));

  // C. tool 结果回传 → 终答
  const bMsgs = [
    { role: 'user', content: 'TOOLTEST-READ 请读取 polychat/package.json' },
    { role: 'assistant', content: null, tool_calls: am.tool_calls },
    { role: 'tool', tool_call_id: ac.id, name: 'read', content: '{"ok":true,"path":"polychat/package.json","content":"{\\"name\\":\\"polychat\\"}"}' },
    { role: 'user', content: 'TOOLTEST-DONE 根据工具结果回答' }
  ];
  const b = await comp(bMsgs, { tools: TOOLS, tool_choice: 'auto' });
  const b0 = (b.json && b.json.choices && b.json.choices[0]) || {};
  const bm = b0.message || {};
  check('tool 结果回传后返回终答', b.status === 200 && b0.finish_reason === 'stop' && String(bm.content || '').includes('工具结果已收到'), JSON.stringify({ st: b.status, fin: b0.finish_reason, content: String(bm.content || '').slice(0, 80) }));
  const tstats = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.supplyToolStats())`));
  const tsites = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.supplyToolSites())`));
  check('工具轮复用站点会话（非每步新对话）', tstats.reuse >= 1 && tsites.length >= 1, JSON.stringify({ stats: tstats, sites: tsites.map((x) => ({ turns: x.turns, seen: x.seen })) }));

  // D. tool_choice:none → 纯文本
  const c = await comp([{ role: 'user', content: 'TOOLTEST-CONTENT' }], { tools: TOOLS, tool_choice: 'none' });
  const cm = ((c.json && c.json.choices && c.json.choices[0]) || {}).message || {};
  check('tool_choice:none 不产生工具调用', c.status === 200 && cm && !cm.tool_calls && c.headers['x-polychat-tools'] === 'off', JSON.stringify({ st: c.status, tools: c.headers['x-polychat-tools'], calls: cm && cm.tool_calls }));

  // E. prose 首次 → 修复一次后成功
  const d = await comp([{ role: 'user', content: 'TOOLTEST-PROSE 读取文件' }], { tools: TOOLS, tool_choice: 'auto' });
  const dm = ((d.json && d.json.choices && d.json.choices[0]) || {}).message || {};
  check('prose 首次 → 修复后得到 tool_call', d.status === 200 && dm && dm.tool_calls && dm.tool_calls.length === 1 && d.headers['x-polychat-tool-repair'] === '1' && d.headers['x-polychat-tool-parse'] === 'ok', JSON.stringify({ st: d.status, repair: d.headers['x-polychat-tool-repair'], parse: d.headers['x-polychat-tool-parse'] }));
  check('tools-auto profile 可见', d.headers['x-polychat-prompt-profile'] === 'tools-auto', JSON.stringify({ profile: d.headers['x-polychat-prompt-profile'] }));

  // F. tools-auto 自然终答 → 不修复、不包 JSON
  const nat = await comp([{ role: 'user', content: 'TOOLTEST-NATURAL 介绍一下项目' }], { tools: TOOLS, tool_choice: 'auto' });
  const nat0 = (nat.json && nat.json.choices && nat.json.choices[0]) || {};
  const natm = nat0.message || {};
  check('自然终答不触发修复且 parse ok', nat.status === 200 && nat0.finish_reason === 'stop' && !natm.tool_calls && /自然语言终答/.test(String(natm.content || '')) && nat.headers['x-polychat-tool-repair'] === '0' && nat.headers['x-polychat-tool-parse'] === 'ok', JSON.stringify({ st: nat.status, repair: nat.headers['x-polychat-tool-repair'], parse: nat.headers['x-polychat-tool-parse'], content: String(natm.content || '').slice(0, 40) }));

  // G. tools-strict：required 下没有工具调用 → 修复一次后降级
  const strictRes = await comp([{ role: 'user', content: 'TOOLTEST-NATURAL 只回答不要调用工具' }], { tools: TOOLS, tool_choice: 'required' });
  const strict0 = (strictRes.json && strictRes.json.choices && strictRes.json.choices[0]) || {};
  const strictM = strict0.message || {};
  check('tools-strict/required 无调用 → 修复后降级', strictRes.status === 200 && !strictM.tool_calls && strict0.finish_reason === 'stop' && strictRes.headers['x-polychat-prompt-profile'] === 'tools-strict' && strictRes.headers['x-polychat-tool-repair'] === '1' && strictRes.headers['x-polychat-tool-parse'] === 'failed', JSON.stringify({ st: strictRes.status, profile: strictRes.headers['x-polychat-prompt-profile'], repair: strictRes.headers['x-polychat-tool-repair'], parse: strictRes.headers['x-polychat-tool-parse'] }));

  // H. chat profile：即使带 tools 也走纯文本，不进入工具协议
  const chat = await comp([{ role: 'user', content: 'TOOLTEST-NATURAL 介绍一下项目' }], { tools: TOOLS, tool_choice: 'auto' }, { headers: { 'X-Polychat-Prompt-Profile': 'chat' } });
  const chat0 = (chat.json && chat.json.choices && chat.json.choices[0]) || {};
  const chatm = chat0.message || {};
  check('chat profile 强制纯文本', chat.status === 200 && !chatm.tool_calls && chat.headers['x-polychat-prompt-profile'] === 'chat' && chat.headers['x-polychat-tools'] === 'off', JSON.stringify({ st: chat.status, profile: chat.headers['x-polychat-prompt-profile'], tools: chat.headers['x-polychat-tools'] }));

  // I. 外部 content 清洗：内部标记不穿透到 /v1
  const marker = await comp([{ role: 'user', content: 'TOOLTEST-MARKER 普通问题' }]);
  const markerM = ((marker.json && marker.json.choices && marker.json.choices[0]) || {}).message || {};
  check('外部 content 不含内部标记', marker.status === 200 && String(markerM.content || '').includes('外部可见答案') && !/\[\[POLYCHAT-|\[\[TOOL-REPAIR\]\]/.test(String(markerM.content || '')), JSON.stringify({ st: marker.status, content: String(markerM.content || '').slice(0, 80) }));

  // J. 始终非法 JSON → 降级文本 + parse failed
  const e = await comp([{ role: 'user', content: 'TOOLTEST-BADJSON 读取文件' }], { tools: TOOLS, tool_choice: 'auto' });
  const e0 = (e.json && e.json.choices && e.json.choices[0]) || {};
  const em = e0.message || {};
  check('解析失败降级文本且不 5xx', e.status === 200 && !em.tool_calls && e0.finish_reason === 'stop' && e.headers['x-polychat-tool-parse'] === 'failed' && e.headers['x-polychat-tool-repair'] === '1', JSON.stringify({ st: e.status, fin: e0.finish_reason, parse: e.headers['x-polychat-tool-parse'] }));

  // H. 多个工具调用
  const f = await comp([{ role: 'user', content: 'TOOLTEST-MULTI 读取两个文件' }], { tools: TOOLS, tool_choice: 'auto' });
  const fm = ((f.json && f.json.choices && f.json.choices[0]) || {}).message || {};
  check('一次返回多个 tool_calls', f.status === 200 && fm && fm.tool_calls && fm.tool_calls.length === 2 && f.headers['x-polychat-tool-calls'] === '2', JSON.stringify({ st: f.status, n: fm && fm.tool_calls && fm.tool_calls.length }));

  // H. 流式 tool_calls
  const s = await post({ model: 'polychat-web', messages: [{ role: 'user', content: 'TOOLTEST-READ 流式读取' }], tools: TOOLS, tool_choice: 'auto', stream: true });
  const sse = s.text.split(/\n\n/).filter((x) => x.startsWith('data: ')).map((x) => x.slice(6).trim()).filter((x) => x && x !== '[DONE]');
  let toolDelta = false, finTool = false, rawContent = '';
  for (const line of sse) {
    try {
      const o = JSON.parse(line); const ch = (o.choices || [])[0] || {};
      if (ch.delta && ch.delta.tool_calls) toolDelta = true;
      if (ch.delta && ch.delta.content) rawContent += ch.delta.content;
      if (ch.finish_reason === 'tool_calls') finTool = true;
    } catch (_) {}
  }
  check('流式返回 delta.tool_calls 与 finish_reason=tool_calls', s.status === 200 && toolDelta && finTool && !rawContent.includes('[[POLYCHAT-TOOLS]]'), JSON.stringify({ st: s.status, delta: toolDelta, fin: finTool, raw: rawContent.slice(0, 40) }));

  // I. 同一工具请求不走文本缓存
  const a2 = await comp([{ role: 'user', content: 'TOOLTEST-READ 请读取 polychat/package.json' }], { tools: TOOLS, tool_choice: 'auto' });
  check('工具请求连续两次均 BYPASS', a2.status === 200 && a2.headers['x-polychat-cache'] === 'BYPASS' && a2.headers['x-polychat-cache'] !== 'HIT', JSON.stringify({ cache: a2.headers['x-polychat-cache'] }));

  // J. 超长工具结果不得挤掉用户请求（OpenCode 列 node_modules 的实盘回归）
  const hugeMsgs = [
    { role: 'user', content: 'TOOLTEST-HUGE 读取一下工具区内的文件' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', name: 'read', content: 'D:/polychat/node_modules/file-' + 'x'.repeat(30000) }
  ];
  const jr = JSON.parse(await ev(`(()=>{const m=${JSON.stringify(hugeMsgs)};const b=supplyToolPromptBuild(m,${JSON.stringify(TOOLS)},12000);return JSON.stringify({p:b.prompt,meta:b.meta})})()`));
  check('超长工具结果保留当前用户请求', jr.p.includes('读取一下工具区内的文件') && jr.p.includes('【当前用户请求】') && jr.meta.current_user_chars > 0, JSON.stringify({ user: jr.meta.current_user_chars, picked: jr.meta.picked_messages, dropped: jr.meta.dropped_messages }));
  check('超长工具结果头尾截断且总预算受控', jr.meta.tool_clipped === true && jr.p.includes('中间省略') && jr.p.length < 16000, JSON.stringify({ tool: jr.meta.last_tool_chars, shown: jr.meta.tool_shown_chars, prompt: jr.p.length }));

  // K. 合法 content-only 终答标记 parse ok，不误报 failed
  const k = await comp([{ role: 'user', content: 'TOOLTEST-CONTENT' }], { tools: TOOLS, tool_choice: 'auto' });
  const km = ((k.json && k.json.choices && k.json.choices[0]) || {}).message || {};
  check('content-only 终答 parse ok', k.status === 200 && String(km.content || '').includes('直接文本回答') && !km.tool_calls && k.headers['x-polychat-tool-parse'] === 'ok' && k.headers['x-polychat-tool-repair'] === '0', JSON.stringify({ st: k.status, parse: k.headers['x-polychat-tool-parse'], repair: k.headers['x-polychat-tool-repair'] }));

  // L. OpenCode 会话标题请求：本地即时生成短标题，不进入网页池
  const titleMsgs = [{ role: 'user', content: 'Generate a title for this conversation:\nuser: 分析一下工作区中的PolyChat是什么项目\nassistant: （略）' }];
  const t0 = Date.now();
  const tt = await comp(titleMsgs);
  const tms = Date.now() - t0;
  const tm = ((tt.json && tt.json.choices && tt.json.choices[0]) || {}).message || {};
  const tcontent = String(tm.content || '');
  check('标题请求本地生成短标题', tt.status === 200 && tcontent === '分析一下工作区中的PolyChat是什么项目' && tcontent.length <= 50 && !tcontent.includes('\n') && tt.headers['x-polychat-site'] === 'local', JSON.stringify({ st: tt.status, title: tcontent, site: tt.headers['x-polychat-site'] }));
  check('标题请求即时返回不访问网页池', tms < 3000 && tms >= 0, JSON.stringify({ ms: tms }));

  check('无控制台异常', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (e) {
  fail++;
  console.log('FAIL | 套件异常 | ' + (e && e.message));
} finally {
  try { ws && ws.close(); } catch (_) {}
  killTree();
  fs.rmSync(PROFILE, { recursive: true, force: true });
  fs.rmSync(TRACE_DIR, { recursive: true, force: true });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}