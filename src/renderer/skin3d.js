'use strict';
// Объёмный просмотр скина на обычном canvas. Без перспективы каждая грань рисуется одним преобразованием.
(() => {
  function load(src) {
    return new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('Не удалось открыть скин')); i.src = src; });
  }
  function sheet(w = 64, h = 64) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingEnabled = false;
    return [c, g];
  }
  // Старые скины 64x32 хранят одну руку и ногу: вторые получаем зеркально.
  function mirror(g, img, sx, sy, dx, dy) {
    const faces = [[4, 0, 4, 4, 4], [8, 0, 4, 4, 8], [4, 4, 4, 12, 4], [12, 4, 4, 12, 12], [0, 4, 4, 12, 8], [8, 4, 4, 12, 0]];
    for (const [x, y, w, h, to] of faces) {
      g.save(); g.translate(dx + to + w, dy + y); g.scale(-1, 1);
      g.drawImage(img, sx + x, sy + y, w, h, 0, 0, w, h); g.restore();
    }
  }
  async function texture(src) {
    const img = await load(src);
    const [c, g] = sheet();
    g.drawImage(img, 0, 0);
    if (img.height === 32) { mirror(g, img, 0, 16, 16, 48); mirror(g, img, 40, 16, 32, 48); }
    const slim = img.height === 64 && g.getImageData(54, 20, 1, 1).data[3] === 0;
    const shade = (k) => {
      const [d, q] = sheet(); q.drawImage(c, 0, 0);
      q.globalCompositeOperation = 'source-atop'; q.fillStyle = `rgba(0,0,0,${k})`; q.fillRect(0, 0, 64, 64);
      return d;
    };
    return { base: c, slim, legacy: img.height === 32, shades: { front: c, side: shade(0.22), top: shade(0.05), low: shade(0.4) } };
  }

  // Части тела: центр, размер, место на развёртке, место второго слоя.
  function parts(slim) {
    const a = slim ? 3 : 4;
    return [
      [0, 28, 0, 8, 8, 8, 0, 0, 32, 0, 0.5],
      [0, 18, 0, 8, 12, 4, 16, 16, 16, 32, 0.25],
      [-(4 + a / 2), 18, 0, a, 12, 4, 40, 16, 40, 32, 0.25],
      [4 + a / 2, 18, 0, a, 12, 4, 32, 48, 48, 48, 0.25],
      [-2, 6, 0, 4, 12, 4, 0, 16, 0, 32, 0.25],
      [2, 6, 0, 4, 12, 4, 16, 48, 0, 48, 0.25],
    ];
  }

  function draw(canvas, tex, slim, yaw, pitch = 0.16) {
    const g = canvas.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.imageSmoothingEnabled = false;
    const k = canvas.height / 38, cx = canvas.width / 2, cy = canvas.height / 2;
    const [sy, cyaw, sp, cp] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)];
    const turn = (x, y, z) => {
      const x1 = x * cyaw + z * sy, z1 = z * cyaw - x * sy, y0 = y - 16;
      return [x1, y0 * cp - z1 * sp, z1 * cp + y0 * sp];
    };
    const face = (img, u, v, w, h, p0, pu, pv) => {
      const [a, b, c] = [turn(...p0), turn(...pu), turn(...pv)];
      const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - a[0], vy = c[1] - a[1];
      if (ux * vy - uy * vx > -1e-6) return; // грань отвёрнута от зрителя
      g.setTransform((ux / w) * k, (-uy / w) * k, (vx / h) * k, (-vy / h) * k, cx + a[0] * k, cy - a[1] * k);
      g.drawImage(img, u, v, w, h, 0, 0, w + 0.02, h + 0.02);
    };
    const box = ([x, y, z, w, h, d], u, v, grow) => {
      const [X, Y, Z] = [w / 2 + grow, h / 2 + grow, d / 2 + grow];
      const [l, r, t, b, f, n] = [x - X, x + X, y + Y, y - Y, z + Z, z - Z];
      const s = tex.shades;
      face(s.low, u + d + w, v, w, d, [l, b, f], [r, b, f], [l, b, n]);
      face(s.front, u + 2 * d + w, v + d, w, h, [r, t, n], [l, t, n], [r, b, n]);
      face(s.side, u, v + d, d, h, [l, t, n], [l, t, f], [l, b, n]);
      face(s.side, u + d + w, v + d, d, h, [r, t, f], [r, t, n], [r, b, f]);
      face(s.top, u + d, v, w, d, [l, t, n], [r, t, n], [l, t, f]);
      face(s.front, u + d, v + d, w, h, [l, t, f], [r, t, f], [l, b, f]);
    };
    const list = parts(slim).sort((p, q) => turn(p[0], p[1], p[2])[2] - turn(q[0], q[1], q[2])[2]);
    for (const p of list) {
      box(p, p[6], p[7], 0);
      if (!tex.legacy || p[1] === 28) box(p, p[8], p[9], p[10]); // у старых скинов второй слой есть только у головы
    }
  }

  function face(canvas, tex) {
    const g = canvas.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.drawImage(tex.base, 8, 8, 8, 8, 0, 0, canvas.width, canvas.height);
    g.drawImage(tex.base, 40, 8, 8, 8, 0, 0, canvas.width, canvas.height);
  }
  window.Skin3D = { texture, draw, face };
})();
