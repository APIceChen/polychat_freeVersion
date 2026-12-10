/* 聚言 PolyChat — 首帧主题引导（head 内同步执行，CSP 允许 self 脚本）
 * 只做读取与 html 属性预设，控件绑定与持久化在 appearance.js。 */
(function () {
  try {
    var a = JSON.parse(localStorage.getItem('pc.appearance') || '{}') || {};
    var theme = a.theme === 'light' || a.theme === 'dark' ? a.theme
      : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    var root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.themeMode = a.theme || 'system';
    var dim = Number(a.dim);
    if (dim) root.style.setProperty('--bg-image-opacity', String(dim / 100));
    if (a.bg) root.dataset.bg = a.bg;
    root.dataset.density = a.density === 'compact' ? 'compact' : 'comfortable';
    root.dataset.readSize = ['small', 'normal', 'large'].includes(a.size) ? a.size : 'normal';
    var hist = []; try { hist = JSON.parse(localStorage.getItem('pc.history') || '[]') || []; } catch (_) {}
    root.dataset.conv = Array.isArray(hist) && hist.length ? 'active' : 'empty';
    if (JSON.parse(localStorage.getItem('pc.topbarPinned') || 'true') === false) root.dataset.topbarCollapsed = '1';
  } catch (_) {}
})();