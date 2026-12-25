'use strict';
// Проверка собранного демо: запускает программу, выбирает ник, нажимает «Играть» и ждёт окно-заглушку.
//   node tools/demo/smoke.js "dist-demo/win-unpacked/Onyx Demo.exe"
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const exe = path.resolve(process.argv[2]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onyx-demo-'));
const port = 9444;
const child = spawn(exe, [`--remote-debugging-port=${port}`, ...process.argv.slice(3)], {
  stdio: 'inherit', env: { ...process.env, PORTABLE_EXECUTABLE_DIR: dir, ONYX_DEMO_ANSWER: '0' },
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(what, fn, seconds = 60) {
  for (let i = 0; i < seconds * 2; i++) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await wait(500);
  }
  throw new Error(`Не дождались: ${what}`);
}
const pages = async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((t) => t.type === 'page');
async function evaluate(target, expression) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  const answer = new Promise((ok) => { ws.onmessage = (m) => ok(JSON.parse(m.data)); });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  const { result } = await answer;
  ws.close();
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails.exception));
  return result.result.value;
}

(async () => {
  const main = await until('окно лаунчера', async () => (await pages()).find((t) => t.url.startsWith('file:')));
  await until('список серверов', () => evaluate(main, 'typeof state !== "undefined" && !!state && !!current'));
  await evaluate(main, `(async () => { show('account'); $('nick').value = 'Smoke_1'; [...document.querySelectorAll('#account-list button')].find((b) => b.textContent === 'Выбрать ник').click(); await new Promise((r) => setTimeout(r, 800)); show('home'); $('play').click(); })()`);
  const game = await until('окно игры', async () => (await pages()).find((t) => t.url.startsWith('data:')), 90)
    .catch(async (e) => { throw new Error(`${e.message}. На экране: ${await evaluate(main, `$('notice').hidden ? $('stage').textContent : $('notice-text').textContent`)}`); });
  const text = await until('текст заглушки', () => evaluate(game, `document.querySelector('table') && document.querySelector('table').innerText`));
  console.log(text);
  if (!text.includes('Smoke_1 (офлайн)')) throw new Error('Ник не дошёл до игры');
  console.log('Демо работает');
  child.kill();
  process.exit(0);
})().catch((e) => { console.error(e.message); child.kill(); process.exit(1); });
