/* 聚言 PolyChat — 回复渲染适配底座
 * 通用管线：安全净化（rich.js）→ 站点 normalize → 通用装饰（代码/表格/图片）→ 站点 decorate
 * 站点插件只需注册差异，不改共享渲染代码；未注册站点自动使用通用底座。
 * classic script：加载于 adapters/* 之前，站点插件可调用 registerReplyRenderAdapter。
 */
'use strict';

class ReplyRenderAdapter {
  constructor(id, hooks = {}) {
    this.id = id;
    this.removeSelectors = Array.isArray(hooks.removeSelectors) ? hooks.removeSelectors : [];
    this.processLine = hooks.processLine || null;
    this.normalize = typeof hooks.normalize === 'function' ? hooks.normalize : null;
    this.decorate = typeof hooks.decorate === 'function' ? hooks.decorate : null;
  }

  apply(doc, ctx = {}) {
    for (const sel of this.removeSelectors) {
      try { doc.querySelectorAll(sel).forEach((el) => el.remove()); } catch (_) {}
    }
    if (this.processLine) markProcessLine(doc, this.processLine);
    if (this.normalize) this.normalize(doc, ctx);
  }

  afterRender(container, ctx = {}) {
    if (this.decorate) this.decorate(container, ctx);
  }
}

const REPLY_RENDER_ADAPTERS = new Map();
function registerReplyRenderAdapter(id, hooks = {}) {
  const adapter = new ReplyRenderAdapter(id, hooks);
  REPLY_RENDER_ADAPTERS.set(id, adapter);
  return adapter;
}
function replyRenderAdapterOf(id) {
  return id ? (REPLY_RENDER_ADAPTERS.get(id) || null) : null;
}
function listReplyRenderAdapters() {
  return Array.from(REPLY_RENDER_ADAPTERS.keys());
}

/* 站方「搜索 2 个关键词，参考 9 篇资料」一类过程行：压成一行小 chip，不再占据正文段落。
   仅替换「整段文字就是过程行」的节点，且跳过含图片/代码/表格的容器，避免误伤正文。 */
function markProcessLine(doc, re) {
  const nodes = Array.from(doc.body.querySelectorAll('div,span,p'));
  for (const el of nodes) {
    if (!el.parentNode) continue;
    if (el.querySelector('img,pre,table,ul,ol')) continue;
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 80 || !re.test(text)) continue;
    // 找到正文顶层块（单子节点链上移），用 chip 取代整个过程块；图标等空壳由后续清理移除。
    let top = el;
    while (top.parentElement && top.parentElement !== doc.body && top.parentElement.children.length === 1) top = top.parentElement;
    const chip = doc.createElement('div');
    chip.className = 'reply-process';
    chip.textContent = text;
    top.replaceWith(chip);
    return true;
  }
  return false;
}

window.PolyReplyRender = {
  ReplyRenderAdapter,
  adapters: listReplyRenderAdapters,
  of: replyRenderAdapterOf
};