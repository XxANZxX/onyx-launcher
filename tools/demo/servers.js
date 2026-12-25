'use strict';
// Ненастоящие серверы Mojang, Fabric, Forge и NeoForge для демо-режима. Вместо игры отдают пустые файлы.
const fs = require('fs/promises');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { makePack } = require('../make-manifest');
const { neoforgeMinecraft } = require('../../src/main/versions');

const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');
const RELEASES = ['26.1', '1.21.11', '1.21.1', '1.20.4', '1.20.1', '1.19.2', '1.18.2', '1.16.5', '1.12.2', '1.7.10'];
const FABRIC = ['0.17.3', '0.16.10', '0.15.11'];
const FORGE = ['1.21.1-52.1.0', '1.20.1-47.4.0', '1.20.1-47.3.0', '1.19.2-43.4.0', '1.18.2-40.2.0', '1.16.5-36.2.42', '1.12.2-14.23.5.2860'];
const NEOFORGE = ['26.1.0.12', '21.11.4-beta', '21.1.200', '20.4.237'];
const NEOFORGE_OLD = ['1.20.1-47.1.106'];

/** Минимальный zip без сжатия. */
function zip(files) {
  const parts = [], central = [];
  let at = 0;
  for (const [name, body] of Object.entries(files)) {
    const n = Buffer.from(name), b = Buffer.from(body), h = Buffer.alloc(30), c = Buffer.alloc(46), crc = zlib.crc32(b);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(b.length, 18); h.writeUInt32LE(b.length, 22); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(b.length, 20); c.writeUInt32LE(b.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, b); central.push(c, n); at += 30 + n.length + b.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22), count = Object.keys(files).length;
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(count, 8); e.writeUInt16LE(count, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, cd, e]);
}

async function startDemoServers({ serverDir, clientId, delay = 25 }) {
  let base = '';
  const readLauncher = async () => JSON.parse(await fs.readFile(path.join(serverDir, 'launcher.json'), 'utf8'));
  const loaders = async (type) => (await readLauncher()).servers.filter((s) => s.loader && s.loader.type === type).map((s) => [s.minecraft, s.loader.version]);

  const clientJar = (id) => Buffer.concat([Buffer.from(`Демо вместо Minecraft ${id}\n`), Buffer.alloc(3 * 1024 * 1024, id)]);
  const assets = Array.from({ length: 24 }, (_, i) => Buffer.alloc(40 * 1024, `demo-${i}`));
  const assetIndex = Buffer.from(JSON.stringify({ objects: Object.fromEntries(assets.map((b, i) => [`demo/${i}`, { hash: sha1(b), size: b.length }])) }));
  const java = Buffer.alloc(1024 * 1024, 'demo-java');
  const info = (p, b) => ({ url: base + p, sha1: sha1(b), size: b.length });
  const versionJson = (id) => Buffer.from(JSON.stringify({
    id, type: 'release', mainClass: 'demo.Main', assets: 'demo', assetIndex: { id: 'demo', ...info('/index.json', assetIndex) },
    downloads: { client: info(`/client/${id}.jar`, clientJar(id)) }, javaVersion: { component: 'java-demo', majorVersion: 21 },
    libraries: [], arguments: { game: [], jvm: [] }, releaseTime: '2026-01-01T00:00:00+00:00', time: '2026-01-01T00:00:00+00:00',
  }));
  const versions = async () => {
    const ids = [...new Set([...(await readLauncher()).servers.map((s) => s.minecraft), ...RELEASES])];
    return { latest: { release: RELEASES[0] }, versions: ids.map((id) => ({ id, type: 'release', ...info(`/version/${id}.json`, versionJson(id)) })) };
  };
  const metadata = (list) => `<metadata><versions>${[...new Set(list)].map((v) => `<version>${v}</version>`).join('')}</versions></metadata>`;
  const installer = (artifact, id) => {
    const old = artifact === 'forge'; // forge и NeoForge для 1.20.1
    const minecraft = old ? id.split('-')[0] : neoforgeMinecraft(id);
    const vid = old ? `${minecraft}-forge-${id.slice(minecraft.length + 1)}` : `neoforge-${id}`;
    return zip({
      'install_profile.json': JSON.stringify({ spec: 1, profile: artifact, version: vid, json: '/version.json', minecraft, data: {}, processors: [], libraries: [] }),
      'version.json': JSON.stringify({ id: vid, inheritsFrom: minecraft, type: 'release', mainClass: 'demo.Main', arguments: { game: [], jvm: [] }, libraries: [] }),
    });
  };

  async function route(p) {
    let m;
    if (p === '/server/launcher.json') return { ...await readLauncher(), microsoftClientId: clientId };
    if ((m = /^\/server\/packs\/([a-z0-9_-]+)\/pack\.json$/.exec(p))) {
      return (await makePack(path.join(serverDir, 'packs', m[1]), { write: false })).pack; // всегда по свежим файлам
    }
    if (p.startsWith('/server/')) {
      const root = path.resolve(serverDir), file = path.resolve(root, `.${p.slice('/server'.length)}`);
      return file.startsWith(root + path.sep) ? fs.readFile(file) : null;
    }
    if (p === '/versions.json') return versions();
    if ((m = /^\/version\/([\w.-]+)\.json$/.exec(p))) return versionJson(m[1]);
    if ((m = /^\/client\/([\w.-]+)\.jar$/.exec(p))) return clientJar(m[1]);
    if (p === '/index.json') return assetIndex;
    if ((m = /^\/assets\/\w\w\/(\w+)$/.exec(p))) return assets.find((b) => sha1(b) === m[1]);
    if (p === '/java-all.json') {
      const keys = ['windows-x64', 'windows-x86', 'windows-arm64', 'mac-os', 'mac-os-arm64', 'linux', 'linux-i386'];
      return Object.fromEntries(keys.map((k) => [k, { 'java-demo': [{ manifest: { url: `${base}/java/${k}.json` }, version: { name: 'demo' } }] }]));
    }
    if ((m = /^\/java\/([\w-]+)\.json$/.exec(p))) {
      const exe = m[1].startsWith('windows') ? 'bin/javaw.exe' : m[1].startsWith('mac') ? 'jre.bundle/Contents/Home/bin/java' : 'bin/java';
      return { files: { [exe]: { type: 'file', executable: false, downloads: { raw: info('/java.bin', java) } } } };
    }
    if (p === '/java.bin') return java;
    if ((m = /^\/fabric\/v2\/versions\/loader\/([\w.-]+)$/.exec(p))) {
      const own = (await loaders('fabric')).filter(([mc]) => mc === m[1]).map(([, v]) => v);
      return [...new Set([...own, ...FABRIC])].map((version) => ({ loader: { version, stable: true } }));
    }
    if ((m = /^\/fabric\/v2\/versions\/loader\/([\w.-]+)\/([\w.+-]+)\/profile\/json$/.exec(p))) {
      return { id: `fabric-loader-${m[2]}-${m[1]}`, inheritsFrom: m[1], mainClass: 'demo.Main', arguments: { game: [], jvm: [] }, libraries: [] };
    }
    if (p === '/maven/net/minecraftforge/forge/maven-metadata.xml') return metadata([...(await loaders('forge')).map(([mc, v]) => (v.startsWith(`${mc}-`) ? v : `${mc}-${v}`)), ...FORGE]);
    if (p === '/maven/net/neoforged/neoforge/maven-metadata.xml') return metadata([...(await loaders('neoforge')).filter(([mc]) => mc !== '1.20.1').map(([, v]) => v), ...NEOFORGE]);
    if (p === '/maven/net/neoforged/forge/maven-metadata.xml') return metadata(NEOFORGE_OLD);
    if ((m = /^\/maven\/net\/(?:minecraftforge|neoforged)\/(forge|neoforge)\/([\w.+-]+)\/[\w.+-]+-installer\.jar$/.exec(p))) return installer(m[1], m[2]);
    return null;
  }

  const srv = http.createServer(async (req, res) => {
    try {
      const data = await route(decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (!data) { res.writeHead(404).end(); return; }
      const body = Buffer.isBuffer(data) ? data : Buffer.from(typeof data === 'string' ? data : JSON.stringify(data));
      res.writeHead(200, { 'Content-Length': body.length });
      // Большие файлы отдаём не спеша, чтобы было видно полосу загрузки.
      for (let i = 0; i < body.length; i += 65536) {
        res.write(body.subarray(i, i + 65536));
        if (body.length > 500000 && delay) await new Promise((r) => setTimeout(r, delay));
      }
      res.end();
    } catch (e) {
      if (!res.headersSent) res.writeHead(e.code === 'ENOENT' ? 404 : 500);
      res.end();
      if (e.code !== 'ENOENT') console.error('демо-сервер:', e.message);
    }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  return {
    base,
    hosts: {
      versions: `${base}/versions.json`, assets: `${base}/assets`, java: `${base}/java-all.json`,
      fabric: `${base}/fabric`, forge: `${base}/maven`, neoforge: `${base}/maven`, maven: `${base}/maven`,
    },
    close() { srv.closeAllConnections(); srv.close(); },
  };
}

module.exports = { startDemoServers };
