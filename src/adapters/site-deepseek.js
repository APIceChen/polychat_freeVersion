/* 站点插件：DeepSeek（继承 SiteAdapter，只声明本站差异） */
'use strict';
class DeepSeekAdapter extends SiteAdapter {
  constructor() {
    super();
    this.cfg = {
      id: 'deepseek', name: 'DeepSeek', short: 'DS', hue: '#4d6bfe',
      url: 'https://chat.deepseek.com/',
      // 能力声明：文本 + 联网搜索 + 深度思考；无图片/视频生成。
      caps: ['chat', 'search', 'think'],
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
      thinking: ['.ds-think-content', '[class*="thinking" i]', '[class*="reasoning" i]'],
      response: ['.ds-assistant-message-main-content', '.ds-markdown'],
      enterToSend: true
    };
  }
}
registerAdapter(DeepSeekAdapter);

registerReplyRenderAdapter('deepseek', {
  processLine: /^(已搜索|搜索|阅读|浏览|查阅|参考)\s*\d*\s*个?(关键词|网页|页面|篇|资料|来源)/,
  normalize(doc) {
    doc.querySelectorAll('div,span,p,button').forEach((el) => {
      if (!el.parentNode || el.querySelector('pre,table')) return;
      const t = (el.textContent || '').replace(/\s+/g, '');
      if (t === 'json复制下载' || t === 'json复制' || t === '复制下载') el.remove();
    });
  }
});

function deepseekRead() {
  const mains = Array.from(document.querySelectorAll('.ds-assistant-message-main-content'));
  const main = mains[mains.length - 1] || null;
  let msg = (main && (main.closest('.ds-message') || main.parentElement)) || document.body;
  // 容器里有多条助手消息时（.ds-message 命中整段会话），向上收窄到只包住当前这条回答的回合
  if (main && msg.querySelectorAll('.ds-assistant-message-main-content').length > 1) {
    let cur = main;
    while (cur.parentElement && cur.parentElement !== document.body && cur.parentElement.querySelectorAll('.ds-assistant-message-main-content').length <= 1) cur = cur.parentElement;
    msg = cur;
  }
  const seen = new Set();
  const links = [];
  msg.querySelectorAll('a[href^="http"]').forEach((a) => {
    const href = a.href || '';
    const key = href.split('#')[0];
    if (!key || seen.has(key)) return;
    seen.add(key);
    const t = (a.innerText || '').replace(/\s+/g, ' ').trim();
    if (t) links.push({ t: t.slice(0, 80), href });
  });
  const thinks = Array.from(msg.querySelectorAll('.ds-think-content'));
  const think = thinks.length ? (thinks[thinks.length - 1].innerText || '').trim() : '';
  return { think, links, url: location.href };
}