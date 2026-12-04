// 只读 live 探针：验证修复后的 guestPoll 能从真实 Kimi / DeepSeek 会话抓到完整正文。
// 不发送任何消息。需应用已稳定运行（重启后立刻跑会因 guest 未初始化而空读）。
// 隐藏 webview 会被站点懒渲染节流：先切到该站点标签 + 焦点仿真，再导航回用户既有会话（只读）。
import fs from 'node:fs';
// 适配层插件化后为 base+sites+聚合 多文件；旧单文件时回退直读 adapters.js。
const base = new URL('../src/adapters/base.js', import.meta.url);
let src;
if (fs.existsSync(base)) {
  const order = ['adapters/base.js', 'adapters/site-deepseek.js', 'adapters/site-kimi.js', 'adapters/site-doubao.js', 'adapters/site-yuanbao.js', 'adapters/site-qianwen.js', 'adapters/site-chatgpt.js', 'adapters/site-claude.js', 'adapters/site-gemini.js', 'adapters/site-demo.js', 'adapters.js'];
  src = order.map((f) => fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8')).join('\n');
} else {
  src = fs.readFileSync(new URL('../src/adapters.js', import.meta.url), 'utf8');
}
const sb = {}; new Function('window', src)(sb);
const { PROVIDERS, guestPoll } = sb.PolyAdapters;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };

const targets0 = await (await fetch('http://127.0.0.1:9222/json')).json();
const page = targets0.find((x) => x.type === 'page' && x.url.includes('index.html'));
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const send = (method, params) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;

for (const [host, pid] of [['kimi.com', 'kimi'], ['deepseek.com', 'deepseek'], ['yuanbao.tencent.com', 'yuanbao']]) {
  await ev(`(()=>{const t=document.querySelector('.tab[data-tab=${JSON.stringify(pid)}]');if(t)t.click();return !!t})()`);
  await sleep(2000);
  const t = (await (await fetch('http://127.0.0.1:9222/json')).json()).find((x) => x.type === 'webview' && x.url.includes(host));
  if (!t) { check(pid + ' 存在 webview target', false); continue; }
  const w2 = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => { w2.onopen = r; });
  let i2 = 0; const p2 = new Map();
  w2.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && p2.has(m.id)) { p2.get(m.id)(m); p2.delete(m.id); } };
  const s2 = (method, params) => new Promise((res) => { const i = ++i2; p2.set(i, res); w2.send(JSON.stringify({ id: i, method, params })); });
  const gev = async (expr) => (await s2('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
  await s2('Emulation.setFocusEmulationEnabled', { enabled: true });
  if (!/\/chat\/(s\/)?[0-9a-f]{8}-/.test(t.url) && !/\/chat\/[A-Za-z0-9]{8,}\/[A-Za-z0-9]{6,}/.test(t.url)) {
    const href = await gev(`(()=>{const a=[...document.querySelectorAll('a[href]')].find(x=>/\\/chat\\/(s\\/)?[0-9a-f]{8}-/.test(x.getAttribute('href')||''));if(a)return a.href;const el=document.querySelector('[data-conversation-id]');if(el){const cid=el.getAttribute('data-conversation-id');const aid=el.getAttribute('dt-agent-id')||location.pathname.split('/')[2]||'';if(aid&&cid)return location.origin+'/chat/'+aid+'/'+cid;}return null})()`);
    if (href) { await s2('Page.navigate', { url: href }); await sleep(6000); }
  }
  let v = null;
  for (let i = 0; i < 10; i++) {
    v = await gev('(' + guestPoll.toString() + ')(' + JSON.stringify(PROVIDERS.find((p) => p.id === pid)) + ')');
    if (v && (v.text || '').length > 200) break;
    await sleep(2000);
  }
  check(pid + ' 抓到完整正文（只读）', v && (v.text || '').length > 200, v && (v.text || '').length + ' 字');
  check(pid + ' 非生成中误判', v && v.generating === false);
  check(pid + ' 正文非思考占位', v && !/^(正在思考|思考中)$/.test((v.text || '').trim()));
  check(pid + ' 正文非代码/进度片段', v && !/^(用户意图|正在执行|搜索 \d)/.test((v.text || '').trim()));
  await s2('Emulation.setFocusEmulationEnabled', { enabled: false });
  w2.close();
}
await ev(`(()=>{const t=document.querySelector('.tab[data-tab="aggregate"]');if(t)t.click();return true})()`);
ws.close();
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
process.exit(fail ? 1 : 0);