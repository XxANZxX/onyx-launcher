'use strict';
// Запуск через официальный лаунчер: создаём в нём профиль сборки и открываем его.
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

function officialRoot() {
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), '.minecraft');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'minecraft');
  return path.join(os.homedir(), '.minecraft');
}

const PROFILE_FILES = ['launcher_profiles.json', 'launcher_profiles_microsoft_store.json'];

async function writeProfile({ root, server, projectName, versionId, gameDir, memory }) {
  let written = 0;
  for (const name of PROFILE_FILES) {
    const file = path.join(root, name);
    const text = await fsp.readFile(file, 'utf8').catch(() => null);
    if (text === null && !(name === PROFILE_FILES[0] && !(await hasAny(root)))) continue;
    let data;
    try { data = text === null ? { profiles: {}, settings: {}, version: 3 } : JSON.parse(text); }
    catch { throw new Error(`Файл ${name} повреждён. Открой официальный лаунчер, чтобы он его починил.`); }
    data.profiles = data.profiles || {};
    const id = `onyx-${server.id}`;
    const now = new Date().toISOString();
    const old = data.profiles[id] || {};
    const label = server.name === projectName ? projectName : `${projectName}: ${server.name}`;
    data.profiles[id] = {
      icon: 'Obsidian', created: now, ...old,
      name: label, type: 'custom', lastUsed: now, lastVersionId: versionId, gameDir,
      javaArgs: [`-Xmx${memory}M`, '-XX:+UnlockExperimentalVMOptions', '-XX:+UseG1GC', '-XX:MaxGCPauseMillis=50', ...server.jvmArgs].join(' '),
    };
    const tmp = `${file}.onyx-tmp`;
    await fsp.writeFile(tmp, JSON.stringify(data, null, 2));
    await fsp.rename(tmp, file);
    written++;
  }
  return written;
}

async function hasAny(root) {
  for (const n of PROFILE_FILES) if (await fsp.stat(path.join(root, n)).catch(() => null)) return true;
  return false;
}

const STORE_APP = 'Microsoft.4297127D64EC6_8wekyb3d8bbwe';

/** Ищет официальный лаунчер. Возвращает команду запуска или null, если его нет. */
async function findOfficial({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const exists = (p) => fsp.stat(p).then(() => true, () => false);
  if (platform === 'win32') {
    const files = [
      path.join('C:\\XboxGames', 'Minecraft Launcher', 'Content', 'Minecraft.exe'),
      ...[env['ProgramFiles(x86)'], env.ProgramFiles].filter(Boolean)
        .map((d) => path.join(d, 'Minecraft Launcher', 'MinecraftLauncher.exe')),
    ];
    for (const f of files) if (await exists(f)) return { cmd: f, args: [] };
    // explorer.exe не сообщает об ошибке, если приложения нет, поэтому сначала проверяем его папку.
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    if (await exists(path.join(local, 'Packages', STORE_APP))) return { cmd: 'explorer.exe', args: [`shell:AppsFolder\\${STORE_APP}!Minecraft`] };
    return null;
  }
  if (platform === 'darwin') {
    for (const d of ['/Applications', path.join(home, 'Applications')]) {
      if (await exists(path.join(d, 'Minecraft.app'))) return { cmd: 'open', args: [path.join(d, 'Minecraft.app')] };
    }
    return null;
  }
  for (const d of (env.PATH || '').split(':').filter(Boolean)) {
    if (await exists(path.join(d, 'minecraft-launcher'))) return { cmd: path.join(d, 'minecraft-launcher'), args: [] };
  }
  return null;
}

function openOfficial({ cmd, args }) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    p.once('error', () => resolve(false));
    p.once('spawn', () => { p.unref(); resolve(true); });
  });
}

/** Список серверов в игре. Файл создаём, только если его ещё нет. */
async function writeServersDat(gameDir, server) {
  if (!server.address) return;
  const s = (v) => { const b = Buffer.from(v, 'utf8'); const l = Buffer.alloc(2); l.writeUInt16BE(b.length); return Buffer.concat([l, b]); };
  const tag = (type, name, body) => Buffer.concat([Buffer.from([type]), s(name), body]);
  const count = Buffer.alloc(4); count.writeInt32BE(1);
  const entry = Buffer.concat([tag(8, 'name', s(server.name)), tag(8, 'ip', s(server.address)), Buffer.from([0])]);
  const root = Buffer.concat([tag(10, '', tag(9, 'servers', Buffer.concat([Buffer.from([10]), count, entry]))), Buffer.from([0])]);
  await fsp.mkdir(gameDir, { recursive: true });
  await fsp.writeFile(path.join(gameDir, 'servers.dat'), root, { flag: 'wx' }).catch((e) => { if (e.code !== 'EEXIST') throw e; });
}

module.exports = { officialRoot, writeProfile, findOfficial, openOfficial, writeServersDat };
