/* 治理计费：网页站点折成 API 费用，本地大脑不计费。单价见开发文档，不在界面展示。
   classic script 全局函数，node 单测共用。 */
function govEstTokens(text) {
  const s = String(text || '');
  let n = 0;
  for (let i = 0; i < s.length; i++) n += s.charCodeAt(i) > 127 ? 1 : 0.25;
  return Math.ceil(n);
}
function govIsLocalCall(pid) { return pid === 'brain'; }
function govRangeStart(range, now) {
  const t = now || Date.now();
  if (range === 'day') { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
  if (range === '7d') return t - 7 * 86400000;
  if (range === '30d') return t - 30 * 86400000;
  return 0;
}
/* 参考价：DeepSeek deepseek-flash，每百万 token，缓存未命中。高峰为平时的 2 倍。 */
function govIsPeak(at) {
  if (!at) return false;
  const d = new Date(at);
  const day = d.getDay();
  if (day === 0 || day === 6) return false;
  const h = d.getHours();
  return (h >= 9 && h < 12) || (h >= 14 && h < 18);
}
function govCallFee(input, output, at) {
  const peak = govIsPeak(at);
  return ((input || 0) * (peak ? 2 : 1) + (output || 0) * (peak ? 8 : 4)) / 1000000;
}
function govYuan(n) {
  const v = Math.max(0, Number(n) || 0);
  if (v >= 1) return '¥' + v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v >= 0.01) return '¥' + v.toFixed(2);
  return '¥' + v.toFixed(4);
}
function govBillOf(rounds, range, now) {
  const start = govRangeStart(range, now);
  const end = now || Date.now();
  const out = { web: 0, local: 0, saved: 0, localTokens: 0, fee: 0, bySite: {} };
  for (const r of rounds || []) {
    if (start && !(r && r.at >= start && r.at <= end)) continue;
    const replies = (r && r.replies) || {};
    const prompt = [r && r.prompt, r && r.memLine].filter((x) => x && x !== '(仅附件)').join('\n');
    const pin = govEstTokens(prompt);
    for (const pid of Object.keys(replies)) {
      const reply = replies[pid] || {};
      if (reply.status !== 'done' && reply.status !== 'failed') continue;
      const pout = govEstTokens(reply.text);
      const tokens = pin + pout;
      const site = out.bySite[pid] || (out.bySite[pid] = { pid, web: 0, local: 0, saved: 0, localTokens: 0, fee: 0 });
      if (govIsLocalCall(pid)) { out.local++; out.localTokens += tokens; site.local++; site.localTokens += tokens; }
      else {
        const fee = govCallFee(pin, pout, r && r.at);
        out.web++; out.saved += tokens; out.fee += fee; site.web++; site.saved += tokens; site.fee += fee;
      }
    }
  }
  out.bySite = Object.keys(out.bySite).map((pid) => out.bySite[pid]).sort((a, b) => b.fee - a.fee || b.saved - a.saved);
  return out;
}
function govEsc(s) {
  return String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function govChart(rows) {
  const list = (rows || []).filter((r) => r.web).slice(0, 8);
  if (!list.length) return '';
  const max = Math.max(...list.map((r) => r.fee || 0), 1e-12);
  return '<div class="gov-bars">' + list.map((r) => {
    const pct = Math.max(8, Math.round((r.fee || 0) / max * 100));
    return '<div class="gov-bar"><span class="gov-brand">' + (r.mark || '') + '<b>' + govEsc(r.name || r.pid) + '</b></span><i><b style="width:' + pct + '%"></b></i><em>' + govYuan(r.fee) + '</em></div>';
  }).join('') + '</div>';
}
