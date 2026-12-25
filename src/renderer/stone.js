'use strict';
// Срез оникса. Рисунок слоёв зависит от seed сервера, а подсветка изнутри показывает ход установки.
(() => {
  function rng(seed) {
    let a = (seed * 2654435761) >>> 0;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  function noise2(rand) {
    const g = new Float32Array(65536).map(() => rand() * 2 - 1);
    const at = (x, y) => g[((y & 255) << 8) | (x & 255)];
    const s = (t) => t * t * (3 - 2 * t);
    return (x, y) => {
      const xi = Math.floor(x), yi = Math.floor(y), u = s(x - xi), v = s(y - yi);
      const a = at(xi, yi), b = at(xi + 1, yi), c = at(xi, yi + 1), d = at(xi + 1, yi + 1);
      return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    };
  }
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

  // Последовательность слоёв от центра к краю: толщина и светлота.
  // Храним накопленные суммы, чтобы усреднять слой по ширине пикселя и не получать лесенку.
  const SIZE = 4096;
  function makeLayers(rand) {
    const sum = new Float64Array(SIZE + 1);
    let at = 0;
    let dark = rand() < 0.5;
    while (at < SIZE) {
      const wide = rand() < 0.3;
      const w = Math.round(wide ? 190 + rand() * 300 : 22 + rand() * 80);
      const tone = dark ? rand() * 0.05 : (rand() < 0.72 ? 0.84 + rand() * 0.16 : 0.34 + rand() * 0.2);
      for (let i = at; i < Math.min(SIZE, at + w); i++) sum[i + 1] = sum[i] + tone;
      at += w; dark = !dark;
    }
    const until = (p) => {
      const q = Math.min(SIZE - 0.001, Math.max(0, p)), k = Math.floor(q);
      return sum[k] + (sum[k + 1] - sum[k]) * (q - k);
    };
    return (p, half) => {
      const lo = Math.max(0, p - half), hi = Math.min(SIZE - 0.001, p + half);
      return hi > lo ? (until(hi) - until(lo)) / (hi - lo) : 0;
    };
  }

  function create(canvas, seed) {
    const n = canvas.width;
    const ctx = canvas.getContext('2d');
    const rand = rng(seed);
    const noise = noise2(rand);
    const layers = makeLayers(rand);
    const ox = rand() * 200, oy = rand() * 200;
    const tone = new Float32Array(n * n), alpha = new Float32Array(n * n), depth = new Float32Array(n * n);
    // Два соседних центра кристаллизации: слои обтекают оба.
    const turn = rand() * Math.PI, gap = 0.07 + rand() * 0.05;
    const ax = 0.47 + Math.cos(turn) * gap, ay = 0.5 + Math.sin(turn) * gap;
    const bx = 0.47 - Math.cos(turn) * gap * 1.2, by = 0.5 - Math.sin(turn) * gap * 1.2;
    const half = (SIZE / 0.4 / n) * 0.75;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const i = y * n + x, u = x / n, v = y / n;
      const rough = Math.hypot(u - 0.47, v - 0.5);
      if (rough > 0.56) continue;
      const w1 = noise(u * 3 + ox, v * 3 + oy), w2 = noise(u * 7 + oy, v * 7 + ox);
      const da = Math.hypot(u - ax, v - ay), db = Math.hypot(u - bx, v - by) + 0.018;
      const h = Math.min(1, Math.max(0, 0.5 + (db - da) / 0.24));
      const r = db + (da - db) * h - 0.06 * h * (1 - h) + w1 * 0.06 + w2 * 0.02 + 0.012;
      const edge = 0.36;
      alpha[i] = 1 - smooth(edge - 1.4 / n, edge, r);
      if (!alpha[i]) continue;
      let t = layers((Math.max(0, r) / 0.4) * SIZE, half);
      t *= 1 + noise(u * 70, v * 70 + ox) * 0.04 + noise(r * 300, w1 * 4) * 0.05; // тонкая слоистость
      if (r < 0.03) t *= 0.9 + noise(u * 120, v * 120) * 0.35; // кварц в середине
      tone[i] = t * (1 - smooth(edge - 0.007, edge, r) * 0.7);
      depth[i] = Math.max(0, r) / edge;
    }
    const img = ctx.createImageData(n, n);
    return {
      /** light 0..1: до какого слоя дошёл свет. */
      paint(light, [lr, lg, lb]) {
        const d = img.data;
        for (let i = 0, j = 0; i < tone.length; i++, j += 4) {
          if (!alpha[i]) { d[j + 3] = 0; continue; }
          const t = Math.max(0, tone[i]);
          const lit = light <= 0 ? 0 : 1 - smooth(light * 1.12 - 0.1, light * 1.12, depth[i]);
          const g = 10 + t * 232;
          // Свет проходит сквозь светлые слои, тёмные едва теплятся.
          const glow = 0.13 + t * 1.02;
          d[j] = g + (Math.min(255, lr * glow + t * t * 30) - g) * lit;
          d[j + 1] = g * 0.995 + (Math.min(255, lg * glow + t * t * 26) - g) * lit;
          d[j + 2] = g * 0.975 + (Math.min(255, lb * glow + t * t * 14) - g) * lit;
          d[j + 3] = alpha[i] * 255;
        }
        ctx.putImageData(img, 0, 0);
      },
    };
  }
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  window.Stone = { create, rgb };
})();
