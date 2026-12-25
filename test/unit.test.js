'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const net = require('net');
const os = require('os');
const path = require('path');
const { parseLauncher } = require('../src/main/manifest');
const { parsePack, safeRelative } = require('../src/main/sync');
const { ping } = require('../src/main/ping');
const { supportsQuickPlay } = require('../src/main/game');
const { writeProfile, writeServersDat, findOfficial } = require('../src/main/official');
const { requestCode } = require('../src/main/auth');

const server = { id: 'onyx', minecraft: '1.20.1', loader: { type: 'forge', version: '47.3.0' }, pack: 'packs/onyx/pack.json' };

test('launcher.json: относительные ссылки и ошибки', () => {
  const r = parseLauncher({ servers: [server] }, 'https://files.example/onyx/launcher.json');
  assert.equal(r.servers[0].pack, 'https://files.example/onyx/packs/onyx/pack.json');
  assert.throws(() => parseLauncher({ servers: [] }), /ни одного/);
  assert.throws(() => parseLauncher({ servers: [server, server] }), /повторяются/);
  assert.throws(() => parseLauncher({ servers: [{ ...server, loader: { type: 'forge' } }] }), /версию forge/);
  assert.throws(() => parseLauncher({ servers: [{ ...server, minecraft: '../x' }] }), /версию minecraft/);
  assert.equal(parseLauncher({ servers: [{ ...server, pack: 'http://evil.example/p.json' }] }).servers[0].pack, '');
});

test('пути сборки не выходят за папку игры', () => {
  for (const p of ['../a', '/etc/passwd', 'C:/x', 'mods\\..\\x', 'a/../../b', 'mods//x', 'con', 'mods/nul.jar', 'x.', '']) assert.equal(safeRelative(p), null, p);
  assert.equal(safeRelative('config/мой мод/a b.toml'), 'config/мой мод/a b.toml');
  const sha1 = 'a'.repeat(40);
  const p = parsePack({ files: [{ path: 'mods/a+b #1.jar', sha1 }] }, 'https://h/x/pack.json');
  assert.equal(p.files[0].url, 'https://h/x/files/mods/a%2Bb%20%231.jar');
  assert.throws(() => parsePack({ files: [{ path: 'mods/a.jar', sha1, url: 'http://h/a.jar' }] }, 'https://h/pack.json'), /https/);
});

test('онлайн сервера', async () => {
  const vi = (n) => { const o = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; o.push(b); } while (n); return Buffer.from(o); };
  const srv = net.createServer((s) => {
    s.on('error', () => {});
    s.once('data', () => {
      const json = Buffer.from(JSON.stringify({ players: { online: 12, max: 100 }, description: 'я'.repeat(400) }));
      const body = Buffer.concat([vi(0), vi(json.length), json]);
      const all = Buffer.concat([vi(body.length), body]);
      s.write(all.subarray(0, 50));
      setTimeout(() => s.write(all.subarray(50)), 20);
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const port = srv.address().port;
  assert.deepEqual(await ping(`127.0.0.1:${port}`), { state: 'online', online: 12, max: 100 });
  await new Promise((r) => srv.close(r));
  assert.deepEqual(await ping(`127.0.0.1:${port}`), { state: 'offline' });
  assert.deepEqual(await ping(''), { state: 'unset' });
});

test('quickPlay появился в 1.20', () => {
  assert.equal(supportsQuickPlay('1.19.4'), false);
  assert.equal(supportsQuickPlay('1.20'), true);
  assert.equal(supportsQuickPlay('26.1'), true);
});

test('профиль официального лаунчера не ломает чужие профили', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'onyx-'));
  const file = path.join(root, 'launcher_profiles.json');
  await fs.writeFile(file, JSON.stringify({ profiles: { mine: { name: 'Мой' } }, settings: { a: 1 }, version: 3 }));
  const args = { root, server: { id: 'onyx', name: 'Оникс', jvmArgs: [] }, projectName: 'Оникс', versionId: 'v', gameDir: '/g', memory: 4096 };
  assert.equal(await writeProfile(args), 1);
  const d = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(d.profiles.mine.name, 'Мой');
  assert.equal(d.profiles['onyx-onyx'].lastVersionId, 'v');
  assert.equal(d.settings.a, 1);
  await fs.writeFile(file, '{битый');
  await assert.rejects(writeProfile(args), /повреждён/);
  assert.equal(await fs.readFile(file, 'utf8'), '{битый');

  await writeServersDat(root, { name: 'Оникс', address: 'play.example:25565' });
  const dat = await fs.readFile(path.join(root, 'servers.dat'));
  assert.ok(dat.includes(Buffer.from('play.example:25565')));
  await writeServersDat(root, { name: 'Другой', address: 'x' });
  assert.deepEqual(await fs.readFile(path.join(root, 'servers.dat')), dat);
});

test('вход: принимается только ответ со своим state', async () => {
  let opened;
  const p = requestCode({ clientId: 'id', openBrowser: (u) => { opened = new URL(u); } });
  while (!opened) await new Promise((r) => setTimeout(r, 5));
  const back = opened.searchParams.get('redirect_uri');
  assert.equal((await fetch(`${back}/?code=bad&state=wrong`)).status, 404);
  await fetch(`${back}/?code=good&state=${opened.searchParams.get('state')}`);
  assert.equal((await p).code, 'good');
  const ctl = new AbortController();
  const q = requestCode({ clientId: 'id', openBrowser: () => ctl.abort(), signal: ctl.signal });
  await assert.rejects(q, /отменён/);
});

test('официальный лаунчер: если его нет, это видно', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'onyx-'));
  const env = { LOCALAPPDATA: path.join(home, 'Local'), 'ProgramFiles(x86)': path.join(home, 'pf86') };
  const find = () => findOfficial({ platform: 'win32', env, home });
  assert.equal(await find(), null);
  await fs.mkdir(path.join(home, 'Local/Packages/Microsoft.4297127D64EC6_8wekyb3d8bbwe'), { recursive: true });
  assert.equal((await find()).cmd, 'explorer.exe');
  await fs.mkdir(path.join(home, 'pf86/Minecraft Launcher'), { recursive: true });
  await fs.writeFile(path.join(home, 'pf86/Minecraft Launcher/MinecraftLauncher.exe'), '');
  assert.match((await find()).cmd, /MinecraftLauncher\.exe$/);
});
