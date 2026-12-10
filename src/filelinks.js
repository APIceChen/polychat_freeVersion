/* 聚言 PolyChat — 本机路径定位（Harness / Agent 专用，纯 UI 增强）
 * 用途：Harness 执行涉及本机文件时，终答、观察、参数里的绝对路径可点击——
 *   左键/回车：在资源管理器中定位（目录直接打开）；右键：打开受支持文档 / 复制路径 / 查文件信息。
 * 边界：
 *   - 只做本机只读操作（info/reveal/open 白名单），不回写网页 LLM，也不改对话内容；
 *   - 只在 Harness 步骤轨与 Agent 时间线里启用，普通聊天正文不铺链接，保持界面干净。
 * classic script：与其余 src/*.js 共享全局词法作用域（加载序在 cards 之后、harness/agent 之前）。
 */
'use strict';

/* 绝对路径匹配：
 *   1) 引号/「」包住且可含空格：D:\Program Files\xxx.png
 *   2) 裸路径：遇到空白、Windows 非法字符、中文标点即止，再裁掉尾部英文标点。
 * 只认盘符路径（如 D:/… 或 D:\…），不认相对路径，避免把普通文本误判成文件。 */
function hxPathRanges(text) {
  const out = [];
  const QRE = /(?:"([A-Za-z]:[\\/][^"\r\n]{1,600})"|'([A-Za-z]:[\\/][^'\r\n]{1,600})'|`([A-Za-z]:[\\/][^`\r\n]{1,600})`|「([A-Za-z]:[\\/][^」\r\n]{1,600})」)/g;
  let m;
  while ((m = QRE.exec(text))) {
    const p = m[1] || m[2] || m[3] || m[4];
    if (!p) continue;
    const start = m.index + 1;
    out.push({ start, end: start + p.length, path: p });
  }
  const PRE = /[A-Za-z]:[\\/][^\s<>"'`|?*\r\n，。；：、（）【】「」《》？！]*/g;
  while ((m = PRE.exec(text))) {
    const s0 = m.index;
    let p = m[0];
    if (out.some((r) => s0 < r.end && s0 + p.length > r.start)) continue;   // 已被引号规则覆盖
    p = p.replace(/[.,;:!?)\]}>]+$/, '');
    if (p.length < 4) continue;
    out.push({ start: s0, end: s0 + p.length, path: p });
  }
  return out.sort((a, b) => a.start - b.start);
}

/* 把 root 下文本节点里的本机绝对路径包成 .filelink（跳过代码块/链接/已处理节点） */
function linkifyLocalPaths(root) {
  if (!root || !root.ownerDocument) return 0;
  const SKIP_TAG = { CODE: 1, A: 1, SCRIPT: 1, STYLE: 1, TEXTAREA: 1 };
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (!n.nodeValue || n.nodeValue.indexOf(':') < 0) return NodeFilter.FILTER_REJECT;
      for (let el = n.parentElement; el && el !== root; el = el.parentElement) {
        if (SKIP_TAG[el.tagName] || el.classList.contains('filelink')) return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let n = 0;
  nodes.forEach((node) => {
    const text = node.nodeValue || '';
    const ranges = hxPathRanges(text);
    if (!ranges.length) return;
    const frag = document.createDocumentFragment();
    let cur = 0;
    ranges.forEach((r) => {
      if (r.start > cur) frag.appendChild(document.createTextNode(text.slice(cur, r.start)));
      const sp = document.createElement('span');
      sp.className = 'filelink';
      sp.dataset.path = r.path;
      sp.setAttribute('role', 'link');
      sp.tabIndex = 0;
      sp.title = '点击在资源管理器中定位 · 右键更多';
      sp.textContent = text.slice(r.start, r.end);
      frag.appendChild(sp);
      cur = r.end;
      n++;
    });
    if (cur < text.length) frag.appendChild(document.createTextNode(text.slice(cur)));
    node.parentNode.replaceChild(frag, node);
  });
  return n;
}

/* 工具步里的「定位」chip：fs.write / fs.read 的 args.path 直接给出目标文件 */
function fileLocateChip(s) {
  const fp = s && s.args && typeof s.args.path === 'string' ? s.args.path.trim() : '';
  if (!fp || (s.tool !== 'fs.write' && s.tool !== 'fs.read')) return '';
  return '<button type="button" class="filechip" data-filepath="' + esc(fp) + '" title="' +
    (s.tool === 'fs.write' ? '本次写入的文件：点击在资源管理器中定位' : '本次读取的文件：点击在资源管理器中定位') + '">定位</button>';
}

function hxFmtBytes(n) {
  if (n == null) return '—';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

/* IPC 错误归一：开发热刷新（F5）只重载界面与 preload，主进程 main.js 仍是旧代码，
   path-* 处理器未注册 → invoke 抛 "No handler registered"。给出可执行的恢复提示而不是「未知错误」。
   （主进程改动需 Ctrl+Shift+R 整机重启；安装包则必须重打包。） */
function localPathErrInfo(e) {
  const m = String((e && e.message) || e || '');
  if (/No handler registered/i.test(m)) {
    return { ok: false, miss: true, error: '主进程尚未加载本机定位（F5 只重载界面）：请按 Ctrl+Shift+R 重启聚言' };
  }
  return { ok: false, error: m || 'IPC 调用失败' };
}
async function callLocalPath(fn, p) {
  try { return await fn(p); }
  catch (e) { return localPathErrInfo(e); }
}
function restartHint(r) {
  return r && r.miss
    ? { label: '重启聚言', fn: () => { try { window.polychat.restartApp(); } catch (_) {} } }
    : undefined;
}

async function hxRevealPath(p) {
  if (!p) return;
  if (!window.polychat.localPath) {
    toast('界面已更新但主进程未加载本机定位：请按 Ctrl+Shift+R 重启聚言', 'warn', restartHint({ miss: true }));
    return;
  }
  const r = await callLocalPath((x) => window.polychat.localPath.reveal(x), p);
  if (!r || !r.ok) toast('无法定位：' + ((r && r.error) || '未知错误'), 'warn', restartHint(r));
}

async function hxOpenPath(p) {
  if (!p) return;
  if (!window.polychat.localPath) return;
  const r = await callLocalPath((x) => window.polychat.localPath.open(x), p);
  if (!r || !r.ok) toast('无法打开：' + ((r && r.error) || '未知错误'), 'warn', restartHint(r));
}

async function hxPathInfo(p) {
  if (!p) return;
  if (!window.polychat.localPath) return;
  const i = await callLocalPath((x) => window.polychat.localPath.info(x), p);
  if (!i || !i.ok) { toast('查询失败：' + ((i && i.error) || '未知错误'), 'warn', restartHint(i)); return; }
  toast((i.dir ? '目录' : '文件') + ' · ' + hxFmtBytes(i.size) + ' · 修改于 ' +
    new Date(i.mtime).toLocaleString('zh-CN') + ' · ' + i.path, 'ok');
}

/* 事件委托（捕获阶段）：阻止点击穿透到 Harness 折叠标题/卡片操作 */
document.addEventListener('click', (e) => {
  const t = e.target;
  const el = t && t.closest ? t.closest('.filelink,[data-filepath]') : null;
  if (!el) return;
  e.preventDefault();
  e.stopPropagation();
  hxRevealPath(el.dataset.path || el.dataset.filepath);
}, true);

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const el = e.target && e.target.closest ? e.target.closest('.filelink') : null;
  if (!el) return;
  e.preventDefault();
  hxRevealPath(el.dataset.path);
});

document.addEventListener('contextmenu', (e) => {
  const el = e.target && e.target.closest ? e.target.closest('.filelink') : null;
  if (!el) return;
  e.preventDefault();
  e.stopPropagation();
  const p = el.dataset.path;
  openCtxMenu(e.clientX, e.clientY, [
    { label: '在资源管理器中显示', fn: () => hxRevealPath(p) },
    { label: '用默认应用打开', fn: () => hxOpenPath(p) },
    { label: '复制路径', fn: () => navigator.clipboard.writeText(p).then(() => toast('已复制路径', 'ok')) },
    { sep: true },
    { label: '查看文件信息（大小 / 修改时间）', fn: () => hxPathInfo(p) }
  ]);
}, true);
