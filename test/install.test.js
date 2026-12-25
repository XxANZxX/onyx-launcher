'use strict';
// Полный прогон установки и запуска на поддельных серверах Mojang, Fabric, Forge и NeoForge.
// Нужен JDK (javac и jar). Без него тесты пропускаются.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const path = require('path');
const { prepareGame } = require('../src/main/install');
const { syncPack } = require('../src/main/sync');
const versions = require('../src/main/versions');
const { HOSTS } = require('../src/main/install');
const { startGame } = require('../src/main/game');
const { makePack } = require('../tools/make-manifest');

const { world, jdk } = require('./helpers/fake-servers');

const session = { name: 'Anz', uuid: '0'.repeat(32), accessToken: 'secret' };

test('установка и запуск: vanilla, Fabric, Forge, NeoForge', { skip: !jdk || process.platform !== 'linux', timeout: 120000 }, async (t) => {
  const w = await world();
  t.after(() => w.close());
  const root = path.join(w.dir, 'game with space');
  const javaRoot = path.join(w.dir, 'java');
  const prepare = (loader, extra = {}) => {
    const stages = [];
    return prepareGame({
      root, javaRoot, hosts: w.hosts, signal: new AbortController().signal, onStage: (s, p) => stages.push([s, p]),
      server: { minecraft: '1.20.1', loader }, ...extra,
    }).then((r) => ({ ...r, stages }));
  };
  const play = async (loader, r) => {
    const { child, tail } = await startGame({
      root, versionId: r.versionId, java: r.java, gameDir: path.join(w.dir, 'inst'), session, memory: 512, autoJoin: true,
      server: { minecraft: '1.20.1', address: 'play.example:25570', jvmArgs: [], loader },
    });
    const code = await new Promise((ok) => child.once('close', ok));
    assert.equal(code, 0, tail.join('\n'));
    return tail.join('\n');
  };

  await t.test('vanilla', async () => {
    const r = await prepare({ type: 'vanilla', version: '' });
    assert.match(await play({ type: 'vanilla' }, r), /VANILLA --username Anz .*--quickPlayMultiplayer play\.example:25570/);
    for (const [, p] of r.stages) assert.ok(p >= 0 && p <= 1);
  });
  for (const [type, version, out] of [['fabric', '0.15.0', /FABRIC/], ['forge', '47.3.0', /FORGE .*--launchTarget client/], ['neoforge', '47.1.106', /FORGE/]]) {
    await t.test(type, async () => {
      const loader = { type, version };
      assert.match(await play(loader, await prepare(loader)), out);
      w.hits.length = 0;
      await prepare(loader);
      assert.deepEqual(w.hits, [], 'повторный запуск не должен ничего качать');
    });
  }
  await t.test('повреждённые файлы восстанавливаются', async () => {
    const patched = path.join(root, 'libraries/net/minecraftforge/forge/1.20.1-47.3.0/forge-1.20.1-47.3.0-client.jar');
    await fs.rm(patched);
    await fs.writeFile(path.join(root, 'versions/1.20.1/1.20.1.jar'), 'мусор');
    const loader = { type: 'forge', version: '47.3.0' };
    assert.match(await play(loader, await prepare(loader)), /FORGE/);
  });
  await t.test('для официального лаунчера ассеты и Java не качаются', async () => {
    const r2 = path.join(w.dir, 'official');
    w.hits.length = 0;
    const r = await prepare({ type: 'fabric', version: '0.15.0' }, { root: r2, javaRoot: path.join(w.dir, 'j2'), mode: 'profile' });
    assert.equal(r.versionId, 'fabric-loader-0.15.0-1.20.1');
    assert.ok(!w.hits.some((h) => h.includes('assets') || h.includes('java')));
  });
  await t.test('отмена и неизвестная версия', async () => {
    const ctl = new AbortController(); ctl.abort();
    await assert.rejects(prepare({ type: 'vanilla' }, { root: path.join(w.dir, 'r3'), signal: ctl.signal }), { name: 'CancelledError' });
    await assert.rejects(prepareGame({ root: path.join(w.dir, 'r4'), javaRoot, hosts: w.hosts, signal: new AbortController().signal, onStage() {}, server: { minecraft: '9.9', loader: { type: 'vanilla' } } }), /не существует/);
  });
});

test('синхронизация сборки', { skip: !jdk, timeout: 60000 }, async (t) => {
  const w = await world();
  t.after(() => w.close());
  const src = path.join(w.dir, 'packs/onyx');
  const publish = async (files) => {
    await fs.rm(path.join(src, 'files'), { recursive: true, force: true });
    for (const k of [...w.files.keys()]) if (k.startsWith('/packs/')) w.files.delete(k);
    for (const [rel, body] of Object.entries(files)) {
      const f = path.join(src, 'files', rel);
      await fs.mkdir(path.dirname(f), { recursive: true });
      await fs.writeFile(f, body);
      w.put(`/packs/onyx/files/${rel}`, body);
    }
    const { pack } = await makePack(src);
    w.put('/packs/onyx/pack.json', pack);
  };
  const dir = path.join(w.dir, 'inst');
  const url = `${w.base}/packs/onyx/pack.json`;
  const read = (rel) => fs.readFile(path.join(dir, rel), 'utf8').catch(() => null);

  await publish({ 'mods/Мод 1+.jar': 'v1', 'mods/old.jar': 'old', 'config/a.toml': 'a=1', 'options.txt': 'fov:70' });
  await syncPack({ url, dir });
  assert.equal(await read('mods/Мод 1+.jar'), 'v1');

  await fs.writeFile(path.join(dir, 'options.txt'), 'fov:90');       // игрок поменял настройки
  await fs.writeFile(path.join(dir, 'config/a.toml'), 'a=999');      // и сломал конфиг
  await fs.writeFile(path.join(dir, 'mods/xray.jar'), 'чужой');      // и добавил свой мод
  await publish({ 'mods/Мод 1+.jar': 'v2', 'config/a.toml': 'a=1', 'options.txt': 'fov:70' });
  const r = await syncPack({ url, dir });
  assert.equal(await read('mods/Мод 1+.jar'), 'v2');
  assert.equal(await read('mods/old.jar'), null);
  assert.equal(await read('options.txt'), 'fov:90');
  assert.equal(await read('config/a.toml'), 'a=1');
  assert.equal(await read('mods/xray.jar'), null);
  assert.equal(await read('disabled/mods/xray.jar'), 'чужой');
  assert.deepEqual(r.moved, ['mods/xray.jar']);

  // Подменённый файл не проходит проверку и не попадает в игру.
  w.put('/packs/onyx/files/mods/Мод 1+.jar', 'подмена');
  await fs.rm(path.join(dir, 'mods/Мод 1+.jar'));
  await assert.rejects(syncPack({ url, dir }), /контрольной суммой|не полностью/);
  assert.equal(await read('mods/Мод 1+.jar'), null);
  w.put('/packs/onyx/files/mods/Мод 1+.jar', 'v2');
  await syncPack({ url, dir });

  w.close(); // сеть пропала: играем на том, что уже скачано
  await syncPack({ url, dir });
});

test('списки версий для «Своей игры»', { skip: !jdk }, async (t) => {
  const w = await world();
  const old = { ...HOSTS };
  t.after(() => { Object.assign(HOSTS, old); w.close(); });
  Object.assign(HOSTS, w.hosts);
  assert.deepEqual(await versions.minecraftVersions(), { latest: '26.1', releases: ['26.1', '1.21.1', '1.20.1'], snapshots: ['26.2-snapshot-1'] });
  assert.deepEqual(await versions.loaderVersions('1.20.1', 'forge'), ['47.10.1', '47.3.0', '47.2.0']);
  assert.deepEqual(await versions.loaderVersions('1.7.10', 'forge'), ['10.13.4.1614']);
  assert.deepEqual(await versions.loaderVersions('1.20.1', 'neoforge'), ['47.1.106', '47.1.5']);
  assert.deepEqual(await versions.loaderVersions('1.21.1', 'neoforge'), ['21.1.100', '21.1.9']);
  assert.deepEqual(await versions.loaderVersions('26.1', 'neoforge'), ['26.1.0.12', '26.1.0.3-beta']);
  assert.deepEqual(await versions.loaderVersions('1.20.1', 'fabric'), ['0.15.0', '0.16.0']);
  assert.deepEqual(await versions.loaderVersions('1.21.1', 'fabric'), []);
});
