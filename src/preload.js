'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => async (...args) => {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (r.error) throw Object.assign(new Error(r.error), { code: r.code });
  return r.value;
};
const names = ['refresh', 'ping', 'play', 'repair', 'cancel', 'login', 'login-cancel', 'logout', 'settings',
  'choose-java', 'choose-folder', 'open-folder', 'open-log', 'open-link', 'window'];
const api = Object.fromEntries(names.map((n) => [n.replace(/-(\w)/g, (_, c) => c.toUpperCase()), invoke(n)]));
api.on = (channel, fn) => {
  if (['state', 'progress', 'crash'].includes(channel)) ipcRenderer.on(channel, (_e, data) => fn(data));
};
contextBridge.exposeInMainWorld('onyx', api);
