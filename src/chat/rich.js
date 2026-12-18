/* 聚言 PolyChat — 富文本：sanitize/装饰/代码运行面板/mdToHtml/回复正文渲染/导出 markdown 转换 *
 * classic script：与其余 src/*.js 共享全局词法作用域，加载顺序见 index.html（拼接序＝原 app.js 执行序）。 */
'use strict';
  const cfgOf = (p) => {
    const o = overrides[p.id] || {};
    const split = (v, d) => (v && v.trim() ? v.split(',').map((s) => s.trim()).filter(Boolean) : d);
    // 按基类 GUEST_CFG_KEYS 透传（唯一权威白名单）：新增 guest 配置键不会再被静默丢弃。
    // 历史教训：旧硬编码白名单丢 thinking/convRe → Kimi 思考占位判定与锚点历史自动抓取在真实站点静默失效。
    const out = {};
    for (const k of GUEST_CFG_KEYS) {
      if (k === 'local') out.local = !!p.local;
      else if (k === 'enterToSend' || k === 'convRe') out[k] = p[k];
      else out[k] = split(o[k], p[k]);
    }
    return out;
  };

  /* ---------------- 富文本：净化 / 渲染 / 导出 ---------------- */
  const RT_ALLOW = new Set(('P BR H1 H2 H3 H4 H5 H6 UL OL LI BLOCKQUOTE PRE CODE EM STRONG B I U S DEL INS A TABLE THEAD TBODY TFOOT TR TH TD HR IMG SPAN DIV SUP SUB DETAILS SUMMARY KBD MARK FIGURE FIGCAPTION DL DT DD SECTION ARTICLE SMALL ABBR CITE Q VAR SAMP TIME WBR CAPTION COLGROUP COL ' +
    'MATH MI MO MN MROW MSUP MSUB MFRAC MSQRT MTEXT MUNDER MOVER MTABLE MTR MTD MSPACE SEMANTICS ANNOTATION').split(' '));
  const RT_DROP = new Set(('SCRIPT STYLE IFRAME OBJECT EMBED FORM INPUT BUTTON SELECT TEXTAREA LINK META BASE NOSCRIPT TEMPLATE SLOT CANVAS VIDEO AUDIO SOURCE TRACK MAP AREA DIALOG').split(' '));
  const SVG_TAG = new Set('SVG G PATH RECT CIRCLE ELLIPSE LINE POLYLINE POLYGON TEXT TSPAN DEFS MARKER TITLE'.split(' '));
  const SVG_ATTR = /^(viewbox|width|height|d|fill|stroke|stroke-width|stroke-linecap|stroke-linejoin|cx|cy|r|rx|ry|x|y|x1|y1|x2|y2|points|transform|text-anchor|font-size|opacity|fill-opacity|stroke-opacity|xmlns)$/;
  function sanitizeHtml(html, pid) {
    if (!html) return '';
    let doc;
    try { doc = new DOMParser().parseFromString(html, 'text/html'); } catch (_) { return ''; }
    // 隐藏页（查看代码）和编译后的 SVG/CSS 是各站图表组件的共性垃圾，先剥掉再净化。
    doc.body.querySelectorAll('[hidden]').forEach((el) => el.remove());
    Array.from(doc.body.querySelectorAll('[style]')).forEach((el) => {
      if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(el.getAttribute('style') || '')) el.remove();
    });
    if (typeof isSvgDumpText === 'function') {
      const dumps = Array.from(doc.body.querySelectorAll('pre,code,div,span,p')).filter((el) => isSvgDumpText(el.textContent || ''));
      dumps.forEach((el) => {
        if (!el.parentNode) return;
        if (dumps.some((other) => other !== el && el.contains(other))) return;
        el.remove();
      });
    }
    doc.body.querySelectorAll('img').forEach((img) => {
      const sig = ((img.getAttribute('class') || '') + ' ' + (img.getAttribute('alt') || '') + ' ' + (img.getAttribute('src') || '')).toLowerCase();
      if (/avatar|portrait|用户头像|助手头像/.test(sig)) img.remove();
    });
    doc.body.querySelectorAll('div,span,p').forEach((el) => {
      if (!el.parentNode || el.querySelector('table,pre,img,ul,ol')) return;
      const t = (el.textContent || '').replace(/\s+/g, '');
      if (t === '免费' || /^免费今天\d{1,2}[:：]\d{2}$/.test(t) || /^今天\d{1,2}[:：]\d{2}$/.test(t)) el.remove();
    });
    const clean = (el) => {
      if (!el || !el.parentNode) return;
      const tag = el.tagName;
      if (RT_DROP.has(tag)) { el.remove(); return; }
      if (el.closest && el.closest('svg')) {
        if (!SVG_TAG.has(tag)) { el.remove(); return; }
        Array.from(el.attributes).forEach((at) => { if (!SVG_ATTR.test(at.name.toLowerCase())) el.removeAttribute(at.name); });
        Array.from(el.children).forEach(clean);
        return;
      }
      if (!RT_ALLOW.has(tag)) {
        // 展开未知/不安全的包裹层后，必须继续净化被搬出的子元素；
        // 否则 <picture> 里的 <img style="max-height:100%"> 会绕过属性白名单与宿主图片限高。
        const parent = el.parentNode;
        const kids = Array.from(el.children);
        while (el.firstChild) parent.insertBefore(el.firstChild, el);
        el.remove();
        kids.forEach(clean);
        return;
      }
      // 站方引用徽章（元宝 ref-list）：站内是「远程图标 + 悬停来源卡」，捕获后只剩图标，
      // 会被宿主 CSP 拦成破图。转为自有引用 chip（编号取 data-idx-list），点击跳站点看来源原文。
      if (/ref-list__(trigger|item)/.test(String(el.className || ''))) {
        const idx = (el.getAttribute('data-idx-list') || '').split(',').map((s) => s.trim()).filter(Boolean).join(',');
        const chip = doc.createElement('span');
        chip.className = 'pc-ref';
        chip.setAttribute('data-tip', idx ? '引用来源 ' + idx + ' · 点击到站点查看原文' : '引用来源 · 点击到站点查看原文');
        chip.innerHTML = '<span class="pc-ref-ico"></span>' + (idx ? '<span class="pc-ref-n">' + idx.replace(/[<>&"]/g, '') + '</span>' : '');
        el.parentNode.insertBefore(chip, el); el.remove(); return;
      }
      // 清属性：仅保留安全/排版所需
      Array.from(el.attributes).forEach((at) => {
        const n = at.name.toLowerCase();
        const keep =
          (tag === 'A' && n === 'href' && /^(https?:|mailto:)/i.test(at.value)) ||
          (tag === 'IMG' && n === 'src' && /^(https?:|data:image\/)/i.test(at.value)) ||
          (n === 'alt' || n === 'title') ||
          (n === 'class' && (tag === 'CODE' || tag === 'PRE' || tag === 'SPAN')) ||
          ((tag === 'TD' || tag === 'TH') && (n === 'colspan' || n === 'rowspan')) ||
          (tag === 'OL' && n === 'start');
        if (!keep) el.removeAttribute(at.name);
      });
      if (tag === 'A') { el.setAttribute('rel', 'noopener noreferrer'); el.dataset.external = '1'; }
      if (tag === 'IMG') {
        // 站方懒加载占位：data:image/svg+xml 里只有画布尺寸、没有任何图形，保留会变成空白大块。
        const src = el.getAttribute('src') || '';
        if (/^data:image\/svg\+xml/i.test(src) && !el.getAttribute('alt')) {
          let svg = '';
          try { svg = decodeURIComponent(src.split(',')[1] || ''); } catch (_) {}
          if (!/<(path|rect|circle|ellipse|line|polyline|polygon|text|image|use|g)\b/i.test(svg)) { el.remove(); return; }
        }
      }
      if (tag === 'SPAN' && /sr-only|visually-hidden|screen-reader/i.test(el.className)) { el.remove(); return; }
      Array.from(el.children).forEach(clean);
    };
    Array.from(doc.body.children).forEach(clean);
    // 站方壳嵌套 pre（元宝 pre.ybc-pre-component > div > 真实 pre）：保留外层会让每层都挂一个
    // 自有代码头，出现「空壳头堆叠 + 代码重复」。展开外层壳，只留最内层真实代码块；
    // 展开后站方头部条落到真实 pre 的前邻位置，交由下面的前邻净化转存语言并清除。
    Array.from(doc.body.querySelectorAll('pre')).forEach((pre) => {
      if (!pre.querySelector('pre')) return;
      const parent = pre.parentNode;
      while (pre.firstChild) parent.insertBefore(pre.firstChild, pre);
      pre.remove();
    });
    // 站点残留控件净化：代码块头部的语言标签 + 复制/下载 等站方 chrome 不属于回复内容，
    // 留下会变成堆叠的裸文本（截图案：python / 复制 / 下载）。按钮已在 RT_DROP 移除，这里清其余残壳。
    const CHROME = /^(复制|下载|拷贝|复制代码|下载代码|预览|查看代码|查看源码|copy|download|copy code)$/i;
    const LANG = /^(python|py|javascript|js|typescript|ts|jsx|tsx|java|c|cpp|c\+\+|c#|csharp|go|golang|rust|rs|ruby|rb|php|swift|kotlin|kt|scala|shell|bash|sh|zsh|powershell|ps1|sql|html|css|scss|less|json|yaml|yml|xml|markdown|md|tex|latex|r|matlab|lua|perl|dart|elixir|ex|haskell|hs|clojure|clj|erlang|erl|f#|fsharp|vb|vbnet|asm|dockerfile|makefile|cmake|ini|toml|diff|patch|text|plaintext|plain|code|代码|纯文本)$/i;
    const isChromeStrip = (el) => {
      if (el.querySelector('pre,code,table,img,p,ul,ol,blockquote,h1,h2,h3,h4,h5,h6')) return false;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t || t.length > 40) return false;
      return t.split(' ').every((w) => LANG.test(w) || CHROME.test(w));
    };
    const langNorm = (s) => { const v = String(s).toLowerCase(); return v === '纯文本' ? 'text' : v === '代码' ? 'code' : v; };
    Array.from(doc.body.querySelectorAll('*')).forEach((el) => {
      if (!el.children.length && CHROME.test((el.textContent || '').trim())) el.remove();
    });
    doc.body.querySelectorAll('pre').forEach((pre) => {
      // 代码块任意包裹层级的「前邻」头部条都可能是站方 chrome
      for (let scope = pre; scope && scope !== doc.body; scope = scope.parentElement) {
        let sib = scope.previousElementSibling;
        while (sib && isChromeStrip(sib)) {
          const prev = sib.previousElementSibling;
          // 站方语言标签是有用信息：净化前转存到 pre 上，供自有代码头显示
          const t = (sib.textContent || '').replace(/\s+/g, ' ').trim();
          const targetPre = scope.tagName === 'PRE' ? scope : scope.querySelector('pre');
          if (targetPre && LANG.test(t)) targetPre.setAttribute('data-lang', langNorm(t));
          sib.remove(); sib = prev;
        }
      }
    });
    // 藏在代码块「内部」的语言标签残壳（元宝 __langComponent__text 等，不在前邻位置）：
    // 仅清类名带 lang/头部的叶子节点，避免误伤代码行本身；语言转存 data-lang 供自有代码头。
    doc.body.querySelectorAll('pre').forEach((pre) => {
      Array.from(pre.querySelectorAll('span,div')).forEach((el) => {
        if (el.closest('code') || el.children.length) return;
        const cls = String(el.className || '') + ' ' + String((el.parentElement && el.parentElement.className) || '');
        if (!/lang|__hd|code-header|segment-code/i.test(cls)) return;
        const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!t || t.length > 20 || !t.split(' ').every((w) => LANG.test(w) || CHROME.test(w))) return;
        if (LANG.test(t) && !pre.getAttribute('data-lang')) pre.setAttribute('data-lang', langNorm(t));
        el.remove();
      });
    });
    // 折叠态空壳 pre（元宝 collapse-v2 会额外渲染一个空预览 pre）：无正文即无内容，清除避免空代码头
    Array.from(doc.body.querySelectorAll('pre')).forEach((pre) => {
      if (!(pre.textContent || '').trim() && !pre.querySelector('img,br,hr')) pre.remove();
    });
    // 通用净化完成后交给站点渲染适配（未注册站点跳过），最后再清理空壳容器。
    const renderAdapter = typeof replyRenderAdapterOf === 'function' ? replyRenderAdapterOf(pid) : null;
    if (renderAdapter) {
      try { renderAdapter.apply(doc, { pid }); } catch (e) { console.warn('[reply-render] ' + (pid || '?') + ':', e && e.message); }
    }
    Array.from(doc.body.querySelectorAll('div,span')).forEach((el) => {
      // 引用/兜底 chip 无文字也保留（图标即内容）
      if (/^(pc-ref|pc-ref-ico|pc-ref-n|img-fallback|img-fallback-ico|md-flow-arrow)$/.test(String(el.className))) return;
      if (!el.textContent.trim() && !el.querySelector('img,br,hr')) el.remove();
    });
    return doc.body.innerHTML;
  }
  function copyText(text) {
    // 优先渲染进程剪贴板；窗口未聚焦被拒时走主进程原生剪贴板兜底
    return navigator.clipboard.writeText(text).catch(() => window.polychat.clipboardWrite(text));
  }
  // MVP ①：聚合卡片代码块 → 本机运行入口。复用 Harness 沙箱/白名单/撤销，执行前一律审批。
  const RUN_LANGS = {
    python: { bin: 'python', ext: '.py' }, py: { bin: 'python', ext: '.py' }, python3: { bin: 'python', ext: '.py' },
    js: { bin: 'node', ext: '.js' }, javascript: { bin: 'node', ext: '.js' }, node: { bin: 'node', ext: '.js' }
  };
  const runResults = new Map(); // key -> 最近一次执行结果（重渲染后回挂，上限 30）
  const runKey = (bin, text) => { let h = 5381; for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0; return bin + ':' + text.length + ':' + h.toString(36); };
  const PLAY_PATH = '<path d="M6 4.2v9.6L14 9z"/>';
  function buildRunResPanel(res, rkey) {
    const p = document.createElement('div');
    p.className = 'cb-res ' + (res.ok ? 'ok' : 'bad');
    const head = document.createElement('div');
    head.className = 'cb-res-head';
    head.innerHTML = '<span>' + (res.ok ? '✓ 执行成功' : '✗ 执行失败') + (res.code != null ? ' · 退出码 ' + esc(String(res.code)) : '') + '</span>';
    const acts = document.createElement('span');
    acts.className = 'cb-res-acts';
    if (res.undoId && !res.undone) {
      const u = document.createElement('button');
      u.textContent = '撤销写入';
      u.addEventListener('click', async () => {
        u.disabled = true;
        const r = await window.polychat.harness.undo(res.undoId).catch(() => ({ ok: false }));
        if (r.ok) { res.undone = true; u.textContent = '已撤销'; toast('已撤销脚本写入', 'ok'); }
        else { u.disabled = false; toast('撤销失败：记录已过期', 'warn'); }
      });
      acts.appendChild(u);
    }
    const close = document.createElement('button');
    close.textContent = '关闭';
    close.addEventListener('click', () => { runResults.delete(rkey); p.remove(); });
    acts.appendChild(close);
    head.appendChild(acts);
    p.appendChild(head);
    const addPre = (cls, txt) => { const o = document.createElement('pre'); o.className = cls; o.textContent = txt; p.appendChild(o); };
    // exec 的 error 文本已内嵌 stderr，二者只展示其一，避免堆栈重复两遍
    if (res.error && !res.stderr) addPre('cb-res-err', res.error);
    if (res.stdout) addPre('cb-res-out', res.stdout);
    if (res.stderr) addPre('cb-res-err', res.stderr);
    if (!res.error && !res.stdout && !res.stderr) addPre('cb-res-out', '（无输出）');
    return p;
  }
  function askRunCode(wrap, run, rkey, codeText, rbtn) {
    const old = wrap.querySelector('.cb-ask');
    if (old) old.remove();
    // 每次执行唯一文件名：保证 harness.write 记为 created，撤销即删除，不会与上次残留脚本互相覆盖
    const rel = '.pc-run/pc-' + rkey.split(':').pop() + '-' + Date.now().toString(36) + run.ext;
    const cmd = run.bin + ' ' + rel;
    const ask = document.createElement('div');
    ask.className = 'cb-ask';
    const txt = document.createElement('div');
    txt.className = 'cb-ask-txt';
    txt.innerHTML = '将写入 <code>' + esc(rel) + '</code> 并执行 <code>' + esc(cmd) + '</code>（沙箱工作区 · 15s 超时）';
    ask.appendChild(txt);
    const row = document.createElement('div');
    row.className = 'cb-ask-row';
    const go = document.createElement('button');
    go.className = 'cb-go';
    go.textContent = '批准执行';
    const no = document.createElement('button');
    no.className = 'cb-no';
    no.textContent = '取消';
    no.addEventListener('click', () => ask.remove());
    go.addEventListener('click', async () => {
      go.disabled = no.disabled = true;
      rbtn.disabled = true;
      txt.innerHTML = '<span class="cb-spin"></span>正在执行 <code>' + esc(cmd) + '</code> …';
      const card = wrap.closest('.rcard');
      const roundEl = wrap.closest('.round');
      const pid = card && card.dataset.pid;
      const pname = (PROVIDERS.find((p) => p.id === pid) || {}).name || pid || '';
      setActivity('run:' + rkey, { icon: PLAY_PATH, label: '代码执行', detail: pname + ' · ' + cmd, state: 'run', target: { tab: 'aggregate', rid: roundEl && roundEl.dataset.rid, pid } });
      let res;
      try {
        const w = await window.polychat.harness.write({ path: rel, content: codeText });
        if (!w.ok) res = { ok: false, error: '写入失败：' + w.error };
        else {
          const x = await window.polychat.harness.exec({ cmd });
          res = { ok: x.ok, code: x.code, stdout: x.stdout, stderr: x.stderr, error: x.error, undoId: w.undoId };
        }
      } catch (err) { res = { ok: false, error: String((err && err.message) || err) }; }
      runResults.set(rkey, res);
      if (runResults.size > 30) runResults.delete(runResults.keys().next().value);
      setActivity('run:' + rkey, { icon: PLAY_PATH, label: '代码执行', detail: pname + ' · ' + cmd + ' · 退出码 ' + (res.code === undefined ? '—' : res.code), state: res.ok ? 'ok' : 'bad', target: { tab: 'aggregate', rid: roundEl && roundEl.dataset.rid, pid } });
      ask.remove();
      rbtn.disabled = false;
      const prev = wrap.querySelector('.cb-res');
      if (prev) prev.remove();
      wrap.appendChild(buildRunResPanel(res, rkey));
      toast(res.ok ? '代码执行完成（退出码 0）' : '代码执行失败', res.ok ? 'ok' : 'warn');
    });
    row.appendChild(go);
    row.appendChild(no);
    ask.appendChild(row);
    wrap.appendChild(ask);
  }
  function decorateRich(container) {
    // 代码块：包一层带语言标签 + 复制按钮的容器
    $$('pre', container).forEach((pre) => {
      if (pre.parentElement && pre.parentElement.classList.contains('codeblock')) return;
      const code = pre.querySelector('code');
      const m = ((code && code.className) || pre.className || '').match(/language-([\w+-]+)/);
      const lang = m ? m[1] : (pre.getAttribute('data-lang') || '');
      const wrap = document.createElement('div');
      wrap.className = 'codeblock';
      pre.parentNode.insertBefore(wrap, pre);
      const head = document.createElement('div');
      head.className = 'cb-head';
      head.innerHTML = '<span>' + esc(lang || 'code') + '</span>';
      const btn = document.createElement('button');
      btn.textContent = '复制';
      btn.addEventListener('click', () => {
        copyText((code || pre).textContent)
          .then(() => toast('代码已复制', 'ok'))
          .catch(() => toast('复制失败：剪贴板不可用', 'warn'));
      });
      head.appendChild(btn);
      // 运行入口：python/js 可跑（先审批），其余语言禁用并说明原因
      const codeText = (code || pre).textContent || '';
      const run = RUN_LANGS[String(lang).toLowerCase()];
      const rkey = run ? runKey(run.bin, codeText) : '';
      const rbtn = document.createElement('button');
      rbtn.className = 'ibtn cb-run';
      rbtn.innerHTML = isvg(PLAY_PATH, 13);
      if (run && codeText.trim()) {
        rbtn.setAttribute('data-tip', '在本机沙箱运行 · 需批准');
        rbtn.setAttribute('aria-label', '运行代码');
        rbtn.addEventListener('click', () => askRunCode(wrap, run, rkey, codeText, rbtn));
      } else {
        rbtn.disabled = true;
        rbtn.setAttribute('data-tip', run ? '代码为空，无可运行内容' : '暂不支持运行 ' + (lang || '未知语言') + '（仅 python / js）');
        rbtn.setAttribute('aria-label', '运行代码（不可用）');
      }
      head.appendChild(rbtn);
      wrap.appendChild(head);
      wrap.appendChild(pre);
      if (run && runResults.has(rkey)) wrap.appendChild(buildRunResPanel(runResults.get(rkey), rkey));
    });
    // 表格：横向滚动容器
    $$('table', container).forEach((t) => {
      if (t.parentElement && t.parentElement.classList.contains('tablewrap')) return;
      const w = document.createElement('div');
      w.className = 'tablewrap';
      t.parentNode.insertBefore(w, t);
      w.appendChild(t);
    });
    // 图片兜底：加载失败（防盗链/离线/历史 blob）替换为占位 chip，永不露破图图标；点击浏览器看原图
    $$('img', container).forEach((img) => {
      const fail = () => {
        if (!img.parentNode) return;
        const src = img.getAttribute('src') || '';
        const sp = document.createElement('span');
        sp.className = 'img-fallback';
        sp.setAttribute('data-tip', '图片未能加载 · 点击在浏览器查看');
        sp.dataset.src = /^https?:/i.test(src) ? src : '';
        sp.innerHTML = '<span class="img-fallback-ico"></span>' + esc(img.getAttribute('alt') || '图片');
        img.parentNode.replaceChild(sp, img);
      };
      if (img.complete && img.naturalWidth === 0) fail();
      else img.addEventListener('error', fail, { once: true });
    });
  }
  /* ---- Markdown -> HTML：Harness / Agent 终答是免费大脑返回的纯文本 Markdown，
     不走站点 HTML 抓取，必须自己渲染成富文本（标题/表格/代码块/列表），否则 ## 与 | 表格原样糊在卡里 ---- */
  // shortcut: 只画每段一条链的 flowchart/graph；有分叉就退回代码块，再上 mermaid.js
  function mermaidFenceHtml(src) {
    const escT = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const lines = String(src || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('%%'));
    const groups = [];
    let cur = null;
    const open = (title) => { cur = { title: title || '', nodes: new Map(), edges: [] }; groups.push(cur); };
    open('');
    const labelOf = (id, bracket) => (bracket && bracket.trim()) || id;
    for (const ln of lines) {
      if (/^(flowchart|graph|direction)\b/i.test(ln)) continue;
      const sg = ln.match(/^subgraph\s+(.+)$/i);
      if (sg) {
        let title = sg[1].trim();
        const br = title.match(/\[([^\]]+)\]/);
        title = br ? br[1].trim() : title.replace(/^[A-Za-z_][\w]*\s*/, '').trim();
        open(title);
        continue;
      }
      if (/^end$/i.test(ln)) { open(''); continue; }
      if ((ln.match(/--+>|-\.->|==>/g) || []).length !== 1) return '';
      const edge = ln.match(/^([A-Za-z_][\w]*)(?:\[([^\]]*)\]|\(([^)]*)\)|\{([^}]*)\})?\s*(?:--+>|-\.->|==>)\s*([A-Za-z_][\w]*)(?:\[([^\]]*)\]|\(([^)]*)\)|\{([^}]*)\})?\s*$/);
      if (!edge) return '';
      cur.nodes.set(edge[1], labelOf(edge[1], edge[2] || edge[3] || edge[4]));
      cur.nodes.set(edge[5], labelOf(edge[5], edge[6] || edge[7] || edge[8]));
      cur.edges.push([edge[1], edge[5]]);
    }
    const real = groups.filter((g) => g.edges.length);
    if (!real.length) return '';
    const chains = [];
    for (const g of real) {
      const incoming = new Map();
      const outgoing = new Map();
      for (const [a, b] of g.edges) {
        if (outgoing.has(a) || incoming.has(b)) return '';
        outgoing.set(a, b);
        incoming.set(b, a);
      }
      const starts = [...g.nodes.keys()].filter((id) => !incoming.has(id));
      if (starts.length !== 1) return '';
      const order = [];
      const seen = new Set();
      let id = starts[0];
      while (id && !seen.has(id)) {
        seen.add(id);
        order.push(g.nodes.get(id) || id);
        id = outgoing.get(id);
      }
      if (seen.size !== g.nodes.size) return '';
      const body = order.map((label) => '<span class="md-flow-node">' + escT(label) + '</span>').join('<span class="md-flow-arrow"></span>');
      const title = g.title ? '<span class="md-flow-title">' + escT(g.title) + '</span>' : '';
      chains.push('<span class="md-flow">' + title + body + '</span>');
    }
    return '<div><span class="md-flows">' + chains.join('') + '</span></div>';
  }
  function mdToHtml(src) {
    const raw = String(src == null ? '' : src);
    const blocks = [];
    const stash = (lang, code) => {
      const flow = String(lang || '').toLowerCase() === 'mermaid' ? mermaidFenceHtml(code) : '';
      blocks.push(flow || ('<pre><code' + (lang ? ' class="language-' + esc(lang) + '"' : '') + '>' + esc(code.replace(/\s+$/, '')) + '</code></pre>'));
      return '\u0000' + (blocks.length - 1) + '\u0000';
    };
    // 先摘出围栏代码块（含未闭合围栏），其余整体转义后再做行级/行内解析，保证注入安全
    let t = raw.replace(/```([\w+#.-]*)[ \t]*\r?\n([\s\S]*?)```/g, (m, l, c) => stash(l, c));
    t = t.replace(/```([\w+#.-]*)[ \t]*\r?\n([\s\S]*)$/g, (m, l, c) => stash(l, c));
    t = esc(t);
    const inline = (s) => s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/~~([^~]+)~~/g, '<del>$1</del>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    const lines = t.split(/\r?\n/);
    const out = [];
    let para = [];
    const flush = () => { if (para.length) { out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para = []; } };
    const isQuote = (l) => /^\s*&gt;\s?/.test(l);
    const cells = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => inline(c.trim()));
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      const bm = ln.match(/^\u0000(\d+)\u0000$/);
      if (bm) { flush(); out.push(blocks[+bm[1]]); continue; }
      if (/^\s*$/.test(ln)) { flush(); continue; }
      if (/^(?:已搜索|搜索|阅读|浏览|查阅)\s*\d+\s*个(?:关键词|网页|页面|篇|资料)/.test(ln) && ln.trim().length < 60) { flush(); continue; }
      if (/免费\s*今天\s*\d{1,2}:\d{2}/.test(ln) && ln.trim().length < 40) { flush(); continue; }
      const h = ln.match(/^(#{1,6})\s+(.*)$/);
      if (h) { flush(); const l = h[1].length; out.push('<h' + l + '>' + inline(h[2]) + '</h' + l + '>'); continue; }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(ln)) { flush(); out.push('<hr>'); continue; }
      if (isQuote(ln)) {
        flush(); const q = [];
        while (i < lines.length && isQuote(lines[i])) { q.push(lines[i].replace(/^\s*&gt;\s?/, '')); i++; }
        i--; out.push('<blockquote><p>' + q.map(inline).join('<br>') + '</p></blockquote>'); continue;
      }
      // 表格：本行含 | 且下一行是分隔行（--- / :--:）
      if (ln.includes('|') && i + 1 < lines.length && lines[i + 1].includes('-') && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1])) {
        flush();
        const head = cells(ln); i++;
        const rows = [];
        while (i + 1 < lines.length && lines[i + 1].includes('|') && !/^\s*$/.test(lines[i + 1])) { i++; rows.push(cells(lines[i])); }
        out.push('<table><thead><tr>' + head.map((c) => '<th>' + c + '</th>').join('') + '</tr></thead><tbody>' +
          rows.map((r) => '<tr>' + r.map((c) => '<td>' + c + '</td>').join('') + '</tr>').join('') + '</tbody></table>');
        continue;
      }
      const ul = ln.match(/^\s*[-*+]\s+(.*)$/);
      const ol = ln.match(/^\s*\d+[.)]\s+(.*)$/);
      if (ul || ol) {
        flush();
        const ordered = !!ol; const items = [];
        while (i < lines.length) {
          const m2 = ordered ? lines[i].match(/^\s*\d+[.)]\s+(.*)$/) : lines[i].match(/^\s*[-*+]\s+(.*)$/);
          if (!m2) break;
          items.push(m2[1]); i++;
        }
        i--;
        out.push((ordered ? '<ol>' : '<ul>') + items.map((x) => '<li>' + inline(x) + '</li>').join('') + (ordered ? '</ol>' : '</ul>'));
        continue;
      }
      para.push(ln);
    }
    flush();
    return out.join('') || '<p></p>';
  }
  function renderReplyBody(body, r, pid) {
    // 签名缓存：内容没变就不重建 DOM（流式刷新每秒多次，重建会重放装饰/动画并引起抖动）
    const sig = r.status + '|' + (r.error || '') + '|' + (pid || '') + '|' + (r.html || '') + '|' + (r.text || '');
    if (body.__sig === sig) return;
    body.__sig = sig;
    const html = sanitizeHtml(r.html || '', pid);
    const renderAdapter = typeof replyRenderAdapterOf === 'function' ? replyRenderAdapterOf(pid) : null;
    try { body.dataset.renderAdapter = renderAdapter ? renderAdapter.id : 'base'; } catch (_) {}
    const isRich = /<(p|div|pre|ul|ol|table|h[1-6]|blockquote|br|li|math)\b/i.test(html);
    if (r.status === 'failed') { body.classList.remove('rich'); body.innerHTML = '<span class="err">⚠ ' + esc(r.error || '失败') + '</span>'; return; }
    if (r.status === 'stale') {
      body.classList.remove('rich');
      body.innerHTML = '<span class="stale-note">此回复抓取于适配修复前，只留下「正在思考 / 搜索 N 个网页」一类过程占位或不完整片段。站点就绪后会自动只读更新为完整回答；若站点会话已重置，可点重试重新发送。</span>';
      body.classList.add('empty');
      return;
    }
    if (isRich) {
      body.classList.add('rich');
      body.innerHTML = html;
      decorateRich(body);
      if (renderAdapter) {
        try { renderAdapter.afterRender(body, { pid, r }); } catch (e) { console.warn('[reply-render] decorate ' + (pid || '?') + ':', e && e.message); }
      }
    } else {
      body.classList.remove('rich');
      body.textContent = r.text || '等待响应…';
    }
    body.classList.toggle('empty', !r.text && r.status !== 'failed');
  }
  // HTML -> Markdown（用于导出）
  function htmlToMd(node) {
    if (node.nodeType === 3) return node.textContent.replace(/\s+/g, ' ');
    if (node.nodeType !== 1) return '';
    const tag = node.tagName;
    const kids = () => Array.from(node.childNodes).map(htmlToMd).join('');
    switch (tag) {
      case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6':
        return '\n' + '#'.repeat(+tag[1]) + ' ' + kids().trim() + '\n\n';
      case 'P': case 'DIV': case 'SECTION': case 'ARTICLE': return kids().trim() + '\n\n';
      case 'BR': return '\n';
      case 'HR': return '\n---\n\n';
      case 'PRE': {
        const code = node.querySelector('code');
        const lang = ((code && code.className) || '').match(/language-([\w+-]+)/);
        return '\n```' + (lang ? lang[1] : '') + '\n' + (code || node).textContent.replace(/\n$/, '') + '\n```\n\n';
      }
      case 'CODE': return '`' + node.textContent + '`';
      case 'STRONG': case 'B': return '**' + kids().trim() + '**';
      case 'EM': case 'I': return '*' + kids().trim() + '*';
      case 'DEL': case 'S': return '~~' + kids().trim() + '~~';
      case 'A': return '[' + kids().trim() + '](' + (node.getAttribute('href') || '') + ')';
      case 'IMG': return '![' + (node.getAttribute('alt') || '') + '](' + (node.getAttribute('src') || '') + ')';
      case 'UL': return '\n' + Array.from(node.children).map((li) => '- ' + htmlToMd(li).trim()).join('\n') + '\n\n';
      case 'OL': return '\n' + Array.from(node.children).map((li, i) => (i + 1) + '. ' + htmlToMd(li).trim()).join('\n') + '\n\n';
      case 'LI': return kids();
      case 'BLOCKQUOTE': return '\n' + kids().trim().split('\n').map((l) => '> ' + l).join('\n') + '\n\n';
      case 'TABLE': {
        const rows = Array.from(node.querySelectorAll('tr')).map((tr) =>
          '| ' + Array.from(tr.children).map((c) => htmlToMd(c).trim().replace(/\|/g, '\\|')) .join(' | ') + ' |');
        if (rows.length > 1) rows.splice(1, 0, '|' + Array.from(node.querySelectorAll('tr')[0].children).map(() => ' --- ').join('|') + '|');
        return '\n' + rows.join('\n') + '\n\n';
      }
      default: return kids();
    }
  }
  /* 抓取结果统一收成标准 Markdown：站点预览组件的「预览 / 查看代码 / 豆包口号」不是正文。 */
  function standardReply(html, text, pid) {
    let md = '';
    try { md = replyMarkdown({ html: html || '', text: text || '' }, pid); } catch (_) {}
    if (!md) md = String(text || '');
    const lines = md.split(/\n/);
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (/^(预览|查看代码|查看源码)$/.test(t)) continue;
      if (t === '豆包' && /^你的 AI 助手/.test((lines[i + 1] || '').trim())) { i++; continue; }
      if (/^你的 AI 助手，助力每日工作学习$/.test(t)) continue;
      if (/^(?:已搜索|搜索|阅读|浏览|查阅)\s*\d+\s*个(?:关键词|网页|页面|篇|资料)/.test(t) && t.length < 60) continue;
      if (/免费\s*今天\s*\d{1,2}:\d{2}/.test(t) && t.length < 40) continue;
      out.push(lines[i]);
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  function replyMarkdown(r, pid) {
    if (r.html) {
      try {
        const doc = new DOMParser().parseFromString(sanitizeHtml(r.html, pid), 'text/html');
        const md = htmlToMd(doc.body).replace(/\n{3,}/g, '\n\n').trim();
        if (md) return md;
      } catch (_) {}
    }
    return r.text || '';
  }
  // 聚合区内的链接 -> 系统浏览器打开，避免宿主页面被导航走
  $('#thread').addEventListener('click', (e) => {
    const ref = e.target.closest && e.target.closest('.pc-ref');
    if (ref) {
      const card = ref.closest('.rcard');
      const pid = card && card.dataset.pid;
      const p = PROVIDERS.find((x) => x.id === pid);
      if (p) { switchTab(p.id); toast('已切到 ' + p.name + ' · 引用来源在站点原文悬停查看', 'ok'); }
      return;
    }
    const fb = e.target.closest && e.target.closest('.img-fallback');
    if (fb) { if (fb.dataset.src) window.polychat.openExternal(fb.dataset.src); return; }
    const ds = e.target.closest && e.target.closest('.ds-open');
    if (ds) { switchTab('deepseek'); return; }
    const a = e.target.closest && e.target.closest('a[data-external]');
    if (a) { e.preventDefault(); window.polychat.openExternal(a.getAttribute('href')); }
  });

