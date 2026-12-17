# 02 · 网页端访问本地数据：B/S、C/S 与 PolyChat 的路线选择

> **架构提案**。浏览器 Agent 网关、配对和能力授权是设计目标，不是可用接口。当前本机工具边界见[开发指南](../development/harness-brain-backend.md)。

> 结论先行：**网页不是“没有权限”，而是权限由浏览器沙箱按源（origin）授予，网页永远拿不到原生进程那种任意文件/命令权限。**
> B/S 与 C/S 的根本差异不在 HTTP 或界面技术，而在**能力由谁持有**：浏览器标签页持有的是受控的 Web 能力；安装型客户端持有的是当前操作系统用户的原生权限。
> PolyChat 现在是 C/S（Electron）＋本机 HTTP 网关（MCP/OpenAI 供给）的混合形态；要让浏览器页面安全访问本地数据，正确路线是**新增受控的本机 Agent 网关**，不是放宽 MCP 或关闭浏览器安全策略。

## 1 · 问题拆解

“让网页端具备访问本地数据的权限”包含三个不同问题：

1. **读什么**：用户主动选择的文件、某个工作区目录、应用自己的数据，还是整块磁盘？
2. **谁来授权**：浏览器询问用户、桌面应用询问用户、还是配置文件里预先放开？
3. **授权后如何执行**：网页直接读文件（浏览器不提供）、调用本机服务（可以）、还是让安装型客户端代执行（可以）。

浏览器能给的“本地能力”是**按次、按用户手势、按源**的委托；不是把操作系统的文件系统挂到网页里。

## 2 · B/S 与 C/S 的根本区别

### 2.1 一张表

| 维度 | B/S（浏览器/服务器） | C/S（安装型客户端/服务器） |
| --- | --- | --- |
| 代码运行位置 | 浏览器渲染进程沙箱 | 操作系统进程（Electron 主进程、Tauri Rust、Qt 等） |
| 权限来源 | 浏览器按 origin 授予的 Web API；用户手势 | 当前登录用户的 OS 权限；可主动申请管理员权限 |
| 文件系统 | 只能通过文件选择器、File System Access、下载/上传、OPFS；不能按路径任意读写 | 可直接 `fs.readFile` / `writeFile` / 遍历目录（受 OS ACL 约束） |
| 进程/命令 | 不能直接执行本机命令 | 可启动子进程、调用系统 API、读写注册表 |
| 网络边界 | 同源策略、CORS、混合内容、私网访问（PNA）限制 | 由应用代码自行决定；通常可直连本机端口 |
| 数据权威 | 通常在服务器；本地只存缓存 | 本地文件/数据库可以是一等公民 |
| 部署/升级 | 服务端集中发布，用户零安装 | 需要安装包、签名、更新器、兼容性测试 |
| 离线能力 | 受浏览器缓存/Service Worker 限制 | 完整离线 |
| 攻击面 | XSS/CSRF/供应链/浏览器漏洞；单页被攻破通常仍受沙箱限制 | 应用漏洞可能直接变成文件泄露/命令执行；需代码签名与更新安全 |
| 适合 | 跨平台、低安装成本、以服务端数据为主 | 本地文件、系统集成、离线、重计算、硬件访问 |
| 不适合 | 任意本地文件、后台代理、系统级自动化 | 零安装分发、快速迭代、强中心化管控 |

### 2.2 根本差异：能力所有权

可以把两者理解为：

```text
B/S:
  用户 → 浏览器（沙箱） → 网页（origin）
                    └── 只能调用浏览器暴露的 Web API
                    └── 本地文件必须由用户“选”进来，或经本机服务中转

C/S:
  用户 → 安装的应用（OS 进程） → 原生 API / 文件系统 / 子进程
                    └── 权限来自 OS 用户，应用自己决定暴露多少给 UI
```

因此：

- **B/S 的“本地访问”本质是代理访问**：要么浏览器代选文件，要么本机有一个服务/扩展代执行。
- **C/S 的“本地访问”本质是原生权限**：应用可以直接做，但必须自己建立沙箱、批准与审计，否则一个 XSS 就可能变成全盘读写。
- **Electron 不是纯 B/S**：它的 UI 是 Web 技术，但主进程是 Node，拥有原生权限；安全关键在 `contextIsolation`、`nodeIntegration:false`、preload 窄接口与 IPC 校验。
- **Tauri 同理**：Rust 后端持有原生能力，前端通过命令白名单调用。

## 3 · 浏览器页面访问本地数据的可行路线

按“能否后台、能否任意路径、安装成本、浏览器兼容性”排序：

### 3.1 用户选择文件 / 下载上传（最通用）

```html
<input type="file" />
<input type="file" webkitdirectory />
```

- 用户必须主动选择；网页拿到的是 `File` 对象，不是任意路径。
- 适合导入配置、导出报告、批量上传。
- 不能后台扫描目录，不能持续监听文件变化。
- 兼容性最好。

### 3.2 File System Access API（Chromium 系）

```js
const dir = await window.showDirectoryPicker({ mode: 'readwrite' });
for await (const [name, handle] of dir.entries()) { ... }
```

- 用户手势触发；可选择文件或目录；可读写。
- 权限可按 handle 持久化（IndexedDB 保存 handle），但浏览器仍可能在重启后再次询问。
- Chromium 系支持较好；Firefox/Safari 支持不完整或缺失。
- 仍然是“用户选中的范围”，不是任意路径；不能静默后台全盘扫描。
- 参考：[MDN File System Access API](https://developer.mozilla.org/en-US/docs/Web/API/File_System_Access_API)。

### 3.3 本机 HTTP / WebSocket 网关（PolyChat 当前方向）

```text
浏览器页面 ── fetch/WebSocket ──► 127.0.0.1:PORT（本机网关）
                                      ├── 文件沙箱
                                      ├── 命令白名单
                                      ├── 记忆库
                                      └── 审计/批准
```

- 页面只发“能力请求”，网关做路径校验、权限判断、执行与审计。
- 可后台、可流式、可跨平台；是桌面应用给 Web UI 提供本地能力的常见做法。
- 难点不在 HTTP，而在：
  - 浏览器跨源：CORS 预检、`OPTIONS`、精确 `Origin` 允许列表；
  - 私网访问：Chrome/Edge 对公网页面访问 `127.0.0.1` 会做 PNA 预检，需要正确响应；
  - 混合内容：HTTPS 页面访问 HTTP 回环地址在不同浏览器策略不同；
  - 鉴权：不能把长期令牌写死在前端；需要配对码/短期令牌/用户批准；
  - 权限：网关必须比浏览器更严格，不能变成“网页随便读全盘”的后门。
- 参考：[MDN CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/CORS)、[Private Network Access 规范](https://wicg.github.io/private-network-access/)。

### 3.4 浏览器扩展 + Native Messaging

```text
网页 ↔ 扩展（content script/background） ↔ chrome.runtime.connectNative ↔ 本机 native host（stdio）
```

- 扩展拥有比普通网页更多的 API；native host 由浏览器拉起，通过 stdin/stdout 通信。
- 适合跨浏览器、需要稳定本地能力的场景。
- 代价：需要安装扩展与 native host、声明权限、维护多浏览器版本；用户信任成本高。
- 参考：[Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)。

### 3.5 WebUSB / WebSerial / WebHID / Web Bluetooth

- 面向特定设备，不是文件系统；需要用户授权与设备协议。
- 不适合“访问本地数据”的通用需求。

### 3.6 远程服务器中转

- 网页把请求发给自己的服务器，再由服务器访问本地？这要求本地有公网可达服务，通常不成立，且隐私风险最高。
- 不建议把私人文件传到云端再回传。

## 4 · 为什么 PolyChat 现在的网页不能直接读本地

### 4.1 当前架构

```text
┌──────────────────────── Electron 主进程（Node） ────────────────────────┐
│  fs / safeStorage / child_process / 沙箱 / MCP HTTP 服务（127.0.0.1）    │
│        ▲ IPC（preload 窄接口）                                           │
│  ┌─────┴──────────────── 渲染进程（file:// + contextIsolation） ─────┐  │
│  │  聚合 UI / Agent / 记忆库 / 设置                                   │  │
│  │  <webview> 第三方站点（doubao / qianwen ...）                      │  │
│  └────────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────┘
```

关键代码事实：

- 主窗口 `win.loadFile(src/index.html)`，页面运行在 `file://`；`contextIsolation:true`、`nodeIntegration:false`、`webviewTag:true`（`main.js`）。
- `preload.js` 只暴露白名单 API：`profile*`、`harness.*`、`brain*`、`mcp*` 等；没有把 `fs` 或 `child_process` 暴露给页面。
- Harness 的真实文件/命令能力在主进程：`safePath()`、`harness-read/write/exec`、命令白名单（`main.js`）。
- MCP 服务只监听 `127.0.0.1`，用 Bearer 令牌鉴权（`main.js`），工具执行再转给渲染进程（只有渲染进程能触达 webview）。

### 4.2 两个已经踩过的坑

1. **`file://` 渲染进程直连 `127.0.0.1` 会被私网访问策略拦截。**
   代码注释写得很清楚：

   ```js
   // main.js
   // FR-3：主进程代理模型后端请求——渲染进程（file://）直连 127.0.0.1
   // 会被 Chromium 私网访问策略拦截
   ```

   所以本地大脑请求走 `window.polychat.brainChat` → 主进程代理，而不是渲染进程 `fetch`。

2. **MCP 端点不是浏览器友好的。**
   `mcpHttp()` 只处理 `/mcp`、`/v1/models`、`/v1/chat/completions` 的 POST/GET，没有 `OPTIONS` 分支，也没有 `Access-Control-Allow-*` 响应头（`main.js`）。
   浏览器从另一个 origin 调用时，带 `Authorization` 的请求会先发 `OPTIONS` 预检；预检失败，真正的请求不会发出。

   当前 MCP 的消费者是 Hermes/OpenCode 这类原生客户端，不需要 CORS；这不代表它可以被浏览器页面直接复用。

### 4.3 第三方站点 webview 更不可能读本地

`<webview>` 里的豆包/千问页面是第三方 origin，运行在独立 guest 中；它们没有 preload、没有 Node、没有 PolyChat 的 IPC。PolyChat 通过 `executeJavaScript` 在 guest 内操作 DOM/输入框，但这是**宿主主动注入**，不是 guest 页面获得本地权限。

## 5 · 推荐路线：Web UI + 本机 Agent 网关

如果目标是“网页端（包括未来可能的浏览器 UI）使用 PolyChat 的本地 Agent 能力”，建议采用**混合架构**，而不是把 PolyChat 改成纯 B/S：

```text
┌───────────────┐      HTTPS/HTTP + 短期令牌       ┌──────────────────────┐
│ Web UI        │ ───────────────────────────────► │ PolyChat Local Agent │
│ (localhost 或 │ ◄─────────────────────────────── │ Gateway (127.0.0.1)  │
│  受信任 HTTPS)│         SSE/WebSocket             │                      │
└───────────────┘                                   │  ├─ 能力路由          │
                                                    │  ├─ 权限/批准         │
┌───────────────┐          IPC（仅自有 UI）          │  ├─ 路径沙箱          │
│ Electron UI   │ ───────────────────────────────► │  ├─ 命令白名单        │
└───────────────┘                                   │  ├─ 记忆库            │
                                                    │  └─ 审计日志          │
                                                    └──────────┬───────────┘
                                                               │
                                                    ┌──────────▼───────────┐
                                                    │ OS / 文件 / 进程 / 模型 │
                                                    └──────────────────────┘
```

### 5.1 能力分层

不要让网页直接调用 `fs.read` / `shell.exec`。把能力拆成**语义化、可审计的动作**：

| 能力 | 例子 | 默认策略 |
| --- | --- | --- |
| `workspace.list` | 列出工作区目录 | 只读，自动 |
| `workspace.read` | 读文本文件（大小/二进制上限） | 只读，自动 |
| `workspace.write` | 写文件 | 必须用户批准；可撤销 |
| `shell.exec` | 白名单命令 | 只读命令自动；其余批准；禁止管道/重定向 |
| `memory.search` | 关键词/向量检索 | 只读，按作用域过滤 |
| `memory.write` | 写入记忆 | 批准或显式“记住”动作 |
| `site.ask` | 调网页模型池 | 真实发送，需明确授权与额度提示 |

PolyChat 已有 `sys.info` / `fs.*` / `shell.exec` 与批准闸门，可以把它们包装成网关能力，而不是把底层 IPC 直接暴露。

### 5.2 权限模型

推荐“**能力令牌 + 每次批准 + 作用域**”三层：

1. **配对**：桌面端显示一次性配对码/二维码；Web UI 用配对码换短期令牌（如 10 分钟），令牌只存内存。
2. **作用域**：令牌绑定 `workspaceRoot`、允许的能力集合（`read`/`write`/`exec`/`memory`）、有效期。
3. **批准**：写入、执行、真实站点发送默认弹桌面端批准；只读可配置自动。
4. **审计**：记录时间、来源 origin、能力、参数摘要、结果、批准人；支持一键撤销令牌。

### 5.3 浏览器侧必须处理的细节

- **CORS**：只允许明确的 `Origin`，不要 `*` + credentials；处理 `OPTIONS`；`Vary: Origin`。
- **PNA**：Chrome/Edge 从公网页面访问私网/回环地址可能要求预检；按当前浏览器版本返回正确的私网访问许可头，并准备“浏览器不支持”的降级提示。策略会随版本变化，必须做真机矩阵测试。
- **混合内容**：HTTPS 页面访问 `http://127.0.0.1` 在部分浏览器会被拦；优先本机 HTTPS，或使用扩展/Native Messaging。
- **DNS rebinding / CSRF**：校验 `Host` 必须是 `127.0.0.1`/`localhost`；校验 `Origin`；不要用 URL 参数传令牌；Cookie 模式加 `SameSite` 与 CSRF token。
- **令牌存储**：不要写进 `localStorage` 长期保存；短期令牌放内存，刷新需重新配对。
- **路径安全**：网关必须用 `realpath` 解析后判断是否仍在工作区，防止符号链接/junction 逃逸；PolyChat 当前 `safePath()` 是词法前缀检查（`main.js`），对 junction 不够，浏览器暴露前必须补强。
- **命令安全**：白名单 + 禁止串联符只是第一层；`node script.js` 仍可在脚本里做任意事，因此执行必须默认批准，并限制工作目录、超时、输出大小。

### 5.4 不推荐的方案

| 方案 | 为什么不行 |
| --- | --- |
| `webSecurity:false` / `--disable-web-security` | 关闭同源策略，任意页面可读本地服务；等于把浏览器安全模型拆掉 |
| 给远程页面 `nodeIntegration:true` | 远程内容可直接 `require('fs')` / 执行命令；XSS 即 RCE |
| 把长期 Bearer 令牌写进前端 JS | 任何能打开页面的人都能拿到全库读写权限 |
| 直接把 MCP 端口暴露到 `0.0.0.0` | 局域网/公网可访问；Bearer 一旦泄露即失守 |
| 让网页直接传任意绝对路径给 `fs.read` | 目录穿越、符号链接、全盘读取 |
| 用 URL 查询参数传令牌 | 进入历史、日志、Referer、截图 |

## 6 · 对 PolyChat 的具体建议

### 6.1 近期（不改现有安全边界）

1. **自有 Electron UI 继续走 preload IPC。** 这是最安全、最短路径；不要把 IPC 暴露给 webview 或远程页面。
2. **MCP 继续服务原生客户端。** 不为浏览器强行加 CORS；MCP 工具包含真实站点发送与生图，暴露给网页风险高。
3. **新增独立的 `/agent` 本机网关（可选）。** 只暴露 Agent 需要的语义能力，不复用整个 MCP 工具表；默认关闭，用户显式开启。
4. **先做“导入/导出”级 Web 能力。** 如果只是让网页查看记忆/报告，用下载 JSON/Markdown 即可，不需要本地文件权限。

### 6.2 中期（如果确实要做浏览器 UI）

1. 设计配对码 + 短期能力令牌 + 桌面批准弹窗。
2. 网关实现 `OPTIONS`、精确 CORS、PNA 许可、Host/Origin 校验、速率限制。
3. 路径沙箱改为 `realpath` + 允许根目录 + 拒绝 junction/symlink 逃逸。
4. 把 `shell.exec` 改为“预定义动作”而非任意命令字符串；至少限制参数与工作目录。
5. 为记忆/文件/命令分别做作用域与审计；支持撤销。
6. 浏览器矩阵测试：Chrome/Edge/Firefox/Safari，localhost 与 HTTPS 托管两种来源。

### 6.3 不建议的路线

- **把 PolyChat 整体改成纯 B/S。** 本地模型、文件沙箱、webview 站点操作、DPAPI 档案都依赖原生进程；纯 B/S 会失去核心能力。
- **让第三方站点 webview 获得本地权限。** 这些站点是外部内容，信任级别最低。
- **为了“方便”把 MCP 令牌放进网页。** 令牌等同本机模型池与记忆库钥匙。

## 7 · 验收问题清单

在实现浏览器访问本地数据前，先回答：

1. 页面来源是什么？`file://`、`http://localhost:3000`、还是公网 HTTPS？
2. 需要读的是用户选中的文件，还是固定工作区？是否需要后台监听？
3. 谁批准？每次弹窗，还是一次性授权？授权多久？
4. 令牌如何配对、存储、轮换、撤销？
5. 路径逃逸（`..`、符号链接、junction、大小写、UNC）如何防？
6. 命令执行是否可被脚本绕过？输出/超时/并发如何限制？
7. 记忆是否包含敏感信息？MCP/网关读取是否按作用域过滤？
8. 浏览器版本不支持 PNA/File System Access 时，降级路径是什么？
9. 审计日志在哪？用户能否看到“谁读了什么”？
10. 最坏情况下（页面被 XSS）攻击者能拿到什么？能否限制到单个工作区/单次批准？

## 8 · 参考

- [MDN: File System Access API](https://developer.mozilla.org/en-US/docs/Web/API/File_System_Access_API)
- [MDN: Cross-Origin Resource Sharing (CORS)](https://developer.mozilla.org/en-US/docs/Web/HTTP/CORS)
- [WICG: Private Network Access](https://wicg.github.io/private-network-access/)
- [Chrome: Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
- [Electron: Security](https://www.electronjs.org/docs/latest/tutorial/security)

> 说明：浏览器对私网访问、混合内容、File System Access 的策略随版本变化；本文给的是架构路线，不替代目标浏览器版本上的真机验证。