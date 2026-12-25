'use strict';
const onyx = Object.fromEntries(Object.entries(window.onyxBridge).map(([name, fn]) => [name, name === 'on' ? fn : async (...args) => {
  const r = await fn(...args);
  if (r.error) throw Object.assign(new Error(r.error), { code: r.code });
  return r.value;
}]));
const $ = (id) => document.getElementById(id);
const LOADER = { vanilla: 'без модов', fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge' };

let state = null;
let current = null; // id выбранного сервера
let stone = null;
let light = 0;
let target = 0;
let pingTimer = 0;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const server = () => state.launcher.servers.find((s) => s.id === current);
const gb = (mb) => `${(mb / 1024).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} ГБ`;
const dateText = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }) : '');

// ---------- Камень ----------

let frame = 0;
function setLight(value) {
  target = value;
  if (!frame) frame = requestAnimationFrame(step);
}
function step() {
  frame = 0;
  const diff = target - light;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  light = Math.abs(diff) < 0.004 || still ? target : light + diff * 0.16;
  stone.paint(light, Stone.rgb(server().stone.accent));
  if (light !== target) frame = requestAnimationFrame(step);
}

// ---------- Главный экран ----------

function selectServer(id) {
  current = id;
  const s = server();
  document.documentElement.style.setProperty('--light', s.stone.accent);
  $('backdrop').hidden = !s.background;
  $('stone').hidden = !!s.background;
  if (s.background) $('backdrop').style.backgroundImage = `url(${JSON.stringify(s.background)})`;
  stone = Stone.create($('stone'), s.stone.seed);
  light = 0;
  render();
  setLight(state.running.includes(id) ? 1 : 0);
  stone.paint(light, Stone.rgb(s.stone.accent));
  updateOnline();
}

async function updateOnline() {
  clearTimeout(pingTimer);
  const id = current;
  const show = (text, on) => { $('online').textContent = text; $('online').className = on ? 'on' : ''; };
  const r = await onyx.ping(id).catch(() => ({ state: 'offline' }));
  if (id !== current) return;
  if (r.state === 'online') show(`Играют ${r.online} из ${r.max}`, true);
  else show(r.state === 'unset' ? 'Адрес сервера не указан' : 'Сервер выключен');
  pingTimer = setTimeout(updateOnline, 30000);
}

function render() {
  const s = server();
  const { news, servers, launcher } = state.launcher;
  document.title = state.name;
  $('title').textContent = s.name;
  $('title').classList.toggle('long', s.name.length > 8);
  $('tagline').textContent = s.tagline;
  $('build').textContent = `Minecraft ${s.minecraft}, ${LOADER[s.loader.type]}${s.loader.version ? ` ${s.loader.version}` : ''}`;

  const official = state.launchWith === 'official';
  $('account').hidden = official;
  $('account').textContent = state.account ? state.account.name : 'Войти';

  const busy = state.job === current;
  const playing = state.running.includes(current);
  const needLogin = !official && !state.account;
  $('play').hidden = busy;
  $('progress').hidden = !busy;
  $('hint').hidden = busy;
  $('play').disabled = playing || (!!state.job && !busy);
  $('play').textContent = playing ? 'Игра запущена' : needLogin ? 'Войти и играть' : 'Играть';
  $('hint').textContent = state.job && !busy ? 'Дождись, пока установится другой сервер.'
    : official ? 'Подготовим сборку и откроем официальный лаунчер Minecraft.' : '';

  const many = servers.length > 1;
  document.body.classList.toggle('many', many);
  $('servers').hidden = !many;
  if (many) {
    const focused = document.activeElement && document.activeElement.dataset.server;
    $('servers').replaceChildren(...servers.map((x) => {
      const c = el('canvas', { width: 88, height: 88 });
      Stone.create(c, x.stone.seed).paint(x.id === current ? 1 : 0, Stone.rgb(x.stone.accent));
      const b = el('button', { onclick: () => { if (x.id !== current) { selectServer(x.id); onyx.settings({ lastServer: x.id }); } } },
        c, el('span', {}, x.name, el('small', { textContent: x.minecraft })));
      b.dataset.server = x.id;
      b.setAttribute('aria-pressed', x.id === current);
      return b;
    }));
    if (focused) $('servers').querySelector(`[data-server="${focused}"]`)?.focus();
  }

  const first = news[0];
  $('latest').hidden = !first;
  if (first) { $('latest-title').textContent = first.title; $('latest-date').textContent = dateText(first.date); }
  renderNews(news, launcher);
  if (!$('view-settings').hidden) renderSettings();
}

function newer(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

function renderNews(news, launcher) {
  const items = news.map((n) => {
    const a = el('article', {}, el('h3', { textContent: n.title }));
    if (n.date) a.append(el('time', { textContent: dateText(n.date), dateTime: n.date }));
    if (n.text) a.append(el('p', { textContent: n.text }));
    if (n.url) a.append(el('button', { className: 'link', textContent: 'Читать полностью', onclick: () => onyx.openLink(n.url) }));
    return a;
  });
  if (!items.length) items.push(el('article', {}, el('p', { textContent: 'Новостей пока нет.' })));
  $('news-list').replaceChildren(...items);
  if (launcher.version && launcher.url && newer(launcher.version, state.version) && !render.updateShown) {
    render.updateShown = true;
    notice(`Вышла новая версия лаунчера: ${launcher.version}.`, 'Скачать', () => onyx.openLink(launcher.url));
  }
}

// ---------- Настройки ----------

function row(title, text, ...controls) {
  return el('div', { className: 'row' },
    el('div', {}, el('h3', { textContent: title }), el('p', { textContent: text })),
    el('div', { className: 'control' }, ...controls));
}
function choice(label, value, options, onPick) {
  const box = el('div', { className: 'choice' });
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', label);
  for (const [v, text] of options) {
    const b = el('button', { textContent: text, onclick: () => onPick(v) });
    b.setAttribute('aria-pressed', v === value);
    box.append(b);
  }
  return box;
}
const button = (text, onclick, disabled = false) => el('button', { className: 'button', textContent: text, onclick, disabled });
const save = (patch) => run(async () => update(await onyx.settings(patch)));

function renderSettings() {
  const s = server();
  const { settings } = state;
  const memory = Math.min(state.maxMemory, settings.memory[s.id] || s.memory);
  const out = el('output', { textContent: gb(memory) });
  const range = el('input', { type: 'range', min: 1024, max: state.maxMemory, step: 512, value: memory });
  range.setAttribute('aria-label', 'Память для игры');
  range.oninput = () => { out.textContent = gb(Number(range.value)); };
  range.onchange = () => save({ memory: { serverId: s.id, value: Number(range.value) } });

  const rows = [row(`Память для «${s.name}»`, `Сборке хватает ${gb(s.memory)}. Лишняя память игру не ускорит.`, range, out)];
  if (state.canLogin) {
    rows.push(row('Как запускать игру', 'Через официальный лаунчер можно играть, даже если вход здесь не работает.',
      choice('Как запускать игру', state.launchWith, [['onyx', 'Отсюда'], ['official', 'Официальный']], (v) => save({ launchWith: v }))));
  }
  if (state.launchWith === 'onyx') {
    rows.push(row('Сразу заходить на сервер', 'Игра откроется без главного меню.',
      choice('Сразу заходить на сервер', settings.autoJoin, [[true, 'Да'], [false, 'Нет']], (v) => save({ autoJoin: v }))));
    rows.push(row('Лаунчер во время игры', 'Скрытое окно вернётся, когда закроешь игру.',
      choice('Лаунчер во время игры', settings.afterStart, [['hide', 'Скрывать'], ['keep', 'Оставлять']], (v) => save({ afterStart: v }))));
    if (state.account) {
      rows.push(row('Аккаунт', state.account.name, button('Выйти', () => run(async () => update(await onyx.logout())))));
    }
  }
  rows.push(row('Проверить файлы', 'Перекачает повреждённое. Миры и настройки останутся.',
    button('Проверить', repair, !!state.job || state.running.length > 0)));
  rows.push(row('Папка игры', settings.gameRoot,
    button('Открыть', () => run(() => onyx.openFolder(s.id))),
    button('Сменить', () => run(async () => update(await onyx.chooseFolder())))));
  rows.push(row('Java', settings.java || 'Нужная версия ставится сама.',
    ...(settings.java ? [button('Сбросить', () => save({ java: '' }))] : []),
    button('Выбрать свою', () => run(async () => update(await onyx.chooseJava())))));
  rows.push(row('Если что-то сломалось', `Пришли этот файл админу. Версия лаунчера ${state.version}.`,
    button('Открыть журнал', () => run(() => onyx.openLog(s.id)))));
  $('settings-list').replaceChildren(...rows);
}

// ---------- Действия ----------

function notice(text, action, fn) {
  $('notice-text').textContent = text;
  $('notice-action').hidden = !action;
  if (action) { $('notice-action').textContent = action; $('notice-action').onclick = () => { $('notice').hidden = true; fn(); }; }
  $('notice').hidden = false;
}
async function run(fn) {
  $('notice').hidden = true;
  try { return await fn(); } catch (e) {
    if (e.code === 'no-official') notice(e.message, 'Скачать с minecraft.net', () => onyx.openLink('https://www.minecraft.net/download'));
    else if (e.code !== 'cancelled') notice(e.message);
    return null;
  }
}
function update(next) {
  if (!next || !next.launcher) return;
  state = next;
  if (!current || !state.launcher.servers.some((s) => s.id === current)) {
    const last = state.launcher.servers.find((s) => s.id === state.settings.lastServer);
    selectServer((last || state.launcher.servers[0]).id);
  } else render();
}

async function login() {
  $('account').disabled = true;
  $('hint').replaceChildren('Заверши вход в браузере. ', el('button', { className: 'link', textContent: 'Отменить', onclick: () => onyx.loginCancel() }));
  $('play').disabled = true;
  const next = await run(() => onyx.login());
  $('account').disabled = false;
  if (next) update(next); else render();
  return !!next;
}

function movedText(n) {
  return n ? ` Файлов не из сборки: ${n}. Они перенесены в папку disabled.` : '';
}
async function play() {
  if (state.launchWith === 'onyx' && !state.account && !(await login())) return;
  const r = await run(() => onyx.play(current));
  if (r && r.done === 'official') {
    notice(`Профиль «${state.name}» готов. Выбери его в официальном лаунчере и нажми «Играть». Если он уже был открыт, перезапусти его.${movedText(r.moved)}`);
  } else if (r && r.done === 'started' && r.moved) notice(movedText(r.moved).trim());
}
async function repair() {
  show('home');
  const r = await run(() => onyx.repair(current));
  if (r && r.done === 'checked') notice(`Все файлы на месте.${movedText(r.moved)}`);
}

function show(view) {
  document.body.dataset.view = view;
  for (const b of document.querySelectorAll('.tabs button')) {
    if (b.dataset.view === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  for (const v of ['home', 'news', 'settings']) $(`view-${v}`).hidden = v !== view;
  if (view === 'settings') renderSettings();
}

const stageText = (p) => ({
  minecraft: 'Скачиваем Minecraft',
  java: 'Ставим Java',
  loader: `Ставим ${LOADER[p.loader]}`,
  pack: 'Обновляем сборку',
  start: 'Запускаем',
}[p.stage]);

onyx.on('state', (next) => { update(next); if (!state.job) setLight(state.running.includes(current) ? 1 : 0); });
onyx.on('progress', (p) => {
  if (p.serverId !== current) return;
  const percent = Math.floor(p.total * 100);
  $('stage').textContent = stageText(p);
  $('percent').textContent = `${percent}%`;
  $('fill').style.width = `${p.total * 100}%`;
  $('fill').parentElement.setAttribute('aria-valuenow', percent);
  setLight(p.total);
});
onyx.on('crash', ({ serverId, code }) => {
  notice(`Игра закрылась с ошибкой (код ${code}). Причина записана в журнал.`, 'Открыть журнал', () => run(() => onyx.openLog(serverId)));
});

for (const b of document.querySelectorAll('.tabs button')) b.onclick = () => show(b.dataset.view);
$('play').onclick = play;
$('cancel').onclick = () => onyx.cancel();
$('latest').onclick = () => show('news');
$('account').onclick = () => (state.account ? show('settings') : login());
$('notice-close').onclick = () => { $('notice').hidden = true; };
$('win-min').onclick = () => onyx.window('minimize');
$('win-close').onclick = () => onyx.window('close');

run(async () => update(await onyx.refresh()));
setInterval(() => { if (state && !state.job) onyx.refresh().then(update, () => {}); }, 5 * 60 * 1000);
