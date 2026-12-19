'use strict';
// MONFR-14: spoken audio is made once, kept on the data volume, and replayed without calling the TTS service.
// Runs a stub TTS service that counts syntheses and can be switched off, plus the real server on a throwaway DATA_DIR.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { createCache } = require('../tts-cache');

const ROOT = path.join(__dirname, '..');
const PORT = +process.env.PORT || 3987, TTS_PORT = PORT + 1;
const B = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-ttscache-'));
const CACHE_DIR = path.join(DATA_DIR, 'tts-cache');
let failed = 0;
const ok = (cond, msg) => { if (cond) console.log('ok  ' + msg); else { failed++; console.log('FAIL: ' + msg); } };

// ---- stub TTS service ----
let synths = 0, down = false;
const stub = http.createServer((q, s) => {
  if (!/^Bearer shared1$/.test(q.headers.authorization || '')) { s.writeHead(401); return s.end('{}'); }
  const p = q.url.split('?')[0];
  if (p === '/voices') { s.writeHead(200, { 'Content-Type': 'application/json' }); return s.end(JSON.stringify({ details: [{ id: 'fr_FR-siwis-medium', lang: 'fr_FR', gender: 'f', label: 'Siwis' }] })); }
  if (p === '/synthesize' && q.method === 'POST') {
    let body = ''; q.on('data', c => { body += c; }); q.on('end', () => {
      if (down) { s.writeHead(503); return s.end('down'); }
      synths++;
      const { text, rate } = JSON.parse(body);
      setTimeout(() => { s.writeHead(200, { 'Content-Type': 'audio/mpeg' }); s.end(`ID3fake:${text}:${rate}`); }, 150); // slow enough to overlap concurrent requests
    });
    return;
  }
  s.writeHead(404); s.end();
});

let srv = null;
function startServer() {
  srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, DATA_DIR, PORT: String(PORT), TTS_URL: `http://127.0.0.1:${TTS_PORT}`, TTS_TOKEN: 'shared1' }, stdio: 'ignore' });
  return waitUp();
}
async function waitUp() { for (let i = 0; i < 50; i++) { try { if ((await fetch(B + '/health')).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); } throw new Error('server did not start'); }
function stopServer() { return new Promise(r => { srv.once('exit', r); srv.kill('SIGTERM'); }); }
const cli = (...a) => execFileSync(process.execPath, ['cli.js', ...a], { cwd: ROOT, env: { ...process.env, DATA_DIR, TTS_TOKEN: 'shared1' } }).toString();
async function login(username, password) {
  const r = await fetch(B + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
  return r.headers.get('set-cookie').split(';')[0];
}
const tts = (cookie, q) => fetch(`${B}/api/tts?${new URLSearchParams(q)}`, { headers: { cookie } });
const cacheFiles = () => (fs.existsSync(CACHE_DIR) ? fs.readdirSync(CACHE_DIR) : []);

async function unit() {
  // Eviction: cap 100 bytes, five 30-byte clips; the least recently played go first, down to <= 90 bytes.
  const dir = path.join(DATA_DIR, 'unit-cache');
  const c = createCache(dir, { maxBytes: 100 });
  const make = t => async () => ({ body: Buffer.alloc(30, t), type: 'audio/mpeg' });
  for (const t of ['a', 'b', 'c']) { await c.get('v', '1.00', t, make(t)); await new Promise(r => setTimeout(r, 5)); }
  await c.get('v', '1.00', 'a', () => { throw new Error('should be cached'); }); // replay a -> b is now the oldest
  await c.get('v', '1.00', 'd', make('d'));
  const st = await c.stats();
  ok(st.bytes <= 90 && st.files === 3, `eviction keeps the cache under its cap (${st.files} files, ${st.bytes} bytes, cap 100)`);
  const hitB = await c.get('v', '1.00', 'b', make('b'));
  ok(!hitB.hit, 'the least recently played clip was the one evicted');
  const hitA = await c.get('v', '1.00', 'a', () => { throw new Error('a evicted'); }).catch(() => null);
  ok(hitA && hitA.hit, 'a recently replayed clip survives eviction');
  fs.writeFileSync(path.join(dir, 'x.123.tmp'), 'half');
  const c2 = createCache(dir, { maxBytes: 100 });
  const st2 = await c2.stats();
  ok(st2.files === st.files && !fs.existsSync(path.join(dir, 'x.123.tmp')), 'a restart re-reads the cache and removes half-written files');
}

async function e2e() {
  await new Promise(r => stub.listen(TTS_PORT, r));
  await startServer();
  cli('create-user', 'anna', 'secret1'); cli('create-user', 'bela', 'secret2');
  cli('tts', 'anna', 'on');
  const ca = await login('anna', 'secret1'), cb = await login('bela', 'secret2');
  const q = { text: 'Bonjour tout le monde', voice: 'fr_FR-siwis-medium', rate: '0.9' };

  let r = await tts(ca, q);
  ok(r.status === 200 && r.headers.get('x-tts-cache') === 'miss' && synths === 1, `first play makes the clip once (status ${r.status}, ${r.headers.get('x-tts-cache')}, syntheses ${synths})`);
  ok(r.headers.get('content-type') === 'audio/mpeg', 'content type of the TTS service is kept');
  ok(cacheFiles().filter(f => f.endsWith('.mp3')).length === 1, 'clip is stored in DATA_DIR/tts-cache');
  r = await tts(ca, { ...q, rate: '0.90' });
  const body = await r.text();
  ok(r.headers.get('x-tts-cache') === 'hit' && synths === 1 && body === 'ID3fake:Bonjour tout le monde:0.9', `replay is served from the cache (${r.headers.get('x-tts-cache')}, syntheses ${synths})`);
  r = await tts(ca, { ...q, rate: '0.6' });
  ok(r.headers.get('x-tts-cache') === 'miss' && synths === 2, 'another speed is its own clip');

  r = await tts(cb, q);
  ok(r.status === 403, `a cached clip still needs TTS access (bela: ${r.status})`);

  const qc = { ...q, text: 'Les chaussettes de l’archiduchesse' };
  const rs = await Promise.all(Array.from({ length: 5 }, () => tts(ca, qc)));
  ok(rs.every(x => x.status === 200) && synths === 3, `5 simultaneous first plays make one clip (syntheses ${synths})`);

  down = true;
  r = await tts(ca, q);
  ok(r.status === 200 && r.headers.get('x-tts-cache') === 'hit', `TTS outage: cached clips still play (${r.status})`);
  r = await tts(ca, { ...q, text: 'Pas encore en cache' });
  const err = await r.json().catch(() => ({}));
  ok(r.status === 502 && err.error === 'tts_failed', `TTS outage: a new clip fails cleanly with 502 (${r.status} ${err.error})`);
  ok(!cacheFiles().some(f => f.endsWith('.tmp')) && cacheFiles().length === 3, 'a failed synthesis caches nothing');
  r = await fetch(B + '/health');
  ok(r.ok, 'the app stays up during a TTS outage');

  await stopServer(); await startServer();
  r = await tts(ca, q);
  ok(r.status === 200 && r.headers.get('x-tts-cache') === 'hit', 'the cache survives a restart (still served while TTS is down)');
  down = false;
}

(async () => {
  try { await unit(); await e2e(); }
  catch (e) { failed++; console.log('FAIL: ' + e.stack); }
  finally {
    if (srv && srv.exitCode === null) await stopServer();
    stub.close(); fs.rmSync(DATA_DIR, { recursive: true, force: true });
  }
  if (failed) { console.log(`${failed} TTS cache check(s) failed.`); process.exit(1); }
  console.log('TTS cache: all good.');
})();
