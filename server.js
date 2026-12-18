'use strict';
// Mon Français – zero-dependency multi-user server.
// Accounts are created only with an invite code (made with `make invite`).
const http = require('http');
const fsp = require('fs').promises;
const path = require('path');
const store = require('./store');

const PORT = +process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const BASE_DICTIONARY = path.join(__dirname, 'dictionary', 'base.csv');
const VERSION = require('./package.json').version; // bumped automatically on every merge to main (.github/workflows/version-bump.yml)
const COOKIE = 'mf_session';
const MAX_BODY = 10 * 1024 * 1024;

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

// MONFR-6: security headers, set in the app rather than at the edge (Cloudflare) so they are
// versioned with the code and survive a domain or proxy move. The CSP keeps 'unsafe-inline'
// for script and style as a deliberate first step: index.html and login.html carry inline
// <script>/<style> blocks; a per-request nonce is the follow-up hardening step. Resources:
// Google Fonts stylesheets (style-src), gstatic fonts (font-src), same-origin icons and the
// airobotika logo (img-src), the silent-WAV data: URI and blob: TTS audio (media-src/data:),
// same-origin fetch() only (connect-src). No iframes, workers or plugins are used.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "media-src 'self' blob: data:",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');
// One year, well past the 15552000 (180 day) floor; no includeSubDomains/preload until every
// subdomain that shares the apex is verified HTTPS-only.
const HSTS = 'max-age=31536000';
// The app never uses camera, microphone, geolocation, payment or USB; deny them outright.
const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()';

function send(res, code, body, headers = {}) {
  res.writeHead(code, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Strict-Transport-Security': HSTS, 'Content-Security-Policy': CSP, 'Permissions-Policy': PERMISSIONS_POLICY, ...headers });
  res.end(body);
}
const json = (res, code, obj, headers) => send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json', ...headers });
const redirect = (res, to) => send(res, 302, '', { Location: to });
const httpError = (status, error) => Object.assign(new Error(error), { status, expose: true });

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
// MONFR-6: in production the session cookie is always Secure (the Dockerfile sets
// NODE_ENV=production; COOKIE_SECURE=1 forces it anywhere). The forwarded-proto check stays
// only so a local plain-http dev run can still log in.
const isProduction = process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === '1';
const isHttps = req => isProduction || req.headers['x-forwarded-proto'] === 'https';
function sessionCookie(req, token, maxAgeDays) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.round(maxAgeDays * 86400)}${isHttps(req) ? '; Secure' : ''}`;
}
async function currentUser(req) {
  const s = await store.getSession(cookies(req)[COOKIE]);
  return s ? s.username : null;
}

async function readBody(req) {
  // Requiring JSON forces a CORS preflight for cross-site requests (CSRF protection on top of SameSite).
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw httpError(415, 'expected application/json');
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > MAX_BODY) throw httpError(413, 'too large'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw httpError(400, 'invalid json'); }
}

// Brute-force protection for login/register: max 10 failed attempts per 15 minutes per IP.
const attempts = new Map();
async function limited(req, fn) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const now = Date.now(); let a = attempts.get(ip);
  if (!a || a.reset < now) { a = { n: 0, reset: now + 15 * 60e3 }; attempts.set(ip, a); }
  if (a.n >= 10) throw httpError(429, 'too_many_attempts');
  try { return await fn(); } catch (e) { if (e.status && e.status < 500) a.n++; throw e; }
}
setInterval(() => { const now = Date.now(); for (const [k, v] of attempts) if (v.reset < now) attempts.delete(k); }, 60e3).unref();

async function userInvites(u) {
  const list = await store.listUserInvites(u);
  return {
    limit: store.USER_INVITE_LIMIT,
    remaining: Math.max(0, store.USER_INVITE_LIMIT - list.filter(store.countsTowardLimit).length),
    invites: list.map(i => ({
      code: i.code, note: i.note, createdAt: i.createdAt, expiresAt: i.expiresAt, usedBy: i.usedBy, usedAt: i.usedAt,
      status: i.usedBy ? 'used' : store.inviteUsable(i) ? 'open' : 'expired',
    })),
  };
}

/* ---------- server TTS (optional) ----------
   Proxies to the Piper service (github.com/airobotika/tts). A user can use it when they have their own token
   (set in Settings or with `make tts NAME=… TOKEN=…`) or when the admin turned on the shared TTS_TOKEN for them
   (`make tts NAME=… ON=1`). Tokens stay on the server; the browser only gets audio. */
const TTS_URL = (process.env.TTS_URL || 'https://tts.airobotika.com').replace(/\/+$/, '');
const TTS_TOKEN = process.env.TTS_TOKEN || '';
// Cloudflare Access service-token headers. Required once the Access policy in front of
// tts.airobotika.com demands a service token instead of bypassing everyone. Sent only when both
// are set, so a direct/LAN TTS_URL keeps working without them.
const CF_ACCESS_CLIENT_ID = process.env.CF_ACCESS_CLIENT_ID || '';
const CF_ACCESS_CLIENT_SECRET = process.env.CF_ACCESS_CLIENT_SECRET || '';
const cfAccessHeaders = () => (CF_ACCESS_CLIENT_ID && CF_ACCESS_CLIENT_SECRET)
  ? { 'CF-Access-Client-Id': CF_ACCESS_CLIENT_ID, 'CF-Access-Client-Secret': CF_ACCESS_CLIENT_SECRET }
  : {};
const TTS_MAX_TEXT = 300;
const ttsTokenOf = acc => (acc && acc.tts && (acc.tts.token || (acc.tts.enabled && TTS_TOKEN))) || '';
const voiceCache = new Map(); // token -> { at, voices }
async function ttsVoices(token, { fresh = false } = {}) {
  const c = voiceCache.get(token);
  if (!fresh && c && Date.now() - c.at < 10 * 60e3) return c.voices;
  const r = await fetch(`${TTS_URL}/voices?lang=fr`, { headers: { Authorization: `Bearer ${token}`, ...cfAccessHeaders() }, redirect: 'manual', signal: AbortSignal.timeout(8000) });
  if (r.status === 401 || r.status === 403) throw httpError(400, 'invalid_token');
  if (!r.ok) throw httpError(502, 'tts_unavailable');
  const d = await r.json().catch(() => { throw httpError(502, 'tts_unavailable'); });
  const details = Array.isArray(d.details) ? d.details : (d.voices || []).map(n => ({ id: String(n).replace(/\.onnx$/, ''), lang: '', gender: '', label: String(n) }));
  // Every French voice the service has, whichever engine makes it (Piper: fr_FR, OmniVoice: plain fr).
  // Exactly fr or fr_XX: frr (Frisian) and the like are other languages.
  const french = v => /^fr([_-]|$)/i.test(v.lang || '') || (!v.lang && /^fr[_-]/i.test(v.id));
  const voices = details.filter(french).map(v => ({
    id: String(v.id), lang: /^fr$/i.test(v.lang || '') ? 'fr-FR' : String(v.lang || '').replace('_', '-'), gender: v.gender === 'f' || v.gender === 'm' ? v.gender : '', label: String(v.label || v.id),
  }));
  voiceCache.set(token, { at: Date.now(), voices });
  return voices;
}
const ttsUse = new Map(); // username -> { n, reset }: max 600 syntheses per 10 minutes
function ttsLimited(u) {
  const now = Date.now(); let a = ttsUse.get(u);
  if (!a || a.reset < now) { a = { n: 0, reset: now + 10 * 60e3 }; ttsUse.set(u, a); }
  if (++a.n > 600) throw httpError(429, 'too_many_requests');
}
setInterval(() => { const now = Date.now(); for (const [k, v] of ttsUse) if (v.reset < now) ttsUse.delete(k); }, 60e3).unref();

let registering = Promise.resolve(); // serialize registrations so an invite can't be used twice

const api = {
  async 'POST /api/login'(req, res) {
    const { username, password } = await readBody(req);
    const user = await limited(req, async () => {
      const user = await store.getUser(username);
      if (!user || !(await store.verifyPassword(password || '', user.hash))) throw httpError(401, 'bad_credentials');
      return user;
    });
    const token = await store.createSession(user.username);
    json(res, 200, { ok: true, username: user.username }, { 'Set-Cookie': sessionCookie(req, token, 365) });
  },

  async 'POST /api/register'(req, res) {
    const { invite, username, password } = await readBody(req);
    const u = store.normUser(username);
    const run = async () => {
      const inv = await store.getInvite(invite);
      if (!store.inviteUsable(inv)) throw httpError(400, 'bad_invite');
      if (!store.validUsername(u)) throw httpError(400, 'bad_username');
      if (String(password || '').length < store.MIN_PASSWORD) throw httpError(400, 'short_password');
      try { await store.createUser(u, password, inv.code); }
      catch (e) { if (e.message === 'username taken') throw httpError(409, 'username_taken'); throw e; }
      await store.markInviteUsed(inv.code, u);
    };
    const p = registering.then(run, run); registering = p.catch(() => {});
    await limited(req, () => p);
    const token = await store.createSession(u);
    json(res, 200, { ok: true, username: u }, { 'Set-Cookie': sessionCookie(req, token, 365) });
  },

  async 'GET /api/invite'(req, res, url) {
    json(res, 200, { valid: store.inviteUsable(await store.getInvite(url.searchParams.get('code'))) });
  },

  async 'POST /api/logout'(req, res) {
    const t = cookies(req)[COOKIE];
    if (t) await store.deleteSession(t);
    json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
  },

  async 'GET /api/me'(req, res) {
    const u = await currentUser(req);
    u ? json(res, 200, { username: u }) : json(res, 401, { error: 'unauthenticated' });
  },

  async 'GET /api/state'(req, res) {
    const u = await currentUser(req);
    if (!u) return json(res, 401, { error: 'unauthenticated' });
    const doc = await store.readState(u);
    doc ? json(res, 200, doc) : send(res, 204);
  },

  // Invites a logged-in user made from the app (limited to store.USER_INVITE_LIMIT).
  async 'GET /api/invites'(req, res) {
    const u = await currentUser(req);
    if (!u) return json(res, 401, { error: 'unauthenticated' });
    json(res, 200, await userInvites(u));
  },

  async 'POST /api/invites'(req, res) {
    const u = await currentUser(req);
    if (!u) return json(res, 401, { error: 'unauthenticated' });
    const { note } = await readBody(req);
    try { await store.createUserInvite(u, note); }
    catch (e) { if (e.message === 'invite limit reached') throw httpError(403, 'invite_limit'); throw e; }
    json(res, 200, await userInvites(u));
  },

  async 'POST /api/invites/revoke'(req, res) {
    const u = await currentUser(req);
    if (!u) return json(res, 401, { error: 'unauthenticated' });
    const { code } = await readBody(req);
    try { await store.revokeUserInvite(u, code); }
    catch (e) { if (/no such|already used/.test(e.message)) throw httpError(400, 'cannot_revoke'); throw e; }
    json(res, 200, await userInvites(u));
  },

  // Shared base dictionary, the same for every user (dictionary/base.csv, read per request so edits need no restart).
  async 'GET /api/dictionary'(req, res) {
    if (!(await currentUser(req))) return json(res, 401, { error: 'unauthenticated' });
    send(res, 200, await fsp.readFile(BASE_DICTIONARY), { 'Content-Type': 'text/csv; charset=utf-8' });
  },

  async 'GET /api/tts/status'(req, res) {
    const u = await currentUser(req);
    if (!u) return json(res, 401, { error: 'unauthenticated' });
    const acc = await store.getUser(u);
    const token = ttsTokenOf(acc), own = !!(acc && acc.tts && acc.tts.token);
    if (!token) return json(res, 200, { available: false, own: false, voices: [] });
    try { const voices = await ttsVoices(token); json(res, 200, { available: voices.length > 0, own, voices }); }
    catch (e) { json(res, 200, { available: false, own, voices: [], error: e.expose ? e.message : 'tts_unavailable' }); }
  },

  // GET so the browser can cache the audio (same text + voice + speed = same file).
  async 'GET /api/tts'(req, res, url) {
    const u = await currentUser(req);
    if (!u) return json(res, 401, { error: 'unauthenticated' });
    const token = ttsTokenOf(await store.getUser(u));
    if (!token) return json(res, 403, { error: 'tts_not_enabled' });
    const text = String(url.searchParams.get('text') || '').trim();
    if (!text || text.length > TTS_MAX_TEXT) throw httpError(400, 'bad_text');
    const rate = Math.min(1.5, Math.max(0.4, +url.searchParams.get('rate') || 1));
    ttsLimited(u);
    const r = await fetch(`${TTS_URL}/synthesize`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(90000), // an OmniVoice voice loads its model on the first request after a pause
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...cfAccessHeaders() },
      body: JSON.stringify({ text, voice: String(url.searchParams.get('voice') || ''), rate }),
    }).catch(() => { throw httpError(502, 'tts_unavailable'); });
    if (!r.ok) throw httpError(r.status === 401 || r.status === 403 ? 403 : 502, r.status === 401 || r.status === 403 ? 'invalid_token' : 'tts_failed');
    send(res, 200, Buffer.from(await r.arrayBuffer()), { 'Content-Type': r.headers.get('content-type') || 'audio/wav', 'Cache-Control': 'private, max-age=2592000' });
  },

  // The user's own TTS token (checked against the TTS service first). Empty token removes it.
  async 'POST /api/tts/token'(req, res) {
    const u = await currentUser(req);
    if (!u) return json(res, 401, { error: 'unauthenticated' });
    const token = String((await readBody(req)).token || '').trim();
    if (token.length > 200 || /\s/.test(token)) throw httpError(400, 'invalid_token');
    if (token) await ttsVoices(token, { fresh: true });
    await store.setTts(u, { token });
    json(res, 200, { ok: true });
  },

  async 'PUT /api/state'(req, res) {
    const u = await currentUser(req);
    if (!u) return json(res, 401, { error: 'unauthenticated' });
    const doc = await readBody(req);
    if (typeof doc.json !== 'string' || typeof doc.updatedAt !== 'number') throw httpError(400, 'expected {json, updatedAt}');
    try { JSON.parse(doc.json); } catch { throw httpError(400, 'invalid state json'); }
    const cur = await store.readState(u);
    if (cur && cur.updatedAt > doc.updatedAt) return json(res, 409, cur); // never overwrite newer data with older
    await store.writeState(u, { json: doc.json, updatedAt: doc.updatedAt, savedAt: Date.now() });
    json(res, 200, { ok: true, updatedAt: doc.updatedAt });
  },
};

const escAttr = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

async function page(res, file, inject) {
  let html = (await fsp.readFile(path.join(PUBLIC_DIR, file), 'utf8')).replaceAll('__APP_VERSION__', VERSION);
  if (inject) html = html.replace('<head>', `<head>\n${inject}`);
  send(res, 200, html, { 'Content-Type': TYPES['.html'], 'X-Frame-Options': 'SAMEORIGIN' });
}

async function serveStatic(res, pathname) {
  const file = path.normalize(path.join(PUBLIC_DIR, decodeURIComponent(pathname)));
  if (!file.startsWith(PUBLIC_DIR + path.sep) || file.endsWith('.html')) return send(res, 404, 'Not found');
  try { send(res, 200, await fsp.readFile(file), { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'public, max-age=3600' }); }
  catch { send(res, 404, 'Not found'); }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const { pathname } = url;
  try {
    if (pathname === '/health') return json(res, 200, { ok: true, version: VERSION });
    const handler = api[`${req.method} ${pathname}`];
    if (handler) return await handler(req, res, url);
    if (pathname.startsWith('/api/')) return json(res, 404, { error: 'not found' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');

    if (pathname === '/' || pathname === '/index.html') {
      const u = await currentUser(req);
      if (!u) return redirect(res, '/login');
      return page(res, 'index.html', `<meta name="mf-user" content="${escAttr(u)}">`);
    }
    if (pathname === '/login' || pathname === '/register') {
      if (await currentUser(req)) return redirect(res, '/');
      return page(res, 'login.html');
    }
    return serveStatic(res, pathname);
  } catch (e) {
    if (!e.expose) console.error(e);
    if (!res.headersSent) json(res, e.status || 500, { error: e.expose ? e.message : 'server_error' });
  }
});

server.listen(PORT, () => console.log(`Mon Français v${VERSION} on :${PORT}, data in ${store.DATA_DIR}`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => store.pendingWrites().then(() => process.exit(0))));
