/* 站点响应旁路捕获（原型）：主进程经 WebContents.debugger 的 CDP Network 域旁路读取
   站点 XHR/Fetch 响应（优先 SSE / 对话接口 JSON），与 DOM 抓取解耦，供完整文本校验与后续正文解析。
   只保存在内存环形缓冲，不落盘；可通过 IPC 读取/清空。 */
'use strict';

// CDP 的 Network.getResponseBody 对部分站点（如豆包）把 UTF-8 字节按 Windows-1252 解码成乱码；
// 这里检测常见乱码形态并反向还原，含真实中文/其他非拉丁文本时原样返回。
const CP1252_REV = {
  0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87,
  0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E, 0x2018: 0x91,
  0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98,
  0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B, 0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F
};
function fixBodyText(body) {
  const s = String(body || '');
  if (!/[\u00C0-\u00FF][\u0080-\u00BF\u2013-\u2122]/.test(s)) return s;
  const bytes = [];
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp < 256) bytes.push(cp);
    else if (CP1252_REV[cp] !== undefined) bytes.push(CP1252_REV[cp]);
    else return s;
  }
  const dec = Buffer.from(bytes).toString('utf8');
  if (dec.includes('\uFFFD') || !/[\u4E00-\u9FFF]/.test(dec)) return s;
  return dec;
}
function parseSSE(body) {
  const evs = [];
  let cur = { event: 'message', data: [] };
  const flush = () => {
    if (cur.data.length || cur.event !== 'message') evs.push({ event: cur.event, data: cur.data.join('\n') });
    cur = { event: 'message', data: [] };
  };
  for (const line of String(body || '').split(/\r?\n/)) {
    if (line === '') flush();
    else if (line.startsWith('event:')) cur.event = line.slice(6).trim();
    else if (line.startsWith('data:')) cur.data.push(line.slice(5).trimStart());
  }
  flush();
  return evs;
}
function parseDoubaoSSE(body) {
  let text = '', answerDone = false, streamDone = false;
  for (const ev of parseSSE(body)) {
    if (!ev.data) continue;
    let d; try { d = JSON.parse(ev.data); } catch (_) { continue; }
    const name = ev.event || '';
    if (name === 'CHUNK_DELTA') {
      if (typeof d.text === 'string') text += d.text;
    } else if (name === 'STREAM_MSG_NOTIFY' || name === 'STREAM_CHUNK') {
      const blocks = [];
      if (d.content && Array.isArray(d.content.content_block)) blocks.push(...d.content.content_block);
      if (Array.isArray(d.patch_op)) {
        for (const op of d.patch_op) {
          const pv = op && op.patch_value;
          if (pv && Array.isArray(pv.content_block)) blocks.push(...pv.content_block);
        }
      }
      for (const b of blocks) {
        const tb = b && b.content && b.content.text_block;
        if (tb && typeof tb.text === 'string' && // 只取正文文本块，避免把 tts_content 等重复拼进来
            b.block_type === 10000) text += tb.text;
      }
    } else if (name === 'SSE_REPLY_END') {
      if (d.end_type === 1) answerDone = true;
      if (d.end_type === 3) streamDone = true;
    }
  }
  return { text, think: '', finished: answerDone || streamDone };
}
function parseDeepSeekSSE(body) {
  let frags = [], status = '';
  const cloneFrags = (arr) => arr.filter((f) => f && typeof f === 'object').map((f) => Object.assign({}, f, { content: typeof f.content === 'string' ? f.content : '' }));
  const getFrag = (key) => {
    if (key === '-1') return frags[frags.length - 1];
    const idx = Number(key);
    return Number.isFinite(idx) ? frags[idx] : null;
  };
  const applyContent = (f, v, o) => {
    if (!f) return;
    const val = v == null ? '' : String(v);
    // DeepSeek 流式 content 补丁省略 o 时也是追加（如 "。"）；只有显式 SET 才覆盖
    if (o === 'APPEND' || !o) f.content = String(f.content || '') + val;
    else if (o === 'SET') f.content = val;
  };
  const applyFragPatches = (f, list) => {
    if (!f || !Array.isArray(list)) return;
    for (const pat of list) {
      if (!pat || typeof pat !== 'object') continue;
      if (pat.p === 'content') applyContent(f, pat.v, pat.o);
      else if (pat.p === 'status' && typeof pat.v === 'string') f.status = pat.v;
    }
  };
  for (const ev of parseSSE(body)) {
    if (!ev.data) continue;
    let d; try { d = JSON.parse(ev.data); } catch (_) { continue; }
    if (d.v && typeof d.v === 'object' && d.v.response && Array.isArray(d.v.response.fragments)) {
      frags = cloneFrags(d.v.response.fragments);
      continue;
    }
    if (typeof d.p === 'string') {
      // 搜索模式会用 response 级 BATCH（p=response）整体更新 fragments，必须同步，否则会丢失搜索前后的正文前缀
      if (d.p === 'response' && Array.isArray(d.v)) {
        for (const pat of d.v) {
          if (pat && pat.p === 'fragments' && Array.isArray(pat.v)) frags = cloneFrags(pat.v);
        }
        continue;
      }
      if (d.p === 'response/fragments' && Array.isArray(d.v)) {
        frags = cloneFrags(d.v);
        continue;
      }
      if (d.p === 'response/status' && typeof d.v === 'string') { status = d.v; continue; }
      let m = d.p.match(/^response\/fragments\/(?:(-?\d+))$/);
      if (m) {
        const f = getFrag(m[1]);
        if (Array.isArray(d.v)) applyFragPatches(f, d.v);
        else if (f && d.v && typeof d.v === 'object') Object.assign(f, d.v);
        continue;
      }
      m = d.p.match(/^response\/fragments\/(?:(-?\d+))\/content$/);
      if (m) { applyContent(getFrag(m[1]), d.v, d.o); continue; }
      continue;
    }
    if (typeof d.v === 'string') {
      const f = frags[frags.length - 1];
      if (f) f.content = String(f.content || '') + d.v;
    }
  }
  const pick = (type) => frags.filter((f) => f.type === type).map((f) => f.content || '').join('');
  return { text: pick('RESPONSE'), think: pick('THINK'), finished: status === 'FINISHED' };
}
function parseCapturedSSE(pid, body) {
  if (pid === 'doubao') return parseDoubaoSSE(body);
  if (pid === 'deepseek') return parseDeepSeekSSE(body);
  return null;
}

function createNetCapture() {
  const MAX_ENTRIES = 120;
  const MAX_BODY = 4 * 1024 * 1024;
  const entries = [];
  let seq = 0;
  const guests = new Map();   // wcId -> { guest, pid, reqs: Map<requestId,{url,method}> }
  const debug = { calls: 0, skips: [], errors: [] };

  function pidByHost(url) {
    const u = String(url || '');
    if (/doubao\.com/i.test(u)) return 'doubao';
    if (/deepseek\.com/i.test(u)) return 'deepseek';
    if (/kimi\.(?:com|moonshot\.cn)/i.test(u)) return 'kimi';
    if (/yuanbao\.tencent\.com/i.test(u)) return 'yuanbao';
    if (/qianwen|tongyi\.aliyun|chat\.qwen/i.test(u)) return 'qianwen';
    if (/chatgpt\.com|chat\.openai\.com/i.test(u)) return 'chatgpt';
    if (/claude\.ai/i.test(u)) return 'claude';
    if (/gemini\.google\.com/i.test(u)) return 'gemini';
    if (/demo-site\.html/i.test(u)) return 'demo';
    return '';
  }
  function pidOfGuest(guest, rec) {
    let part = '';
    try { part = guest.session && typeof guest.session.getPartition === 'function' ? (guest.session.getPartition() || '') : ''; }
    catch (e) { if (rec) rec.partErr = String((e && e.message) || e); }
    if (rec) rec.part = part;
    if (part && part.startsWith('persist:')) return part.slice('persist:'.length);
    let url = '';
    try { url = typeof guest.getURL === 'function' ? (guest.getURL() || '') : ''; } catch (_) {}
    if (rec) rec.url = url;
    return pidByHost(url);
  }
  function wanted(url, mime) {
    if (!/^https?:\/\//i.test(url)) return false;
    if (/\.(?:js|css|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|map)(?:[?#]|$)/i.test(url)) return false;
    if (/event-stream|ndjson/i.test(mime || '')) return true;
    if (/\/(?:chat|completion|conversation|message|generate|stream|dialog|answer|sse)\b/i.test(url)) {
      return /json|event-stream|text\/|octet-stream/i.test(mime || '') || !mime;
    }
    return false;
  }
  function push(entry) {
    entries.push(entry);
    while (entries.length > MAX_ENTRIES) entries.shift();
  }
  function meta(e, withPreview) {
    const o = { id: e.id, pid: e.pid, wcId: e.wcId, url: e.url, method: e.method, status: e.status, mime: e.mime, ts: e.ts, len: e.len, truncated: e.truncated, sse: !!e.sse, textLen: e.text ? e.text.length : 0, finished: !!e.finished, preview: (e.text || e.body).slice(0, 240) };
    if (withPreview === 'full') { o.body = e.body; if (e.sse) { o.text = e.text || ''; o.think = e.think || ''; } }
    return o;
  }

  async function attach(guest) {
    debug.calls++;
    if (!guest || guest.isDestroyed && guest.isDestroyed()) { debug.skips.push('destroyed'); return; }
    const wcId = guest.id;
    if (guests.has(wcId)) return;
    const rec = { guest, pid: '', reqs: new Map() };
    const pid = pidOfGuest(guest, rec);
    if (!pid || pid === 'opencode') {
      debug.skips.push('pending:' + JSON.stringify({ part: rec.part, err: rec.partErr || '', url: rec.url || '' }));
      if (!guest.__pcNetRetry) {
        guest.__pcNetRetry = true;
        const retry = () => { try { attach(guest); } catch (_) {} };
        try { guest.once('dom-ready', retry); guest.once('did-navigate', retry); } catch (_) {}
      }
      return;
    }
    rec.pid = pid;
    guests.set(wcId, rec);
    try { guest.debugger.attach('1.3'); } catch (e) {
      rec.attachError = String((e && e.message) || e);
      debug.errors.push('attach:' + rec.attachError);
      return;
    }
    try {
      await guest.debugger.sendCommand('Network.enable', {
        maxTotalBufferSize: 64 * 1024 * 1024,
        maxResourceBufferSize: 16 * 1024 * 1024,
        maxPostDataSize: 0
      });
    } catch (e) {
      rec.lastError = 'Network.enable: ' + String((e && e.message) || e);
    }
    guest.debugger.on('message', async (event, method, params) => {
      try {
        if (method === 'Network.requestWillBeSent' && params.requestId && params.request) {
          rec.reqs.set(params.requestId, { url: params.request.url || '', method: params.request.method || '' });
        } else if (method === 'Network.responseReceived' && params.requestId && params.response) {
          const r = params.response;
          const req = rec.reqs.get(params.requestId) || { url: r.url || '', method: '' };
          if (!wanted(r.url || req.url, r.mimeType || '')) return;
          rec.reqs.set(params.requestId, { url: r.url || req.url, method: req.method || '', status: r.status, mime: r.mimeType || '', keep: true });
        } else if (method === 'Network.loadingFinished' && params.requestId) {
          const req = rec.reqs.get(params.requestId);
          if (!req || !req.keep) { rec.reqs.delete(params.requestId); return; }
          rec.reqs.delete(params.requestId);
          let body = '', b64 = false;
          try {
            const res = await guest.debugger.sendCommand('Network.getResponseBody', { requestId: params.requestId });
            body = String((res && res.body) || '');
            b64 = !!(res && res.base64Encoded);
            if (b64) { try { body = Buffer.from(body, 'base64').toString('utf8'); } catch (_) {} }
          } catch (e) {
            body = '';
            rec.lastError = String((e && e.message) || e);
          }
          body = fixBodyText(body);
          let truncated = false;
          if (body.length > MAX_BODY) { body = body.slice(0, MAX_BODY); truncated = true; }
          const entry = { id: 'nc' + (++seq), pid: rec.pid, wcId, url: req.url, method: req.method || '', status: req.status || 0, mime: req.mime || '', ts: Date.now(), body, len: body.length, truncated, sse: false, text: '', think: '', finished: false };
          if (/event-stream/i.test(req.mime || '')) {
            try {
              const parsed = parseCapturedSSE(rec.pid, body);
              if (parsed) { entry.sse = true; entry.text = parsed.text || ''; entry.think = parsed.think || ''; entry.finished = !!parsed.finished; }
            } catch (_) {}
          }
          push(entry);
        } else if (method === 'Network.loadingFailed' && params.requestId) {
          rec.reqs.delete(params.requestId);
        }
      } catch (_) {}
    });
    guest.debugger.on('detach', () => {
      try { guest.debugger.detach(); } catch (_) {}
      guests.delete(wcId);
    });
  }
  function detach(guest) {
    if (!guest) return;
    const wcId = guest.id;
    const rec = guests.get(wcId);
    if (!rec) return;
    guests.delete(wcId);
    try { guest.debugger.detach(); } catch (_) {}
  }
  function list(opts) {
    const o = opts || {};
    let arr = entries.slice();
    if (o.pid) arr = arr.filter((e) => e.pid === o.pid);
    return arr.slice(-(Math.max(1, Math.min(50, Number(o.limit) || 20)))).map((e) => meta(e, o.full ? 'full' : ''));
  }
  function get(id) {
    const e = entries.find((x) => x.id === id);
    return e ? meta(e, 'full') : null;
  }
  function clear(pid) {
    if (!pid) entries.length = 0;
    else for (let i = entries.length - 1; i >= 0; i--) if (entries[i].pid === pid) entries.splice(i, 1);
    return { ok: true, n: entries.length };
  }
  function stats() {
    const byPid = {};
    entries.forEach((e) => { byPid[e.pid] = (byPid[e.pid] || 0) + 1; });
    const attached = [];
    guests.forEach((r, id) => attached.push({ wcId: id, pid: r.pid, error: r.attachError || r.lastError || '' }));
    return { entries: entries.length, byPid, attached, debug };
  }
  return { attach, detach, list, get, clear, stats };
}
module.exports = { createNetCapture, fixBodyText, parseDoubaoSSE, parseDeepSeekSSE, parseCapturedSSE };
