'use strict';
// Загрузка файлов: проверка SHA-1, повторы, несколько зеркал, отмена.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

class CancelledError extends Error {
  constructor() { super('Отменено'); this.name = 'CancelledError'; }
}

function checkAbort(signal) {
  if (signal && signal.aborted) throw new CancelledError();
}

function isAllowedUrl(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol === 'https:') return true;
  // Без https разрешён только свой компьютер, чтобы можно было тестировать локально.
  return u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname);
}

// Таймаут на «тишину»: если данные идут, большая загрузка не обрывается.
function idleSignal(signal, ms) {
  const ctl = new AbortController();
  let timer;
  const kick = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(new Error('Сервер не отвечает')), ms); };
  const onAbort = () => ctl.abort(new CancelledError());
  if (signal) signal.aborted ? onAbort() : signal.addEventListener('abort', onAbort, { once: true });
  kick();
  return {
    signal: ctl.signal,
    kick,
    done() { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); },
  };
}

async function fetchJson(url, { signal, timeout = 15000, ...init } = {}) {
  if (!isAllowedUrl(url)) throw new Error(`Нужна ссылка https: ${url}`);
  const idle = idleSignal(signal, timeout);
  try {
    const res = await fetch(url, { ...init, signal: idle.signal });
    if (!res.ok) throw new Error(`Сервер ответил ${res.status}: ${url}`);
    return await res.json();
  } catch (e) {
    checkAbort(signal);
    if (e.cause) throw new Error(`Нет связи с ${new URL(url).host}`, { cause: e });
    throw e;
  } finally { idle.done(); }
}

async function sha1File(file) {
  const h = crypto.createHash('sha1');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}

async function isValid(item) {
  const st = await fsp.stat(item.path).catch(() => null);
  if (!st || !st.isFile()) return false;
  if (item.size > 0 && st.size !== item.size) return false;
  if (!item.sha1) return st.size > 0;
  if (item.quick && item.size > 0) return true; // ассеты: имя файла и есть хэш, хватает размера
  return (await sha1File(item.path)) === item.sha1.toLowerCase();
}

async function downloadOnce(url, item, onBytes, signal) {
  if (!isAllowedUrl(url)) throw new Error(`Нужна ссылка https: ${url}`);
  const idle = idleSignal(signal, 30000);
  const part = `${item.path}.part`;
  let got = 0;
  try {
    const res = await fetch(url, { signal: idle.signal });
    if (!res.ok || !res.body) throw new Error(`Сервер ответил ${res.status}: ${url}`);
    await fsp.mkdir(path.dirname(item.path), { recursive: true });
    const hash = crypto.createHash('sha1');
    const meter = new Transform({
      transform(chunk, _e, cb) { idle.kick(); hash.update(chunk); got += chunk.length; onBytes(chunk.length); cb(null, chunk); },
    });
    await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(part));
    if (item.size > 0 && got !== item.size) throw new Error(`Файл скачался не полностью: ${path.basename(item.path)}`);
    if (item.sha1 && hash.digest('hex') !== item.sha1.toLowerCase()) {
      throw new Error(`Файл не совпал с контрольной суммой: ${path.basename(item.path)}`);
    }
    await fsp.rename(part, item.path);
  } catch (e) {
    onBytes(-got);
    await fsp.rm(part, { force: true }).catch(() => {});
    checkAbort(signal);
    if (e.message === 'fetch failed') throw new Error(`Нет связи с ${new URL(url).host}`, { cause: e });
    throw e;
  } finally { idle.done(); }
}

async function pool(items, limit, worker) {
  let i = 0;
  let failed = null;
  const run = async () => {
    while (i < items.length && !failed) {
      const item = items[i++];
      try { await worker(item); } catch (e) { failed = failed || e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  if (failed) throw failed;
}

/**
 * Проверяет файлы и докачивает недостающие.
 * item: { urls: string[], path, sha1?, size?, quick? }
 * onProgress(доля 0..1, { bytes, total })
 */
async function ensureFiles(items, { signal, onProgress = () => {}, concurrency = 12, retries = 3 } = {}) {
  const unique = [...new Map(items.map((i) => [i.path, i])).values()];
  const missing = [];
  let checked = 0;
  await pool(unique, 16, async (item) => {
    checkAbort(signal);
    if (!(await isValid(item))) missing.push(item);
    checked++;
    if (checked % 50 === 0) onProgress(0, { checking: checked, count: unique.length });
  });
  if (!missing.length) { onProgress(1, { bytes: 0, total: 0 }); return 0; }

  // Файлы без известного размера считаем за 200 КБ, чтобы полоса не стояла на месте.
  const guess = 200 * 1024;
  const total = missing.reduce((s, i) => s + (i.size || guess), 0);
  let bytes = 0;
  let last = 0;
  const report = (force) => {
    const now = Date.now();
    if (!force && now - last < 80) return;
    last = now;
    onProgress(Math.min(1, bytes / total), { bytes, total });
  };
  await pool(missing, concurrency, async (item) => {
    if (!item.urls.length) throw new Error(`Не найден файл ${path.basename(item.path)}`);
    let error;
    for (let attempt = 0; attempt < retries; attempt++) {
      for (const url of item.urls) {
        checkAbort(signal);
        try {
          let own = 0;
          await downloadOnce(url, item, (n) => { own += n; if (item.size) { bytes += n; report(); } }, signal);
          if (!item.size) { bytes += guess; report(); }
          return;
        } catch (e) {
          if (e instanceof CancelledError) throw e;
          error = e;
        }
      }
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
    throw error;
  });
  onProgress(1, { bytes: total, total });
  return missing.length;
}

module.exports = { CancelledError, checkAbort, fetchJson, ensureFiles, sha1File, isAllowedUrl, pool };
