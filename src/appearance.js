/* 聚言 PolyChat — 外观：系统/深色/浅色主题 + 背景预设/自定义图片 *
 * classic script：加载在 core.js 之后，尽早应用，避免首屏闪烁。 */
'use strict';
  const APPEARANCE_DEFAULTS = { theme: 'system', bg: 'aurora', image: '', dim: 55, density: 'comfortable', size: 'normal' };
  let appearanceState = Object.assign({}, APPEARANCE_DEFAULTS, store.get('appearance', null) || {});
  const appearanceMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function appearanceTheme() {
    if (appearanceState.theme === 'light' || appearanceState.theme === 'dark') return appearanceState.theme;
    return appearanceMedia && appearanceMedia.matches ? 'dark' : 'light';
  }
  function appearanceBrief() {
    const t = appearanceState.theme === 'system' ? '跟随系统' : (appearanceState.theme === 'light' ? '浅色' : '深色');
    const b = { aurora: '极光', plain: '纯净', grid: '网格', image: '自定义图片' }[appearanceState.bg] || '极光';
    const d = appearanceState.density === 'compact' ? '紧凑' : '舒适';
    const s = { small: '小字', large: '大字' }[appearanceState.size] || '标准字';
    return t + ' · ' + b + ' · ' + d + ' · ' + s;
  }
  function applyAppearance() {
    const theme = appearanceTheme();
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.themeMode = appearanceState.theme;
    document.documentElement.dataset.bg = appearanceState.bg;
    const density = appearanceState.density === 'compact' ? 'compact' : 'comfortable';
    const readSize = ['small', 'normal', 'large'].includes(appearanceState.size) ? appearanceState.size : 'normal';
    document.documentElement.dataset.density = density;
    document.documentElement.dataset.readSize = readSize;
    document.documentElement.style.setProperty('--bg-image-opacity', String((Number(appearanceState.dim) || 55) / 100));
    if (document.body) document.body.dataset.bg = appearanceState.bg;
    const bg = document.getElementById('appBg');
    /* 只有图片模式写内联 URL，否则会覆盖网格的 CSS 渐变背景 */
    if (bg) bg.style.backgroundImage = (appearanceState.bg === 'image' && appearanceState.image) ? 'url("' + appearanceState.image + '")' : '';
    const brief = document.getElementById('acctAppearanceBrief');
    if (brief) brief.textContent = appearanceBrief();
    document.querySelectorAll('#themeSeg [data-theme]').forEach((b) => b.classList.toggle('on', b.dataset.theme === appearanceState.theme));
    document.querySelectorAll('#bgSeg [data-bg]').forEach((b) => b.classList.toggle('on', b.dataset.bg === appearanceState.bg));
    document.querySelectorAll('#densitySeg [data-density]').forEach((b) => b.classList.toggle('on', b.dataset.density === density));
    document.querySelectorAll('#sizeSeg [data-size]').forEach((b) => b.classList.toggle('on', b.dataset.size === readSize));
    const row = document.getElementById('bgImageRow');
    const dim = document.getElementById('bgDimRow');
    const dimVal = document.getElementById('bgDimVal');
    const dimInput = document.getElementById('bgDim');
    if (row) row.hidden = appearanceState.bg !== 'image';
    if (dim) dim.hidden = appearanceState.bg !== 'image';
    if (dimInput && document.activeElement !== dimInput) dimInput.value = String(appearanceState.dim || 55);
    if (dimVal) dimVal.textContent = (appearanceState.dim || 55) + '%';
  }
  function saveAppearance() {
    const ok = store.set('appearance', appearanceState);
    applyAppearance();
    if (!ok) appearanceToast('本地存储空间不足，外观设置未能保存', 'err');
    return ok;
  }
  function appearanceToast(msg, kind) { if (typeof toast === 'function') toast(msg, kind || 'ok'); }
  async function appearanceSetImage(file) {
    if (!file) return;
    try {
      if (!/^image\//.test(file.type || '')) throw new Error('请选择图片文件');
      const bitmap = await createImageBitmap(file);
      const MAX_DATA = 1.6 * 1024 * 1024;
      let data = '';
      for (const edge of [1920, 1600, 1280]) {
        const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(bitmap.width * scale));
        c.height = Math.max(1, Math.round(bitmap.height * scale));
        const ctx = c.getContext('2d');
        ctx.drawImage(bitmap, 0, 0, c.width, c.height);
        for (const quality of [0.82, 0.72, 0.6]) {
          data = c.toDataURL('image/jpeg', quality);
          if (data.length <= MAX_DATA) break;
        }
        if (data.length <= MAX_DATA) break;
      }
      if (!data || data.length > MAX_DATA) throw new Error('图片压缩后仍超过约 1.5MB，请换一张更小的图片');
      appearanceState.image = data;
      appearanceState.bg = 'image';
      saveAppearance();
      appearanceToast('背景图片已保存到本机 profile');
    } catch (e) { appearanceToast('背景设置失败：' + ((e && e.message) || String(e)), 'err'); }
  }
  document.querySelectorAll('#themeSeg [data-theme]').forEach((b) => {
    b.addEventListener('click', () => { appearanceState.theme = b.dataset.theme; saveAppearance(); });
  });
  document.querySelectorAll('#bgSeg [data-bg]').forEach((b) => {
    b.addEventListener('click', () => {
      const next = b.dataset.bg;
      /* 没有图片时先选文件，取消选择不会把界面留在“图片但空白”的状态 */
      if (next === 'image' && !appearanceState.image) {
        const f = document.getElementById('bgFile'); if (f) f.click();
        return;
      }
      appearanceState.bg = next;
      saveAppearance();
    });
  });
  document.querySelectorAll('#densitySeg [data-density]').forEach((b) => {
    b.addEventListener('click', () => { appearanceState.density = b.dataset.density; saveAppearance(); });
  });
  document.querySelectorAll('#sizeSeg [data-size]').forEach((b) => {
    b.addEventListener('click', () => { appearanceState.size = b.dataset.size; saveAppearance(); });
  });
  const appearanceFile = document.getElementById('bgFile');
  $('#bgPick').addEventListener('click', () => appearanceFile && appearanceFile.click());
  appearanceFile.addEventListener('change', (e) => { appearanceSetImage(e.target.files && e.target.files[0]); e.target.value = ''; });
  $('#bgClear').addEventListener('click', () => { appearanceState.image = ''; appearanceState.bg = 'aurora'; saveAppearance(); appearanceToast('已恢复极光背景'); });
  $('#bgDim').addEventListener('input', (e) => { appearanceState.dim = Number(e.target.value) || 55; applyAppearance(); });
  $('#bgDim').addEventListener('change', () => { store.set('appearance', appearanceState); });
  if (appearanceMedia) {
    const onScheme = () => { if (appearanceState.theme === 'system') applyAppearance(); };
    if (appearanceMedia.addEventListener) appearanceMedia.addEventListener('change', onScheme);
    else if (appearanceMedia.addListener) appearanceMedia.addListener(onScheme);
  }
  applyAppearance();