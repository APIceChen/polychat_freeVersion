/* 聚言 PolyChat — 本地客户端令牌同步：只改 OpenCode / Hermes 中属于 PolyChat 的字段 *
 * 只读判断 + 显式同步（先备份）；不动 Ollama/Strata 等其它 provider 的 apiKey。 */
'use strict';
const fs = require('fs');
const path = require('path');

function readText(file) { try { return fs.readFileSync(file, 'utf8'); } catch (_) { return null; } }

function state(kind, file, token) {
  if (!token) return 'unknown';
  const s = readText(file);
  if (s == null) return 'missing';
  try {
    if (kind === 'opencode') {
      const j = JSON.parse(s);
      const a = String((((j.provider || {}).polychat || {}).options || {}).apiKey || '');
      const h = String(((((j.mcp || {}).polychat || {}).headers) || {}).Authorization || '').replace(/^Bearer\s+/i, '');
      return a === token && h === token ? 'ok' : 'stale';
    }
    if (kind === 'hermes') {
      const api = (s.match(/^\s*api_key:\s*(\S+)/m) || [])[1] || '';
      const auth = (s.match(/Authorization:\s*Bearer\s+(\S+)/i) || [])[1] || '';
      return api === token && auth === token ? 'ok' : 'stale';
    }
  } catch (_) { return 'unknown'; }
  return 'unknown';
}

function backup(file) {
  const d = new Date();
  const stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0')
    + '-' + String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0') + String(d.getSeconds()).padStart(2, '0');
  const dst = file + '.bak-' + stamp;
  try { fs.copyFileSync(file, dst); return dst; } catch (_) { return ''; }
}

function sync(kind, file, token) {
  if (!token) return { ok: false, error: '当前没有可用的 PolyChat 令牌' };
  const s = readText(file);
  if (s == null) return { ok: false, error: '未找到配置文件：' + file };
  if (kind === 'opencode') {
    let j;
    try { j = JSON.parse(s); } catch (e) { return { ok: false, error: 'OpenCode 配置不是合法 JSON：' + e.message }; }
    const prov = ((j.provider || {}).polychat || {});
    prov.options = Object.assign({}, prov.options, { apiKey: token });
    j.provider = j.provider || {}; j.provider.polychat = prov;
    j.mcp = j.mcp || {}; j.mcp.polychat = j.mcp.polychat || {};
    j.mcp.polychat.headers = Object.assign({}, j.mcp.polychat.headers, { Authorization: 'Bearer ' + token });
    const bak = backup(file);
    try { fs.writeFileSync(file, JSON.stringify(j, null, 2) + '\n', 'utf8'); }
    catch (e) { return { ok: false, error: '写入失败：' + e.message }; }
    return { ok: true, backup: bak, fields: ['provider.polychat.options.apiKey', 'mcp.polychat.headers.Authorization'] };
  }
  if (kind === 'hermes') {
    const lines = s.split(/\r?\n/);
    let top = '', inModel = false, inPolychat = false;
    let changed = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const topM = line.match(/^([A-Za-z_][\w-]*):/);
      if (topM) { top = topM[1]; inModel = top === 'model'; inPolychat = false; continue; }
      if (top === 'mcp_servers') {
        if (/^\s{2}polychat:\s*$/.test(line)) inPolychat = true;
        else if (/^\s{2}[A-Za-z_][\w-]*:/.test(line)) inPolychat = false;
      }
      if (inModel) {
        const m = line.match(/^(\s*api_key:\s*).*$/);
        if (m && line.trim() !== 'api_key: ' + token) { lines[i] = m[1] + token; changed++; }
      }
      if (inPolychat) {
        const m = line.match(/^(\s*Authorization:\s*Bearer\s*).*$/);
        if (m && line.trim() !== 'Authorization: Bearer ' + token) { lines[i] = m[1] + token; changed++; }
      }
    }
    if (!changed) return { ok: true, already: true, backup: '', fields: [] };
    const bak = backup(file);
    try { fs.writeFileSync(file, lines.join('\n'), 'utf8'); }
    catch (e) { return { ok: false, error: '写入失败：' + e.message }; }
    return { ok: true, backup: bak, fields: ['model.api_key', 'mcp_servers.polychat.headers.Authorization'] };
  }
  return { ok: false, error: '不支持的客户端：' + kind };
}

function clientFile(kind) {
  if (kind === 'opencode') return path.join(process.env.USERPROFILE || process.env.HOME || '', '.config', 'opencode', 'opencode.json');
  if (kind === 'hermes') return path.join(process.env.LOCALAPPDATA || '', 'hermes', 'config.yaml');
  return '';
}

module.exports = { state, sync, clientFile };
