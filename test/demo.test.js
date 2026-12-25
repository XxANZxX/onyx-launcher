'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { startDemoServers } = require('../tools/demo/servers');
const { prepareGame, HOSTS } = require('../src/main/install');
const { loadLauncher } = require('../src/main/manifest');
const { syncPack } = require('../src/main/sync');
const versions = require('../src/main/versions');

test('демо-режим: все загрузчики ставятся без Java и интернета', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onyx-'));
  const serverDir = path.join(dir, 'server');
  await fs.mkdir(path.join(serverDir, 'packs/a/files/mods'), { recursive: true });
  await fs.writeFile(path.join(serverDir, 'packs/a/files/mods/мод.jar'), 'v1');
  await fs.writeFile(path.join(serverDir, 'launcher.json'), JSON.stringify({ servers: [{ id: 'a', minecraft: '1.20.2', loader: { type: 'forge', version: '48.1.0' }, pack: 'packs/a/pack.json' }] }));
  const demo = await startDemoServers({ serverDir, clientId: '00000000-0000-4000-8000-000000000000', delay: 0 });
  const old = { ...HOSTS };
  t.after(() => { Object.assign(HOSTS, old); demo.close(); });
  Object.assign(HOSTS, demo.hosts);

  const l = await loadLauncher({ urls: [`${demo.base}/server/launcher.json`], cacheFile: path.join(dir, 'c.json'), fallbackFile: '' });
  assert.equal(l.source, 'network');
  assert.ok(l.microsoftClientId);
  assert.ok((await versions.minecraftVersions()).releases.includes('1.20.2'));
  const cases = [['1.20.2', { type: 'forge', version: '48.1.0' }]];
  for (const [mc, type] of [['1.21.1', 'vanilla'], ['1.21.1', 'fabric'], ['1.12.2', 'forge'], ['1.20.1', 'neoforge'], ['1.21.1', 'neoforge'], ['26.1', 'neoforge']]) {
    cases.push([mc, { type, version: type === 'vanilla' ? '' : (await versions.loaderVersions(mc, type))[0] }]);
  }
  for (const [minecraft, loader] of cases) {
    const r = await prepareGame({ root: path.join(dir, 'game'), javaRoot: path.join(dir, 'java'), server: { minecraft, loader }, signal: new AbortController().signal, onStage() {} });
    assert.ok(r.versionId, `${minecraft} ${loader.type}`);
  }
  // Сборка берётся с диска: правка видна сразу, а pack.json в репозитории не трогается.
  const inst = path.join(dir, 'inst');
  await syncPack({ url: l.servers[0].pack, dir: inst });
  await fs.writeFile(path.join(serverDir, 'packs/a/files/mods/мод.jar'), 'v2');
  await syncPack({ url: l.servers[0].pack, dir: inst });
  assert.equal(await fs.readFile(path.join(inst, 'mods/мод.jar'), 'utf8'), 'v2');
  await assert.rejects(fs.stat(path.join(serverDir, 'packs/a/pack.json')));
  assert.equal((await fetch(`${demo.base}/server/%2e%2e%2f%2e%2e%2fc.json`)).status, 404);
});
