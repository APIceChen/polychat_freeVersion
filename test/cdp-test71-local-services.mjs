// 套件 71（本地生态服务管理）：账号弹层「本地生态」卡片 + 主进程 svc-* IPC。
// 覆盖：四服务状态/已安装识别、UI 渲染、Ollama 启动→/api/tags 可读→日志→停止→端口释放。
// 安全约束：只启动/停止本机 Ollama；不启动 OpenCode/Hermes/Open WebUI（避免拉起用户工作台）。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const PORT = Number(process.env.CDP_PORT || 9358);
const PROFILE = path.resolve('test/.tmp-71');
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
const svc = async () => JSON.parse(await ev(`window.polychat.svcStatus().then((r)=>JSON.stringify(r))`));
const portOpen = async (port) => { try { const r = await fetch('http://127.0.0.1:' + port + '/', { signal: AbortSignal.timeout(1200) }); return r.status > 0; } catch (_) { return false; } };

try {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  fs.mkdirSync(PROFILE, { recursive: true });
  child = spawn(ELECTRON, ['.', '--user-data-dir=' + PROFILE, '--remote-debugging-port=' + PORT], { cwd: ROOT, stdio: 'ignore' });
  await connectPage();
  check('实例启动', await waitFor(`!!window.PolyChatDebug`));
  await ev(`document.querySelector('#acctScrim').hidden=false;document.querySelector('#acctCardLocal').open=true;true`);
  check('本地生态卡渲染五服务行', await waitFor(`document.querySelectorAll('#svcRows .svc-row').length===5`, 15000));
  check('模型后端已并入本地生态卡', await ev(`(()=>{const l=document.querySelector('#acctCardLocal');return !!l&&!!l.querySelector('#acctCardBrain #brainModeSel')&&!document.querySelector('details#acctCardBrain')})()`));
  check('配置入口渲染', await ev(`!!document.querySelector('#svcCfgScrim')&&!!document.querySelector('#svcRows .svc-row[data-id="ollama"] [data-svc-act="cfg"]')`));
  check('卡片动作统一为图标+Tooltip', await ev(`['svcRefresh','svcStartAll','svcStopAll'].every((id)=>{const b=document.getElementById(id);return !!b&&b.classList.contains('svc-ibtn')&&!!b.getAttribute('data-tip')&&!!b.querySelector('svg')})`));
  check('Hermes 使用清晰 Logo', await ev(`(()=>{const i=document.querySelector('#svcRows .svc-row[data-id="hermes"] .svc-logo img');return !!i&&(i.getAttribute('src')||'').indexOf('hermes.svg')>=0})()`));
  check('自定义 Tooltip 显示', await ev(`(()=>{const b=document.querySelector('#svcRows [data-svc-act="cfg"]');b.dispatchEvent(new MouseEvent('mouseover',{bubbles:true,relatedTarget:document.body}));const t=document.getElementById('svcTip');const ok=!!t&&!t.hidden&&t.textContent.length>0;svcTipHide();return ok})()`));

  const st0 = await svc();
  const rows = st0.data || [];
  const byId = Object.fromEntries(rows.map((s) => [s.id, s]));
  check('核心四服务齐全且路径已探测', ['ollama', 'opencode', 'hermes', 'open-webui'].every((id) => byId[id] && byId[id].installed && byId[id].path), rows.map((s) => s.id + ':' + s.running).join(','));
  check('Strata 行存在且端口 8080 / 独立 Logo', await ev(`(()=>{const r=document.querySelector('#svcRows .svc-row[data-id="strata"]');const i=r&&r.querySelector('.svc-logo img');return !!r&&r.querySelector('.svc-meta').textContent.includes('8080')&&!!i&&(i.getAttribute('src')||'').indexOf('strata.svg')>=0})()`));
  check('未配模型目录时 Strata 行提示', !!byId.strata && (!byId.strata.config.modelsDir ? ((/模型目录/.test(byId.strata.preflight_error || '')) || byId.strata.overrides.includes('modelsDir')) : true), byId.strata && (byId.strata.preflight_error || 'configured'));
  await ev(`document.querySelector('#svcRows .svc-row[data-id="strata"] [data-svc-act="cfg"]').click();true`);
  check('Strata 配置弹层显示端口、上下文与模型目录', await waitFor(`(()=>{const s=document.querySelector('#svcCfgScrim');const p=document.querySelector('#svcCfgPort');const c=document.querySelector('#svcCfgCtx');const m=document.querySelector('#svcCfgMd');const l=document.querySelector('#svcCfgMdLabel');return !!s&&!s.hidden&&!!p&&!document.querySelector('#svcCfgPortWrap').hidden&&!!c&&!document.querySelector('#svcCfgCtxWrap').hidden&&c.value==='8192'&&!!m&&!document.querySelector('#svcCfgMdWrap').hidden&&/Strata/.test((l&&l.textContent)||'')})()`, 6000));
  await ev(`document.querySelector('#svcCfgCtx').value='131072';document.querySelector('#svcCfgSave').click();true`);
  check('保存 128K 后行内显示', await waitFor(`(()=>{const r=document.querySelector('#svcRows .svc-row[data-id="strata"]');return !!r&&/128K/.test(r.querySelector('.svc-meta').textContent)&&/已自定义/.test(r.querySelector('.svc-meta').textContent)})()`, 10000));
  const ctxReset = JSON.parse(await ev(`window.polychat.svcResetConfig('strata').then((r)=>JSON.stringify(r))`));
  await ev(`svcRefresh().then(()=>true)`);
  check('重置 Strata 上下文恢复 8K', ctxReset.ok === true && await waitFor(`(()=>{const r=document.querySelector('#svcRows .svc-row[data-id="strata"]');return !!r&&/8K/.test(r.querySelector('.svc-meta').textContent)&&!/已自定义/.test(r.querySelector('.svc-meta').textContent)})()`, 10000));

  await ev(`document.querySelector('#svcRows .svc-row[data-id="ollama"] [data-svc-act="cfg"]').click();true`);
  check('Ollama 配置弹层显示上下文与自动默认', await waitFor(`(()=>{const s=document.querySelector('#svcCfgScrim');const c=document.querySelector('#svcCfgCtx');const a=c&&c.querySelector('option[value=""]');const l=document.querySelector('#svcCfgCtxLabel');return !!s&&!s.hidden&&!!c&&!document.querySelector('#svcCfgCtxWrap').hidden&&c.value===''&&!!a&&!a.hidden&&/Ollama/.test(l.textContent)})()`, 6000));
  await ev(`document.querySelector('#svcCfgCtx').value='16384';document.querySelector('#svcCfgSave').click();true`);
  check('保存 Ollama 16K 后行内显示', await waitFor(`(()=>{const r=document.querySelector('#svcRows .svc-row[data-id="ollama"]');return !!r&&/16K/.test(r.querySelector('.svc-meta').textContent)&&/已自定义/.test(r.querySelector('.svc-meta').textContent)})()`, 10000));
  const oCtxReset = JSON.parse(await ev(`window.polychat.svcResetConfig('ollama').then((r)=>JSON.stringify(r))`));
  await ev(`svcRefresh().then(()=>true)`);
  check('重置 Ollama 上下文恢复自动默认', oCtxReset.ok === true && await waitFor(`(()=>{const r=document.querySelector('#svcRows .svc-row[data-id="ollama"]');return !!r&&!/16K/.test(r.querySelector('.svc-meta').textContent)&&!/已自定义/.test(r.querySelector('.svc-meta').textContent)})()`, 10000));
  check('UI 显示图标按钮与状态 pill', await ev(`(()=>{const r=document.querySelector('#svcRows .svc-row[data-id="ollama"]');const t=r&&r.querySelector('[data-svc-act="toggle"]');return !!r&&!!t&&!!t.getAttribute('data-tip')&&!!t.querySelector('svg')&&!!r.querySelector('.svc-logo')&&!!r.querySelector('.pill')})()`));
  check('模型后端预设显示引擎状态', await ev(`(()=>{const a=document.querySelector('.brain-preset[data-bsvc="ollama"] .brain-preset-svc');const b=document.querySelector('.brain-preset[data-bsvc="strata"] .brain-preset-svc');return !!a&&!!b&&!/未检测/.test(a.textContent)&&!/未检测/.test(b.textContent)})()`), await ev(`(()=>{const a=document.querySelector('.brain-preset[data-bsvc="ollama"] .brain-preset-svc');const b=document.querySelector('.brain-preset[data-bsvc="strata"] .brain-preset-svc');return (a&&a.textContent)+' / '+(b&&b.textContent)})()`));
  check('打开模型后端入口落到本地生态', await ev(`(()=>{document.querySelector('#acctCardLocal').open=false;PolyChatDebug.openAcctCard('brain');return document.querySelector('#acctCardLocal').open&&!!document.querySelector('#acctCardBrain #brainModeSel')})()`));
  // 用一条合成状态验证启动百分比条与标签（不拉起进程）
  await ev(`paintSvc([{id:'demo',name:'Demo',desc:'demo',port:1,installed:true,running:false,starting:true,progress:42,phase:'正在启动'}]);true`);
  check('启动中渲染百分比进度条', await ev(`(()=>{const r=document.querySelector('#svcRows .svc-row[data-id="demo"]');if(!r)return false;const i=r.querySelector('.svc-progress i');const t=r.querySelector('[data-svc-act="toggle"]');return !!i&&i.style.width==='42%'&&r.querySelector('.pill').textContent.includes('42%')&&!!r.querySelector('.pill i')&&t.classList.contains('stop')&&/取消启动/.test(t.getAttribute('data-tip')||'')})()`));
  await ev(`svcRefresh().then(()=>true)`);
  await waitFor(`!!document.querySelector('#svcRows .svc-row[data-id="opencode"]')`, 10000);
  const btnDbg = await ev(`(()=>{const r=[...document.querySelectorAll('#svcRows .svc-row')].find((x)=>x.querySelector('[data-svc-act="toggle"]').classList.contains('go'));const t=r&&r.querySelector('[data-svc-act="toggle"]');return r?('title='+t.getAttribute('data-tip')+' class='+t.className):'(no stopped row)'})()`);
  check('未启动行使用主按钮样式', await ev(`(()=>{const r=[...document.querySelectorAll('#svcRows .svc-row')].find((x)=>x.querySelector('[data-svc-act="toggle"]').classList.contains('go'));if(!r)return false;const t=r.querySelector('[data-svc-act="toggle"]');return /^启动/.test(t.getAttribute('data-tip')||'')&&!!t.querySelector('svg')})()`), btnDbg);

  // 配置覆盖（只改未运行的 OpenCode 端口，随后重置）
  const cfgSave = JSON.parse(await ev(`window.polychat.svcSetConfig({id:'opencode',port:19667}).then((r)=>JSON.stringify(r))`));
  check('IPC 保存端口覆盖', cfgSave.ok === true, cfgSave.error || '');
  await ev(`svcRefresh().then(()=>true)`);
  check('覆盖后 UI 显示自定义与新端口', await waitFor(`(()=>{const r=document.querySelector('#svcRows .svc-row[data-id="opencode"]');if(!r)return false;const m=r.querySelector('.svc-meta').textContent;return m.includes('19667')&&m.includes('已自定义')&&!!r.querySelector('[data-svc-act="cfg"]')})()`, 12000));
  await ev(`document.querySelector('#svcRows .svc-row[data-id="opencode"] [data-svc-act="cfg"]').click();true`);
  check('配置弹层带出覆盖值', await waitFor(`(()=>{const s=document.querySelector('#svcCfgScrim');const p=document.querySelector('#svcCfgPort');return !!s&&!s.hidden&&!!p&&p.value==='19667'&&!document.querySelector('#svcCfgPortWrap').hidden})()`, 6000));
  await ev(`document.querySelector('#svcCfgCancel').click();true`);
  const cfgReset = JSON.parse(await ev(`window.polychat.svcResetConfig('opencode').then((r)=>JSON.stringify(r))`));
  await ev(`svcRefresh().then(()=>true)`);
  check('重置后恢复默认端口', cfgReset.ok === true && await waitFor(`(()=>{const r=document.querySelector('#svcRows .svc-row[data-id="opencode"]');if(!r)return false;const m=r.querySelector('.svc-meta').textContent;return m.includes('41730')&&!m.includes('已自定义')})()`, 12000));

  // ---- Ollama 启动（仅此一个真实服务） ----
  const wasRunning = byId.ollama.running;
  if (!wasRunning) {
    // 记录启动期间是否出现过百分比进度条（后台静默启动 + 进度反馈）
    await ev(`window.__svcBarSeen=false;window.__svcBarObs=new MutationObserver(()=>{if(document.querySelector('#svcRows .svc-row[data-id="ollama"] .svc-progress'))window.__svcBarSeen=true});window.__svcBarObs.observe(document.querySelector('#svcRows'),{childList:true,subtree:true});true`);
    const okStart = await ev(`(()=>{const b=document.querySelector('#svcRows .svc-row[data-id="ollama"] [data-svc-act="toggle"]');b.click();return true})()`);
    check('点击启动 Ollama', okStart === true);
    const stBoot = (await svc()).data.find((s) => s.id === 'ollama') || {};
    check('启动状态带数字进度', typeof stBoot.progress === 'number' && (stBoot.starting === true || stBoot.running === true), JSON.stringify({ starting: stBoot.starting, progress: stBoot.progress, phase: stBoot.phase }));
    const up = await waitFor(`window.polychat.svcStatus().then((r)=>r.data.some((s)=>s.id==='ollama'&&s.running))`, 40000);
    if (!up) {
      const lg = JSON.parse(await ev(`window.polychat.svcLogs('ollama',80).then((r)=>JSON.stringify(r))`));
      check('Ollama 启动并监听 11434', false, (lg.text || '').slice(-300));
    } else check('Ollama 启动并监听 11434', true);
  } else check('Ollama 启动并监听 11434', true, 'already-running');
  const tags = await (async () => {
    for (let i = 0; i < 20; i++) {
      try {
        const r = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(4000) });
        const j = await r.json();
        const names = (j.models || []).map((m) => m.name);
        if (names.length) return { ok: true, names };
      } catch (_) {}
      await sleep(400);
    }
    return { ok: false, names: [] };
  })();
  check('/api/tags 可读且包含本地模型（OLLAMA_MODELS 生效）', tags.ok && tags.names.some((n) => /qwen3:8b/.test(n)), tags.names.join(','));
  const lg = JSON.parse(await ev(`window.polychat.svcLogs('ollama',80).then((r)=>JSON.stringify(r))`));
  check('日志可读且路径正确', lg.ok === true && /svc-ollama\.log/.test(lg.path || '') &&
    (wasRunning || /ollama\.exe|serve/.test(lg.text || '')), (lg.text || '').split('\n').slice(0, 1).join(''));
  check('UI 行状态更新为运行中', await waitFor(`(()=>{const r=document.querySelector('#svcRows .svc-row[data-id="ollama"]');return !!r&&r.querySelector('.pill').textContent.includes('运行中')})()`, 10000));
  check('汇总 pill 显示运行数', await ev(`document.querySelector('#svcPill').textContent.includes('运行中')`));

  if (!wasRunning) {
    await ev(`(()=>{const b=document.querySelector('#svcRows .svc-row[data-id="ollama"] [data-svc-act="toggle"]');b.click();return true})()`);
    const down = await waitFor(`window.polychat.svcStatus().then((r)=>r.data.some((s)=>s.id==='ollama'&&!s.running))`, 20000);
    check('点击停止后端口释放', down && !(await portOpen(11434)));
  }

  const added = (await svc()).data.filter((s) => s.running && !byId[s.id].running);
  check('未新启动其他服务（保留先前运行状态）', added.length === 0, added.map((s) => s.id).join(','));
  check('全程无控制台异常', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (e) {
  fail++;
  console.log('FAIL | 套件异常 | ' + (e && e.message));
} finally {
  try { ws && ws.close(); } catch (_) {}
  killTree();
  fs.rmSync(PROFILE, { recursive: true, force: true });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
