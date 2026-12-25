'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Ошибки отдаём обычными данными: при переходе в окно у Error теряется поле code.
const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const names = ['refresh', 'ping', 'play', 'repair', 'cancel', 'login', 'login-cancel', 'logout', 'settings',
  'versions', 'loader-versions', 'skins', 'skin-add', 'skin-remove', 'skin-wear', 'skin-reset',
  'choose-java', 'choose-folder', 'open-folder', 'open-log', 'open-link', 'window'];
const api = Object.fromEntries(names.map((n) => [n.replace(/-(\w)/g, (_, c) => c.toUpperCase()), invoke(n)]));
api.on = (channel, fn) => {
  if (['state', 'progress', 'crash'].includes(channel)) ipcRenderer.on(channel, (_e, data) => fn(data));
};
contextBridge.exposeInMainWorld('onyxBridge', api);
