'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('lo', {
  getState: () => ipcRenderer.invoke('state:get'),
  patch: (p) => ipcRenderer.send('state:patch', p),
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  onCmd: (cb) => ipcRenderer.on('cmd', (_e, c) => cb(c)),
  onTime: (cb) => ipcRenderer.on('time', (_e, d) => cb(d)),
  reportTime: (d) => ipcRenderer.send('time', d),
  cmd: (c) => ipcRenderer.send('cmd', c),

  openLyrics: () => ipcRenderer.invoke('lyrics:open'),
  openAudio: () => ipcRenderer.invoke('audio:open'),
  setLyrics: (o) => ipcRenderer.send('lyrics:set', o),
  setAudio: (p, name) => ipcRenderer.send('audio:set', { path: p, name }),

  saveFile: (o) => ipcRenderer.invoke('file:save', o),
  win: (action, data) => ipcRenderer.invoke('win:op', { action, data }),

  exportStart: (o) => ipcRenderer.invoke('export:start', o),
  exportCancel: () => ipcRenderer.send('export:cancel'),
  onExportProgress: (cb) => ipcRenderer.on('export:progress', (_e, d) => cb(d)),

  audioPcm: () => ipcRenderer.invoke('audio:pcm'),
  setSpectrum: (d) => ipcRenderer.send('spectrum:set', d),

  getFilePath: (f) => {
    try { return webUtils.getPathForFile(f); } catch (e) { return null; }
  },
});
