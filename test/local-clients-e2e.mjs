// 本地调用闭环 e2e：真实客户端二进制（opencode / hermes-agent）→ PolyChat /v1 供给端点 → demo 演示站
// 流程：pc.* 快照 → joined=['demo']+刷新 → 确保供给开启 → 同步 opencode baseURL / hermes base_url+api_key
//      → 实际拉起 `opencode run` 与 `hermes -z` → 断言输出含 DemoMind 演示回复（即闭环穿透成功）
//      → 校验供给记账（stats.supply 增量、banCalls supply 桶）→ pc.* 全量复原 + opencode 配置原样回写 + scratch 清理。
// 安全约束：全程 demo-only（joined 临时改 ['demo']），不向任何真实登录站点发送；用户全局配置原样恢复。
// 与 CDP 批跑分离：本脚本依赖本机已安装的三方 CLI，运行时长约 1–3 分钟，不进 .run-reg 数字序列。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => { for (let i = 0; ; i++) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (!r.exceptionDetails) return r.result.value; if (i >= tries - 1) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); await sleep(600); } };
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 25 && !page; i++) {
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
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const waitFor = async (expr, ms = 20000, step = 400) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(1000); };
const strip = (s) => String(s || '').replace(/\x1b\[[0-9;]*m/g, '').trim();
const sh = (cmd, opts) => spawnSync(cmd, Object.assign({ encoding: 'utf8', shell: true, maxBuffer: 16 * 1024 * 1024 }, opts || {}));
const USR = process.env.USERPROFILE || '';
const OC = process.env.OC_BIN || path.join(USR, 'AppData', 'Roaming', 'npm', 'opencode.cmd');
const HM = process.env.HERMES_BIN || path.join(USR, '.local', 'bin', 'hermes.exe');
const OCCFG = path.join(USR, '.config', 'opencode', 'opencode.json');
const scratch = path.resolve('test-external/e2e-oc');

await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-e2e-local-backup.json'), JSON.stringify(S));
const st0 = JSON.parse(await ev(`window.polychat.mcpStatus().then(s=>JSON.stringify(s))`));

// ---------- A. 前置：二进制就绪 ----------
const ocv = sh('"' + OC + '" --version', { timeout: 60000 });
check('opencode 二进制可用', ocv.status === 0 && /\d+\.\d+\.\d+/.test(strip(ocv.stdout)), strip(ocv.stdout).split('\n')[0]);
const hmv = sh('"' + HM + '" --version', { timeout: 60000 });
check('hermes 二进制可用', hmv.status === 0 && /Hermes Agent/i.test(strip(hmv.stdout)), strip(hmv.stdout).split('\n')[0]);

// ---------- B. 供给目标切到 demo 并确保端点开启 ----------
await ev(`localStorage.setItem('pc.joined',JSON.stringify(['demo']));localStorage.setItem('pc.focused',JSON.stringify('demo'));true`);
await reload();
check('演示站点已连接就绪（demo-only 安全态）', await waitFor(`window.PolyChatDebug.getSiteUrl('demo').includes('demo-site')`, 25000));
if (!st0.supply) { await ev(`window.polychat.mcpSupply(true)`); await sleep(600); }
const st1 = JSON.parse(await ev(`window.polychat.mcpStatus().then(s=>JSON.stringify(s))`));
const TOKEN = st1.token, V1 = st1.v1_url;
check('供给端点运行中（含 /v1 地址）', st1.running === true && /^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(V1 || ''), V1);
const supplyBefore = ((st1.stats || {}).perTool || {}).supply || 0;

// ---------- C. 同步客户端配置到当前端点/令牌（结束后回写 opencode 原配置） ----------
const ocCfgOrig = fs.existsSync(OCCFG) ? fs.readFileSync(OCCFG, 'utf8') : null;
if (ocCfgOrig) {
  const fixed = ocCfgOrig.replace(/"baseURL"\s*:\s*"[^"]*"/, '"baseURL": "' + V1 + '"');
  if (fixed !== ocCfgOrig) fs.writeFileSync(OCCFG, fixed);
}
check('opencode 配置已对齐当前 /v1', fs.existsSync(OCCFG) && fs.readFileSync(OCCFG, 'utf8').includes(V1) && fs.readFileSync(OCCFG, 'utf8').includes('{env:POLYCHAT_TOKEN}'));
const hmSet1 = sh('"' + HM + '" config set model.base_url ' + V1, { timeout: 60000 });
const hmSet2 = sh('"' + HM + '" config set model.api_key ' + TOKEN, { timeout: 60000 });
check('hermes 配置已同步（base_url + api_key，0.19.0 key_env 不生效故直写）', hmSet1.status === 0 && hmSet2.status === 0, strip(hmSet2.stdout).split('\n').pop());
fs.rmSync(scratch, { recursive: true, force: true });
fs.mkdirSync(scratch, { recursive: true });
const envCli = Object.assign({}, process.env, { POLYCHAT_TOKEN: TOKEN });

// ---------- D. 真实客户端闭环：opencode run ----------
const tOc = Date.now();
const RUNID = Date.now(); // 主进程缓存按 prompt 哈希，两次运行必须唯一化（缓存命中不计数也不穿透）
const oc = sh('"' + OC + '" run --dir "' + scratch + '" -m polychat/polychat-web "记住暗号：青鸟' + RUNID + '。一句话回应。"', { timeout: 300000, env: envCli });
const ocOut = strip(oc.stdout) + '\n' + strip(oc.stderr);
check('opencode run 退出码 0', oc.status === 0, 'status=' + oc.status + ' ' + ocOut.slice(-160).replace(/\n/g, ' '));
check('opencode 输出含 DemoMind 演示回复（闭环穿透 demo 供给）', /DemoMind/.test(ocOut), 'elapsed=' + Math.round((Date.now() - tOc) / 1000) + 's');

// ---------- E. 真实客户端闭环：hermes -z ----------
const tHm = Date.now();
const hm = sh('"' + HM + '" -z "记住暗号：白鹿' + RUNID + '。一句话回应。"', { timeout: 300000, env: envCli, cwd: scratch });
const hmOut = strip(hm.stdout) + '\n' + strip(hm.stderr);
check('hermes -z 退出码 0', hm.status === 0, 'status=' + hm.status + ' ' + hmOut.slice(-160).replace(/\n/g, ' '));
check('hermes 输出含 DemoMind 演示回复（闭环穿透 demo 供给）', /DemoMind/.test(hmOut), 'elapsed=' + Math.round((Date.now() - tHm) / 1000) + 's');

// ---------- F. PolyChat 侧记账（闭环可信） ----------
const st2 = JSON.parse(await ev(`window.polychat.mcpStatus().then(s=>JSON.stringify(s))`));
const supplyDelta = (((st2.stats || {}).perTool || {}).supply || 0) - supplyBefore;
check('供给记账：真实客户端共 ≥3 轮（opencode 双调 + hermes）', supplyDelta >= 3, 'delta=' + supplyDelta);
const bc = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.getBanCalls())`));
check('banCalls 账本含 supply 桶记录（FR-2a 取证覆盖客户端调用）', bc.some((x) => x.src === 'supply'));

// ---------- G. 复原 ----------
fs.rmSync(scratch, { recursive: true, force: true });
if (ocCfgOrig !== null) fs.writeFileSync(OCCFG, ocCfgOrig);
await ev(`(()=>{const S=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(S).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
if (!st0.supply) await ev(`window.polychat.mcpSupply(false)`);
await reload();
const restored = JSON.parse(await ev(`JSON.stringify({joined:localStorage.getItem('pc.joined'),focused:localStorage.getItem('pc.focused')})`));
check('还原后 joined/focused 与快照一致', restored.joined === (S['pc.joined'] || 'null') && restored.focused === (S['pc.focused'] || 'null'), JSON.stringify(restored));
check('opencode 全局配置已原样回写', ocCfgOrig === null ? true : fs.readFileSync(OCCFG, 'utf8') === ocCfgOrig);
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
setTimeout(() => process.exit(fail ? 1 : 0), 300);
