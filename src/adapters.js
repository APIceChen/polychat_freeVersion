/* 聚言 PolyChat — 站点适配器
 * 每个站点的选择器均为「候选列表」，按顺序命中第一个存在的元素。
 * 站点改版时可在侧栏「调校」里覆盖选择器，无需改代码。
 */
(function () {
  const PROVIDERS = [
    {
      id: 'deepseek', name: 'DeepSeek', short: 'DS', hue: '#4d6bfe',
      url: 'https://chat.deepseek.com/',
      convRe: '\\/chat\\/(?:s\\/)?([0-9a-f]{8}-[0-9a-f-]{27,})', convPath: '/a/chat/s/',
      loginHosts: ['login', 'signin', 'sign_in', 'auth'],
      composer: ['textarea#chat-input', 'textarea[placeholder]', 'textarea'],
      // 空闲信号已 live 实测（2026-12-03 重新登录后 4 次只读演练，见 test-external/probe-idle*.mjs）：不可用，故不启用 cfg.idle。
      // 实测：会话页输入框是 textarea._27c9245（无 #chat-input，靠 placeholder/textarea 兜底命中）；发送/停止共用同一个
      // .ds-button--primary.ds-button--circle 按钮，类名两态相同，仅 svg 图标切换（发送 d^=M8.3125 / 停止 d^=M34,18 / 瞬态 d^=M2 4.88）。
      // 停止图标转瞬即逝，文本平台期(>=2.4s)即翻回发送图标 → 基于图标的 idleSig 恰在危险的「中途平台期」读作空闲，挡不住早收（零增益），
      // 且选择器失配会令 idleVeto 恒真→完成门死锁。首命中精度改由 hxSettle 沉降复抓兜底（演练 repairs=0，含 12 步多工具长轮）。
      send: ['div[role="button"]:has(svg)', '.ds-button--primary'],
      // 旧 stop 选择器已失配（生成全程 [class*=stop] 不命中）；真实停止信号是上述 primary 圆钮图标切换，但瞬态不可靠，留作他版兜底
      stop: ['div[role="button"] .ds-icon-stop', '[class*="stop"]'],
      response: ['.ds-markdown'],
      enterToSend: true
    },
    {
      id: 'kimi', name: 'Kimi', short: 'KM', hue: '#7c5cff',
      url: 'https://www.kimi.com/',
      convRe: '\\/chat\\/(?:s\\/)?([0-9a-f]{8}-[0-9a-f-]{27,})', convPath: '/chat/',
      loginHosts: ['login', 'signin', 'passport', 'auth'],
      composer: ['div.chat-input-editor', 'div[contenteditable="true"]', 'textarea'],
      send: ['div.send-button-container', 'button[class*="send"]', '[class*="send-btn"]'],
      stop: ['[class*="stop"]', '[class*="loading"] svg'],
      thinking: ['.thinking-container', '[class*="process-flow"]'],
      response: ['.segment-assistant .markdown-container', '.markdown-container', '.segment-assistant'],
      enterToSend: true
    },
    {
      id: 'doubao', name: '豆包', short: 'DB', hue: '#ff4d6d',
      url: 'https://www.doubao.com/chat/',
      convRe: '\\/chat\\/([0-9]{6,})', convPath: '/chat/',
      loginHosts: ['login', 'signin', 'passport', 'auth'],
      composer: ['textarea.semi-input-textarea', 'textarea[placeholder]', 'textarea', 'div[contenteditable="true"]'],
      send: ['#flow-end-msg-send', 'button[data-testid="chat_input_send_button"]', '[data-testid*="send"]', 'button[class*="send"]'],
      stop: ['[data-testid="chat_input_stop_button"]', '[class*="stop"]'],
      response: ['[data-testid="receive_message"]', '[data-testid="receive_message_text"]', '.flow-markdown-body', '[class*="receive"] [class*="markdown"]'],
      enterToSend: true
    },
    {
      id: 'yuanbao', name: '腾讯元宝', short: 'YB', hue: '#00c4b3',
      url: 'https://yuanbao.tencent.com/chat',
      convRe: '\\/chat\\/[^/]+\\/([0-9a-zA-Z_-]{6,})', convPath: '',
      loginHosts: ['login', 'signin', 'passport', 'auth'],
      composer: ['div.ql-editor[contenteditable="true"]', 'div[contenteditable="true"]', 'textarea'],
      send: ['#yuanbao-send-btn', '[class*="send-btn"]', 'button[class*="send"]'],
      stop: ['[class*="stop"]', '[class*="loading-btn"]'],
      response: ['.agent-chat__speech-text', '[class*="hunyuan"] [class*="common-markdown"]:not([class*="common-markdown__"])', '[class*="bot"] [class*="markdown"]:not([class*="__"])', '.markdown-body', '[class*="reasoner__text"] [class*="common-markdown"]:not([class*="common-markdown__"])', '[class*="speech-text"] [class*="common-markdown"]:not([class*="common-markdown__"]):not([class*="reasoner__think"] *)'],
      enterToSend: false
    },
    {
      id: 'qianwen', name: '通义千问', short: 'QW', hue: '#a855f7',
      url: 'https://www.tongyi.com/qianwen',
      convRe: '\\/(?:chat|session)\\/([0-9a-zA-Z_-]{8,})', convPath: '/qianwen/chat/',
      loginHosts: ['login', 'signin', 'passport', 'auth', 'account.aliyun'],
      composer: ['textarea[placeholder]', 'div[contenteditable="true"]', 'textarea'],
      send: ['[class*="sendBtn"]', '[class*="send-btn"]', 'button[class*="send"]'],
      stop: ['[class*="stop"]', '[class*="pause"]'],
      response: ['[class*="answerItem"] [class*="markdown"]', '[class*="answer"] [class*="markdown"]', '.tongyi-markdown', '[class*="markdown"]'],
      enterToSend: true
    },
    {
      id: 'chatgpt', name: 'ChatGPT', short: 'GP', hue: '#10a37f',
      url: 'https://chatgpt.com/',
      convRe: '\\/c\\/([0-9a-f]{8}-[0-9a-f-]{27,})', convPath: '/c/',
      loginHosts: ['auth.openai', 'auth0', 'login', 'signin'],
      composer: ['#prompt-textarea', 'div[contenteditable="true"]', 'textarea'],
      send: ['button[data-testid="send-button"]', 'button[aria-label*="Send"]', 'button[aria-label*="发送"]'],
      stop: ['button[data-testid="stop-button"]', 'button[aria-label*="Stop"]'],
      response: ['[data-message-author-role="assistant"]'],
      enterToSend: true
    },
    {
      id: 'claude', name: 'Claude', short: 'CL', hue: '#d97757',
      url: 'https://claude.ai/new',
      convRe: '\\/chat\\/([0-9a-f]{8}-[0-9a-f-]{27,})', convPath: '/chat/',
      loginHosts: ['login', 'signin', 'auth'],
      composer: ['div[contenteditable="true"]', 'textarea'],
      send: ['button[aria-label="Send Message"]', 'button[aria-label="Send message"]', 'button[aria-label*="Send"]'],
      stop: ['button[aria-label*="Stop"]', 'button[aria-label*="stop"]'],
      response: ['.font-claude-message', '[data-is-streaming]', 'div[class*="claude-response"]', '[class*="font-claude"]'],
      enterToSend: true
    },
    {
      id: 'gemini', name: 'Gemini', short: 'GE', hue: '#4285f4',
      url: 'https://gemini.google.com/app',
      convRe: '\\/app\\/([0-9a-f]{12,})', convPath: '/app/',
      loginHosts: ['accounts.google', 'signin', 'login'],
      composer: ['rich-textarea div.ql-editor', 'div.ql-editor[contenteditable="true"]', 'div[contenteditable="true"]', 'textarea'],
      send: ['button.send-button', 'button[aria-label*="Send"]', 'button[aria-label*="发送"]'],
      stop: ['button[aria-label*="Stop"]', '.stop-icon'],
      response: ['message-content.model-response-text', 'model-response .markdown', 'message-content'],
      enterToSend: true
    },
    {
      id: 'demo', name: '演示站点', short: '演', hue: '#f5b83d',
      url: 'demo-site.html', local: true,
      loginHosts: [],
      composer: ['textarea#chat-input'],
      send: ['#send-btn'],
      stop: ['#stop-btn'],
      response: ['.demo-reply'],
      enterToSend: true
    }
  ];

  /* ----------  guest 侧脚本（序列化后注入 webview 执行） ---------- */
  // 注意：guest 函数经 toString 序列化注入，闭包外常量不会随行，判定helper必须写在函数体内。

  // 发送一条消息：粘贴附件 -> 填入文本 -> 点击发送/回车。返回发送前的回复条数。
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
        composer.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        await new Promise(r => setTimeout(r, 1500));
      } catch (e) { /* 附件失败不阻断文本发送 */ }
    }

    if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
      const proto = composer.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(composer, payload.text);
      composer.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      composer.focus();
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, payload.text);
      if (!(composer.textContent || '').includes(payload.text.slice(0, 24))) {
        composer.textContent = payload.text;
        composer.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: payload.text }));
      }
    }
    await new Promise(r => setTimeout(r, 500));

    const visible = (el) => !!el && el.getClientRects().length > 0;
    const enabled = (el) => visible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
    const composerText = () => (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') ? composer.value : (composer.textContent || '');
    const cleared = () => !composerText().trim();
    const pressEnter = () => {
      for (const type of ['keydown', 'keypress', 'keyup']) {
        composer.dispatchEvent(new KeyboardEvent(type, {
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

  // 轮询：最新回复（纯文本 + 原始 HTML）/ 生成信号 / 登录态
  function guestPoll(cfg) {
    const q = (sels) => {
      for (const s of sels) { try { const el = document.querySelector(s); if (el) return el; } catch (_) {} }
      return null;
    };
    // 思考占位词（整行）
    const THINK_PLACEHOLDER = /^(正在思考|思考中|深度思考中|正在深度思考|正在搜索|搜索中|正在阅读|阅读中|正在执行|执行中|Thinking|Reasoning|Searching|Executing)(…|\.{3})?$/;
    // 搜索/阅读进度行：「搜索 30 个网页」「阅读 12 个网页」等，均非正文
    const PROGRESS_LINE = /^(搜索|阅读|浏览|查阅|参考|已搜索|已阅读)\s*\d*\s*个?(网页|页面|篇|结果|来源)?\s*(…|\.{3})?$/;
    const isPlaceLine = (s) => THINK_PLACEHOLDER.test(s) || PROGRESS_LINE.test(s) || /^搜索确认/.test(s) ||
      s.split(/\s+/).every((w) => THINK_PLACEHOLDER.test(w) || PROGRESS_LINE.test(w) || /^\d+$/.test(w) || /^个?(网页|页面|篇|结果|来源)$/.test(w));
    // 多行占位（「正在思考\n思考中」「正在执行\n搜索 30 个网页」）同样视为无内容：逐行判定
    const isPlaceText = (t) => !!t && t.split(/\n+/).every((l) => { const s = l.trim(); return !s || isPlaceLine(s); });
    // [class*="markdown"] 过宽会命中代码块头/表格工具条等杂节点（元宝：末节点为空工具条→永远判无正文而卡生成中），统一剔除
    const RESP_CHROME = /(__code|__hd|__inner|__lang|__option|__expand|__table|__actions|__toolbar|__footer|__header|actions-sticky)/;
    let nodes = [];
    try { nodes = Array.from(document.querySelectorAll(cfg.response.join(','))).filter((n) => !RESP_CHROME.test(String(n.className))); } catch (_) {}
    const last = nodes[nodes.length - 1];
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
    // 规范化文本：去掉零宽字符与流式光标块，避免「光标闪烁」导致永远判定为仍在生成
    const rawText = last ? (last.innerText || '') : '';
    const text0 = rawText
      .replace(/[​-‍﻿]/g, '')
      .replace(/[▀-▟█▌▍▎▏\s]+$/, '')
      .trim();
    // Kimi 等站点思考/搜索阶段只渲染进度占位：末条节点含思考容器且尚无「有正文的」markdown → 无内容、仍在生成。
    // 空 markdown 骨架不算正文：搜索阶段站点会先挂空容器，进度词仍留在思考子树里（旧逻辑据此误收尾）。
    const thinkSels = (cfg.thinking || []).join(',');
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
    let html = (thinkOnly || placeholder) ? '' : (last ? (last.innerHTML || '') : '');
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
      stopVisible,
      idleSig: cfg.idle ? !!q(cfg.idle) : null,
      streamCursor,
      sendState,
      generating: stopVisible || thinkOnly || thinkingActive || placeholder || streamCursor,
      loggedIn: !!composer,
      loginHint,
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
    const isPlaceLine = (s) => PLACEHOLDER.test(s) || PROGRESS_LINE.test(s) || /^搜索确认/.test(s) ||
      s.split(/\s+/).every((w) => PLACEHOLDER.test(w) || PROGRESS_LINE.test(w) || /^\d+$/.test(w) || /^个?(网页|页面|篇|结果|来源)$/.test(w));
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
        const t = (n.innerText || '').replace(/[​-‍﻿]/g, '').replace(/^思考已完成\s*\n?/, '').trim();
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
    const clone = last.cloneNode(true);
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
  function guestConvInfo(cfg) {
    const url = location.href;
    let cid = '';
    if (cfg.convRe) { try { const m = url.match(new RegExp(cfg.convRe)); if (m) cid = m[1]; } catch (_) {} }
    if (!cid && cfg.local) cid = 'demo-local';
    if (!cid) {
      const el = document.querySelector('[data-conversation-id][class*="active"], [data-conversation-id].active');
      if (el) cid = el.getAttribute('data-conversation-id') || '';
    }
    let title = (document.title || '').trim();
    if (cid) {
      const a = Array.from(document.querySelectorAll('a[href]')).find((x) => (x.getAttribute('href') || '').includes(cid));
      if (a) title = ((a.innerText || '').trim().split('\n')[0] || title).slice(0, 60);
    }
    const q = (sels) => { for (const s of sels) { try { const el = document.querySelector(s); if (el) return el; } catch (_) {} } return null; };
    return { cid, url, title, loggedIn: !!q(cfg.composer) };
  }

  // 站点历史会话列表（只读 DOM）：锚点 href 命中 convRe + 元宝式 data-conversation-id 节点。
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
    return out.slice(0, 30);
  }

  window.PolyAdapters = { PROVIDERS, guestSend, guestPoll, guestRestrict, guestScrape, guestInlineImages, guestConvInfo, guestHistory };
})();