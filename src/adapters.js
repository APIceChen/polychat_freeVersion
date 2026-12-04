/* 聚言 PolyChat — 适配层聚合导出（插件架构出口）
 * 加载序：adapters/base.js（基类+统一 guest 协议）→ adapters/site-*.js（各站点子类插件）→ 本文件。
 * 注册表插入序即 PROVIDERS 顺序（侧栏/标签顺序），新增站点只需加子类文件+index.html 一行。
 * 对外表面保持不变：core.js 解构 window.PolyAdapters = { PROVIDERS, guest* }。
 * 站点选择器均为「候选列表」，按顺序命中第一个存在的元素；站点改版时可在侧栏「调校」里覆盖选择器，无需改代码。
 */
(function () {
  const PROVIDERS = ADAPTER_REGISTRY.map((a) => a.config());
  window.PolyAdapters = Object.assign({ PROVIDERS }, window.PolyGuest);
})();