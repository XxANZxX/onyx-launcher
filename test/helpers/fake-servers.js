'use strict';
// Поддельные серверы Mojang, Fabric, Forge и NeoForge для тестов.
const fs = require('fs/promises');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

let jdk = true;
try { execFileSync('javac', ['-version'], { stdio: 'ignore' }); } catch { jdk = false; }
const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');

async function jar(dir, name, { source, main, files = {} }) {
  const work = path.join(dir, `w-${name}`);
  await fs.mkdir(work, { recursive: true });
  if (source) {
    await fs.writeFile(path.join(work, `${main}.java`), source);
    execFileSync('javac', ['--release', '8', '-Xlint:-options', '-d', work, path.join(work, `${main}.java`)], { stdio: 'ignore' });
    await fs.rm(path.join(work, `${main}.java`));
  }
  for (const [rel, body] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(work, rel)), { recursive: true });
    await fs.writeFile(path.join(work, rel), body);
  }
  const out = path.join(dir, name);
  execFileSync('jar', main ? ['cfe', out, main, '-C', work, '.'] : ['cf', out, '-C', work, '.'], { stdio: 'ignore' });
  return fs.readFile(out);
}
const printer = (cls, label) => `public class ${cls} { public static void main(String[] a) { System.out.println("${label} " + String.join(" ", a)); } }`;

async function world() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onyx-e2e-'));
  const files = new Map();
  const hits = [];
  const srv = http.createServer((req, res) => {
    const p = decodeURIComponent(req.url);
    hits.push(p);
    if (!files.has(p)) return res.writeHead(404).end();
    res.end(files.get(p));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const put = (p, body) => { const b = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); files.set(p, b); return { url: base + p, sha1: sha1(b), size: b.length }; };

  const client = put('/client.jar', await jar(dir, 'client.jar', { source: printer('Main', 'VANILLA'), main: 'Main' }));
  const lib = put('/lib/a/b/1/b-1.jar', await jar(dir, 'b.jar', { files: { 'x.txt': 'x' } }));
  const asset = Buffer.from('звук');
  put(`/assets/${sha1(asset).slice(0, 2)}/${sha1(asset)}`, asset);
  const index = put('/index.json', { objects: { 'a.ogg': { hash: sha1(asset), size: asset.length } } });
  const version = put('/1.20.1.json', {
    id: '1.20.1', type: 'release', mainClass: 'Main', assets: '5', assetIndex: { id: '5', ...index },
    downloads: { client }, javaVersion: { component: 'java-runtime-gamma', majorVersion: 17 },
    libraries: [{ name: 'a:b:1', downloads: { artifact: { path: 'a/b/1/b-1.jar', ...lib } } }],
    arguments: { game: ['--username', '${auth_player_name}', '--version', '${version_name}', '--gameDir', '${game_directory}'], jvm: ['-cp', '${classpath}'] },
    releaseTime: '2023-06-12T00:00:00+00:00', time: '2023-06-12T00:00:00+00:00',
  });
  put('/versions.json', {
    latest: { release: '26.1' },
    versions: [
      { id: '26.2-snapshot-1', type: 'snapshot' }, { id: '26.1', type: 'release' }, { id: '1.21.1', type: 'release' },
      { id: '1.20.1', type: 'release', url: version.url, sha1: version.sha1 }, { id: 'b1.7.3', type: 'old_beta' },
    ],
  });
  const metadata = (list) => `<metadata><versioning><versions>${list.map((v) => `<version>${v}</version>`).join('')}</versions></versioning></metadata>`;
  put('/forge/net/minecraftforge/forge/maven-metadata.xml', metadata(['1.20.1-47.2.0', '1.20.1-47.3.0', '1.20.1-47.10.1', '1.20-46.0.1', '1.7.10-10.13.4.1614-1.7.10']));
  put('/forge/net/neoforged/forge/maven-metadata.xml', metadata(['1.20.1-47.1.5', '1.20.1-47.1.106']));
  put('/forge/net/neoforged/neoforge/maven-metadata.xml', metadata(['20.2.3-beta', '21.1.9', '21.1.100', '21.0.5-beta', '26.1.0.3-beta', '26.1.0.12', '26.1.2.7', '26.1.0.0-alpha.1+snapshot-1']));
  put('/fabric/v2/versions/loader/1.20.1', [{ loader: { version: '0.16.0', stable: false } }, { loader: { version: '0.15.0', stable: true } }]);

  // «Java» из манифеста Mojang: обёртка над системной.
  const real = execFileSync('sh', ['-c', 'command -v java']).toString().trim();
  const exe = put('/java-bin', `#!/bin/sh\nexec ${real} "$@"\n`);
  const jm = put('/java.json', { files: { bin: { type: 'directory' }, 'bin/java': { type: 'file', executable: true, downloads: { raw: exe } } } });
  put('/java-all.json', { linux: { 'java-runtime-gamma': [{ manifest: jm, version: { name: '17' } }] } });

  put('/fabric/v2/versions/loader/1.20.1/0.15.0/profile/json', {
    id: 'fabric-loader-0.15.0-1.20.1', inheritsFrom: '1.20.1', mainClass: 'Knot', arguments: { game: [], jvm: [] },
    libraries: [{ name: 'net.fab:loader:0.15.0', url: `${base}/fabmaven/` }],
  });
  put('/fabmaven/net/fab/loader/0.15.0/loader-0.15.0.jar', await jar(dir, 'loader.jar', { source: printer('Knot', 'FABRIC'), main: 'Knot' }));

  // Установщик Forge: его обработчик должен создать «пропатченный» клиент.
  const patched = await jar(dir, 'patched.jar', { source: printer('Modded', 'FORGE'), main: 'Modded' });
  const proc = put('/forge/t/proc/1/proc-1.jar', await jar(dir, 'proc.jar', {
    main: 'Proc', files: { 'patched.jar': patched },
    source: 'import java.io.*; import java.nio.file.*; public class Proc { public static void main(String[] a) throws Exception { Path o = Paths.get(a[1]); Files.createDirectories(o.getParent()); try (InputStream i = Proc.class.getResourceAsStream("/patched.jar")) { Files.copy(i, o, StandardCopyOption.REPLACE_EXISTING); } } }',
  }));
  const installer = async (group, artifact, ver) => {
    const coord = `${group}:${artifact}:${ver}`;
    const dirPath = `${group.replaceAll('.', '/')}/${artifact}/${ver}`;
    const body = await jar(dir, `${artifact}-${ver}.jar`, { files: {
      'install_profile.json': JSON.stringify({
        spec: 1, profile: artifact, version: `1.20.1-${artifact}-${ver}`, json: '/version.json', minecraft: '1.20.1',
        data: { PATCHED: { client: `[${coord}:client]`, server: `[${coord}:server]` }, PATCHED_SHA: { client: `'${sha1(patched)}'`, server: "''" }, BINPATCH: { client: '/data/client.lzma', server: '/data/server.lzma' } },
        processors: [{ sides: ['server'], jar: 't:none:1', classpath: [], args: [] }, { jar: 't:proc:1', classpath: [], args: ['--output', '{PATCHED}'], outputs: { '{PATCHED}': '{PATCHED_SHA}' } }],
        libraries: [{ name: 't:proc:1', downloads: { artifact: { path: 't/proc/1/proc-1.jar', ...proc } } }],
      }),
      'version.json': JSON.stringify({
        id: `1.20.1-${artifact}-${ver}`, inheritsFrom: '1.20.1', type: 'release', mainClass: 'Modded', arguments: { game: ['--launchTarget', 'client'], jvm: [] },
        libraries: [
          { name: `${coord}:client`, downloads: { artifact: { path: `${dirPath}/${artifact}-${ver}-client.jar`, url: '', sha1: sha1(patched), size: patched.length } } },
          { name: `${coord}:bundled`, downloads: { artifact: { path: `${dirPath}/${artifact}-${ver}-bundled.jar`, url: '', sha1: '', size: 0 } } },
        ],
      }),
      [`maven/${dirPath}/${artifact}-${ver}-bundled.jar`]: patched,
      'data/client.lzma': 'patch',
      'data/server.lzma': 'patch',
    } });
    put(`/forge/${dirPath}/${artifact}-${ver}-installer.jar`, body);
  };
  await installer('net.minecraftforge', 'forge', '1.20.1-47.3.0');
  await installer('net.neoforged', 'forge', '1.20.1-47.1.106');

  const hosts = {
    versions: `${base}/versions.json`, assets: `${base}/assets`, java: `${base}/java-all.json`,
    fabric: `${base}/fabric`, forge: `${base}/forge`, neoforge: `${base}/forge`, maven: `${base}/maven`,
  };
  return { dir, files, hits, hosts, base, put, close: () => { srv.closeAllConnections(); srv.close(); } };
}

module.exports = { world, jdk };
