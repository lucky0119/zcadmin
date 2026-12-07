const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktopApi', {
  platform: process.platform,
  version: '1.0.0',
  minimize: () => ipcRenderer.invoke('desktop:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('desktop:toggle-maximize'),
  isMaximized: () => ipcRenderer.invoke('desktop:is-maximized'),
  close: () => ipcRenderer.invoke('desktop:close'),
})
