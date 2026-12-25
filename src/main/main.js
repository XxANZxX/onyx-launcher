'use strict';
const { app, BrowserWindow, ipcMain, shell, dialog, safeStorage } = require('electron');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { loadLauncher } = require('./manifest');
const { prepareGame, CancelledError } = require('./install');
const { syncPack } = require('./sync');
const { startGame, writeCrashLog } = require('./game');
const { ping } = require('./ping');
const { minecraftVersions, loaderVersions } = require('./versions');
const { SkinLibrary } = require('./skins');
const auth = require('./auth');
const official = require('./official');

if (process.env.ONYX_DATA) app.setPath('userData', path.resolve(process.env.ONYX_DATA));
if (!app.requestSingleInstanceLock()) app.quit();

const resourceDir = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', '..', 'resources');
const config = {
  name: 'Оникс', manifestUrls: [], microsoftClientId: '', links: {},
  ...JSON.parse(fs.readFileSync(path.join(resourceDir, 'launcher.config.json'), 'utf8')),
  ...(app.isPackaged ? {} : global.onyxDevConfig), // подставляет tools/demo, у игроков не работает
};

const totalMemory = Math.floor(os.totalmem() / 1024 / 1024);
const maxMemory = Math.max(2048, Math.floor((totalMemory - 1536) / 512) * 512);
const userFile = (name) => path.join(app.getPath('userData'), name);

let win = null;
let launcher = null;
let session = null;
let job = null; // текущая установка: { serverId, controller }
let loginJob = null;
const running = new Map(); // serverId -> процесс игры

const send = (channel, data) => { if (win && !win.isDestroyed()) win.webContents.send(channel, data); };
const log = (...args) => {
  const line = `[${new Date().toISOString()}] ${args.map((a) => (a instanceof Error ? a.stack + (a.cause ? `\n  причина: ${a.cause.stack || a.cause}` : '') : String(a))).join(' ')}\n`;
  fs.appendFile(userFile('launcher.log'), line, () => {});
};

// ---------- Настройки ----------

// Java часто не открывает пути с кириллицей, поэтому при русском имени пользователя берём папку в корне диска.
const isLatin = (p) => /^[\x20-\x7e]+$/.test(p);
function defaultRoot() {
  const usual = path.join(app.getPath('appData'), '.onyx');
  if (process.platform !== 'win32' || isLatin(usual)) return usual;
  return path.join(`${process.env.SystemDrive || 'C:'}\\`, 'OnyxLauncher');
}
const defaults = { gameRoot: defaultRoot(), memory: {}, java: '', autoJoin: true, afterStart: 'hide', launchWith: '', lastServer: '',
  offline: { enabled: false, name: '' }, custom: { minecraft: '', loader: { type: 'vanilla', version: '' } } };
let settings = { ...defaults };
try { settings = { ...defaults, ...JSON.parse(fs.readFileSync(userFile('settings.json'), 'utf8')) }; } catch { /* первый запуск */ }

function saveSettings() {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(userFile('settings.json'), JSON.stringify(settings, null, 2));
}
/** Без id приложения Microsoft остаётся запуск через официальный лаунчер. */
const clientId = () => config.microsoftClientId || (launcher && launcher.microsoftClientId) || '';
const launchWith = () => (clientId() ? settings.launchWith || 'onyx' : 'official');
const memoryFor = (server) => Math.min(maxMemory, settings.memory[server.id] || server.memory);
function gameDirFor(server) {
  // У «Своей игры» отдельная папка на каждую версию, чтобы моды разных версий не смешались.
  if (server.custom) return path.join(settings.gameRoot, 'servers', 'custom', `${server.minecraft}-${server.loader.type}`);
  return path.join(settings.gameRoot, 'servers', server.id);
}
function customServer() {
  const c = settings.custom;
  return {
    id: 'custom', custom: true, name: 'Своя игра', tagline: '', address: '', memory: 4096, jvmArgs: [], pack: '', background: '',
    minecraft: c.minecraft || launcher.servers[0].minecraft, loader: c.loader, stone: { seed: 33, accent: '#7fb4e6' },
  };
}
const skins = new SkinLibrary(userFile('skins'));
/** Ник выбирается заранее, а играть с ним можно, когда лаунчер один раз увидел купленную игру. */
const offlineChosen = () => settings.offline.enabled && auth.validName(settings.offline.name);
const offlineActive = () => offlineChosen() && !!session;

// ---------- Аккаунт ----------

function saveSession(value) {
  session = value;
  const file = userFile('account.bin');
  if (!value) { fs.rmSync(file, { force: true }); return; }
  // Токены храним только в зашифрованном виде. Если шифрования нет, просим войти заново.
  if (safeStorage.isEncryptionAvailable()) fs.writeFileSync(file, safeStorage.encryptString(JSON.stringify(value)));
}
function loadSession() {
  try { session = JSON.parse(safeStorage.decryptString(fs.readFileSync(userFile('account.bin')))); } catch { session = null; }
}

async function freshSession(signal) {
  if (!session) throw new Error('Сначала войди в аккаунт');
  try { saveSession({ skin: session.skin, ...await auth.refresh(session, { clientId: clientId(), signal }) }); }
  catch (e) {
    if (e.code === 'expired') saveSession(null);
    if (e.code === 'network') throw new Error('Нет связи с Microsoft. Проверь интернет или включи офлайн-режим в разделе «Аккаунт».');
    throw e;
  }
}

// ---------- Состояние для окна ----------

function state() {
  return {
    name: config.name,
    links: config.links,
    version: app.getVersion(),
    canLogin: !!clientId(),
    launchWith: launchWith(),
    account: session && { name: session.name, uuid: session.uuid },
    offline: offlineChosen() ? settings.offline.name : '',
    launcher: launcher && { ...launcher, servers: [...launcher.servers, customServer()] },
    settings,
    maxMemory,
    job: job && job.serverId,
    running: [...running.keys()],
  };
}
const pushState = () => send('state', state());

async function refreshLauncher() {
  launcher = await loadLauncher({
    urls: config.manifestUrls,
    cacheFile: userFile('launcher-cache.json'),
    fallbackFile: path.join(resourceDir, 'default-launcher.json'),
  });
  if (launcher.error) log('launcher.json:', launcher.error);
  return state();
}

function findServer(id) {
  const server = launcher && (id === 'custom' ? customServer() : launcher.servers.find((s) => s.id === id));
  if (!server) throw new Error('Такого сервера нет в списке');
  return server;
}

// ---------- Игра ----------

async function play(serverId, { force = false, start = true } = {}) {
  if (job) throw new Error('Уже идёт установка');
  if (running.has(serverId)) throw new Error('Игра уже запущена');
  const server = findServer(serverId);
  const mode = launchWith();
  if (server.loader.type !== 'vanilla' && !server.loader.version) throw new Error('Выбери версию загрузчика модов');
  if (mode === 'onyx' && start && !session) throw new Error('Сначала войди в аккаунт');
  const launcherApp = mode === 'official' && start ? await official.findOfficial() : null;
  if (mode === 'official' && start && !launcherApp) {
    throw Object.assign(new Error('Не найден официальный лаунчер Minecraft, без него игра не откроется. Установи его, войди в свой аккаунт и нажми «Играть» ещё раз.'), { code: 'no-official' });
  }

  if (job) throw new Error('Уже идёт установка');
  const controller = new AbortController();
  const { signal } = controller;
  job = { serverId, controller };
  settings.lastServer = serverId;
  saveSettings();
  pushState();
  log(`Запуск ${serverId}: ${server.minecraft}, ${server.loader.type} ${server.loader.version}, способ ${mode}${offlineActive() ? ', офлайн' : ''}`);

  const stages = [
    'minecraft',
    ...(mode === 'onyx' || ['forge', 'neoforge'].includes(server.loader.type) ? ['java'] : []),
    ...(server.loader.type !== 'vanilla' ? ['loader'] : []),
    ...(server.pack ? ['pack'] : []),
  ];
  const onStage = (stage, value) => {
    const index = Math.max(0, stages.indexOf(stage));
    send('progress', { serverId, stage, loader: server.loader.type, index, count: stages.length, value, total: (index + value) / stages.length });
  };

  try {
    const root = mode === 'official' ? official.officialRoot() : path.join(settings.gameRoot, 'game');
    const gameDir = gameDirFor(server);
    const { versionId, java } = await prepareGame({
      root, server, signal, onStage, force,
      javaRoot: path.join(settings.gameRoot, 'java'),
      customJava: settings.java,
      mode: mode === 'official' ? 'profile' : 'full',
    });
    if (server.pack) onStage('pack', 0);
    const synced = await syncPack({ url: server.pack, dir: gameDir, signal, onProgress: (p) => onStage('pack', p) });
    await official.writeServersDat(gameDir, server);
    if (signal.aborted) throw new CancelledError();
    const moved = synced.moved ? synced.moved.length : 0;
    if (!start) return { done: 'checked', moved };

    send('progress', { serverId, stage: 'start', index: stages.length, count: stages.length, value: 1, total: 1 });
    if (mode === 'official') {
      await official.writeProfile({ root, server, projectName: config.name, versionId, gameDir, memory: memoryFor(server) });
      if (!(await official.openOfficial(launcherApp))) throw new Error('Профиль готов, но официальный лаунчер не открылся. Открой его сам и выбери профиль.');
      log(`Профиль ${versionId} готов, открыт официальный лаунчер: ${launcherApp.cmd}`);
      return { done: 'official', moved };
    }

    let player;
    if (offlineActive()) player = auth.offlineSession(settings.offline.name);
    else { await freshSession(signal); player = session; }
    const { child, tail } = await startGame({
      root, server, versionId, java, gameDir, session: player, memory: memoryFor(server), autoJoin: settings.autoJoin,
    });
    running.set(serverId, child);
    const token = player.offline ? '' : player.accessToken;
    if (settings.afterStart === 'hide') win.hide();
    child.once('exit', async (code) => {
      running.delete(serverId);
      if (win && !win.isDestroyed()) win.show();
      pushState();
      if (code) {
        const file = await writeCrashLog(gameDir, tail, token).catch(() => '');
        log(`Игра ${serverId} завершилась с кодом ${code}`);
        send('crash', { serverId, code, file: !!file });
      }
    });
    return { done: 'started', moved };
  } catch (e) {
    if (e instanceof CancelledError || signal.aborted) return { done: 'cancelled' };
    log('Ошибка запуска', e);
    throw e;
  } finally {
    job = null;
    pushState();
  }
}

// ---------- Связь с окном ----------

/** Ошибки возвращаем как данные, иначе Electron добавит к тексту служебный префикс. */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!win || event.sender !== win.webContents) return { error: 'Нет доступа' };
    try { return { value: await fn(...args) }; }
    catch (e) {
      log(channel, e);
      const disk = { ENOSPC: 'На диске закончилось место.', EACCES: 'Нет доступа к папке игры.', EPERM: 'Файл занят или нет доступа. Закрой игру и попробуй снова.', EBUSY: 'Файл занят. Закрой игру и попробуй снова.' }[e.code];
      return { error: disk || e.message, code: e.code };
    }
  });
}

handle('refresh', refreshLauncher);
handle('ping', (id) => ping(findServer(id).address));
handle('play', (id) => play(id));
handle('repair', (id) => play(id, { force: true, start: false }));
handle('cancel', () => { if (job) job.controller.abort(); });
handle('login', async () => {
  if (!clientId()) throw new Error('Вход через Microsoft ещё не подключён. Админу нужно вписать ID приложения в launcher.json.');
  if (loginJob) loginJob.abort();
  const mine = new AbortController();
  loginJob = mine;
  try {
    saveSession(await auth.login({ clientId: clientId(), openBrowser: (u) => shell.openExternal(u), signal: mine.signal }));
    if (win) { win.show(); win.focus(); }
    return state();
  } finally { if (loginJob === mine) loginJob = null; }
});
handle('login-cancel', () => { if (loginJob) loginJob.abort(); });
handle('logout', () => { saveSession(null); return state(); });
handle('settings', (patch) => {
  const p = patch || {};
  if (typeof p.autoJoin === 'boolean') settings.autoJoin = p.autoJoin;
  if (['hide', 'keep'].includes(p.afterStart)) settings.afterStart = p.afterStart;
  if (['onyx', 'official'].includes(p.launchWith)) settings.launchWith = p.launchWith;
  if (p.offline) {
    const name = String(p.offline.name || '').trim();
    if (p.offline.enabled && !auth.validName(name)) throw new Error('Ник: от 3 до 16 символов, только латинские буквы, цифры и _');
    settings.offline = { enabled: !!p.offline.enabled, name: auth.validName(name) ? name : settings.offline.name };
  }
  if (p.custom) {
    const okVersion = (v) => typeof v === 'string' && /^[\w.+-]{1,64}$/.test(v) && !v.includes('..');
    const { minecraft, loader } = p.custom;
    if (!okVersion(minecraft) || !loader || !['vanilla', 'fabric', 'forge', 'neoforge'].includes(loader.type)) throw new Error('Неизвестная версия');
    settings.custom = { minecraft, loader: { type: loader.type, version: okVersion(loader.version) ? loader.version : '' } };
  }
  if (typeof p.lastServer === 'string') settings.lastServer = p.lastServer;
  if (p.java === '') settings.java = '';
  if (p.memory && Number.isFinite(p.memory.value)) {
    settings.memory[findServer(p.memory.serverId).id] = Math.min(maxMemory, Math.max(1024, Math.round(p.memory.value)));
  }
  saveSettings();
  return state();
});
handle('versions', minecraftVersions);
handle('loader-versions', (mc, type) => loaderVersions(String(mc), String(type)));

async function skinState() {
  let current = null;
  if (session && session.skin && /^https:\/\/textures\.minecraft\.net\//.test(session.skin.url)) {
    const res = await fetch(session.skin.url, { signal: AbortSignal.timeout(10000) }).catch(() => null);
    if (res && res.ok) current = { variant: session.skin.variant, image: `data:image/png;base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}` };
  }
  return { current, library: await skins.list(), canWear: !!session, canLogin: !!clientId() };
}
handle('skins', skinState);
handle('skin-add', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Выбери скин', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Скин PNG', extensions: ['png'] }] });
  let added = '';
  if (!r.canceled) for (const f of r.filePaths) added = await skins.add(await fsp.readFile(f), path.basename(f, path.extname(f)));
  return { added, ...await skinState() };
});
handle('skin-remove', async (id) => { await skins.remove(id); return skinState(); });
handle('skin-wear', async (id, variant) => {
  await skins.setVariant(id, variant);
  await freshSession();
  saveSession({ ...session, skin: await auth.wearSkin(session, await fsp.readFile(skins.file(id)), variant) });
  return skinState();
});
handle('skin-reset', async () => {
  await freshSession();
  saveSession({ ...session, skin: await auth.resetSkin(session) });
  return skinState();
});
handle('choose-java', async () => {
  const filters = process.platform === 'win32' ? [{ name: 'Java', extensions: ['exe'] }] : [];
  const r = await dialog.showOpenDialog(win, { title: 'Выбери javaw.exe', properties: ['openFile'], filters });
  if (!r.canceled) {
    if (!/^javaw?(\.exe)?$/i.test(path.basename(r.filePaths[0]))) throw new Error('Нужен файл javaw.exe из папки bin');
    settings.java = r.filePaths[0];
    saveSettings();
  }
  return state();
});
handle('choose-folder', async () => {
  if (job || running.size) throw new Error('Сначала закрой игру');
  const r = await dialog.showOpenDialog(win, { title: 'Папка для игры', properties: ['openDirectory', 'createDirectory'] });
  if (!r.canceled && !isLatin(r.filePaths[0])) throw new Error('В пути есть русские буквы, из-за них игра может не запуститься. Выбери другую папку.');
  if (!r.canceled) { settings.gameRoot = path.join(r.filePaths[0], 'Onyx'); saveSettings(); }
  return state();
});
handle('open-folder', async (id) => {
  const dir = gameDirFor(findServer(id));
  await fsp.mkdir(dir, { recursive: true });
  await shell.openPath(dir);
});
handle('open-log', async (id) => {
  const crash = id && path.join(gameDirFor(findServer(id)), 'logs', 'onyx-crash.log');
  await shell.openPath(crash && fs.existsSync(crash) ? crash : userFile('launcher.log'));
});
handle('open-link', (url) => { if (/^https:\/\//i.test(url)) return shell.openExternal(url); });
handle('window', (action) => {
  if (action === 'minimize') win.minimize();
  if (action === 'close') win.close();
});

// ---------- Окно ----------

function createWindow() {
  win = new BrowserWindow({
    width: 1200, height: 740, minWidth: 980, minHeight: 640,
    frame: false, backgroundColor: '#131012', show: false, title: config.name,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
app.whenReady().then(() => { loadSession(); createWindow(); });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { if (job) job.controller.abort(); });
