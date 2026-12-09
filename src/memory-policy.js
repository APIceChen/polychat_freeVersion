/* 聚言 PolyChat — 记忆访问策略（单机游客默认 local；为未来多租户保留）
 * 渲染进程作为 classic script 加载；主进程通过 require 复用同一套判断。
 * 规则：
 *   - 跨租户一律拒绝；
 *   - owner/account 本人可读写；
 *   - visibility=tenant：同租户可读，仍只有 owner 可写；
 *   - visibility=shared：sharedWith 包含当前 account 可读，默认只读。
 */
'use strict';
function memoryPolicyCtx(ctx) {
  const c = ctx || {};
  return {
    tenantId: String(c.tenantId || 'local'),
    accountId: String(c.accountId || c.ownerId || 'local')
  };
}
function canReadMemory(rec, ctx) {
  if (!rec) return false;
  const c = memoryPolicyCtx(ctx);
  const tid = String(rec.tenantId || 'local');
  const aid = String(rec.accountId || 'local');
  const owner = String(rec.ownerId || aid);
  const visibility = String(rec.visibility || 'private');
  if (tid !== c.tenantId) return false;
  if (owner === c.accountId || aid === c.accountId) return true;
  if (visibility === 'tenant') return true;
  if (visibility === 'shared' && Array.isArray(rec.sharedWith) && rec.sharedWith.map(String).includes(c.accountId)) return true;
  return false;
}
function canWriteMemory(rec, ctx) {
  if (!rec) return false;
  const c = memoryPolicyCtx(ctx);
  const tid = String(rec.tenantId || 'local');
  const aid = String(rec.accountId || 'local');
  const owner = String(rec.ownerId || aid);
  if (tid !== c.tenantId) return false;
  return owner === c.accountId || aid === c.accountId;
}
if (typeof module !== 'undefined' && module.exports) module.exports = { memoryPolicyCtx, canReadMemory, canWriteMemory };