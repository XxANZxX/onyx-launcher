'use strict';
/**
 * Демо-режим для разработки: npm run demo, или готовый exe: npm run dist:demo
 * Настоящий лаунчер, но вход ненастоящий, а вместо Minecraft открывается окно-заглушка.
 * В сборку для игроков эта папка не попадает.
 */
const { app, BrowserWindow, dialog } = require('electron');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const { startDemoServers } = require('./servers');
const { HOSTS } = require('../../src/main/install');
const auth = require('../../src/main/auth');
const game = require('../../src/main/game');

// Из исходников работаем с папкой server рядом. У готового exe своя папка «Onyx Demo» рядом с ним.
const home = app.isPackaged ? path.join(process.env.PORTABLE_EXECUTABLE_DIR || app.getPath('documents'), 'Onyx Demo') : root;
const serverDir = path.join(home, 'server');
const data = path.join(home, app.isPackaged ? 'data' : '.demo');
if (process.argv.includes('--reset')) fs.rmSync(data, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });
if (app.isPackaged && !fs.existsSync(serverDir)) fs.cpSync(path.join(process.resourcesPath, 'server'), serverDir, { recursive: true });
app.setName('Onyx Demo');
app.setPath('userData', path.join(data, 'launcher'));
app.setPath('appData', data);

// Ненастоящий вход: выбираешь, что должно произойти.
auth.login = async () => {
  // ONYX_DEMO_ANSWER отвечает вместо человека в автоматической проверке.
  const { response } = process.env.ONYX_DEMO_ANSWER ? { response: Number(process.env.ONYX_DEMO_ANSWER) } : await dialog.showMessageBox({
    type: 'question', title: 'Демо-вход', message: 'Чем закончится вход через Microsoft?',
    buttons: ['Игра куплена', 'Игры на аккаунте нет', 'Нет связи', 'Отмена'], cancelId: 3, noLink: true,
  });
  if (response === 1) throw new auth.AuthError('На этом аккаунте нет Minecraft: Java Edition.', 'no-game');
  if (response === 2) throw new auth.AuthError('Нет связи с login.microsoftonline.com', 'network');
  if (response === 3) throw new auth.AuthError('Вход отменён', 'cancelled');
  return { name: 'DemoPlayer', uuid: '0'.repeat(32), accessToken: 'demo', refreshToken: 'demo', expiresAt: Date.now() + 864e5, skin: null };
};
auth.refresh = async (session) => session;
auth.wearSkin = async () => null;
auth.resetSkin = async () => null;

const esc = (v) => String(v).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
function files(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p, base) : [path.relative(base, p)];
  });
}

// Вместо Minecraft: окно с тем, что получила бы игра.
game.startGame = async (o) => {
  const child = new EventEmitter();
  const list = files(o.gameDir).filter((f) => f !== '.onyx-pack.json');
  const rows = [
    ['Ник', `${o.session.name}${o.session.offline ? ' (офлайн)' : ' (аккаунт)'}`], ['UUID', o.session.uuid], ['Версия', o.versionId],
    ['Память', `${o.memory} МБ`], ['Сервер', o.server.address ? `${o.server.address}${o.autoJoin ? ', зайдёт сразу' : ', только в списке'}` : 'не указан'],
    ['Папка', o.gameDir], ['Файлы', list.length ? list.join('\n') : 'своих файлов в сборке нет'],
  ];
  const w = new BrowserWindow({ width: 720, height: 560, title: 'Заглушка вместо Minecraft', autoHideMenuBar: true, webPreferences: { sandbox: true } });
  let code = 0;
  w.on('page-title-updated', (_e, title) => { if (title === 'crash') { code = 1; w.close(); } });
  w.on('closed', () => child.emit('exit', code));
  await w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><meta charset="utf-8"><title>Заглушка вместо Minecraft</title>
<body style="margin:28px;background:#000;color:#f4f3ef;font:15px/1.5 system-ui"><h1 style="font-size:24px;margin:0 0 16px">Здесь открылся бы Minecraft</h1>
<table style="border-spacing:0 8px">${rows.map(([k, v]) => `<tr><td style="color:#a7a8ab;padding-right:24px;vertical-align:top">${k}</td><td style="white-space:pre-wrap;word-break:break-all">${esc(v)}</td></tr>`).join('')}</table>
<p><button onclick="window.close()">Закрыть игру</button> <button onclick="document.title='crash'">Закрыть с ошибкой</button></p>`)}`);
  return { child, tail: ['Демо: игра закрыта с ошибкой'] };
};

(async () => {
  const servers = await startDemoServers({ serverDir, clientId: '00000000-0000-4000-8000-000000000000' });
  Object.assign(HOSTS, servers.hosts);
  app.on('quit', () => servers.close());
  global.onyxDevConfig = { manifestUrls: [`${servers.base}/server/launcher.json`] };
  console.log(`Демо-режим. Папка сервера: ${serverDir}`);
  require('../../src/main/main');
})().catch((e) => { console.error(e); dialog.showErrorBox('Демо не запустилось', e.message); app.exit(1); });
