'use strict';
// Вход через Microsoft. Пароль вводится в браузере игрока, лаунчер его не видит.
const http = require('http');
const crypto = require('crypto');

const URLS = {
  authority: 'https://login.microsoftonline.com/consumers/oauth2/v2.0',
  xbl: 'https://user.auth.xboxlive.com/user/authenticate',
  xsts: 'https://xsts.auth.xboxlive.com/xsts/authorize',
  minecraft: 'https://api.minecraftservices.com',
};
const SCOPE = 'XboxLive.signin offline_access';

const XSTS_ERRORS = {
  2148916233: 'У этого аккаунта Microsoft нет профиля Xbox. Зайди один раз на minecraft.net и попробуй снова.',
  2148916235: 'Xbox Live недоступен в стране этого аккаунта.',
  2148916236: 'Нужно подтвердить возраст на xbox.com.',
  2148916237: 'Нужно подтвердить возраст на xbox.com.',
  2148916238: 'Это детский аккаунт. Взрослый должен добавить его в семью Microsoft.',
};

class AuthError extends Error {
  constructor(message, code) { super(message); this.name = 'AuthError'; this.code = code; }
}

async function call(url, options, signal) {
  let res;
  try { res = await fetch(url, { ...options, signal: AbortSignal.any([signal, AbortSignal.timeout(20000)].filter(Boolean)) }); }
  catch (e) { throw new AuthError(`Нет связи с ${new URL(url).host}`, 'network'); }
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}
const postJson = (url, data, signal) => call(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  body: JSON.stringify(data),
}, signal);

const page = (text) => `<!doctype html><html lang="ru"><meta charset="utf-8"><title>Оникс</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#131012;color:#efe7dc;font:20px system-ui">${text}</body></html>`;

/** Открывает браузер и ждёт возврата на http://localhost:порт. */
function requestCode({ clientId, openBrowser, signal }) {
  return new Promise((resolve, reject) => {
    const state = crypto.randomBytes(16).toString('hex');
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    let redirect = '';
    const finish = (fn, value) => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      server.close();
      server.closeAllConnections();
      fn(value);
    };
    const onAbort = () => finish(reject, new AuthError('Вход отменён', 'cancelled'));
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname !== '/' || url.searchParams.get('state') !== state) { res.writeHead(404).end(); return; }
      const code = url.searchParams.get('code');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
      res.end(page(code ? 'Готово. Можно вернуться в лаунчер.' : 'Вход не завершён. Вернись в лаунчер.'), () => {
        if (code) finish(resolve, { code, verifier, redirect });
        else finish(reject, new AuthError('Вход отменён', 'cancelled'));
      });
    });
    const timer = setTimeout(() => finish(reject, new AuthError('Время на вход вышло. Попробуй ещё раз.', 'timeout')), 5 * 60 * 1000);
    server.on('error', (e) => finish(reject, new AuthError(`Не удалось начать вход: ${e.message}`, 'local')));
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    server.listen(0, 'localhost', () => {
      redirect = `http://localhost:${server.address().port}`;
      const q = new URLSearchParams({
        client_id: clientId, response_type: 'code', redirect_uri: redirect, scope: SCOPE, state,
        code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
      });
      Promise.resolve(openBrowser(`${URLS.authority}/authorize?${q}`)).catch((e) => finish(reject, e));
    });
  });
}

async function token(params, signal) {
  const { ok, status, body } = await call(`${URLS.authority}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  }, signal);
  if (ok) return body;
  if (status === 400 && body.error === 'invalid_grant') throw new AuthError('Вход устарел. Войди ещё раз.', 'expired');
  throw new AuthError(`Microsoft не принял вход: ${body.error || status}`, 'microsoft');
}

/** Токен Microsoft -> Xbox Live -> XSTS -> Minecraft. */
async function minecraftSession(ms, signal) {
  const xbl = await postJson(URLS.xbl, {
    Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${ms.access_token}` },
    RelyingParty: 'http://auth.xboxlive.com', TokenType: 'JWT',
  }, signal);
  if (!xbl.ok) throw new AuthError('Xbox Live не ответил. Попробуй позже.', 'xbox');

  const xsts = await postJson(URLS.xsts, {
    Properties: { SandboxId: 'RETAIL', UserTokens: [xbl.body.Token] },
    RelyingParty: 'rp://api.minecraftservices.com/', TokenType: 'JWT',
  }, signal);
  if (!xsts.ok) throw new AuthError(XSTS_ERRORS[xsts.body.XErr] || 'Xbox Live отклонил вход.', 'xbox');

  const uhs = xsts.body.DisplayClaims.xui[0].uhs;
  const mc = await postJson(`${URLS.minecraft}/authentication/login_with_xbox`,
    { identityToken: `XBL3.0 x=${uhs};${xsts.body.Token}` }, signal);
  if (mc.status === 403) throw new AuthError('Mojang ещё не одобрил приложение лаунчера. Пока можно играть через официальный лаунчер.', 'app-not-approved');
  if (mc.status === 429) throw new AuthError('Слишком много попыток входа. Подожди пару минут.', 'rate');
  if (!mc.ok) throw new AuthError('Сервер Minecraft не принял вход. Попробуй позже.', 'minecraft');

  const profile = await call(`${URLS.minecraft}/minecraft/profile`, {
    headers: { Authorization: `Bearer ${mc.body.access_token}` },
  }, signal);
  if (profile.status === 404) throw new AuthError('На этом аккаунте нет Minecraft: Java Edition.', 'no-game');
  if (!profile.ok) throw new AuthError('Не удалось получить профиль Minecraft.', 'minecraft');

  return {
    name: profile.body.name,
    uuid: profile.body.id,
    accessToken: mc.body.access_token,
    expiresAt: Date.now() + (mc.body.expires_in || 3600) * 1000,
    refreshToken: ms.refresh_token,
    skin: activeSkin(profile.body),
  };
}

function activeSkin(profile) {
  const s = (profile.skins || []).find((x) => x.state === 'ACTIVE');
  return s ? { url: String(s.url).replace(/^http:/, 'https:'), variant: s.variant === 'SLIM' ? 'slim' : 'classic' } : null;
}

// ---------- Скин ----------

function skinResult(r) {
  if (r.ok) return activeSkin(r.body);
  if (r.status === 429) throw new AuthError('Скин меняли слишком часто. Подожди пару минут.', 'rate');
  if (r.status === 400) throw new AuthError('Minecraft не принял этот файл. Нужен PNG 64×64.', 'bad-skin');
  throw new AuthError('Не удалось сменить скин. Попробуй позже.', 'minecraft');
}

async function wearSkin(session, png, variant) {
  const form = new FormData();
  form.set('variant', variant);
  form.set('file', new Blob([png], { type: 'image/png' }), 'skin.png');
  return skinResult(await call(`${URLS.minecraft}/minecraft/profile/skins`, {
    method: 'POST', headers: { Authorization: `Bearer ${session.accessToken}` }, body: form,
  }));
}

async function resetSkin(session) {
  return skinResult(await call(`${URLS.minecraft}/minecraft/profile/skins/active`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${session.accessToken}` },
  }));
}

// ---------- Офлайн ----------

const validName = (n) => typeof n === 'string' && /^[A-Za-z0-9_]{3,16}$/.test(n);

/** Тот же UUID, который даёт игроку сервер с online-mode=false. */
function offlineSession(name) {
  const h = crypto.createHash('md5').update(`OfflinePlayer:${name}`).digest();
  h[6] = (h[6] & 0x0f) | 0x30;
  h[8] = (h[8] & 0x3f) | 0x80;
  return { name, uuid: h.toString('hex'), accessToken: '0', offline: true };
}

async function login({ clientId, openBrowser, signal }) {
  const { code, verifier, redirect } = await requestCode({ clientId, openBrowser, signal });
  const ms = await token({
    client_id: clientId, grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect, scope: SCOPE,
  }, signal);
  return minecraftSession(ms, signal);
}

/** Возвращает действующую сессию, при необходимости обновляет её. */
async function refresh(session, { clientId, signal }) {
  if (session.expiresAt - Date.now() > 10 * 60 * 1000) return session;
  const ms = await token({ client_id: clientId, grant_type: 'refresh_token', refresh_token: session.refreshToken, scope: SCOPE }, signal);
  return minecraftSession({ refresh_token: session.refreshToken, ...ms }, signal);
}

module.exports = { login, refresh, AuthError, requestCode, wearSkin, resetSkin, offlineSession, validName, URLS };
