/* 聚言 PolyChat — 记忆向量索引（S4 / 011）：LanceDB 主进程后端 + JSON 回退
 * 派生数据：可由 pc.memory 重建；不写 localStorage / profile.vault。
 * classic script：加载在 memory-index.js 之后、memory.js 之前。 */
'use strict';

function memVecBase(u) {
  let s = String(u || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  if (!/\/v1$/i.test(s)) s += '/v1';
  return s;
}

function memoryVecCfg() {
  const c = store.get('memoryEmbed', {}) || {};
  return {
    enabled: c.enabled === true,
    backend: c.backend === 'json' ? 'json' : 'lancedb',   // 011：默认 LanceDB，原生模块失败自动回退 JSON
    baseURL: memVecBase(c.baseURL || 'http://127.0.0.1:11434/v1'),
    model: String(c.model || 'nomic-embed-text').trim() || 'nomic-embed-text',
    batch: Math.max(1, Math.min(16, Number(c.batch) || 8))
  };
}

class MemoryEmbeddingProvider {
  constructor(cfg) { this.cfg = cfg || {}; }
  async embed(texts) {
    const input = (texts || []).map((s) => String(s || '').slice(0, 4000));
    if (!input.length) return [];
    const r = await window.polychat.memoryEmbed({ baseURL: this.cfg.baseURL, model: this.cfg.model, input, timeoutMs: 60000 });
    if (!r || !r.ok) throw new Error((r && r.error) || 'embedding 失败');
    return r.vectors || [];
  }
}

function memVecCosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}

class MemoryVectorIndex {
  constructor(opts) {
    this.getRecords = opts.getRecords;
    this.getCfg = opts.getCfg || memoryVecCfg;
    this.items = new Map();       // JSON 后端：hash -> { id, hash, vec, updatedAt }
    this.backend = 'json';
    this.statsCache = null;
    this.ready = false;
    this.syncing = null;
    this.syncAgain = false;
    this.lastError = '';
    this.lastBuildMs = 0;
    this.lastSyncAt = 0;
    this.lastReason = '';
  }

  async init(reason) {
    const why = reason || 'startup';
    this.lastReason = why;
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const cfg = this.getCfg();
    if (!cfg.enabled) { this.ready = true; this.backend = cfg.backend; return; }
    this.backend = cfg.backend === 'json' ? 'json' : 'lancedb';
    if (this.backend === 'lancedb') {
      try {
        const r = await window.polychat.memoryVectorStats();
        if (r && r.ok) {
          this.statsCache = r.stats || null;
          this.ready = true;
          this.lastError = '';
          this.lastBuildMs = Math.round(((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0);
          await this.sync(why).catch(() => {});
          return;
        }
        this.lastError = (r && r.error) || 'LanceDB 未就绪';
      } catch (e) {
        this.lastError = (e && e.message) || String(e);
      }
      // 原生模块缺失/加载失败：立刻回退 JSON，不影响记忆检索。
      this.backend = 'json';
    }
    await this._jsonInit();
    this.lastBuildMs = Math.round(((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0);
    this.ready = true;
    await this.sync(why).catch(() => {});
  }

  async _jsonInit() {
    const cfg = this.getCfg();
    const r = await window.polychat.memoryVectorLoad();
    this.items.clear();
    if (r && r.ok && r.data && r.data.model === cfg.model && r.data.items) {
      Object.entries(r.data.items).forEach(([hash, it]) => {
        if (it && Array.isArray(it.vec)) this.items.set(hash, it);
      });
    }
  }

  async sync(reason) {
    if (reason) this.lastReason = String(reason);
    if (this.syncing) { this.syncAgain = true; return this.syncing; }
    this.syncing = (async () => {
      let last = null;
      do {
        this.syncAgain = false;
        last = await this._sync().catch((e) => { this.lastError = (e && e.message) || String(e); return this.stats(); });
      } while (this.syncAgain);
      return last || this.stats();
    })().finally(() => {
      this.syncing = null;
      // 覆盖“同步刚结束、finally 尚未执行时又来了新变更”的窄窗口。
      if (this.syncAgain) { this.syncAgain = false; this.sync().catch(() => {}); }
    });
    return this.syncing;
  }

  async _sync() {
    const cfg = this.getCfg();
    if (!cfg.enabled) return this.stats();
    if (this.backend === 'lancedb') return this._lanceSync();
    return this._jsonSync();
  }

  async _lanceSync() {
    const cfg = this.getCfg();
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const records = (this.getRecords() || []).filter((m) => m && !m.draft).map((m) => memNormalize(m));
    try {
      const r = await window.polychat.memoryVectorSync({ cfg, records });
      this.lastSyncAt = Date.now();
      this.lastBuildMs = Math.round(((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0);
      if (r && r.ok) {
        this.statsCache = r.stats || null;
        this.lastError = '';
        return this.stats();
      }
      this.lastError = (r && r.error) || 'LanceDB 同步失败';
    } catch (e) {
      this.lastError = (e && e.message) || String(e);
    }
    // 运行时失败也回退 JSON，保证自动注入不因向量库故障中断。
    this.backend = 'json';
    await this._jsonInit().catch(() => {});
    return this._jsonSync();
  }

  async _jsonSync() {
    const cfg = this.getCfg();
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const records = (this.getRecords() || []).filter((m) => m && !m.draft).map((m) => memNormalize(m));
    const wanted = new Map();
    records.forEach((r) => wanted.set(r.hash, r));
    for (const hash of [...this.items.keys()]) if (!wanted.has(hash)) this.items.delete(hash);
    const missing = [...wanted.values()].filter((r) => !this.items.has(r.hash));
    if (!missing.length) { this.lastSyncAt = Date.now(); return this.stats(); }
    const provider = new MemoryEmbeddingProvider(cfg);
    for (let i = 0; i < missing.length; i += cfg.batch) {
      const part = missing.slice(i, i + cfg.batch);
      const texts = part.map((r) => [r.title, (r.tags || []).join(' '), String(r.body || '').slice(0, 1200)].filter(Boolean).join('\n'));
      try {
        const vecs = await provider.embed(texts);
        if (vecs.length !== part.length) throw new Error('embedding 数量不匹配（' + vecs.length + '/' + part.length + '）');
        part.forEach((r, j) => this.items.set(r.hash, { id: r.id, hash: r.hash, vec: vecs[j], updatedAt: r.updatedAt }));
      } catch (e) {
        this.lastError = (e && e.message) || String(e);
        break;
      }
    }
    this.lastSyncAt = Date.now();
    this.lastBuildMs = Math.round(((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0);
    await this.save().catch(() => {});
    return this.stats();
  }

  async save() {
    if (this.backend === 'lancedb') return { ok: true };
    const cfg = this.getCfg();
    const data = { v: 1, model: cfg.model, dim: (this.items.values().next().value || {}).vec ? this.items.values().next().value.vec.length : 0, updatedAt: Date.now(), items: Object.fromEntries(this.items) };
    return window.polychat.memoryVectorSave(data);
  }

  async search(query, opts) {
    const cfg = this.getCfg();
    const q = String(query || '').trim();
    if (!cfg.enabled || !q || !this.ready) return { ok: false, reason: 'vector-not-ready', total: 0, items: [] };
    const o = opts || {};
    const limit = Math.max(1, Math.min(20, Number(o.limit) || 8));
    if (this.backend === 'lancedb') {
      try {
        const r = await window.polychat.memoryVectorSearch({ query: q, cfg, opts: o });
        if (!r || !r.ok) {
          this.lastError = (r && r.error) || 'LanceDB 检索失败';
          return { ok: false, reason: (r && r.reason) || 'vector-search-failed', total: 0, items: [] };
        }
        this.statsCache = r.stats || this.statsCache;
        const records = (this.getRecords() || []).filter((m) => m && !m.draft).map((m) => memNormalize(m));
        const byHash = new Map(records.map((m) => [m.hash, m]));
        const items = (r.items || []).map((h) => {
          const rec = byHash.get(h.hash);
          return rec ? { record: rec, score: h.score, hash: h.hash } : null;
        }).filter(Boolean);
        return { ok: true, total: r.total || items.length, items: items.slice(0, limit) };
      } catch (e) {
        this.lastError = (e && e.message) || String(e);
        return { ok: false, reason: 'vector-search-failed', total: 0, items: [] };
      }
    }
    if (!this.items.size) return { ok: false, reason: 'vector-not-ready', total: 0, items: [] };
    let qvec;
    try { qvec = (await new MemoryEmbeddingProvider(cfg).embed([q]))[0]; }
    catch (e) { this.lastError = (e && e.message) || String(e); return { ok: false, reason: 'embedding-failed', error: this.lastError, total: 0, items: [] }; }
    const records = (this.getRecords() || []).filter((m) => m && !m.draft).map((m) => memNormalize(m));
    const byHash = new Map(records.map((r) => [r.hash, r]));
    const hits = [];
    for (const it of this.items.values()) {
      const r = byHash.get(it.hash);
      if (!r) continue;
      if (o.scope === 'global' && r.scope !== 'global') continue;
      if (o.scope === 'session') {
        if (o.sid) { if (r.sid !== String(o.sid) && !(o.includeGlobal && !r.sid)) continue; }
        else if (r.scope !== 'session') continue;
      }
      if (Array.isArray(o.tags) && o.tags.length) {
        const want = o.tags.map((t) => String(t).toLowerCase());
        if (!want.every((t) => r.tags.some((x) => x.toLowerCase() === t))) continue;
      }
      if (o.since && r.updatedAt < Number(o.since)) continue;
      if (o.until && r.updatedAt > Number(o.until)) continue;
      const score = memVecCosine(qvec, it.vec);
      if (score > 0) hits.push({ record: r, score, hash: it.hash });
    }
    hits.sort((a, b) => b.score - a.score || b.record.updatedAt - a.record.updatedAt);
    return { ok: true, total: hits.length, items: hits.slice(0, limit) };
  }

  async reset(reason) {
    if (this.backend === 'lancedb') {
      try { await window.polychat.memoryVectorClear(); } catch (_) {}
    }
    this.items.clear();
    this.statsCache = null;
    this.ready = false;
    this.lastError = '';
    return this.init(reason || 'config');
  }

  stats() {
    const cfg = this.getCfg();
    const first = this.items.values().next().value;
    const base = { enabled: cfg.enabled, backend: this.backend, model: cfg.model, ready: this.ready, count: this.items.size, dim: first && first.vec ? first.vec.length : 0, last_error: this.lastError, last_build_ms: this.lastBuildMs, last_sync_at: this.lastSyncAt, last_reason: this.lastReason };
    if (this.backend !== 'lancedb') return base;
    const st = Object.assign(base, this.statsCache || {});
    st.model = st.model || cfg.model;
    st.dim = Number(st.dim || 0);
    st.count = Number(st.count || 0);
    st.ready = !!this.ready;
    return st;
  }
}