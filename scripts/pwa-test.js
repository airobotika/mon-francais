'use strict';
// MONFR-17: installable app + offline. No browser needed: checks the manifest and icons, the server's
// /sw.js, and runs public/sw.js against fake caches/fetch to prove the offline rules.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'public');
let n = 0;
const ok = msg => { n++; console.log('ok  ' + msg); };

/* ---------- manifest and icons ---------- */
function pngSize(file) {
  const b = fs.readFileSync(file);
  assert.strictEqual(b.toString('latin1', 1, 4), 'PNG', `${file} is not a PNG`);
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
}
const manifest = JSON.parse(fs.readFileSync(path.join(PUB, 'manifest.webmanifest'), 'utf8'));
for (const k of ['name', 'short_name', 'start_url', 'display', 'icons']) assert.ok(manifest[k], `manifest lacks ${k}`);
assert.ok(['standalone', 'fullscreen', 'minimal-ui'].includes(manifest.display));
for (const icon of manifest.icons.filter(i => i.type === 'image/png')) {
  assert.strictEqual(pngSize(path.join(PUB, icon.src)), icon.sizes, `${icon.src} size`);
}
const sizes = manifest.icons.map(i => i.sizes);
assert.ok(sizes.includes('192x192') && sizes.includes('512x512'), 'install needs 192 and 512 icons');
ok('manifest has what browsers need to offer install; icon files match their declared sizes');

for (const page of ['index.html', 'login.html']) {
  const html = fs.readFileSync(path.join(PUB, page), 'utf8');
  assert.ok(html.includes('<link rel="manifest" href="/manifest.webmanifest">'), `${page} links the manifest`);
  assert.ok(html.includes("navigator.serviceWorker.register('/sw.js')"), `${page} registers the service worker`);
  assert.ok(html.includes('name="viewport" content="width=device-width, initial-scale=1"'), `${page} has a phone viewport`);
}
assert.ok(fs.readFileSync(path.join(PUB, 'index.html'), 'utf8').includes("caches.delete('mf-pages')"), 'logout forgets the cached page');
ok('both pages link the manifest, register the worker and set a phone viewport; logout clears the page cache');

/* ---------- service worker rules, against fakes ---------- */
const ORIGIN = 'https://monfrancais.example';
class FakeResponse {
  constructor(body, { status = 200, type = 'basic', redirected = false } = {}) { Object.assign(this, { body, status, type, redirected }); }
  get ok() { return this.status >= 200 && this.status < 300; }
  clone() { return new FakeResponse(this.body, this); }
}
class FakeRequest {
  constructor(url, init = {}) { this.url = new URL(url, ORIGIN).href; this.method = init.method || 'GET'; this.mode = init.mode || 'cors'; }
}
const keyOf = r => new URL(typeof r === 'string' ? r : r.url, ORIGIN).href;

function loadWorker(network) {
  const stores = new Map();
  const open = name => { if (!stores.has(name)) stores.set(name, new Map()); const m = stores.get(name); return {
    put: async (r, res) => { m.set(keyOf(r), res); },
    match: async r => m.get(keyOf(r)),
    delete: async r => m.delete(keyOf(r)),
    add: async r => { const res = await network(r); if (!res.ok) throw new Error('bad'); m.set(keyOf(r), res); },
  }; };
  const caches = {
    open: async name => open(name),
    keys: async () => [...stores.keys()],
    delete: async name => stores.delete(name),
    match: async (r, { cacheName }) => stores.has(cacheName) ? stores.get(cacheName).get(keyOf(r)) : undefined,
  };
  const listeners = {};
  const self = { location: { origin: ORIGIN }, addEventListener: (t, fn) => { listeners[t] = fn; }, skipWaiting: async () => {}, clients: { claim: async () => {} } };
  const code = fs.readFileSync(path.join(PUB, 'sw.js'), 'utf8').replaceAll('__APP_VERSION__', '9.9.9');
  vm.runInNewContext(code, { self, caches, fetch: r => network(r), Request: FakeRequest, Response: FakeResponse, URL, Promise, setTimeout, clearTimeout, Error });
  const dispatch = async (type, extra = {}) => {
    let waited = Promise.resolve(), responded;
    listeners[type]({ ...extra, waitUntil: p => { waited = p; }, respondWith: p => { responded = p; } });
    await waited;
    return responded;
  };
  return { stores, dispatch, fetch: req => dispatch('fetch', { request: req }) };
}
const nav = p => new FakeRequest(p, { mode: 'navigate' });

(async () => {
  let online = true, slow = false;
  const seen = [];
  const network = async r => {
    const u = new URL(keyOf(r));
    seen.push(u.pathname + u.search);
    if (!online) throw new TypeError('Failed to fetch');
    if (slow) await new Promise(res => setTimeout(res, 4500));
    if (u.pathname === '/') return new FakeResponse('<app for anna>');
    return new FakeResponse('file ' + u.pathname);
  };
  const sw = loadWorker(network);

  await sw.dispatch('install');
  assert.ok(sw.stores.get('mf-static-9.9.9').has(`${ORIGIN}/twisters.js?v=9.9.9`), 'versioned script precached');
  for (const f of ['numbers.js', 'audio/numbers/manifest.js']) assert.ok(sw.stores.get('mf-static-9.9.9').has(`${ORIGIN}/${f}?v=9.9.9`), `${f} precached`);
  assert.ok(sw.stores.get('mf-static-9.9.9').has(`${ORIGIN}/icon-192.png`));
  sw.stores.set('mf-static-1.0.0', new Map()); sw.stores.set('other-app', new Map());
  await sw.dispatch('activate');
  assert.ok(!sw.stores.has('mf-static-1.0.0') && sw.stores.has('other-app'), 'old release cache removed, foreign caches kept');
  ok('install precaches the shell; activate removes only our caches from older releases');

  assert.strictEqual(await sw.fetch(new FakeRequest('/api/state')), undefined);
  assert.strictEqual(await sw.fetch(new FakeRequest('/api/dictionary')), undefined);
  assert.strictEqual(await sw.fetch(new FakeRequest('/api/state', { method: 'PUT' })), undefined);
  assert.strictEqual(await sw.fetch(new FakeRequest('https://fonts.googleapis.com/css2?family=Nunito')), undefined);
  assert.strictEqual(await sw.fetch(new FakeRequest('/sw.js')), undefined);
  ok('API calls, writes, other sites and the worker itself are never answered from cache');

  assert.strictEqual((await sw.fetch(nav('/'))).body, '<app for anna>');
  online = false;
  assert.strictEqual((await sw.fetch(nav('/'))).body, '<app for anna>', 'offline: last good page');
  assert.strictEqual((await sw.fetch(new FakeRequest('/icon-512.png'))).body, 'file /icon-512.png', 'offline: precached icon');
  const loginOffline = await sw.fetch(nav('/login'));
  assert.strictEqual(loginOffline.status, 503);
  assert.ok(/Nincs internetkapcsolat/.test(loginOffline.body), 'Hungarian offline message');
  ok('offline: the app page opens from the last good copy; other pages show a Hungarian offline notice');

  online = true; slow = true;
  const t0 = Date.now();
  assert.strictEqual((await sw.fetch(nav('/'))).body, '<app for anna>');
  assert.ok(Date.now() - t0 < 4400, 'weak signal: cached page within the timeout');
  slow = false;
  ok('weak signal: the cached page is shown after 4 s instead of a blank screen');

  // Session gone: the server redirects "/" to /login. The cached page must be forgotten.
  const redirecting = async r => new URL(keyOf(r)).pathname === '/' ? new FakeResponse('', { status: 0, type: 'opaqueredirect' }) : network(r);
  const sw2 = loadWorker(redirecting);
  sw2.stores.set('mf-pages', new Map([[`${ORIGIN}/`, new FakeResponse('<app for anna>')]]));
  assert.strictEqual((await sw2.fetch(nav('/'))).type, 'opaqueredirect', 'redirect passed to the browser');
  assert.ok(!sw2.stores.get('mf-pages').has(`${ORIGIN}/`), 'cached page dropped on logout redirect');
  ok('when the server says "log in", the cached app page is dropped (shared family phones)');

  const sw3 = loadWorker(async () => { throw new TypeError('offline'); });
  const first = await sw3.fetch(nav('/'));
  assert.strictEqual(first.status, 503);
  ok('first visit while offline: a clear Hungarian notice, not a browser error page');

  /* ---------- the real server serves /sw.js correctly ---------- */
  const PORT = 3990 + Math.floor(Math.random() * 5);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-pwa-'));
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir }, stdio: 'ignore' });
  try {
    const base = `http://127.0.0.1:${PORT}`;
    for (let i = 0; i < 50; i++) { try { await fetch(base + '/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
    const V = require('../package.json').version;
    const r = await fetch(base + '/sw.js');
    const body = await r.text();
    assert.strictEqual(r.status, 200);
    assert.match(r.headers.get('content-type'), /javascript/);
    assert.strictEqual(r.headers.get('cache-control'), 'no-cache');
    assert.ok(body.includes(`const VERSION = '${V}'`) && !body.includes('__APP_VERSION__'), 'version filled in');
    const m = await fetch(base + '/manifest.webmanifest');
    assert.strictEqual(m.status, 200);
    assert.match(m.headers.get('content-type'), /application\/manifest\+json/);
    ok(`server: /sw.js carries v${V}, is JavaScript and never stale; manifest served with its type`);
  } finally { srv.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); }
  console.log(`ok  ${n} PWA checks`);
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
