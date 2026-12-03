const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('polychat', {
  exportChat: (defaultName, content) => ipcRenderer.invoke('export-chat', { defaultName, content }),
  openGuestDevTools: (id) => ipcRenderer.invoke('open-devtools-guest', id),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  clipboardWrite: (text) => ipcRenderer.invoke('clipboard-write', text),
  // 回复高保真 PNG（离屏渲染 → 剪贴板 / 文件）
  renderHtmlPng: (payload) => ipcRenderer.invoke('render-html-png', payload),
  savePng: (defaultName, dataUrl) => ipcRenderer.invoke('save-png', { defaultName, dataUrl }),
  clipboardImageSize: () => ipcRenderer.invoke('clipboard-image-size'),
  onGuestCrashed: (cb) => ipcRenderer.on('guest-crashed', (_e, id) => cb(id)),
  platform: process.platform,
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
  restartApp: () => ipcRenderer.invoke('restart-app'),
  // OAuth 2.0 PKCE（Gitea）
  oauthRedirect: () => ipcRenderer.invoke('oauth-redirect'),
  oauthStart: (cfg) => ipcRenderer.invoke('oauth-start', cfg),
  oauthStatus: () => ipcRenderer.invoke('oauth-status'),
  oauthSignout: () => ipcRenderer.invoke('oauth-signout'),
  oauthRefresh: () => ipcRenderer.invoke('oauth-refresh'),
  oauthCancel: () => ipcRenderer.invoke('oauth-cancel')
});