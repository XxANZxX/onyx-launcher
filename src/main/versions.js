'use strict';
// Списки версий Minecraft и загрузчиков модов для «Своей игры».
const { fetchJson, isAllowedUrl } = require('./net');
const { HOSTS } = require('./install');

const numbers = (v) => v.split(/[^\d]+/).filter(Boolean).map(Number);
function compare(a, b) {
  const x = numbers(a), y = numbers(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

/** Версия Minecraft, для которой собран NeoForge: 21.1.200 -> 1.21.1, 26.1.0.10 -> 26.1 */
function neoforgeMinecraft(v) {
  if (/snapshot|alpha/i.test(v)) return null;
  const [a, b, c] = numbers(v);
  if (a >= 26) return c ? `${a}.${b}.${c}` : `${a}.${b}`;
  return b ? `1.${a}.${b}` : `1.${a}`;
}

async function fetchText(url) {
  if (!isAllowedUrl(url)) throw new Error('Нужна ссылка https');
  let res;
  try { res = await fetch(url, { signal: AbortSignal.timeout(20000) }); }
  catch (e) { throw new Error(`Нет связи с ${new URL(url).host}`, { cause: e }); }
  if (!res.ok) throw new Error(`Сервер ответил ${res.status}: ${url}`);
  return res.text();
}
const mavenVersions = async (url) => [...(await fetchText(url)).matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1]);

const cache = new Map();
function cached(key, load) {
  if (!cache.has(key)) cache.set(key, load().catch((e) => { cache.delete(key); throw e; }));
  return cache.get(key);
}

function minecraftVersions() {
  return cached('minecraft', async () => {
    const list = await fetchJson(HOSTS.versions);
    return {
      latest: list.latest && list.latest.release,
      releases: list.versions.filter((v) => v.type === 'release').map((v) => v.id),
      snapshots: list.versions.filter((v) => v.type === 'snapshot').slice(0, 15).map((v) => v.id),
    };
  });
}

/** Версии загрузчика от новых к старым. Пустой список значит, что для этой версии его нет. */
function loaderVersions(minecraft, type) {
  return cached(`${type}/${minecraft}`, async () => {
    if (type === 'fabric') {
      const list = await fetchJson(`${HOSTS.fabric}/v2/versions/loader/${encodeURIComponent(minecraft)}`)
        .catch((e) => { if (/ответил 4\d\d/.test(e.message)) return []; throw e; });
      const stable = list.filter((l) => l.loader.stable);
      return [...stable, ...list.filter((l) => !l.loader.stable)].map((l) => l.loader.version);
    }
    if (type === 'forge') {
      if (compare(minecraft, '1.7.10') < 0) return []; // у более старых версий другой установщик
      const all = await cached('forge', () => mavenVersions(`${HOSTS.forge}/net/minecraftforge/forge/maven-metadata.xml`));
      return all.filter((v) => v.startsWith(`${minecraft}-`))
        .map((v) => v.slice(minecraft.length + 1).replace(new RegExp(`-${minecraft.replaceAll('.', '\\.')}$`), ''))
        .sort((a, b) => compare(b, a));
    }
    if (type === 'neoforge') {
      if (minecraft === '1.20.1') {
        const old = await cached('neoforge-old', () => mavenVersions(`${HOSTS.neoforge}/net/neoforged/forge/maven-metadata.xml`));
        return old.filter((v) => v.startsWith('1.20.1-')).map((v) => v.slice(7)).sort((a, b) => compare(b, a));
      }
      const all = await cached('neoforge', () => mavenVersions(`${HOSTS.neoforge}/net/neoforged/neoforge/maven-metadata.xml`));
      const mine = all.filter((v) => neoforgeMinecraft(v) === minecraft).sort((a, b) => compare(b, a));
      return [...mine.filter((v) => !/beta/i.test(v)), ...mine.filter((v) => /beta/i.test(v))];
    }
    return [];
  });
}

module.exports = { minecraftVersions, loaderVersions, neoforgeMinecraft, compare };
