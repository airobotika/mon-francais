'use strict';
/* Mon Français service worker (MONFR-17): makes the app installable and lets it open offline.

   What works offline: the app page as last seen online, plus everything the page already keeps in
   localStorage (the user's lists and progress, the base dictionary). Saving to the server resumes when
   the network is back (the page retries on its own). Nothing here touches /api/*: the API is always
   live, so no user data is cached by this worker.

   server.js serves this file at /sw.js with __APP_VERSION__ filled in, so every release changes the
   bytes and the browser installs the new worker. */
const VERSION = '__APP_VERSION__';
const PAGES = 'mf-pages';                 // the last good "/" page; index.html deletes it on logout
const STATIC = `mf-static-${VERSION}`;    // icons, manifest, scripts; replaced on every release
const PRECACHE = [
  `/twisters.js?v=${VERSION}`, `/numbers.js?v=${VERSION}`, `/audio/numbers/manifest.js?v=${VERSION}`, '/manifest.webmanifest', '/favicon.svg', '/favicon.ico',
  '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png', '/i/airobotika-logo.svg',
];
const NETWORK_TIMEOUT_MS = 4000;          // weak phone signal: fall back to the cached page after this

const OFFLINE_HTML = `<!DOCTYPE html><html lang="hu"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Mon Français – nincs kapcsolat</title>
<style>body{margin:0;font-family:system-ui,sans-serif;background:#fbf7f0;color:#1c2140;display:grid;place-items:center;min-height:100vh;padding:24px;box-sizing:border-box;text-align:center}button{font:inherit;font-weight:700;border:0;border-radius:14px;padding:12px 18px;background:#2f4fd8;color:#fff;min-height:48px}</style>
</head><body><div><h1>Nincs internetkapcsolat</h1><p>Ezt az oldalt még nem nyitottad meg ezen az eszközön, ezért kapcsolat nélkül nem érhető el.</p>
<button onclick="location.reload()">Újra</button></div></body></html>`;

self.addEventListener('install', event => {
  // One missing asset must not stop the worker from installing.
  event.waitUntil(caches.open(STATIC)
    .then(c => Promise.all(PRECACHE.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {}))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('mf-') && k !== PAGES && k !== STATIC).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const isAppPage = url => url.pathname === '/' || url.pathname === '/index.html';
const offlinePage = () => new Response(OFFLINE_HTML, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

// "/" : network first; keep the last good page; fall back to it when offline or too slow.
async function appPage(request) {
  const network = fetch(request);
  const store = network.then(async res => {
    const cache = await caches.open(PAGES);
    if (res.type === 'opaqueredirect' || res.redirected) await cache.delete('/'); // logged out: forget the page
    else if (res.ok) await cache.put('/', res.clone());
    return res;
  });
  store.catch(() => {});
  try { return await withTimeout(store, NETWORK_TIMEOUT_MS); }
  catch {
    const cached = await caches.match('/', { cacheName: PAGES });
    if (cached) return cached;
    try { return await network; } catch { return offlinePage(); } // slow but no cache: keep waiting
  }
}

// Other pages (/login, /register): always live, a friendly message when offline.
async function otherPage(request) {
  try { return await fetch(request); } catch { return offlinePage(); }
}

// Static files: answer from cache at once, refresh in the background.
async function staticFile(request) {
  const cache = await caches.open(STATIC);
  const cached = await cache.match(request);
  const fresh = fetch(request).then(res => { if (res.ok) cache.put(request, res.clone()); return res; });
  if (cached) { fresh.catch(() => {}); return cached; }
  return fresh;
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;          // Google Fonts etc.: the browser's own handling
  if (url.pathname.startsWith('/api/') || url.pathname === '/health' || url.pathname === '/sw.js') return;
  if (request.mode === 'navigate') return event.respondWith(isAppPage(url) ? appPage(request) : otherPage(request));
  event.respondWith(staticFile(request));
});
