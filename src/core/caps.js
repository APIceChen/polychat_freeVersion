/* 聚言 PolyChat — 站点能力图标：适配声明的一览（链接窗口 / 站点工具栏 / 本地大脑卡）
 * 能力来自各站点适配的 cfg.caps（见 src/adapters/*.js）。站点改版只需改对应适配文件：
 *   caps        支持的生成 / 交互能力（chat 文本、vision 识图、image 图片、video 视频、search 联网、think 深度思考、local 本机工具）
 *   capsLogin   其中需要登录站点账号才解锁的能力（图标降透明度 + Tooltip 标注「需登录」）
 *   capsLoginAll 整站需要登录账号（锁形图标 + Tooltip 说明）
 * 仅为信息展示，不改变发送链路；悬停看文字说明，避免在界面上堆文字。 */
'use strict';
const SITE_CAP_META = {
  chat: {
    label: '文本生成',
    svg: '<path d="M5.2 3.6h7.6a2 2 0 0 1 2 2v4.4a2 2 0 0 1-2 2H9.4l-3.2 2.4v-2.4H5.2a2 2 0 0 1-2-2V5.6a2 2 0 0 1 2-2z"/><path d="M6.2 6.6h5.6M6.2 9.2h3.4"/>'
  },
  vision: {
    label: '识图 · 图片输入',
    svg: '<path d="M2.3 9S4.9 4.7 9 4.7 15.7 9 15.7 9 13.1 13.3 9 13.3 2.3 9 2.3 9z"/><circle cx="9" cy="9" r="1.7"/>'
  },
  image: {
    label: '图片生成',
    svg: '<rect x="2.2" y="4.4" width="10.6" height="9.6" rx="1.8"/><circle cx="5.4" cy="7.6" r=".9"/><path d="m2.6 12.4 3.3-2.9 2.4 2 2-1.7 2.1 1.8"/><path d="M14.6 1.8v3M13.1 3.3h3"/>'
  },
  video: {
    label: '视频生成',
    svg: '<rect x="2.2" y="4.8" width="9" height="8.4" rx="1.8"/><path d="m11.2 8 4.1-2.1v6.2L11.2 10z"/>'
  },
  search: {
    label: '联网搜索',
    svg: '<circle cx="9" cy="9" r="6.3"/><path d="M2.7 9h12.6"/><path d="M9 2.7c1.7 1.7 2.7 3.9 2.7 6.3S10.7 13.6 9 15.3C7.3 13.6 6.3 11.4 6.3 9S7.3 4.4 9 2.7z"/>'
  },
  think: {
    label: '深度思考',
    svg: '<path d="M9 2.8a4.1 4.1 0 0 1 2.4 7.4c-.4.3-.6.7-.6 1.2H7.2c0-.5-.2-.9-.6-1.2A4.1 4.1 0 0 1 9 2.8z"/><path d="M7.3 13.4h3.4M7.9 15.2h2.2"/>'
  },
  local: {
    label: '本机工具调用',
    svg: '<path d="M11.4 3.1a3.1 3.1 0 0 0-4 4L3 11.5 6.5 15l4.4-4.4a3.1 3.1 0 0 0 4-4l-2.2 2.2-2.1-2.1z"/>'
  },
  lock: {
    label: '需登录',
    svg: '<rect x="4.8" y="8.2" width="8.4" height="6" rx="1.5"/><path d="M6.7 8.2V6.4a2.3 2.3 0 0 1 4.6 0v1.8"/>'
  }
};
function capSvg(k, size) {
  const m = SITE_CAP_META[k];
  if (!m) return '';
  return '<svg viewBox="0 0 18 18" width="' + (size || 13) + '" height="' + (size || 13) + '" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + m.svg + '</svg>';
}
function capsOf(p) {
  const list = p && Array.isArray(p.caps) ? p.caps : [];
  return list.map((c) => (typeof c === 'string' ? { k: c } : c)).filter((c) => c && SITE_CAP_META[c.k]);
}
function capStripHtml(p, opts) {
  const caps = capsOf(p);
  if (!caps.length) return '';
  const gated = new Set(p && Array.isArray(p.capsLogin) ? p.capsLogin : []);
  const allLogin = !!(p && p.capsLoginAll);
  const side = !!(opts && opts.side);
  let h = '<span class="pcaps"' + (side ? ' data-tip-side' : '') + ' aria-label="站点能力">';
  caps.forEach((c) => {
    const need = gated.has(c.k);
    const label = SITE_CAP_META[c.k].label;
    h += '<span class="pcap' + (need ? ' need-login' : '') + '" data-cap="' + c.k + '" data-cap-label="' + esc(label) + '"' +
      (need ? ' data-login="1"' : '') +
      ' data-tip="' + esc(label + (need ? ' · 需登录' : '')) + '" aria-label="' + esc(label + (need ? '（需登录）' : '')) + '">' + capSvg(c.k) + '</span>';
  });
  if (allLogin) {
    h += '<span class="pcap lock" data-lock="all" data-tip="该站点需登录账号后使用" aria-label="需登录账号">' + capSvg('lock', 12) + '</span>';
  } else if (gated.size) {
    const names = [...gated].map((k) => (SITE_CAP_META[k] || {}).label).filter(Boolean);
    h += '<span class="pcap lock" data-lock="part" data-tip="' + esc(names.join('、') + ' 需登录该站点账号') + '" aria-label="部分能力需登录">' + capSvg('lock', 12) + '</span>';
  }
  return h + '</span>';
}
/* 登录态变化后刷新能力条：auth='in' 时「需登录」标注与锁标消失；'out' 或未知时保留（保守声明）。
   链接窗口卡片在 patchCard 里调用，站点工具栏在 pollOne 里调用。 */
function applyCapAuth(root, auth) {
  if (!root) return;
  root.querySelectorAll('.pcap[data-cap]').forEach((el) => {
    if (el.getAttribute('data-login') !== '1') return;
    const need = auth !== 'in';
    const label = el.getAttribute('data-cap-label') || '';
    el.classList.toggle('need-login', need);
    el.setAttribute('data-tip', label + (need ? ' · 需登录' : ''));
    el.setAttribute('aria-label', label + (need ? '（需登录）' : ''));
  });
  const lock = root.querySelector('.pcap.lock[data-lock]');
  if (lock) lock.hidden = auth === 'in';
}
