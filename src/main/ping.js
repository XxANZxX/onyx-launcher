'use strict';
// Онлайн сервера через стандартный запрос списка серверов Minecraft.
const net = require('net');
const dns = require('dns/promises');

function varint(n) {
  const out = [];
  let v = n >>> 0;
  do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b); } while (v);
  return Buffer.from(out);
}
function readVarint(buf, at) {
  let v = 0;
  for (let i = 0; i < 5; i++) {
    if (at + i >= buf.length) return null;
    const b = buf[at + i];
    v |= (b & 0x7f) << (7 * i);
    if (!(b & 0x80)) return { value: v, next: at + i + 1 };
  }
  throw new Error('bad varint');
}
const packet = (body) => Buffer.concat([varint(body.length), body]);

function splitAddress(address) {
  const m = /^(.*?)(?::(\d{1,5}))?$/.exec(address);
  return { host: m[1], port: m[2] ? Number(m[2]) : null };
}

async function resolveAddress(address) {
  const { host, port } = splitAddress(address);
  if (port || net.isIP(host) || host === 'localhost') return { host, port: port || 25565 };
  try {
    const [srv] = await dns.resolveSrv(`_minecraft._tcp.${host}`);
    if (srv) return { host: srv.name, port: srv.port };
  } catch { /* записи SRV нет, это нормально */ }
  return { host, port: 25565 };
}

async function ping(address, timeout = 5000) {
  if (!address) return { state: 'unset' };
  const { host, port } = await resolveAddress(address);
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let buf = Buffer.alloc(0);
    const done = (r) => { clearTimeout(timer); socket.destroy(); resolve(r); };
    const timer = setTimeout(() => done({ state: 'offline' }), timeout);
    socket.on('error', () => done({ state: 'offline' }));
    socket.on('close', () => done({ state: 'offline' }));
    socket.on('connect', () => {
      const name = Buffer.from(host);
      const p = Buffer.alloc(2);
      p.writeUInt16BE(port);
      socket.write(packet(Buffer.concat([varint(0), varint(-1), varint(name.length), name, p, varint(1)])));
      socket.write(packet(varint(0)));
    });
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length > 2 * 1024 * 1024) return done({ state: 'offline' });
      try {
        const len = readVarint(buf, 0);
        if (!len || buf.length < len.next + len.value) return;
        const id = readVarint(buf, len.next);
        const size = readVarint(buf, id.next);
        const json = JSON.parse(buf.subarray(size.next, size.next + size.value).toString('utf8'));
        const pl = json.players || {};
        done({ state: 'online', online: Number(pl.online) || 0, max: Number(pl.max) || 0 });
      } catch { done({ state: 'offline' }); }
    });
  });
}

module.exports = { ping, splitAddress };
