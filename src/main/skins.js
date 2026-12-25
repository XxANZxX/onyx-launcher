'use strict';
// Библиотека скинов на компьютере игрока.
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

/** Проверяет, что это PNG со скином: 64x64 или старый 64x32. */
function inspectSkin(buf) {
  const png = buf.length > 33 && buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (!png) throw new Error('Нужен файл PNG');
  if (buf.length > 512 * 1024) throw new Error('Файл слишком большой для скина');
  const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20);
  if (width !== 64 || (height !== 64 && height !== 32)) throw new Error(`Скин должен быть 64×64 пикселя, а этот ${width}×${height}`);
  return { width, height };
}

class SkinLibrary {
  constructor(dir) { this.dir = dir; this.index = path.join(dir, 'skins.json'); }

  async read() { return JSON.parse(await fsp.readFile(this.index, 'utf8').catch(() => '[]')); }
  async write(list) {
    await fsp.mkdir(this.dir, { recursive: true });
    await fsp.writeFile(this.index, JSON.stringify(list));
  }
  file(id) {
    if (!/^[0-9a-f]{40}$/.test(id)) throw new Error('Такого скина нет');
    return path.join(this.dir, `${id}.png`);
  }

  async list() {
    const out = [];
    for (const s of await this.read()) {
      const buf = await fsp.readFile(this.file(s.id)).catch(() => null);
      if (buf) out.push({ ...s, image: `data:image/png;base64,${buf.toString('base64')}` });
    }
    return out;
  }

  async add(buf, name) {
    inspectSkin(buf);
    const id = crypto.createHash('sha1').update(buf).digest('hex');
    await fsp.mkdir(this.dir, { recursive: true });
    await fsp.writeFile(this.file(id), buf);
    const list = await this.read();
    // variant '' значит «определить по картинке», это делает окно.
    if (!list.some((s) => s.id === id)) await this.write([{ id, name: String(name).slice(0, 60), variant: '' }, ...list]);
    return id;
  }

  async setVariant(id, variant) {
    if (!['classic', 'slim'].includes(variant)) throw new Error('Неизвестная модель');
    await this.write((await this.read()).map((s) => (s.id === id ? { ...s, variant } : s)));
  }

  async remove(id) {
    const file = this.file(id);
    await this.write((await this.read()).filter((s) => s.id !== id));
    await fsp.rm(file, { force: true });
  }
}

module.exports = { SkinLibrary, inspectSkin };
