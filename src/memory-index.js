/* 聚言 PolyChat — 记忆索引：纯 JS 倒排索引 + 作用域/标签/时间过滤 *
 * classic script：加载在 memory.js 之前；索引是派生数据，source of truth 仍是 pc.memory。
 * 不持久化索引、不写入 profile.vault；启动时由 memory.js 重建。 */
'use strict';

function memHash(m) {
  const s = String((m && m.title) || '') + '\n' + String((m && m.body) || '') + '\n' + String((m && m.sid) || '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ('0000000' + (h >>> 0).toString(16)).slice(-8);
}

function memUpdatedAt(m) {
  const n = Number((m && (m.updatedAt || m.ts)) || 0);
  return Number.isFinite(n) ? n : 0;
}

/* 011：字段预留。只补默认值，不做跨账号共享；旧记录保持可读。
   ctx 由主进程 MCP 令牌生成时强制覆盖账号/租户，渲染进程不能伪造 accountId。 */
function memStamp(m, ctx) {
  const c = ctx || null;
  const aid = String((c && c.accountId) || (m && m.accountId) || (typeof ACCOUNT_ID !== 'undefined' ? ACCOUNT_ID : 'local') || 'local');
  const tid = String((c && c.tenantId) || (m && m.tenantId) || (typeof TENANT_ID !== 'undefined' ? TENANT_ID : 'local') || 'local');
  m.tenantId = tid;
  m.accountId = aid;
  m.ownerId = String((c && c.accountId) || (m && m.ownerId) || aid);
  m.visibility = ['private', 'tenant', 'shared'].includes(m.visibility) ? m.visibility : 'private';
  m.sharedWith = Array.isArray(m.sharedWith) ? m.sharedWith.map(String).filter(Boolean) : [];
  m.schemaVersion = 2;
  return m;
}

function memNormalize(m) {
  const raw = memStamp(Object.assign({}, m || {}));
  const tags = Array.isArray(raw.tags) ? raw.tags.map(String).filter(Boolean) : [];
  const sid = String(raw.sid || '');
  return {
    id: String(raw.id || ''),
    title: String(raw.title || ''),
    body: String(raw.body || ''),
    tags,
    sid,
    ts: Number(raw.ts || memUpdatedAt(raw) || 0),
    updatedAt: memUpdatedAt(raw),
    source: String(raw.source || 'manual'),
    hash: String(raw.hash || memHash(raw)),
    scope: sid ? 'session' : 'global',
    tenantId: String(raw.tenantId || 'local'),
    accountId: String(raw.accountId || 'local'),
    ownerId: String(raw.ownerId || raw.accountId || 'local'),
    visibility: String(raw.visibility || 'private'),
    sharedWith: Array.isArray(raw.sharedWith) ? raw.sharedWith.map(String) : [],
    autoInject: raw.autoInject !== false,
    schemaVersion: 2
  };
}

function memTokens(text) {
  const s = String(text || '').toLowerCase();
  const out = new Set();
  for (const t of s.match(/[a-z0-9][a-z0-9_.:@\/-]*/g) || []) out.add(t);
  for (const run of s.match(/[\u3400-\u9fff]+/g) || []) {
    if (run.length === 1) { out.add(run); continue; }
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
  }
  return [...out];
}

class MemoryIndex {
  constructor(records) {
    this.entries = new Map();       // id -> { record, titleSet, tagSet, bodySet, text }
    this.tokenIds = new Map();      // token -> Set<id>
    this.lastBuildMs = 0;
    this.rebuild(records || []);
  }

  rebuild(records) {
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    this.entries.clear();
    this.tokenIds.clear();
    (records || []).forEach((r) => this.add(r));
    this.lastBuildMs = Math.round(((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0);
    return this.stats();
  }

  add(raw) {
    if (!raw || raw.draft || !raw.id) return;
    const record = memNormalize(raw);
    const titleSet = new Set(memTokens(record.title));
    const tagSet = new Set(memTokens(record.tags.join(' ')));
    const bodySet = new Set(memTokens(record.body));
    const all = new Set([...titleSet, ...tagSet, ...bodySet]);
    this.entries.set(record.id, {
      record,
      titleSet,
      tagSet,
      bodySet,
      text: (record.title + ' ' + record.body + ' ' + record.tags.join(' ')).toLowerCase()
    });
    for (const token of all) {
      let ids = this.tokenIds.get(token);
      if (!ids) { ids = new Set(); this.tokenIds.set(token, ids); }
      ids.add(record.id);
    }
  }

  upsert(record) {
    this.remove(record && record.id);
    this.add(record);
  }

  remove(id) {
    const key = String(id || '');
    const e = this.entries.get(key);
    if (!e) return;
    const tokens = new Set([...e.titleSet, ...e.tagSet, ...e.bodySet]);
    for (const token of tokens) {
      const ids = this.tokenIds.get(token);
      if (!ids) continue;
      ids.delete(key);
      if (!ids.size) this.tokenIds.delete(token);
    }
    this.entries.delete(key);
  }

  search(query, opts) {
    const o = opts || {};
    const q = String(query || '').trim().toLowerCase();
    const qTokens = q ? memTokens(q) : [];
    const limit = Math.max(1, Math.min(Number(o.limit) || 20, 100000));
    const now = Date.now();
    let candidates;
    if (qTokens.length) {
      candidates = new Set();
      for (const token of qTokens) {
        const ids = this.tokenIds.get(token);
        if (ids) for (const id of ids) candidates.add(id);
      }
      if (!candidates.size) candidates = new Set(this.entries.keys()); // 单字/未分词查询走精确子串回退
    } else {
      candidates = new Set(this.entries.keys());
    }
    const out = [];
    for (const id of candidates) {
      const e = this.entries.get(id);
      if (!e) continue;
      const r = e.record;
      if (o.scope === 'global' && r.scope !== 'global') continue;
      if (o.scope === 'session') {
        if (o.sid) {
          if (r.sid !== String(o.sid) && !(o.includeGlobal && !r.sid)) continue;
        } else if (r.scope !== 'session') continue;
      }
      if (Array.isArray(o.tags) && o.tags.length) {
        const want = o.tags.map((t) => String(t).toLowerCase());
        if (!want.every((t) => r.tags.some((x) => x.toLowerCase() === t))) continue;
      }
      if (o.since && r.updatedAt < Number(o.since)) continue;
      if (o.until && r.updatedAt > Number(o.until)) continue;
      let score = 0;
      if (q) {
        if (e.text.includes(q)) score += 10;
        for (const token of qTokens) {
          if (e.titleSet.has(token)) score += 6;
          else if (e.tagSet.has(token)) score += 4;
          else if (e.bodySet.has(token)) score += 1;
        }
        if (!score) continue;
      } else {
        // 空查询＝最近记忆；用轻微时间分保持稳定排序
        score = 0;
      }
      out.push(Object.assign({}, r, { score, age_days: r.updatedAt ? Math.max(0, Math.round((now - r.updatedAt) / 86400000)) : null }));
    }
    out.sort((a, b) => (b.score - a.score) || (b.updatedAt - a.updatedAt) || String(a.title).localeCompare(String(b.title), 'zh-CN'));
    if (q && out.length) {
      // 相对分阈值：精确标题/短语命中时，不让只共享“记忆”“s2”等泛词的条目淹没结果。
      const maxScore = out[0].score;
      const floor = Math.max(1, maxScore * 0.5);
      for (let i = out.length - 1; i >= 0; i--) if (out[i].score < floor) out.splice(i, 1);
    }
    return { query: q, tokens: qTokens, total: out.length, items: out.slice(0, limit) };
  }

  stats() {
    let tokenCount = 0;
    for (const ids of this.tokenIds.values()) tokenCount += ids.size;
    return { records: this.entries.size, tokens: this.tokenIds.size, postings: tokenCount, last_build_ms: this.lastBuildMs };
  }
}