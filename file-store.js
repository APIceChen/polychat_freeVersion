/* 聚言 PolyChat — FileStore 资源注册表（003 框架 L1 / 038 P0-T1）
 * 单一事实源：上传附件 / 站点产物 / 工具输出统一登记，二进制落工作区 .pc-files/，
 * 上下文只带 pcfile:// 引用 + 有界文本，二进制永不内联。纯 Node 可单测。 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MIME = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json', '.csv': 'text/csv', '.log': 'text/plain', '.py': 'text/x-python', '.js': 'text/javascript' };
const MAX_BYTES = 16 * 1048576;

function createFileStore(opts) {
  const getRoot = opts.getRoot;
  const dir = () => path.join(getRoot(), '.pc-files');
  const mf = () => path.join(dir(), 'manifest.json');
  const load = () => { try { const m = JSON.parse(fs.readFileSync(mf(), 'utf8')); return m && Array.isArray(m.files) ? m : { version: 1, files: [] }; } catch (_) { return { version: 1, files: [] }; } };
  const save = (m) => { fs.mkdirSync(dir(), { recursive: true }); const t = mf() + '.tmp'; fs.writeFileSync(t, JSON.stringify(m, null, 2)); fs.renameSync(t, mf()); };
  const rel = (abs) => path.relative(getRoot(), abs).split(path.sep).join('/');
  const inRoot = (abs) => abs === getRoot() || abs.startsWith(getRoot() + path.sep);
  const guess = (n) => MIME[path.extname(n).toLowerCase()] || 'application/octet-stream';

  function put(a) {
    a = a || {};
    const name = path.basename(String(a.name || '').replace(/\\/g, '/')).trim();
    if (!name || name === '.' || name === '..') return { ok: false, error: '非法文件名' };
    let buf = null, srcRel = null;
    if (a.srcPath) {
      const abs = path.resolve(getRoot(), String(a.srcPath));
      if (!inRoot(abs)) return { ok: false, error: '沙箱拒绝：源路径越出工作区' };
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return { ok: false, error: '源文件不存在' };
      srcRel = rel(abs); buf = fs.readFileSync(abs);
    } else if (a.dataUrl) buf = Buffer.from(String(a.dataUrl).split(',')[1] || '', 'base64');
    else if (a.content != null) buf = Buffer.from(String(a.content), 'utf8');
    else return { ok: false, error: '无内容' };
    if (!buf.length) return { ok: false, error: '空内容' };
    if (buf.length > MAX_BYTES) return { ok: false, error: '超过 16MB 上限' };
    const m = load();
    const sha = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    let ent = srcRel ? m.files.find((f) => f.relPath === srcRel) : m.files.find((f) => f.sha === sha && f.name === name);
    if (ent) { ent.size = buf.length; ent.sha = sha; ent.ts = Date.now(); if (a.session) ent.session = a.session; save(m); return { ok: true, file: ent, uri: 'pcfile://' + ent.id }; }
    const id = 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    let relPath = srcRel;
    if (!relPath) {
      relPath = '.pc-files/' + id + '/' + name;
      fs.mkdirSync(path.dirname(path.join(getRoot(), relPath)), { recursive: true });
      fs.writeFileSync(path.join(getRoot(), relPath), buf);
    }
    ent = { id, name, mime: a.mime || guess(name), size: buf.length, sha, origin: a.origin || 'upload', session: a.session || null, relPath, ts: Date.now() };
    m.files.push(ent); save(m);
    return { ok: true, file: ent, uri: 'pcfile://' + ent.id };
  }
  function list(q) {
    const m = load();
    const s = q && q.session;
    return { ok: true, files: s ? m.files.filter((f) => f.session === s || f.session == null) : m.files.slice() };
  }
  function byId(id) { return load().files.find((f) => f.id === id) || null; }
  function link(id) {
    const ent = byId(id);
    if (!ent) return { ok: false, error: '资源不存在' };
    return { ok: true, file: ent, uri: 'pcfile://' + ent.id, absPath: path.join(getRoot(), ent.relPath) };
  }
  function read(id, maxBytes) {
    const ent = byId(id);
    if (!ent) return { ok: false, error: '资源不存在' };
    const abs = path.join(getRoot(), ent.relPath);
    if (!inRoot(abs) || !fs.existsSync(abs)) return { ok: false, error: '文件缺失' };
    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) return { ok: false, error: '二进制资源：请用代码解析（pcfile 引用已提供）', uri: 'pcfile://' + ent.id, mime: ent.mime };
    const cap = Math.min(parseInt(maxBytes, 10) || 4000, 20000);
    return { ok: true, uri: 'pcfile://' + ent.id, mime: ent.mime, content: buf.toString('utf8').slice(0, cap) };
  }
  return { put, list, link, read, byId };
}
module.exports = { createFileStore, MAX_BYTES };
