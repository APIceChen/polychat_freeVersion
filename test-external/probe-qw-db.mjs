// 只读基线探针：通义千问 + 豆包（用户新增并授权验证的两平台）。
// 不发送任何消息。仅 guestPoll/Scrape/ConvInfo/History/Restrict 只读读取；
// 若当前停在落地页（无正文）则导航到第一条历史会话读一条真实回复，读完导航回原 URL。
// 另dump历史锚点 href 样本，用于核对 convRe/convPath 是否匹配站点真实链接形态。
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
const { PROVIDERS, guestPoll, guestScrape, guestConvInfo, guestHistory, guestRestrict } = sb.PolyAdapters;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };

const targets0 = await (await fetch('http://127.0.0.1:9222/json')).json();
const page = targets0.find((x) => x.type === 'page' && x.url.includes('index.html'));
if (!page) { console.log('NO HOST TARGET'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const send = (method, params) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;

for (const [hosts, pid] of [[['qianwen.com', 'tongyi.com'], 'qianwen'], [['doubao.com'], 'doubao']]) {
  const cfg = PROVIDERS.find((p) => p.id === pid);
  await ev(`(()=>{const t=document.querySelector('.tab[data-tab=${JSON.stringify(pid)}]');if(t)t.click();return !!t})()`);
  await sleep(2500);
  const list = await (await fetch('http://127.0.0.1:9222/json')).json();
  const t = list.find((x) => x.type === 'webview' && hosts.some((h) => x.url.includes(h)));
  if (!t) { check(pid + ' 存在 webview target', false); continue; }
  check(pid + ' 存在 webview target', true, t.url);
  const w2 = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => { w2.onopen = r; });
  let i2 = 0; const p2 = new Map();
  w2.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && p2.has(m.id)) { p2.get(m.id)(m); p2.delete(m.id); } };
  const s2 = (method, params) => new Promise((res) => { const i = ++i2; p2.set(i, res); w2.send(JSON.stringify({ id: i, method, params })); });
  const gev = async (expr) => (await s2('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
  await s2('Emulation.setFocusEmulationEnabled', { enabled: true });
  const origUrl = t.url;

  const poll0 = await gev('(' + guestPoll.toString() + ')(' + JSON.stringify(cfg) + ')');
  const hist = await gev('(' + guestHistory.toString() + ')(' + JSON.stringify(cfg) + ')');
  const anchors = await gev(`(()=>[...document.querySelectorAll('a[href]')].map(a=>a.getAttribute('href')).filter(h=>/chat|session|conversation/.test(h||'')).slice(0,8))()`);
  console.log(pid + ' 锚点样本 | ' + JSON.stringify(anchors));
  console.log(pid + ' 落地 poll | ' + JSON.stringify({ count: poll0 && poll0.count, len: poll0 && (poll0.text || '').length, gen: poll0 && poll0.generating, loggedIn: poll0 && poll0.loggedIn }));
  console.log(pid + ' history | ' + JSON.stringify((hist || []).slice(0, 4)));
  check(pid + ' 登录态（composer 命中）', poll0 && poll0.loggedIn === true);
  check(pid + ' 历史列表可读', Array.isArray(hist) && hist.length > 0, (hist || []).length + ' 条');
  const rst = await gev('(' + guestRestrict.toString() + ')()');
  check(pid + ' 无禁言横幅', rst && !rst.hit, JSON.stringify(rst));

  let poll = poll0, conv = null, scrape = null, navigated = false;
  if ((!poll0 || (poll0.text || '').length < 50) && hist && hist.length) {
    await s2('Page.navigate', { url: hist[0].url }); navigated = true;
    await sleep(6000);
    for (let i = 0; i < 6; i++) {
      poll = await gev('(' + guestPoll.toString() + ')(' + JSON.stringify(cfg) + ')');
      if (poll && (poll.text || '').length > 100) break;
      await sleep(2000);
    }
  }
  conv = await gev('(' + guestConvInfo.toString() + ')(' + JSON.stringify(cfg) + ')');
  scrape = await gev('(' + guestScrape.toString() + ')(' + JSON.stringify(cfg) + ')');
  console.log(pid + ' 会话 poll | ' + JSON.stringify({ count: poll && poll.count, len: poll && (poll.text || '').length, gen: poll && poll.generating, head: poll && (poll.text || '').slice(0, 60) }));
  console.log(pid + ' convInfo | ' + JSON.stringify(conv));
  console.log(pid + ' scrape | ' + JSON.stringify({ count: scrape && scrape.count, texts: scrape && (scrape.texts || []).length }));
  check(pid + ' 抓到真实回复正文（只读）', poll && (poll.text || '').length > 100, poll && (poll.text || '').length + ' 字');
  check(pid + ' 非生成中误判', poll && poll.generating === false);
  check(pid + ' convInfo 解析出 cid', conv && !!conv.cid, conv && conv.cid);
  check(pid + ' scrape 有正文条', scrape && (scrape.texts || []).length > 0, scrape && (scrape.texts || []).length + ' 条');
  if (navigated) { await s2('Page.navigate', { url: origUrl }); await sleep(2500); }
  await s2('Emulation.setFocusEmulationEnabled', { enabled: false });
  w2.close();
}
await ev(`(()=>{const t=document.querySelector('.tab[data-tab="aggregate"]');if(t)t.click();return true})()`);
ws.close();
setTimeout(() => process.exit(fail ? 1 : 0), 300);