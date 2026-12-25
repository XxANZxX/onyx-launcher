'use strict';
// Установка Minecraft, Java и загрузчика модов. Всё качается с официальных серверов.
const fsp = require('fs/promises');
const path = require('path');
const { Version, MinecraftFolder, getPlatform } = require('@xmcl/core');
const { installForgeTask, installNeoForgedTask } = require('@xmcl/installer');
const { open, readAllEntries, readEntry } = require('@xmcl/unzip');
const { Agent } = require('undici');
const { fetchJson, ensureFiles, checkAbort, CancelledError } = require('./net');

const HOSTS = {
  versions: 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
  assets: 'https://resources.download.minecraft.net',
  java: 'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json',
  fabric: 'https://meta.fabricmc.net',
  forge: 'https://maven.minecraftforge.net',
  neoforge: 'https://maven.neoforged.net/releases',
  maven: 'https://libraries.minecraft.net',
};

const exists = (p) => fsp.stat(p).then(() => true, () => false);
const readJson = async (p) => JSON.parse(await fsp.readFile(p, 'utf8'));
async function writeJson(p, data) {
  await fsp.mkdir(path.dirname(p), { recursive: true });
  await fsp.writeFile(p, JSON.stringify(data));
}

// ---------- Minecraft ----------

async function installVersionJson({ root, id, hosts, signal }) {
  const mc = MinecraftFolder.from(root);
  const file = mc.getVersionJson(id);
  const ok = await readJson(file).then((j) => j.id === id && !!j.downloads, () => false);
  if (ok) return;
  const list = await fetchJson(hosts.versions, { signal });
  const meta = list.versions.find((v) => v.id === id);
  if (!meta) throw new Error(`Версии Minecraft «${id}» не существует. Проверь launcher.json.`);
  await ensureFiles([{ urls: [meta.url], path: file, sha1: meta.sha1 }], { signal });
}

function jarItem(version, mc, id) {
  const d = version.downloads.client;
  return { urls: [d.url], path: mc.getVersionJar(id), sha1: d.sha1, size: d.size };
}

/** Пути файлов, которые собирает сам установщик Forge: ссылки у них пустые. */
function generatedPaths(json) {
  return new Set((json.libraries || [])
    .map((l) => l.downloads && l.downloads.artifact)
    .filter((a) => a && !a.url)
    .map((a) => a.path));
}

function libraryItems(version, mc, hosts, generated = new Set()) {
  return version.libraries.map((l) => {
    const { path: rel, sha1, size } = l.download;
    const url = generated.has(rel) ? '' : l.download.url;
    const mirrors = [hosts.maven, hosts.forge, hosts.neoforge].map((h) => `${h}/${rel}`);
    const urls = url ? [...new Set([url, ...mirrors])] : [];
    return { urls, path: mc.getLibraryByPath(rel), sha1, size: size > 0 ? size : 0, generated: !url };
  });
}

async function assetItems(version, mc, hosts, signal) {
  const items = [];
  const log = version.logging && version.logging.client && version.logging.client.file;
  if (log) items.push({ urls: [log.url], path: mc.getLogConfig(log.id), sha1: log.sha1, size: log.size });
  if (!version.assetIndex) return items;
  const { url, sha1, size } = version.assetIndex;
  const index = mc.getAssetsIndex(version.assets);
  await ensureFiles([{ urls: [url], path: index, sha1, size }], { signal });
  for (const o of Object.values((await readJson(index)).objects)) {
    items.push({
      urls: [`${hosts.assets}/${o.hash.slice(0, 2)}/${o.hash}`],
      path: mc.getAsset(o.hash), sha1: o.hash, size: o.size, quick: true,
    });
  }
  return items;
}

// ---------- Java ----------

function javaPlatform() {
  const { platform, arch } = process;
  if (platform === 'win32') return arch === 'arm64' ? 'windows-arm64' : arch === 'ia32' ? 'windows-x86' : 'windows-x64';
  if (platform === 'darwin') return arch === 'arm64' ? 'mac-os-arm64' : 'mac-os';
  return arch === 'ia32' ? 'linux-i386' : 'linux';
}

function javaExecutable(home) {
  if (process.platform === 'win32') return path.join(home, 'bin', 'javaw.exe');
  if (process.platform === 'darwin') return path.join(home, 'jre.bundle', 'Contents', 'Home', 'bin', 'java');
  return path.join(home, 'bin', 'java');
}

async function installJava({ javaRoot, component, hosts, signal, onProgress }) {
  const home = path.join(javaRoot, component);
  const exe = javaExecutable(home);
  const marker = path.join(home, '.ready');
  if (await exists(marker) && await exists(exe)) { onProgress(1); return exe; }

  const all = await fetchJson(hosts.java, { signal });
  const pick = (p) => ((all[p] || {})[component] || [])[0];
  // На Windows ARM для старых версий родной Java нет, подходит x64.
  const target = pick(javaPlatform()) || (process.platform === 'win32' && pick('windows-x64'))
    || (process.platform === 'darwin' && pick('mac-os'));
  if (!target) throw new Error('Для этой системы нет готовой Java. Укажи свою Java в настройках.');
  const { files } = await fetchJson(target.manifest.url, { signal });
  const entries = Object.entries(files).map(([rel, f]) => {
    const full = path.resolve(home, rel);
    if (!full.startsWith(path.resolve(home) + path.sep)) throw new Error('Неверный путь в составе Java');
    return { full, ...f };
  });
  await ensureFiles(entries.filter((e) => e.type === 'file').map((e) => ({
    urls: [e.downloads.raw.url], path: e.full, sha1: e.downloads.raw.sha1, size: e.downloads.raw.size,
  })), { signal, onProgress });
  for (const e of entries) {
    if (e.type === 'file' && e.executable && process.platform !== 'win32') await fsp.chmod(e.full, 0o755);
    if (e.type === 'link') {
      await fsp.mkdir(path.dirname(e.full), { recursive: true });
      await fsp.symlink(e.target, e.full).catch(() => {});
    }
  }
  await fsp.writeFile(marker, target.version.name);
  return exe;
}

// ---------- Загрузчики модов ----------

async function installFabric({ root, minecraft, version, hosts, signal }) {
  const json = await fetchJson(
    `${hosts.fabric}/v2/versions/loader/${encodeURIComponent(minecraft)}/${encodeURIComponent(version)}/profile/json`, { signal });
  if (!json.id || !json.mainClass) throw new Error(`Fabric ${version} не найден для Minecraft ${minecraft}`);
  await writeJson(MinecraftFolder.from(root).getVersionJson(json.id), json);
  return json.id;
}

function forgeArtifact(minecraft, version) {
  const minor = Number(minecraft.split('.')[1]);
  if (version.startsWith(`${minecraft}-`)) return version;
  return minor === 7 || minor === 8 ? `${minecraft}-${version}-${minecraft}` : `${minecraft}-${version}`;
}

async function extractBundledMaven(jar, mc) {
  // В новых установщиках часть библиотек лежит прямо внутри файла, в папке maven/.
  const zip = await open(jar, { lazyEntries: true, autoClose: false });
  try {
    const base = path.resolve(mc.libraries);
    const entries = await readAllEntries(zip);
    for (const e of entries) {
      if (!e.fileName.startsWith('maven/') || e.fileName.endsWith('/')) continue;
      const out = path.resolve(base, e.fileName.slice('maven/'.length));
      if (!out.startsWith(base + path.sep)) continue;
      await fsp.mkdir(path.dirname(out), { recursive: true });
      await fsp.writeFile(out, await readEntry(zip, e));
    }
    const profile = entries.find((e) => e.fileName === 'install_profile.json');
    return profile ? JSON.parse((await readEntry(zip, profile)).toString()) : null;
  } finally { zip.close(); }
}

async function installForgeLike({ root, minecraft, type, version, java, hosts, signal, onProgress }) {
  const mc = MinecraftFolder.from(root);
  // NeoForge для 1.20.1 выходил под старым именем forge.
  const project = type === 'neoforge' && minecraft === '1.20.1' ? 'forge' : type;
  const id = type === 'forge' || project === 'forge' ? forgeArtifact(minecraft, version) : version;
  const group = type === 'forge' ? 'net/minecraftforge/forge' : `net/neoforged/${project}`;
  const rel = `${group}/${id}/${project}-${id}-installer.jar`;
  const host = type === 'forge' ? hosts.forge : hosts.neoforge;
  const jar = mc.getLibraryByPath(rel);

  // Сами качаем установщик и его библиотеки, чтобы работали прогресс, отмена и повторы.
  await ensureFiles([{ urls: [`${host}/${rel}`], path: jar }], { signal, onProgress: (p) => onProgress(p * 0.2) });
  let profile;
  try { profile = await extractBundledMaven(jar, mc); } catch (e) {
    await fsp.rm(jar, { force: true }); // битый файл скачаем заново в следующий раз
    throw new Error(`Установщик ${type} повреждён. Нажми «Играть» ещё раз.`, { cause: e });
  }
  if (profile && Array.isArray(profile.libraries)) {
    const libs = Version.resolveLibraries(profile.libraries, getPlatform());
    await ensureFiles(libraryItems({ libraries: libs }, mc, hosts, generatedPaths(profile)).filter((i) => !i.generated),
      { signal, onProgress: (p) => onProgress(0.2 + p * 0.4) });
  }

  // Дальше работает сам установщик: патчит клиент. Занимает минуту-две.
  const dispatcher = new Agent({ connections: 8 });
  const options = {
    java: java.replace(/javaw\.exe$/i, 'java.exe'),
    side: 'client',
    dispatcher,
    mavenHost: [host, hosts.maven],
  };
  const task = type === 'forge'
    ? installForgeTask({ mcversion: minecraft, version }, root, options)
    : installNeoForgedTask(project, id, root, options);
  const stop = () => { task.cancel().catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await task.startAndWait({
      onUpdate() { if (task.total > 0) onProgress(0.6 + 0.4 * Math.min(1, task.progress / task.total)); },
    });
  } catch (e) {
    checkAbort(signal);
    throw new Error(`Не удалось установить ${type} ${version}: ${e.message}`, { cause: e });
  } finally {
    signal.removeEventListener('abort', stop);
    dispatcher.close().catch(() => {});
  }
}

/**
 * Готовит игру к запуску.
 * mode 'full' ставит всё, 'profile' ставит только то, чего не умеет сам официальный лаунчер.
 */
async function prepareGame({ root, javaRoot, server, customJava, mode = 'full', force = false, signal, onStage, hosts: custom }) {
  const hosts = { ...HOSTS, ...custom };
  const mc = MinecraftFolder.from(root);
  const { minecraft, loader } = server;
  const stateFile = path.join(root, 'onyx-installed.json');
  const state = await readJson(stateFile).catch(() => ({}));
  const stateKey = `${minecraft}/${loader.type}/${loader.version}`;
  if (force) delete state[stateKey];

  onStage('minecraft', 0);
  await installVersionJson({ root, id: minecraft, hosts, signal });
  const base = await Version.parse(root, minecraft);
  await ensureFiles([jarItem(base, mc, minecraft)], { signal, onProgress: (p) => onStage('minecraft', p * 0.3) });
  if (mode === 'full') {
    const items = [...libraryItems(base, mc, hosts), ...await assetItems(base, mc, hosts, signal)];
    if (force) items.forEach((i) => { i.quick = false; });
    await ensureFiles(items, { signal, concurrency: 24, onProgress: (p) => onStage('minecraft', 0.3 + p * 0.7) });
  }

  const forgeLike = loader.type === 'forge' || loader.type === 'neoforge';
  let java = customJava || '';
  if (java && !(await exists(java))) throw new Error('Java из настроек не найдена. Выбери другую или верни автоматическую.');
  if (!java && (mode === 'full' || forgeLike)) {
    onStage('java', 0);
    const component = (base.javaVersion && base.javaVersion.component) || 'jre-legacy';
    java = await installJava({ javaRoot, component, hosts, signal, onProgress: (p) => onStage('java', p) });
  }

  let id = minecraft;
  if (loader.type !== 'vanilla') {
    onStage('loader', 0);
    const install = () => (loader.type === 'fabric'
      ? installFabric({ root, minecraft, version: loader.version, hosts, signal })
      : installForgeLike({ root, minecraft, ...loader, java, hosts, signal, onProgress: (p) => onStage('loader', p * 0.9) }));
    const libs = async (vid) => libraryItems(await Version.parse(root, vid), mc, hosts,
      generatedPaths(await readJson(mc.getVersionJson(vid))));
    const complete = async (items) => (await Promise.all(items.filter((i) => i.generated).map((i) => exists(i.path)))).every(Boolean);

    id = state[stateKey];
    let items = id && await libs(id).catch(() => null);
    if (!items || !(await complete(items))) {
      id = await install();
      items = await libs(id);
      if (!(await complete(items))) throw new Error(`Установка ${loader.type} прошла не полностью. Нажми «Проверить файлы».`);
    }
    await ensureFiles(items.filter((i) => !i.generated), { signal, onProgress: (p) => onStage('loader', 0.9 + p * 0.1) });
    state[stateKey] = id;
    await writeJson(stateFile, state);
  }
  checkAbort(signal);
  return { versionId: id, java };
}

module.exports = { prepareGame, HOSTS, CancelledError };
