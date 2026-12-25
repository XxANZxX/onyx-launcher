'use strict';
// launcher.json: список серверов и новости. Читается с первого ответившего адреса.
const fsp = require('fs/promises');
const path = require('path');
const { fetchJson, isAllowedUrl } = require('./net');

const LOADERS = ['vanilla', 'fabric', 'forge', 'neoforge'];
const str = (v, max = 400) => (typeof v === 'string' ? v.slice(0, max) : '');

function fail(msg) { throw new Error(`Ошибка в launcher.json: ${msg}`); }

function resolveUrl(value, base) {
  if (!value) return '';
  let u;
  try { u = base ? new URL(value, base) : new URL(value); } catch { return ''; }
  return isAllowedUrl(u.href) ? u.href : '';
}

function parseServer(s, base) {
  if (!s || typeof s !== 'object') fail('сервер должен быть объектом');
  if (!/^[a-z0-9_-]{1,40}$/.test(s.id || '')) fail('id сервера: только латиница a-z, цифры, - и _');
  if (s.id === 'custom') fail('id «custom» занят, выбери другой');
  const loader = s.loader || { type: 'vanilla' };
  if (!LOADERS.includes(loader.type)) fail(`${s.id}: неизвестный загрузчик «${loader.type}»`);
  const okVersion = (v) => typeof v === 'string' && /^[\w.+-]{1,64}$/.test(v) && !v.includes('..');
  if (!okVersion(s.minecraft)) fail(`${s.id}: укажи версию minecraft`);
  if (loader.type !== 'vanilla' && !okVersion(loader.version)) fail(`${s.id}: укажи точную версию ${loader.type}`);
  const stone = s.stone || {};
  return {
    id: s.id,
    name: str(s.name, 60) || s.id,
    tagline: str(s.tagline, 200),
    address: /^[\w.:-]{0,120}$/.test(s.address || '') ? s.address || '' : '',
    minecraft: s.minecraft,
    loader: { type: loader.type, version: loader.version || '' },
    memory: Number.isFinite(s.memory) ? s.memory : 4096,
    jvmArgs: Array.isArray(s.jvmArgs) ? s.jvmArgs.filter((a) => typeof a === 'string') : [],
    pack: resolveUrl(s.pack, base),
    background: resolveUrl(s.background, base),
    stone: {
      seed: Number.isFinite(stone.seed) ? stone.seed : [...s.id].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 9973,
      accent: /^#[0-9a-f]{6}$/i.test(stone.accent || '') ? stone.accent : '#f0a24a',
    },
  };
}

function parseLauncher(raw, base) {
  if (!raw || !Array.isArray(raw.servers) || !raw.servers.length) fail('нет ни одного сервера');
  const servers = raw.servers.map((s) => parseServer(s, base));
  if (new Set(servers.map((s) => s.id)).size !== servers.length) fail('id серверов повторяются');
  const news = (Array.isArray(raw.news) ? raw.news : []).slice(0, 30).map((n) => ({
    title: str(n.title, 120),
    date: /^\d{4}-\d{2}-\d{2}$/.test(n.date || '') ? n.date : '',
    text: str(n.text, 2000),
    url: resolveUrl(n.url, base),
  })).filter((n) => n.title);
  const l = raw.launcher || {};
  const clientId = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(raw.microsoftClientId || '') ? raw.microsoftClientId : '';
  return { servers, news, microsoftClientId: clientId, launcher: { version: str(l.version, 20), url: resolveUrl(l.url, base) } };
}

/** Свежая копия из сети, иначе сохранённая, иначе встроенная. */
async function loadLauncher({ urls, cacheFile, fallbackFile }) {
  let error = null;
  for (const url of urls) {
    try {
      const raw = await fetchJson(url, { cache: 'no-store' });
      const data = parseLauncher(raw, url);
      await fsp.mkdir(path.dirname(cacheFile), { recursive: true });
      await fsp.writeFile(cacheFile, JSON.stringify({ url, raw }));
      return { ...data, source: 'network', error: null };
    } catch (e) { error = e; }
  }
  if (urls.length) {
    try {
      const { url, raw } = JSON.parse(await fsp.readFile(cacheFile, 'utf8'));
      return { ...parseLauncher(raw, url), source: 'cache', error: error && error.message };
    } catch { /* кэша ещё нет */ }
  }
  const raw = JSON.parse(await fsp.readFile(fallbackFile, 'utf8'));
  return { ...parseLauncher(raw, null), source: 'builtin', error: error && error.message };
}

module.exports = { loadLauncher, parseLauncher };
