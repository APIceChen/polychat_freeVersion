/* 聚言 PolyChat — 站点品牌 Logo（本地 SVG/PNG，不依赖外网） *
 * 统一由 pavatarHtml(provider) 生成头像；渲染侧与 PNG 导出共用同一套源文件。 */
'use strict';
  const PROVIDER_LOGOS = {
    deepseek: { src: 'logos/deepseek.svg', bg: '#4d6bfe' },
    qianwen: { src: 'logos/qwen.svg', bg: '#6950ef' },
    kimi: { src: 'logos/kimi.png', bg: '#0b0b0d' },
    doubao: { src: 'logos/doubao.png', bg: '#e8f1ff' },
    yuanbao: { src: 'logos/yuanbao.png', bg: '#ffffff' },
    chatgpt: { src: 'logos/chatgpt.svg', bg: '#101214' },
    claude: { src: 'logos/claude.svg', bg: '#d97757' },
    gemini: { src: 'logos/gemini.svg', bg: 'linear-gradient(135deg,#4285f4,#9b72cb)' },
    demo: { src: 'logos/demo.svg', bg: '#b45309' },
    brain: { src: 'logos/brain.svg', bg: '#7c3aed' }
  };
  function providerLogo(pid) { return PROVIDER_LOGOS[pid] || null; }
  function pavatarHtml(p, cls) {
    const logo = p && providerLogo(p.id);
    if (!logo) {
      return '<span class="pavatar' + (cls ? ' ' + cls : '') + '" style="background:' + esc(p && p.hue) + '">' + esc(p && p.short) + '</span>';
    }
    return '<span class="pavatar pavatar-logo' + (cls ? ' ' + cls : '') + '" style="background:' + logo.bg + '">' +
      '<img src="' + logo.src + '" alt="' + esc(p.name) + '">' +
    '</span>';
  }