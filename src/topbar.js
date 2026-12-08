/* 聚言 PolyChat — 顶栏收起/固定 + 更多菜单
 * 动作按钮仍是原 DOM（ID/事件不变），收起后从 #topMenu 触发同一个按钮。 */
'use strict';
  const topActions = document.querySelector('.top-actions');
  const topMore = document.getElementById('topMore');
  const topPin = document.getElementById('topPin');
  const topMenu = document.getElementById('topMenu');
  let topMenuOpen = false;
  let topMenuReturnFocus = null;

  function topbarPinned() { return store.get('topbarPinned', true) !== false; }
  function closeTopMenu() {
    if (!topMenuOpen) return;
    topMenuOpen = false;
    topMenu.hidden = true;
    topMore.setAttribute('aria-expanded', 'false');
    if (topMenuReturnFocus && document.contains(topMenuReturnFocus)) topMenuReturnFocus.focus();
    topMenuReturnFocus = null;
  }
  function openTopMenu() {
    topMenuOpen = true;
    topMenu.hidden = false;
    topMore.setAttribute('aria-expanded', 'true');
    topMenuReturnFocus = document.activeElement;
    const first = topMenu.querySelector('.top-menu-item');
    if (first) first.focus();
  }
  function applyTopbarPinned(pinned, persist) {
    topActions.hidden = !pinned;
    topMore.hidden = !!pinned;
    topPin.classList.toggle('pinned', !!pinned);
    topPin.title = pinned ? '收起功能栏（收进「更多」）' : '固定功能栏（展开全部动作）';
    topPin.setAttribute('aria-label', topPin.title);
    if (pinned) delete document.documentElement.dataset.topbarCollapsed;
    else document.documentElement.dataset.topbarCollapsed = '1';
    if (pinned) closeTopMenu();
    if (persist) store.set('topbarPinned', !!pinned);
  }

  /* 菜单项从现有动作按钮生成：新增顶栏动作会自动进入「更多」，无需改两份 */
  const head = document.createElement('div');
  head.className = 'top-menu-head';
  head.textContent = '更多功能';
  topMenu.appendChild(head);
  document.querySelectorAll('.top-actions .btn').forEach((btn) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'top-menu-item' + (btn.id === 'clearBtn' ? ' danger' : '');
    item.setAttribute('role', 'menuitem');
    item.title = btn.title || '';
    const icon = btn.querySelector('svg');
    const label = btn.querySelector('.btn-label');
    item.innerHTML = (icon ? icon.outerHTML : '') + '<span>' + esc((label && label.textContent) || item.title) + '</span>';
    item.addEventListener('click', () => { closeTopMenu(); btn.click(); });
    topMenu.appendChild(item);
  });

  topMore.addEventListener('click', (e) => { e.stopPropagation(); topMenuOpen ? closeTopMenu() : openTopMenu(); });
  topPin.addEventListener('click', () => applyTopbarPinned(!topbarPinned(), true));
  document.addEventListener('pointerdown', (e) => { if (topMenuOpen && !e.target.closest('#topbarTail')) closeTopMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && topMenuOpen) closeTopMenu(); });
  applyTopbarPinned(topbarPinned(), false);