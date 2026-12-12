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
    undo: (id) => ipcRenderer.invoke('harness-undo', id),
    exec: (args) => ipcRenderer.invoke('harness-exec', args)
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
  // OAuth 2.0 PKCE（Gitea）
  oauthRedirect: () => ipcRenderer.invoke('oauth-redirect'),
  oauthStart: (cfg) => ipcRenderer.invoke('oauth-start', cfg),
  oauthStatus: () => ipcRenderer.invoke('oauth-status'),
  oauthSignout: () => ipcRenderer.invoke('oauth-signout'),
  oauthRefresh: () => ipcRenderer.invoke('oauth-refresh'),
  oauthCancel: () => ipcRenderer.invoke('oauth-cancel')
});