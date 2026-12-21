const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('polychat', {
  exportChat: (defaultName, content, opts) => ipcRenderer.invoke('export-chat', Object.assign({ defaultName, content }, opts || {})),
  openGuestDevTools: (id) => ipcRenderer.invoke('open-devtools-guest', id),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  clipboardWrite: (text) => ipcRenderer.invoke('clipboard-write', text),
  // 回复高保真 PNG（离屏渲染 → 剪贴板 / 文件）
  renderHtmlPng: (payload) => ipcRenderer.invoke('render-html-png', payload),
  savePng: (defaultName, dataUrl) => ipcRenderer.invoke('save-png', { defaultName, dataUrl }),
  clipboardImageSize: () => ipcRenderer.invoke('clipboard-image-size'),
  onGuestCrashed: (cb) => ipcRenderer.on('guest-crashed', (_e, id) => cb(id)),
  platform: process.platform,
  appInfo: () => ipcRenderer.invoke('app-info'),
  openUserData: () => ipcRenderer.invoke('open-user-data'),
  updateStatus: () => ipcRenderer.invoke('update-status'),
  updateCheck: (feedUrl) => ipcRenderer.invoke('update-check', { feedUrl }),
  updateDownload: () => ipcRenderer.invoke('update-download'),
  updateInstall: () => ipcRenderer.invoke('update-install'),
  onUpdateState: (cb) => ipcRenderer.on('update-state', (_e, st) => cb(st)),
  // 持久化档案（主进程加密保险箱）
  profileLoadSync: () => ipcRenderer.sendSync('profile-load-sync'),
  profileSave: (payload) => ipcRenderer.invoke('profile-save', payload),
  profilePath: () => ipcRenderer.invoke('profile-path'),
  profileExport: (payload) => ipcRenderer.invoke('profile-export', payload),
  profileImport: () => ipcRenderer.invoke('profile-import'),
  profileArchives: () => ipcRenderer.invoke('profile-archives'),
  profileArchiveRestore: (sub) => ipcRenderer.invoke('profile-archive-restore', sub),
  profileArchiveDelete: (sub) => ipcRenderer.invoke('profile-archive-delete', sub),
  giteaBackup: (payload) => ipcRenderer.invoke('gitea-backup', payload),
  giteaRestore: () => ipcRenderer.invoke('gitea-restore'),
  giteaSyncStatus: () => ipcRenderer.invoke('gitea-sync-status'),
  // MCP 生态接入（FR-1）：UI 控制面 + 主↔渲染工具执行桥
  mcpStatus: () => ipcRenderer.invoke('mcp-status'),
  mcpEnable: (on) => ipcRenderer.invoke('mcp-enable', on),
  mcpSupply: (on) => ipcRenderer.invoke('mcp-supply', on),
  mcpRotate: () => ipcRenderer.invoke('mcp-rotate'),
  onMcpTask: (cb) => ipcRenderer.on('mcp-task', (_e, task) => cb(task)),
  mcpReply: (callId, payload) => ipcRenderer.invoke('mcp-reply', { callId, payload }),
  // 供给真流式（渲染进程 → 主进程 SSE）与客户端断开取消（主进程 → 渲染进程）
  mcpStream: (callId, ev) => ipcRenderer.send('mcp-stream', { callId, text: String((ev && ev.text) || ''), site: String((ev && ev.site) || ''), context: String((ev && ev.context) || ''), meta: (ev && ev.meta) ? ev.meta : null }),
  onMcpAbort: (cb) => ipcRenderer.on('mcp-abort', (_e, msg) => cb(msg)),
  // 本机生态服务（Ollama / OpenCode / Hermes / Open WebUI）：主进程独立进程托管
  svcStatus: () => ipcRenderer.invoke('svc-status'),
  svcStart: (id) => ipcRenderer.invoke('svc-start', id),
  svcStop: (id) => ipcRenderer.invoke('svc-stop', id),
  svcLogs: (id, lines) => ipcRenderer.invoke('svc-logs', { id, lines }),
  svcSyncToken: (id) => ipcRenderer.invoke('svc-sync-token', id),
  svcPickExe: (id) => ipcRenderer.invoke('svc-pick-exe', id),
  svcPickDir: (id) => ipcRenderer.invoke('svc-pick-dir', id),
  svcSetConfig: (patch) => ipcRenderer.invoke('svc-set-config', patch),
  svcResetConfig: (id) => ipcRenderer.invoke('svc-reset-config', id),
  svcOpenConfig: () => ipcRenderer.invoke('svc-open-config'),
  svcHelp: (id) => ipcRenderer.invoke('svc-help', id),
  // FR-3 大脑后端 Key（主进程 safeStorage 保险箱）+ 主进程代理探测/对话（绕开渲染进程私网访问限制）
  brainKeySet: (key) => ipcRenderer.invoke('brain-key-set', key),
  brainKeyGet: () => ipcRenderer.invoke('brain-key-get'),
  brainKeyClear: () => ipcRenderer.invoke('brain-key-clear'),
  brainProbe: (p) => ipcRenderer.invoke('brain-probe', p),
  brainChat: (p) => ipcRenderer.invoke('brain-chat', p),
  memoryVectorLoad: () => ipcRenderer.invoke('memory-vector-load'),
  memoryVectorSave: (data) => ipcRenderer.invoke('memory-vector-save', data),
  memoryVectorSync: (p) => ipcRenderer.invoke('memory-vector-sync', p),
  memoryVectorSearch: (p) => ipcRenderer.invoke('memory-vector-search', p),
  memoryVectorStats: () => ipcRenderer.invoke('memory-vector-stats'),
  memoryVectorClear: () => ipcRenderer.invoke('memory-vector-clear'),
  memoryEmbed: (p) => ipcRenderer.invoke('memory-embed', p),
  accountIdSync: () => ipcRenderer.sendSync('account-id-sync'),
  // Harness 本机工具（沙箱 + 白名单在主进程强制执行）
  harness: {
    root: () => ipcRenderer.invoke('harness-root'),
    setRoot: (r) => ipcRenderer.invoke('harness-set-root', r),
    pickRoot: () => ipcRenderer.invoke('harness-pick-root'),
    sysInfo: () => ipcRenderer.invoke('harness-sysinfo'),
    list: (args) => ipcRenderer.invoke('harness-list', args),
    read: (args) => ipcRenderer.invoke('harness-read', args),
    write: (args) => ipcRenderer.invoke('harness-write', args),
    saveAtts: (list) => ipcRenderer.invoke('harness-save-atts', list),
    undo: (id) => ipcRenderer.invoke('harness-undo', id),
    exec: (args) => ipcRenderer.invoke('harness-exec', args)
  },
  // FileStore 资源注册表（003 L1 / 038 P0）：附件/站点产物/工具输出统一引用
  file: {
    put: (a) => ipcRenderer.invoke('file-put', a),
    list: (q) => ipcRenderer.invoke('file-list', q),
    link: (id) => ipcRenderer.invoke('file-link', id),
    read: (p) => ipcRenderer.invoke('file-read', p)
  },
  // 站点响应旁路捕获（原型，只在主进程内存环形缓冲）
  netCapture: {
    list: (opts) => ipcRenderer.invoke('netcapture-list', opts || {}),
    get: (id) => ipcRenderer.invoke('netcapture-get', id),
    clear: (pid) => ipcRenderer.invoke('netcapture-clear', pid),
    stats: () => ipcRenderer.invoke('netcapture-stats')
  },
  // 本机路径定位（Harness 终答/观察里的文件路径点击）——只读，不提供写入
  localPath: {
    info: (p) => ipcRenderer.invoke('path-info', p),
    reveal: (p) => ipcRenderer.invoke('path-reveal', p),
    open: (p) => ipcRenderer.invoke('path-open', p)
  },
  restartApp: () => ipcRenderer.invoke('restart-app'),
  editionInfoSync: () => ipcRenderer.sendSync('edition-info-sync'),
  devViewSet: (on) => ipcRenderer.invoke('dev-view-set', !!on),
  devTestKey: (key, modifiers) => ipcRenderer.invoke('dev-test-key', key, modifiers),
  // OAuth 2.0 PKCE（Gitea / GitHub / GitLab / 自定义 OIDC）
  oauthRedirect: () => ipcRenderer.invoke('oauth-redirect'),
  oauthProviders: () => ipcRenderer.invoke('oauth-providers'),
  oauthStart: (cfg) => ipcRenderer.invoke('oauth-start', cfg),
  oauthStatus: () => ipcRenderer.invoke('oauth-status'),
  oauthSignout: () => ipcRenderer.invoke('oauth-signout'),
  oauthRefresh: () => ipcRenderer.invoke('oauth-refresh'),
  oauthCancel: () => ipcRenderer.invoke('oauth-cancel'),
  oauthDeviceStart: (id) => ipcRenderer.invoke('oauth-device-start', id),
  oauthDeviceCancel: () => ipcRenderer.invoke('oauth-device-cancel'),
  onOAuthDeviceCode: (cb) => ipcRenderer.on('oauth-device-code', (_e, info) => cb(info))
});