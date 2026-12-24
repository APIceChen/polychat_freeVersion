/* 聚言 PolyChat — 站点适配基类 + 统一 guest 协议（插件架构底座）
 * 插件思想（类比 Python：一个基类 + 多个子类继承）：
 *   - SiteAdapter 基类：声明站点配置骨架与默认选择器；统一协议（发送/轮询/禁言/抓取/图片/会话身份/历史）
 *     的 guest 侧实现全部集中在本文件，cfg 数据驱动，站点不写协议逻辑。
 *   - 每个站点一个子类插件文件 src/adapters/site-<id>.js：继承 SiteAdapter，只覆写本站选择器/开关/注释。
 *   - 新增站点 = 新建一个 site-<id>.js 子类 + registerAdapter(...) + index.html 加一行 script，不改任何共享代码。
 *   - src/adapters.js 为聚合导出（注册表 → PROVIDERS + window.PolyAdapters），对外表面保持不变。
 * classic script：与其余 src/*.js 共享全局词法作用域；加载序 base → site-* → adapters（见 index.html）。
 * 注意：guest 函数经 toString 序列化注入 webview 执行，闭包外常量不会随行，判定 helper 必须写在函数体内。
 */
'use strict';

/* guest 侧配置键白名单的唯一权威：rich.js cfgOf 按此透传，新增键不会再被静默丢弃。 */
const GUEST_CFG_KEYS = ['composer', 'send', 'stop', 'response', 'idle', 'thinking', 'convRe', 'local', 'enterToSend'];

class SiteAdapter {
  constructor() {
    // 默认骨架：子类覆写本站差异；未覆写项回落到通用候选。
    this.cfg = {
      loginHosts: ['login', 'signin', 'auth'],
      composer: ['textarea[placeholder]', 'div[contenteditable="true"]', 'textarea'],
      send: ['button[class*="send"]', '[class*="send-btn"]'],
      stop: ['[class*="stop"]'],
      response: ['[class*="markdown"]'],
      enterToSend: true
    };
  }
  config() { return this.cfg; }
}

const ADAPTER_REGISTRY = [];
function registerAdapter(AdapterClass) {
  const inst = new AdapterClass();
  ADAPTER_REGISTRY.push(inst);
  return inst;
}

/* ----------  统一 guest 协议（序列化后注入 webview 执行） ----------
 * 包 IIFE：guest 函数若做全局函数声明（var 作用域）会与 core.js 的 const 解构同名冲突
 * （global var + global lexical 重声明 → 整个 core.js 失效）。经 window.PolyGuest 导出、聚合层转挂 PolyAdapters。 */
(function () {

/* 禁言/限制横幅探测（#31）：只扫横幅类容器（alert/banner/notice/toast/tip/warn），
   不扫聊天正文——避免回复内容里出现"封禁"等词造成误报。命中短语需为横幅口径。 */
function guestRestrict() {
  const RE = /已被禁言|禁言至|账号已被封禁|账号被封禁|违反用户使用规范|账号已被限制|功能已被限制|unusual activity|account (?:has been )?(?:suspended|banned|restricted)|rate limit/i;
  const els = document.querySelectorAll('[role="alert"],[class*="banner"],[class*="alert"],[class*="notice"],[class*="toast"],[class*="tip"],[class*="warn"]');
  for (const e of els) {
    const t = (e.innerText || '').trim();
    if (!t || t.length > 400) continue;
    const m = RE.exec(t);
    if (!m) continue;
    const um = /禁言至\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2})[:：](\d{2})/.exec(t);
    let until = 0;
    if (um) until = new Date(+um[1], +um[2] - 1, +um[3], +um[4], +um[5]).getTime();
    return { hit: m[0], until: until, text: t.slice(0, 200) };
  }
  return { hit: null, until: 0, text: '' };
}

// 发送一条消息：粘贴附件 -> 填入文本 -> 点击发送/回车。返回发送前的回复条数。
async function guestSend(cfg, payload) {
  const q = (sels) => {
    for (const s of sels) { try { const el = document.querySelector(s); if (el) return el; } catch (_) {} }
    return null;
  };
  const composer = q(cfg.composer);
  if (!composer) return { ok: false, error: 'NO_COMPOSER' };
  const before = document.querySelectorAll(cfg.response.join(',')).length;

  composer.scrollIntoView({ block: 'center' });
  composer.focus();

  // 附件：构造 File 并以 paste 事件投递（多数站点支持粘贴图片/文件）
  if (payload.files && payload.files.length) {
    try {
      const toBlob = (dataUrl) => {
        const [head, b64] = dataUrl.split(',');
        const mime = (head.match(/data:([^;]+)/) || [])[1] || 'application/octet-stream';
        const bin = atob(b64);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        return new Blob([arr], { type: mime });
      };
      const dt = new DataTransfer();
      for (const f of payload.files) dt.items.add(new File([toBlob(f.dataUrl)], f.name, { type: f.type || 'application/octet-stream' }));
      (q(cfg.composer) || composer).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 1500));
    } catch (e) { /* 附件失败不阻断文本发送 */ }
  }

  // 编辑器可能在等待期间重挂根节点（豆包 tiptap 每轮回复后重挂）：填字前重查，避免向 detached 旧节点投递
  const comp = q(cfg.composer) || composer;
  if (comp.tagName === 'TEXTAREA' || comp.tagName === 'INPUT') {
    const proto = comp.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(comp, payload.text);
    comp.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    comp.focus();
    // 富文本编辑器选区可能为空（重挂后）：显式置入选区末尾，提高 beforeinput 接受率
    try {
      const sel = window.getSelection();
      const rg = document.createRange();
      rg.selectNodeContents(comp);
      rg.collapse(false);
      sel.removeAllRanges();
      sel.addRange(rg);
    } catch (_) {}
    // 富文本编辑器通道差异（live 实测）：千问只认合成 beforeinput(insertText)（execCommand 只改 DOM 不改状态）；
    // 豆包 tiptap 只认 execCommand 产生的可信 beforeinput（合成被忽略）。故先合成、验证接受、未接受回退 execCommand。
    const t = payload.text;
    comp.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: t }));
    comp.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: t }));
    await new Promise(r => setTimeout(r, 350));
    const sendNow = q(cfg.send);
    // 接受判定：DOM 有字，或「真实按钮」enabled（排除消息气泡等非按钮节点误命中造成假接受）
    const accepted = ((q(cfg.composer) || comp).textContent || '').includes(t.slice(0, 24)) ||
      !!(sendNow && sendNow.getClientRects().length > 0 && !sendNow.disabled && sendNow.getAttribute('aria-disabled') !== 'true' &&
        (sendNow.tagName === 'BUTTON' || sendNow.getAttribute('role') === 'button'));
    if (!accepted) {
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, t);
      if (!((q(cfg.composer) || comp).textContent || '').includes(t.slice(0, 24))) {
        const c2 = q(cfg.composer) || comp;
        c2.textContent = t;
        c2.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: t }));
      }
    }
  }
  await new Promise(r => setTimeout(r, 500));

  const visible = (el) => !!el && el.getClientRects().length > 0;
  const enabled = (el) => visible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
  // 富文本编辑器接受输入后可能重挂根节点：读清空/回车一律重查，避免持有 detached 旧节点
  const composerText = () => { const c = q(cfg.composer) || composer; return (c.tagName === 'TEXTAREA' || c.tagName === 'INPUT') ? c.value : (c.textContent || ''); };
  const cleared = () => !composerText().trim();
  const pressEnter = () => {
    const c = q(cfg.composer) || composer;
    for (const type of ['keydown', 'keypress', 'keyup']) {
      c.dispatchEvent(new KeyboardEvent(type, {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true
      }));
    }
  };
  let sent = false;
  if (cfg.enterToSend) { pressEnter(); await new Promise(r => setTimeout(r, 800)); sent = cleared(); }
  if (!sent) {
    const send = q(cfg.send);
    if (enabled(send)) { send.click(); await new Promise(r => setTimeout(r, 900)); sent = cleared(); }
  }
  if (!sent) { pressEnter(); await new Promise(r => setTimeout(r, 700)); }
  return { ok: true, before };
}

// 选择器命中的常是正文块。同一条回复里的图、表格在兄弟节点上。沿父节点收到气泡为止，
// 父级文本突然变长（整段会话）或撞上用户气泡就停。shortcut: 最多 4 层，站点气泡类名不在表里时只靠长度停。
function replyRoot(node) {
  // 父级出现用户气泡/其它消息即视为已到气泡边界；否则短会话里长回复会被判「父级不长」而爬到整段会话
  const USER_SEL = '.msg.user, .msg.human, [class*="user-message"], [class*="human-message"], [data-message-author-role="user"], .segment-user, [class*="msg-user"], [class*="user-msg"], [data-role="user"]';
  let el = node;
  for (let i = 0; i < 4 && el && el.parentElement; i++) {
    const p = el.parentElement;
    if (p === document.body || p === document.documentElement) break;
    try { if (p.querySelector(USER_SEL)) break; } catch (_) {}
    const mark = ((p.getAttribute('data-testid') || '') + ' ' + (p.getAttribute('data-message-author-role') || '') + ' ' + String(p.className || ''));
    if (/send_message|user-message|human-message|ds-think-content/.test(mark)) break;
    const pText = p.innerText || '';
    const eText = el.innerText || '';
    if (pText.length > eText.length * 2 + 800) break;
    if (!/POLYCHAT-AGENT|【第一步】/.test(eText) && /POLYCHAT-AGENT|【第一步】/.test(pText)) break;
    el = p;
    if (/receive_message|segment-assistant|claude-message|speech-text|answerItem|model-response|assistant-message/.test(mark)) break;
  }
  return el || node;
}
function isSvgDumpText(text) {
  const t = String(text || '').trim();
  if (t.length < 180) return false;
  const hits = t.match(/#svg-|@keyframes|stroke-dasharray|stroke-linecap|\.edge-animation|<svg[\s>]|<\/svg>/gi);
  return !!hits && hits.length >= 2;
}
// 各站共用：隐藏的「查看代码」、编译后的 SVG/CSS、页面上很小的头像/图标。内容图（渲染尺寸大）保留。
function slimReplyClone(live, cfg) {
  const root = replyRoot(live);
  const marked = [];
  try {
    root.querySelectorAll('img').forEach((img) => {
      const sig = ((img.getAttribute('class') || '') + ' ' + (img.getAttribute('alt') || '') + ' ' + (img.getAttribute('src') || '')).toLowerCase();
      const box = img.getBoundingClientRect();
      if (/avatar|portrait|用户头像|助手头像/.test(sig) || (box.width > 0 && box.width <= 64 && box.height > 0 && box.height <= 64)) {
        img.setAttribute('data-pc-drop', '1');
        marked.push(img);
      }
    });
    const clone = root.cloneNode(true);
    clone.querySelectorAll('[hidden]').forEach((el) => el.remove());
    const thinkSels = ((cfg && cfg.thinking) || []).join(',');
    if (thinkSels) { try { clone.querySelectorAll(thinkSels).forEach((el) => el.remove()); } catch (_) {} }
    Array.from(clone.querySelectorAll('[style]')).forEach((el) => {
      if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(el.getAttribute('style') || '')) el.remove();
    });
    clone.querySelectorAll('img[data-pc-drop]').forEach((img) => img.remove());
    const dumps = Array.from(clone.querySelectorAll('pre,code,div,span,p')).filter((el) => isSvgDumpText(el.textContent || ''));
    dumps.forEach((el) => {
      if (!el.parentNode) return;
      if (dumps.some((other) => other !== el && el.contains(other))) return;
      el.remove();
    });
    return clone;
  } finally {
    marked.forEach((img) => img.removeAttribute('data-pc-drop'));
  }
}
function guestInvoke(fn, cfg) {
  const lib = [replyRoot, isSvgDumpText, slimReplyClone].map((f) => f.toString()).join('\n');
  return '(function(){\n' + lib + '\n' + fn.toString() + '\nreturn ' + fn.name + '(' + JSON.stringify(cfg) + ');\n})()';
}
// 轮询：最新回复（纯文本 + 原始 HTML）/ 生成信号 / 登录态
function guestPoll(cfg) {
  const q = (sels) => {
    for (const s of sels) { try { const el = document.querySelector(s); if (el) return el; } catch (_) {} }
    return null;
  };
  // 思考占位词（整行）
  const THINK_PLACEHOLDER = /^(正在思考|思考中|深度思考中|正在深度思考|正在搜索|搜索中|正在阅读|阅读中|正在执行|执行中|Thinking|Reasoning|Searching|Executing)(…|\.{3})?$/;
  // 搜索/阅读进度行：「搜索 30 个网页」「阅读 12 个网页」「已完成分析，参考了 10 篇资料」等，均非正文
  const PROGRESS_LINE = /^(搜索|阅读|浏览|查阅|参考|已搜索|已阅读)\s*\d*\s*个?(网页|页面|篇|结果|来源)?\s*(…|\.{3})?$/;
  const ANALYSIS_LINE = /^(?:已完成分析|分析完成|已完成思考|思考完成|已完成检索|检索完成)(?:[，,、\s]*(?:参考|阅读|搜索)了?\s*\d+\s*(?:篇|个)?(?:资料|网页|页面|来源))?[。.]?$/;
  // 纯数字可能是正常答案（「4」）。只有同一行还含思考/进度词时才按占位处理。
  const isPlaceLine = (s) => {
    if (THINK_PLACEHOLDER.test(s) || PROGRESS_LINE.test(s) || ANALYSIS_LINE.test(s) || /^搜索确认/.test(s)) return true;
    const ws = s.split(/\s+/);
    return ws.length > 1 &&
      ws.some((w) => THINK_PLACEHOLDER.test(w) || PROGRESS_LINE.test(w)) &&
      ws.every((w) => THINK_PLACEHOLDER.test(w) || PROGRESS_LINE.test(w) || /^\d+$/.test(w) || /^个?(网页|页面|篇|结果|来源)$/.test(w));
  };
  // 多行占位（「正在思考\n思考中」「正在执行\n搜索 30 个网页」）同样视为无内容：逐行判定
  const isPlaceText = (t) => !!t && t.split(/\n+/).every((l) => { const s = l.trim(); return !s || isPlaceLine(s); });
  // [class*="markdown"] 过宽会命中代码块头/表格工具条等杂节点（元宝：末节点为空工具条→永远判无正文而卡生成中），统一剔除
  const RESP_CHROME = /(__code|__hd|__inner|__lang|__option|__expand|__table|__actions|__toolbar|__footer|__header|actions-sticky)/;
  let nodes = [];
  try { nodes = Array.from(document.querySelectorAll(cfg.response.join(','))).filter((n) => !RESP_CHROME.test(String(n.className))); } catch (_) {}
  const thinkSels = (cfg.thinking || []).join(',');
  const allRespNodes = nodes.slice();
  if (thinkSels) { try { const clean = nodes.filter((n) => !n.closest(thinkSels)); if (clean.length) nodes = clean; } catch (_) {} }
  // 同一回复常同时命中外层气泡与内层正文：优先保留最末的叶子节点，避免外层把思考/工具栏拼进正文
  nodes = nodes.filter((n, i) => !nodes.some((o, j) => j !== i && n.contains(o)));
  const last = nodes[nodes.length - 1] || allRespNodes[allRespNodes.length - 1];
  const stopEl = q(cfg.stop);
  const stopVisible = !!(stopEl && stopEl.getClientRects().length > 0);
  const sendEl = q(cfg.send);
  const sendState = !sendEl ? 'absent'
    : (sendEl.disabled || sendEl.getAttribute('aria-disabled') === 'true' ? 'disabled' : 'enabled');
  const composer = q(cfg.composer);
  const composerEmpty = composer
    ? (composer.value !== undefined ? !composer.value.trim() : !(composer.textContent || '').trim())
    : true;
  let loginHint = false;
  if (!composer) {
    loginHint = !!document.querySelector('a[href*="login"],a[href*="signin"],a[href*="auth"]');
    if (!loginHint) loginHint = /登录|Log in|Sign in|登录后/.test((document.body && document.body.innerText || '').slice(0, 2500));
  }
  /* 登录态探测（只用于状态提示，不阻断游客聊天）：先找账号头像（登录后的锚点），
     再找可见的「登录 / Log in / Sign in」按钮或链接；都没有则返回空，沿用输入框可用性。
     站点差异可在 cfg.userMark / cfg.loginMark 里补选择器。 */
  let auth = '';
  const vis = (el) => !!(el && el.getClientRects().length > 0);
  const qv = (sels) => { for (const s of (sels || [])) { let el = null; try { el = document.querySelector(s); } catch (_) {} if (vis(el)) return el; } return null; };
  if (qv(cfg.userMark)) auth = 'in';
  if (!auth) {
    const av = qv(['img[class*="avatar" i]', 'img[alt*="avatar" i]', 'img[src*="avatar" i]', '[class*="avatar" i] img', '[data-testid*="avatar" i] img']);
    if (av) { const w = av.getBoundingClientRect().width; if (w >= 14 && w <= 120) auth = 'in'; }
  }
  if (!auth) {
    if (qv(cfg.loginMark)) auth = 'out';
    else {
      const cands = document.querySelectorAll('button,a,[role="button"],[data-testid*="login" i]');
      let scanned = 0;
      for (const el of cands) {
        if (++scanned > 200) break;   // 长对话页链接很多：登录入口通常在页首，扫前 200 个即可
        if (!vis(el)) continue;
        const t = (el.innerText || '').trim();
        if (t && t.length <= 10 && /^(登录|立即登录|登录\/注册|注册\/登录|Log ?in|Sign ?in|Sign ?up)$/i.test(t)) { auth = 'out'; break; }
      }
    }
  }
  // 规范化文本：去掉零宽字符与流式光标块，避免「光标闪烁」导致永远判定为仍在生成
  const view = last ? slimReplyClone(last, cfg) : null;
  const rawText = view ? (view.innerText || '') : '';
  const text0 = rawText
    .replace(/[​-‍﻿]/g, '')
    .replace(/^(?:已思考(?:（用时[^）]*）|\([^)]*\))?|思考已完成|已完成思考|已完成分析(?:[，,、\s]*参考了?\s*\d+\s*(?:篇|个)?(?:资料|网页|页面|来源))?)\s*\n?/, '')
    .replace(/[▀-▟█▌▍▎▏\s]+$/, '')
    .trim();
  // Kimi 等站点思考/搜索阶段只渲染进度占位：末条节点含思考容器且尚无「有正文的」markdown → 无内容、仍在生成。
  // 空 markdown 骨架不算正文：搜索阶段站点会先挂空容器，进度词仍留在思考子树里（旧逻辑据此误收尾）。
  let thinkOnly = false;
  if (last && thinkSels) {
    try {
      const hasThink = !!last.querySelector(thinkSels);
      const mdEl = last.querySelector('[class*="markdown"]') || (/markdown/.test(String(last.className)) ? last : null);
      const mdText = mdEl ? (mdEl.innerText || '').trim() : '';
      const hasMd = !!mdText && !isPlaceText(mdText);
      thinkOnly = hasThink && !hasMd;
    } catch (_) {}
  }
  const placeholder = isPlaceText(text0);
  // 本地演示站流式光标仅在生成期间存在、完成即移除：计入 generating，防高负载节流时完成门「假稳定」提前收下半截 JSON。
  // 仅对 cfg.local 启用（真实站点光标生命周期不一，避免常挂光标导致完成门死锁；真实站点由 hxSettle 沉降复抓兜底）。
  const streamCursor = !!cfg.local && /[▀-▟█▌▍▎▏]\s*$/.test(rawText);
  const text = (thinkOnly || placeholder) ? '' : text0;
  let html = (thinkOnly || placeholder) ? '' : (view ? (view.innerHTML || '') : '');
  if (html.length > 200000) html = html.slice(0, 200000);
  const thinkEl = q(cfg.thinking || []);
  const thinkHead = thinkEl ? (thinkEl.innerText || '').slice(0, 40) : '';
  // 思考/执行进度视为生成中；搜索进度头仅在尚无正文时视为生成中（「搜索确认…」是完成态标题）
  const thinkingActive = !!(thinkEl && thinkEl.getClientRects().length > 0 && (
    (/正在思考|思考中|正在执行|执行中|Thinking/.test(thinkHead) && !/已完成/.test(thinkHead)) ||
    (/^(搜索|阅读|浏览|正在搜索)/.test(thinkHead) && !/搜索确认|已完成/.test(thinkHead) && !text0)
  ));
  return {
    count: nodes.length,
    text,
    html,
    thinkHead,
    stopVisible,
    idleSig: cfg.idle ? !!q(cfg.idle) : null,
    streamCursor,
    sendState,
    generating: stopVisible || thinkOnly || thinkingActive || placeholder || streamCursor,
    loggedIn: !!composer,
    loginHint,
    auth,
    composerEmpty,
    url: location.href,
    title: document.title
  };
}

// 抓取页面上全部回复节点（会话接力：从网页导出站点侧会话）
function guestScrape(cfg) {
  const RESP_CHROME = /(__code|__hd|__inner|__lang|__option|__expand|__table|__actions|__toolbar|__footer|__header|actions-sticky)/;
  let nodes = [];
  try { nodes = Array.from(document.querySelectorAll(cfg.response.join(','))).filter((n) => !RESP_CHROME.test(String(n.className))); } catch (_) {}
  // 同一条回复的外层气泡与内层 markdown 都会命中选择器：只保留最外层，避免导出重复
  nodes = nodes.filter((n) => !nodes.some((o) => o !== n && o.contains(n)));
  const thinkSels = (cfg.thinking || []).join(',');
  const PLACEHOLDER = /^(正在思考|思考中|深度思考中|正在深度思考|正在搜索|搜索中|正在阅读|阅读中|正在执行|执行中|Thinking|Reasoning|Searching|Executing)(…|\.{3})?$/;
  const PROGRESS_LINE = /^(搜索|阅读|浏览|查阅|参考|已搜索|已阅读)\s*\d*\s*个?(网页|页面|篇|结果|来源)?\s*(…|\.{3})?$/;
  const isPlaceLine = (s) => {
    if (PLACEHOLDER.test(s) || PROGRESS_LINE.test(s) || /^搜索确认/.test(s)) return true;
    const ws = s.split(/\s+/);
    return ws.length > 1 &&
      ws.some((w) => PLACEHOLDER.test(w) || PROGRESS_LINE.test(w)) &&
      ws.every((w) => PLACEHOLDER.test(w) || PROGRESS_LINE.test(w) || /^\d+$/.test(w) || /^个?(网页|页面|篇|结果|来源)$/.test(w));
  };
  const isPlace = (t) => !!t && t.split(/\n+/).every((l) => { const s = l.trim(); return !s || isPlaceLine(s); });
  const texts = nodes.slice(-60)
    .map((n) => {
      if (thinkSels) {
        try {
          const mdEl = n.querySelector('[class*="markdown"]') || (/markdown/.test(String(n.className)) ? n : null);
          const mdText = mdEl ? (mdEl.innerText || '').trim() : '';
          if (n.querySelector(thinkSels) && (!mdText || isPlace(mdText))) return '';
        } catch (_) {}
      }
      const t = (n.innerText || '').replace(/[​-‍﻿]/g, '').replace(/^(思考已完成|已完成思考)\s*\n?/, '').trim();
      if (isPlace(t)) return '';
      // 去掉开头的思考/搜索进度行（「思考已完成」「搜索确认…」），只留正文
      const lines = t.split('\n');
      while (lines.length && isPlaceLine(lines[0].trim())) lines.shift();
      return lines.join('\n').trim();
    })
    .filter(Boolean);
  const q = (sels) => {
    for (const s of sels) { try { const el = document.querySelector(s); if (el) return el; } catch (_) {} }
    return null;
  };
  return { ok: true, count: nodes.length, texts, loggedIn: !!q(cfg.composer), url: location.href, title: document.title };
}

// 收尾时把宿主不可达的图片收敛掉：blob: 只在站点 origin 有效 → _guest 内 fetch 转 data URL；
// 相对路径补绝对、懒加载属性提升。https 远程图保留原 URL（宿主与离屏窗口均可直载），避免 base64 撑爆 localStorage。
async function guestInlineImages(cfg) {
  const RESP_CHROME = /(__code|__hd|__inner|__lang|__option|__expand|__table|__actions|__toolbar|__footer|__header|actions-sticky)/;
  let nodes = [];
  try { nodes = Array.from(document.querySelectorAll(cfg.response.join(','))).filter((n) => !RESP_CHROME.test(String(n.className))); } catch (_) {}
  const last = nodes[nodes.length - 1];
  if (!last) return { html: '', inlined: 0, resolved: 0 };
  const clone = slimReplyClone(last);
  const cache = (window.__pcImgCache = window.__pcImgCache || new Map());
  let inlined = 0, resolved = 0, budget = 7 * 1024 * 1024;
  const toData = async (url) => {
    if (cache.has(url)) return cache.get(url);
    const blob = await (await fetch(url, { credentials: 'include' })).blob();
    if (blob.size > 2.5 * 1024 * 1024) throw new Error('single image too large');
    const data = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
    if (data.length > budget) throw new Error('image budget exhausted');
    budget -= data.length;
    cache.set(url, data);
    return data;
  };
  for (const img of Array.from(clone.querySelectorAll('img'))) {
    let src = img.getAttribute('src') || '';
    const lazy = img.getAttribute('data-src') || img.getAttribute('data-original') || '';
    if (lazy && (!src || src.length < 64)) { src = lazy; resolved++; }
    if (!src) { img.remove(); continue; }
    if (/^(https?:|data:)/i.test(src)) continue;
    try {
      const abs = new URL(src, location.href).toString();
      if (/^blob:/i.test(abs)) { img.setAttribute('src', await toData(abs)); inlined++; }
      else { img.setAttribute('src', abs); resolved++; }
    } catch (_) { /* 保留原 src：宿主侧兜底 chip 接管，不静默丢图 */ }
  }
  return { html: clone.innerHTML, inlined, resolved };
}

// 当前窗口的网页侧会话身份：cid 从 URL 解析（各站 convRe），标题优先取历史列表里命中 cid 的锚点文本。
// 抓取/发送/Agent 循环都只认「当前加载的会话 DOM」，历史侧栏只是链接——关联绑定靠这里拿到确定性身份。
// SPA 无锚点站点（千问 data-session-id / 元宝 data-conversation-id）回落到活动项属性。
function guestConvInfo(cfg) {
  const url = location.href;
  let cid = '';
  if (cfg.convRe) { try { const m = url.match(new RegExp(cfg.convRe)); if (m) cid = m[1]; } catch (_) {} }
  if (!cid && cfg.local) cid = 'demo-local';
  if (!cid) {
    const el = document.querySelector('[data-conversation-id][class*="active"], [data-conversation-id].active');
    if (el) cid = el.getAttribute('data-conversation-id') || '';
  }
  if (!cid) {
    const s = document.querySelector('[data-session-id][data-session-active="true"]');
    if (s) cid = s.getAttribute('data-session-id') || '';
  }
  let title = (document.title || '').trim();
  if (cid) {
    const a = Array.from(document.querySelectorAll('a[href]')).find((x) => (x.getAttribute('href') || '').includes(cid));
    if (a) title = ((a.innerText || '').trim().split('\n')[0] || title).slice(0, 60);
  }
  const q = (sels) => { for (const s of sels) { try { const el = document.querySelector(s); if (el) return el; } catch (_) {} } return null; };
  return { cid, url, title, loggedIn: !!q(cfg.composer) };
}

// 站点历史会话列表（只读 DOM）：锚点 href 命中 convRe + 元宝式 data-conversation-id + 千问式 data-session-id。
function guestHistory(cfg) {
  const out = [], seen = new Set();
  const push = (cid, url, title) => {
    if (!cid || seen.has(cid)) return;
    seen.add(cid);
    out.push({ cid, url, title: ((title || '').trim().split('\n')[0] || cid).slice(0, 48) });
  };
  if (cfg.convRe) {
    let re = null; try { re = new RegExp(cfg.convRe); } catch (_) {}
    if (re) Array.from(document.querySelectorAll('a[href]')).forEach((a) => {
      const h = a.getAttribute('href') || '';
      const m = h.match(re);
      if (m) { try { push(m[1], new URL(h, location.href).toString(), a.innerText); } catch (_) {} }
    });
  }
  Array.from(document.querySelectorAll('[data-conversation-id]')).forEach((el) => {
    const cid = el.getAttribute('data-conversation-id');
    const aid = el.getAttribute('dt-agent-id') || location.pathname.split('/')[2] || '';
    if (cid && aid) push(cid, location.origin + '/chat/' + aid + '/' + cid, el.innerText);
  });
  // 千问式 SPA 虚拟列表：div[data-session-id][data-session-switch-target=normal]（tools 按钮 target=session-tools 已排除）
  if (cfg.convPath) Array.from(document.querySelectorAll('[data-session-id][data-session-switch-target="normal"]')).forEach((el) => {
    const cid = el.getAttribute('data-session-id');
    if (cid) { try { push(cid, new URL(cfg.convPath + cid, location.href).toString(), el.innerText); } catch (_) {} }
  });
  return out.slice(0, 30);
}

window.isSvgDumpText = isSvgDumpText;
window.PolyGuest = { guestSend, guestPoll, guestRestrict, guestScrape, guestInlineImages, guestConvInfo, guestHistory, guestInvoke, isSvgDumpText };
})();