const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  onProgress: (cb) => ipcRenderer.on('progress', (_e, data) => cb(data)),
  retryLaunch: () => ipcRenderer.send('retry-launch'),
  isElectron: true,
  // 主界面请求打开内置浏览器（顶层窗口，共享登录会话）
  openBrowser: (url) => ipcRenderer.send('open-browser', url || ''),
  // 内置浏览器点击「导入此页」时，主进程把当前页 URL 回传给主界面
  onImportUrl: (cb) => ipcRenderer.on('import-url', (_e, url) => cb(url)),
  // 「播放即截流」下载完成后，主进程把媒体 {url, name} 回传给主界面导入
  onImportMedia: (cb) => ipcRenderer.on('import-media', (_e, data) => cb(data)),
  // 截获过程进度 {text, pct}
  onCaptureStatus: (cb) => ipcRenderer.on('capture-status', (_e, data) => cb(data)),
  // 自动截获完成 {url, name}，主界面弹"是否开始转写"
  onCaptureReady: (cb) => ipcRenderer.on('capture-ready', (_e, data) => cb(data)),
  // 「仅下载」选保存位置：调系统原生目录选择框，返回绝对路径；取消返回空串
  chooseDownloadDir: (current) => ipcRenderer.invoke('choose-download-dir', current || '')
});
