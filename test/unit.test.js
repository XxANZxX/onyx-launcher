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
const http = require('http');
const auth = require('../src/main/auth');
const { SkinLibrary, inspectSkin } = require('../src/main/skins');
const { neoforgeMinecraft } = require('../src/main/versions');
const { requestCode } = auth;

const server = { id: 'onyx', minecraft: '1.20.1', loader: { type: 'forge', version: '47.3.0' }, pack: 'packs/onyx/pack.json' };

test('launcher.json: относительные ссылки и ошибки', () => {
  const r = parseLauncher({ servers: [server] }, 'https://files.example/onyx/launcher.json');
  assert.equal(r.servers[0].pack, 'https://files.example/onyx/packs/onyx/pack.json');
  const id = '01234567-89ab-cdef-0123-456789abcdef';
  assert.equal(parseLauncher({ servers: [server], microsoftClientId: id }).microsoftClientId, id);
  assert.equal(parseLauncher({ servers: [server], microsoftClientId: 'не id' }).microsoftClientId, '');
  assert.throws(() => parseLauncher({ servers: [{ ...server, id: 'custom' }] }), /занят/);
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

test('офлайн: UUID как у сервера и проверка ника', () => {
  assert.equal(auth.offlineSession('Notch').uuid, 'b50ad385829d3141a2167e7d7539ba7f');
  for (const n of ['ab', 'Анз', 'a b c', 'x'.repeat(17), '--demo', '']) assert.equal(auth.validName(n), false, n);
  assert.equal(auth.validName('Anz_2026'), true);
});

test('какой Minecraft нужен для NeoForge', () => {
  const cases = { '20.2.59': '1.20.2', '21.0.5-beta': '1.21', '21.1.200': '1.21.1', '26.1.0.10-beta': '26.1', '26.1.2.7': '26.1.2', '26.1.0.0-alpha.1+snapshot-1': null };
  for (const [v, mc] of Object.entries(cases)) assert.equal(neoforgeMinecraft(v), mc, v);
});

function png(w, h, extra = 0) {
  const b = Buffer.alloc(40 + extra);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b);
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}
test('библиотека скинов', async () => {
  inspectSkin(png(64, 64)); inspectSkin(png(64, 32));
  assert.throws(() => inspectSkin(png(128, 128)), /64×64/);
  assert.throws(() => inspectSkin(Buffer.from('jpeg')), /PNG/);
  const lib = new SkinLibrary(await fs.mkdtemp(path.join(os.tmpdir(), 'onyx-')));
  const id = await lib.add(png(64, 64), 'мой');
  await lib.add(png(64, 64), 'повтор');
  assert.equal((await lib.list()).length, 1);
  await lib.setVariant(id, 'slim');
  assert.equal((await lib.list())[0].variant, 'slim');
  await assert.rejects(lib.remove('../../x'), /нет/);
  await lib.remove(id);
  assert.deepEqual(await lib.list(), []);
});

test('вход целиком: Microsoft, Xbox, Minecraft, обновление и скин', async (t) => {
  const seen = {};
  let mode = 'ok';
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c)).on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1');
      const key = `${req.method} ${req.url}`;
      seen[key] = { body, auth: req.headers.authorization, type: req.headers['content-type'] };
      const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
      const profile = { id: 'f'.repeat(32), name: 'Anz', skins: [{ state: 'ACTIVE', url: 'http://textures.minecraft.net/texture/a', variant: 'SLIM' }] };
      if (key === 'POST /ms/token') return mode === 'expired' ? send(400, { error: 'invalid_grant' }) : send(200, { access_token: 'ms', refresh_token: 'r2' });
      if (key === 'POST /xbl') return send(200, { Token: 'xbl' });
      if (key === 'POST /xsts') return mode === 'child' ? send(401, { XErr: 2148916238 }) : send(200, { Token: 'xsts', DisplayClaims: { xui: [{ uhs: 'hash' }] } });
      if (key === 'POST /mc/authentication/login_with_xbox') return mode === 'app' ? send(403, {}) : send(200, { access_token: 'mc', expires_in: 60 });
      if (key === 'GET /mc/minecraft/profile') return mode === 'none' ? send(404, {}) : send(200, profile);
      if (key === 'POST /mc/minecraft/profile/skins') return send(200, profile);
      if (key === 'DELETE /mc/minecraft/profile/skins/active') return send(200, { ...profile, skins: [] });
      return send(500, {});
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const old = { ...auth.URLS };
  t.after(() => { Object.assign(auth.URLS, old); srv.closeAllConnections(); srv.close(); });
  Object.assign(auth.URLS, { authority: `${base}/ms`, xbl: `${base}/xbl`, xsts: `${base}/xsts`, minecraft: `${base}/mc` });

  const openBrowser = async (u) => { const q = new URL(u).searchParams; await fetch(`${q.get('redirect_uri')}/?code=abc&state=${q.get('state')}`); };
  const s = await auth.login({ clientId: 'id', openBrowser });
  assert.equal(s.name, 'Anz');
  assert.deepEqual(s.skin, { url: 'https://textures.minecraft.net/texture/a', variant: 'slim' });
  assert.match(seen['POST /ms/token'].body, /code_verifier=/);
  assert.equal(JSON.parse(seen['POST /mc/authentication/login_with_xbox'].body).identityToken, 'XBL3.0 x=hash;xsts');
  assert.equal((await auth.refresh(s, { clientId: 'id' })).refreshToken, 'r2');

  await auth.wearSkin(s, png(64, 64), 'slim');
  const up = seen['POST /mc/minecraft/profile/skins'];
  assert.equal(up.auth, 'Bearer mc');
  assert.match(up.type, /multipart\/form-data/);
  assert.match(up.body, /name="variant"\r\n\r\nslim/);
  assert.match(up.body, /name="file"; filename="skin.png"/);
  assert.equal(await auth.resetSkin(s), null);

  for (const [m, re] of [['expired', /устарел/], ['child', /детский/], ['app', /одобрил/], ['none', /нет Minecraft/]]) {
    mode = m;
    await assert.rejects(auth.refresh(s, { clientId: 'id' }), re);
  }
});
