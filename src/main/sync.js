'use strict';
// Синхронизация сборки: моды, конфиги, ресурспаки.
const fsp = require('fs/promises');
const path = require('path');
const { fetchJson, ensureFiles, isAllowedUrl, checkAbort } = require('./net');

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** Не даём файлам сборки выйти за пределы папки игры. */
function safeRelative(p) {
  if (typeof p !== 'string' || !p || p.length > 240) return null;
  if (/[\\:*?"<>|\u0000-\u001f]/.test(p) || p.startsWith('/')) return null;
  const parts = p.split('/');
  if (parts.some((s) => !s || s === '.' || s === '..' || /[. ]$/.test(s) || RESERVED.test(s))) return null;
  return parts.join('/');
}

function parsePack(raw, base) {
  if (!raw || !Array.isArray(raw.files)) throw new Error('Ошибка в файле сборки: нет списка files');
  const files = raw.files.map((f) => {
    const rel = safeRelative(f.path);
    if (!rel) throw new Error(`Ошибка в файле сборки: недопустимый путь «${f.path}»`);
    if (!/^[0-9a-f]{40}$/i.test(f.sha1 || '')) throw new Error(`Ошибка в файле сборки: нет sha1 у ${rel}`);
    const encoded = 'files/' + rel.split('/').map(encodeURIComponent).join('/');
    const url = new URL(f.url || encoded, base).href;
    if (!isAllowedUrl(url)) throw new Error(`Ошибка в файле сборки: нужна ссылка https у ${rel}`);
    return { rel, sha1: f.sha1.toLowerCase(), size: Number(f.size) || 0, once: !!f.once, url };
  });
  const managed = (Array.isArray(raw.managed) ? raw.managed : ['mods']).map(safeRelative).filter(Boolean);
  return { version: String(raw.version || ''), files, managed };
}

async function walk(dir) {
  const out = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.name.startsWith('.')) continue; // служебные папки модов
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p));
    else out.push(p);
  }
  return out;
}

const key = (rel) => rel.toLowerCase(); // Windows не различает регистр

async function syncPack({ url, dir, signal, onProgress }) {
  const recordFile = path.join(dir, '.onyx-pack.json');
  await fsp.mkdir(dir, { recursive: true });
  const old = await fsp.readFile(recordFile, 'utf8').then(JSON.parse).catch(() => ({ files: [] }));

  if (!url) return { files: 0 };

  let pack;
  try {
    pack = parsePack(await fetchJson(url, { signal, cache: 'no-store' }), url);
  } catch (e) {
    checkAbort(signal);
    if (old.raw && old.url === url) pack = parsePack(old.raw, url); // без сети играем на том, что есть
    else throw e;
  }

  const wanted = new Set(pack.files.map((f) => key(f.rel)));
  const items = [];
  for (const f of pack.files) {
    const target = path.join(dir, ...f.rel.split('/'));
    if (f.once && await fsp.stat(target).catch(() => null)) continue; // настройки игрока не трогаем
    items.push({ urls: [f.url], path: target, sha1: f.sha1, size: f.size });
  }
  await ensureFiles(items, { signal, onProgress, concurrency: 6 });

  // Лишнее в управляемых папках: своё старое удаляем, чужое переносим в сторону.
  const ours = new Set(old.files.map(key));
  const moved = [];
  for (const folder of pack.managed) {
    for (const file of await walk(path.join(dir, ...folder.split('/')))) {
      const rel = path.relative(dir, file).split(path.sep).join('/');
      if (wanted.has(key(rel))) continue;
      if (ours.has(key(rel))) { await fsp.rm(file, { force: true }); continue; }
      const aside = path.join(dir, 'disabled', rel);
      await fsp.mkdir(path.dirname(aside), { recursive: true });
      await fsp.rm(aside, { force: true });
      await fsp.rename(file, aside);
      moved.push(rel);
    }
  }
  const raw = {
    version: pack.version,
    managed: pack.managed,
    files: pack.files.map((f) => ({ path: f.rel, sha1: f.sha1, size: f.size, once: f.once, url: f.url })),
  };
  await fsp.writeFile(recordFile, JSON.stringify({ url, files: pack.files.map((f) => f.rel), raw }));
  return { files: pack.files.length, moved };
}

module.exports = { syncPack, parsePack, safeRelative };
