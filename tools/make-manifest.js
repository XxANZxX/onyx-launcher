#!/usr/bin/env node
'use strict';
/**
 * Создаёт pack.json со списком файлов сборки.
 *   node tools/make-manifest.js <папка-раздачи> [--modrinth]
 * Структура папки:
 *   launcher.json
 *   packs/<id>/files/       файлы игры: mods, config, resourcepacks...
 *   packs/<id>/once.txt     (необязательно) файлы, которые ставятся один раз и потом не трогаются
 *   packs/<id>/pack.json    создаётся этим скриптом
 */
const fs = require('fs/promises');
const path = require('path');
const { parseLauncher } = require('../src/main/manifest');
const { parsePack, safeRelative } = require('../src/main/sync');
const { sha1File } = require('../src/main/net');

const GITHUB_LIMIT = 100 * 1024 * 1024;
const DEFAULT_ONCE = ['options.txt', 'optionsof.txt', 'servers.dat', 'config/iris.properties', 'config/sodium-options.json'];

async function walk(dir, base = dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (['.git', '.gitkeep', '.DS_Store', 'Thumbs.db', 'desktop.ini'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p, base));
    else if (e.isFile()) out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out.sort();
}

/** Ссылки на моды с Modrinth: меньше трафика и авторы получают скачивания. */
async function modrinthLinks(hashes) {
  const res = await fetch('https://api.modrinth.com/v2/version_files', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'onyx-launcher/1.0' },
    body: JSON.stringify({ hashes, algorithm: 'sha1' }),
  });
  if (!res.ok) throw new Error(`Modrinth ответил ${res.status}`);
  const links = {};
  for (const [hash, v] of Object.entries(await res.json())) {
    const file = v.files.find((f) => f.hashes.sha1 === hash);
    if (file) links[hash] = file.url;
  }
  return links;
}

async function makePack(dir, { modrinth = false, write = true } = {}) {
  const filesDir = path.join(dir, 'files');
  const once = new Set(DEFAULT_ONCE);
  const extra = await fs.readFile(path.join(dir, 'once.txt'), 'utf8').catch(() => '');
  extra.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).forEach((l) => once.add(l));

  const files = [];
  for (const rel of await walk(filesDir).catch((e) => { if (e.code === 'ENOENT' && !write) return []; throw e; })) {
    if (!safeRelative(rel)) throw new Error(`Переименуй файл, такое имя не подойдёт для Windows: ${rel}`);
    const full = path.join(filesDir, ...rel.split('/'));
    const { size } = await fs.stat(full);
    const f = { path: rel, sha1: await sha1File(full), size };
    if (once.has(rel) || [...once].some((o) => o.endsWith('/') && rel.startsWith(o))) f.once = true;
    files.push(f);
  }
  if (modrinth) {
    const jars = files.filter((f) => f.path.endsWith('.jar'));
    const links = jars.length ? await modrinthLinks(jars.map((f) => f.sha1)) : {};
    for (const f of files) if (links[f.sha1]) f.url = links[f.sha1];
  }
  const big = files.filter((f) => f.size > GITHUB_LIMIT && !f.url);
  const pack = { format: 1, version: new Date().toISOString().slice(0, 16), managed: ['mods'], files };
  parsePack(pack, 'https://example.com/pack.json');
  if (write) await fs.writeFile(path.join(dir, 'pack.json'), `${JSON.stringify(pack, null, 1)}\n`);
  return { pack, big };
}

async function main(argv) {
  const root = argv.find((a) => !a.startsWith('--'));
  if (!root) throw new Error('Укажи папку раздачи: node tools/make-manifest.js ../onyx-files');
  const raw = JSON.parse(await fs.readFile(path.join(root, 'launcher.json'), 'utf8'));
  const { servers } = parseLauncher(raw, 'https://example.com/launcher.json');
  for (const s of servers) {
    const dir = path.join(root, 'packs', s.id);
    if (!(await fs.stat(path.join(dir, 'files')).catch(() => null))) {
      console.log(`${s.id}: папки packs/${s.id}/files нет, сборка без своих файлов`);
      continue;
    }
    const { pack, big } = await makePack(dir, { modrinth: argv.includes('--modrinth') });
    const mb = pack.files.reduce((a, f) => a + f.size, 0) / 1048576;
    console.log(`${s.id}: файлов ${pack.files.length}, ${mb.toFixed(1)} МБ`);
    for (const f of big) console.log(`  Внимание: ${f.path} больше 100 МБ, GitHub такой файл не примет`);
    if (!s.pack) console.log(`  Добавь в launcher.json серверу ${s.id}: "pack": "packs/${s.id}/pack.json"`);
  }
}

module.exports = { makePack };
if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
