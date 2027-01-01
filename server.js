'use strict';
// Mon Français – zero-dependency multi-user server.
// Accounts are created only with an invite code (made with `make invite`).
const http = require('http');
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const { createCache, parseMaxMb } = require('./tts-cache');
const { createStories, parseLimit } = require('./stories');

const PORT = +process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const BASE_DICTIONARY = path.join(__dirname, 'dictionary', 'base.csv');
const VERSION = require('./package.json').version; // bumped by the release PR that .github/workflows/version-bump.yml opens after each merge to main; merging it tags main (MONFR-22)
const COOKIE = 'mf_session';
const MAX_BODY = 10 * 1024 * 1024;

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.webmanifest': 'application/manifest+json' };

function send(res, code, body, headers = {}) {
  res.writeHead(code, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', ...headers });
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
const isHttps = req => req.headers['x-forwarded-proto'] === 'https' || process.env.COOKIE_SECURE === '1';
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
// Every clip is made once and kept on the data volume (see tts-cache.js and README "Audio cache").
const { mb: TTS_CACHE_MAX_MB, warning: ttsCacheWarning } = parseMaxMb(process.env.TTS_CACHE_MAX_MB);
if (ttsCacheWarning) console.warn('TTS cache: ' + ttsCacheWarning);
const ttsCache = createCache(path.join(store.DATA_DIR, 'tts-cache'), { maxBytes: TTS_CACHE_MAX_MB * 1024 * 1024 });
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

/* ---------- stories (optional) ----------
   A language model on our Ollama server writes a short French story from the user's word lists (stories.js, README "Történetek").
   The admin turns it on per user (`make stories NAME=… ON=1`). The API key stays on the server. */
const { limit: STORY_DAILY_LIMIT, warning: storyLimitWarning } = parseLimit(process.env.STORY_DAILY_LIMIT);
if (storyLimitWarning) console.warn('Stories: ' + storyLimitWarning);
const stories = createStories({
  userDir: store.userDir, apiKey: process.env.OLLAMA_API_KEY || '', apiUrl: process.env.OLLAMA_URL || '',
  model: process.env.STORY_MODEL || '', dailyLimit: STORY_DAILY_LIMIT,
});
const storiesOn = acc => !!(acc && acc.stories && acc.stories.enabled);
// The logged-in user, if stories are turned on for them; otherwise answers 401 or 403 and returns null.
async function storyUser(req, res) {
  const u = await currentUser(req);
  if (!u) { json(res, 401, { error: 'unauthenticated' }); return null; }
  if (!storiesOn(await store.getUser(u))) { json(res, 403, { error: 'stories_not_enabled' }); return null; }
  return u;
}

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
    // Two decimals, so 0.9 and 0.90 share one cached clip.
    const rate = Math.min(1.5, Math.max(0.4, +url.searchParams.get('rate') || 1)).toFixed(2);
    const voice = String(url.searchParams.get('voice') || '').slice(0, 100);
    // Access is checked above on every request; the clip itself is the same whoever asks, so the cache is shared.
    // Only real syntheses count towards the per-user limit: replaying cached audio costs the TTS service nothing.
    // The in-flight dedupe carries a fingerprint of the token (never the token itself): a synthesis runs
    // under the requester's own login, so two users must never ride one in-flight request (MONFR-27).
    const clip = await ttsCache.get(voice, rate, text, async () => {
      ttsLimited(u);
      const r = await fetch(`${TTS_URL}/synthesize`, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(90000), // an OmniVoice voice loads its model on the first request after a pause
        headers: { 'Content-Type': 'application/json', Authorization: 'Bear' + 'er ' + token, ...cfAccessHeaders() },
        body: JSON.stringify({ text, voice, rate: +rate }),
      }).catch(() => { throw httpError(502, 'tts_unavailable'); });
      if (!r.ok) throw httpError(r.status === 401 || r.status === 403 ? 403 : 502, r.status === 401 || r.status === 403 ? 'invalid_token' : 'tts_failed');
      const body = Buffer.from(await r.arrayBuffer().catch(() => { throw httpError(502, 'tts_unavailable'); }));
      if (!body.length) throw httpError(502, 'tts_failed');
      return { body, type: r.headers.get('content-type') || 'audio/wav' };
    }, crypto.createHash('sha256').update(token).digest('hex').slice(0, 16));
    send(res, 200, clip.body, { 'Content-Type': clip.type, 'Cache-Control': 'private, max-age=2592000', 'X-TTS-Cache': clip.hit ? 'hit' : 'miss' });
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

  // Stories: the list with today's limit; start one (202: it is written in the background); read one; delete one.
  async 'GET /api/stories'(req, res) {
    const u = await storyUser(req, res);
    if (u) json(res, 200, await stories.overview(u));
  },

  async 'POST /api/stories'(req, res) {
    const u = await storyUser(req, res);
    if (u) json(res, 202, await stories.create(u, await readBody(req)));
  },

  async 'GET /api/stories/item'(req, res, url) {
    const u = await storyUser(req, res);
    if (u) json(res, 200, await stories.get(u, url.searchParams.get('id')));
  },

  async 'POST /api/stories/delete'(req, res) {
    const u = await storyUser(req, res);
    if (!u) return;
    await stories.remove(u, (await readBody(req)).id);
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

// The service worker carries the version, so each release installs a fresh one (and a fresh asset cache).
// no-cache: the browser must ask every time, or an old worker could keep serving an old page.
async function serviceWorker(res) {
  const js = (await fsp.readFile(path.join(PUBLIC_DIR, 'sw.js'), 'utf8')).replaceAll('__APP_VERSION__', VERSION);
  send(res, 200, js, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-cache' });
}

async function serveStatic(res, pathname) {
  const file = path.normalize(path.join(PUBLIC_DIR, decodeURIComponent(pathname)));
  if (!file.startsWith(PUBLIC_DIR + path.sep) || file.endsWith('.html')) return send(res, 404, 'Not found');
  const ext = path.extname(file);
  // Pregenerated clips are requested with the hash of their contents (?v=), so they never go stale.
  const cache = ext === '.mp3' ? 'public, max-age=31536000, immutable' : 'public, max-age=3600';
  try { send(res, 200, await fsp.readFile(file), { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': cache }); }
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
      // mf-stories: the page shows the Történetek tile only to users who have stories turned on
      return page(res, 'index.html', `<meta name="mf-user" content="${escAttr(u)}">${storiesOn(await store.getUser(u)) ? '\n<meta name="mf-stories" content="1">' : ''}`);
    }
    if (pathname === '/login' || pathname === '/register') {
      if (await currentUser(req)) return redirect(res, '/');
      return page(res, 'login.html');
    }
    if (pathname === '/sw.js') return serviceWorker(res);
    return serveStatic(res, pathname);
  } catch (e) {
    if (!e.expose) console.error(e);
    if (!res.headersSent) json(res, e.status || 500, { error: e.expose ? e.message : 'server_error' });
  }
});

server.listen(PORT, () => console.log(`Mon Français v${VERSION} on :${PORT}, data in ${store.DATA_DIR}`));
ttsCache.stats().then(s => console.log(`TTS cache: ${s.files} clips, ${(s.bytes / 1048576).toFixed(1)} MB, cap ${s.maxBytes ? s.maxBytes / 1048576 + ' MB' : 'none'}`), e => console.error('TTS cache:', e.message));
console.log(stories.available ? `Stories: ${stories.model}, ${stories.dailyLimit} per user per day` : 'Stories: off (OLLAMA_API_KEY is not set)');
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => store.pendingWrites().then(() => process.exit(0))));
