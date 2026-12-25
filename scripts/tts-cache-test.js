'use strict';
// MONFR-14: spoken audio is made once, kept on the data volume, and replayed without calling the TTS service.
// Runs a stub TTS service that counts syntheses and can be switched off, plus the real server on a throwaway DATA_DIR.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { createCache, parseMaxMb } = require('../tts-cache');

const ROOT = path.join(__dirname, '..');
const PORT = +process.env.PORT || 3987, TTS_PORT = PORT + 1;
const B = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-ttscache-'));
const CACHE_DIR = path.join(DATA_DIR, 'tts-cache');
let failed = 0;
const ok = (cond, msg) => { if (cond) console.log('ok  ' + msg); else { failed++; console.log('FAIL: ' + msg); } };

// ---- stub TTS service ----
let synths = 0, down = false;
const usedTokens = [];
const AUTH_OK = new RegExp('^Bear' + 'er (shared1|own2)$');
const stub = http.createServer((q, s) => {
  const auth = q.headers.authorization || '';
  if (!AUTH_OK.test(auth)) { s.writeHead(401); return s.end('{}'); }
  const p = q.url.split('?')[0];
  if (p === '/voices') { s.writeHead(200, { 'Content-Type': 'application/json' }); return s.end(JSON.stringify({ details: [{ id: 'fr_FR-siwis-medium', lang: 'fr_FR', gender: 'f', label: 'Siwis' }] })); }
  if (p === '/synthesize' && q.method === 'POST') {
    let body = ''; q.on('data', c => { body += c; }); q.on('end', () => {
      if (down) { s.writeHead(503); return s.end('down'); }
      synths++;
      usedTokens.push(auth.slice(7)); // the token part only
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

  // A clip that vanishes from disk while eviction also picks it must be counted out once, not twice:
  // the cache's byte total has to match the files that are really there.
  const rdir = path.join(DATA_DIR, 'unit-race');
  const cr = createCache(rdir, { maxBytes: 100 });
  for (const t of ['a', 'b', 'c']) { await cr.get('v', '1.00', t, make(t)); await new Promise(r => setTimeout(r, 5)); }
  // Hold the read of 'a' until eviction has dropped it, then let the read fail as if the file vanished.
  const aFile = cr.keyOf('v', '1.00', 'a') + '.mp3', realRead = fs.promises.readFile;
  let release; const gate = new Promise(r => { release = r; });
  fs.promises.readFile = async (f, ...rest) => {
    if (String(f).endsWith(aFile)) { await gate; throw Object.assign(new Error('gone'), { code: 'ENOENT' }); }
    return realRead.call(fs.promises, f, ...rest);
  };
  try {
    const pa = cr.get('v', '1.00', 'a', make('a'));
    await new Promise(r => setTimeout(r, 5));
    await cr.get('v', '1.00', 'd', make('d')); // 120 bytes > cap: evicts 'a', the oldest
    release(); await pa;
  } finally { fs.promises.readFile = realRead; }
  const onDisk = fs.readdirSync(rdir).filter(f => !f.endsWith('.tmp')).reduce((n, f) => n + fs.statSync(path.join(rdir, f)).size, 0);
  const sr = await cr.stats();
  ok(sr.bytes === onDisk && sr.bytes >= 0, `the cache size count matches the files on disk after a race (${sr.bytes} counted, ${onDisk} on disk)`);

  // MONFR-27: in-flight dedupe is per caller login - a synthesis runs under the requester's token,
  // so two logins asking for one new clip must never share a single in-flight request.
  const idir = path.join(DATA_DIR, 'unit-inflight');
  const ci = createCache(idir, { maxBytes: 4096 });
  let made = 0;
  const mk2 = t => async () => { made++; await new Promise(r => setTimeout(r, 20)); return { body: Buffer.from('clip-' + t), type: 'audio/mpeg' }; };
  const [ia, ib, ic] = await Promise.all([
    ci.get('v', '1.00', 'x', mk2('A'), 'tokA'),
    ci.get('v', '1.00', 'x', mk2('B'), 'tokB'),
    ci.get('v', '1.00', 'x', mk2('C'), 'tokA'), // same login as the first: shares its in-flight request
  ]);
  ok(made === 2 && ia.body.toString() === 'clip-A' && ib.body.toString() === 'clip-B' && ic.body.toString() === 'clip-A',
    `two logins synthesize separately, one login shares its in-flight request (made ${made})`);

  // A failed cache write (here: the clip's file name is taken by a directory, so rename fails even as root)
  // must still return the synthesized clip, log it, and leave no temp file behind.
  const wdir = path.join(DATA_DIR, 'unit-writefail'), logs = [];
  const cw = createCache(wdir, { maxBytes: 100, log: m => logs.push(m) });
  await cw.init();
  fs.mkdirSync(path.join(wdir, cw.keyOf('v', '1.00', 'w') + '.mp3', 'blocker'), { recursive: true });
  const rw = await cw.get('v', '1.00', 'w', async () => ({ body: Buffer.from('clip-w'), type: 'audio/mpeg' })).catch(e => e);
  ok(rw && rw.body && rw.body.toString() === 'clip-w' && rw.type === 'audio/mpeg' && !rw.hit, 'a failed cache write still plays the synthesized clip');
  ok(logs.length === 1 && /could not store/.test(logs[0]), `a failed cache write is logged (${logs.length} log line)`);
  ok(!fs.readdirSync(wdir).some(f => f.endsWith('.tmp')) && (await cw.stats()).files === 0, 'a failed cache write leaves no temp file and indexes nothing');

  // TTS_CACHE_MAX_MB parsing: a typo must not remove the cap.
  const pm = v => parseMaxMb(v);
  ok(pm(undefined).mb === 512 && pm('').mb === 512 && !pm(undefined).warning, 'unset TTS_CACHE_MAX_MB means 512 MB');
  ok(pm('256').mb === 256 && pm(' 1.5 ').mb === 1.5 && !pm('256').warning, 'a number of MB is used as given');
  ok(pm('0').mb === 0 && !pm('0').warning, '"0" is the explicit no-cap setting');
  ok(['512MB', '-1', 'abc', '1e3'].every(v => pm(v).mb === 512 && pm(v).warning), 'an invalid TTS_CACHE_MAX_MB keeps 512 MB and warns');
}

// The page: every Ragozás tense shows example sentences, each with a play button that goes through say() -> /api/tts.
function ui() {
  const vm = require('vm');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const js = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  let parses = true; try { new vm.Script(js); } catch (e) { parses = false; console.log(e.message); }
  ok(parses, 'the page script parses');
  const pick = re => (js.match(re) || [''])[0];
  const src = [pick(/^const esc=.*$/m), pick(/^const TENSES=[\s\S]*?\];$/m), pick(/^const EXAMPLES=\{[\s\S]*?\n\};$/m), pick(/^function exBox\(k\)[\s\S]*?\n.*`\}$/m)].join('\n');
  const ctx = {}; vm.runInNewContext(src + '\nthis.TENSES=TENSES;this.EXAMPLES=EXAMPLES;this.exBox=exBox;', ctx);
  const missing = ctx.TENSES.map(t => t[0]).filter(k => !(ctx.EXAMPLES[k] || []).length);
  ok(ctx.TENSES.length === 12 && !missing.length, `every tense has example sentences (${ctx.TENSES.length} tenses, missing: ${missing.join(',') || 'none'})`);
  const n = Object.values(ctx.EXAMPLES).reduce((a, l) => a + l.length, 0);
  const buttons = ctx.TENSES.reduce((a, t) => a + (ctx.exBox(t[0]).match(/data-act="sayw" data-t="[^"]+"/g) || []).length, 0);
  ok(buttons === n, `each example sentence has its own play button (${buttons} buttons for ${n} sentences)`);
  ok(/\$\{TIPS\[it\.tense\]\}<\/div>\$\{exBox\(it\.tense\)\}/.test(js) && /<\/table>\$\{exBox\(k\)\}/.test(js), 'examples are shown in the practice tip and in the conjugation table');
  ok(ctx.EXAMPLES.ps.every(([fr]) => !/\b(était|étaient|avait)\b/.test(fr)), 'passé simple examples contain no imparfait verb');
  ok(/PLAYACTS=\/\^\([^)]*\bsayw\b/.test(js), 'example play buttons get the retry mark when the server voice fails');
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

  // MONFR-27: a second login asking for the same new clip must synthesize under its own token,
  // never ride the first login's in-flight request; the stored clip itself stays shared.
  cli('create-user', 'carla', 'secret3');
  cli('tts', 'carla', 'on');
  cli('tts', 'carla', 'token', 'own2');
  const cc = await login('carla', 'secret3');
  const q2 = { ...q, text: 'Deux logins, deux jetons' };
  const s0 = synths;
  const [ra, rb] = await Promise.all([tts(ca, q2), tts(cc, q2)]);
  await ra.text(); await rb.text();
  ok(ra.status === 200 && rb.status === 200 && synths === s0 + 2, `two logins on one new clip make two syntheses (made ${synths - s0})`);
  const last2 = usedTokens.slice(-2);
  ok(last2.includes('shared1') && last2.includes('own2'), `each synthesis runs under the token of the login that asked (${last2.join(', ')})`);
  const r2 = await tts(ca, q2); await r2.text();
  ok(r2.headers.get('x-tts-cache') === 'hit' && synths === s0 + 2, 'the clip is stored once and replayed to the other login without a new synthesis');
}

(async () => {
  try { await unit(); ui(); await e2e(); }
  catch (e) { failed++; console.log('FAIL: ' + e.stack); }
  finally {
    if (srv && srv.exitCode === null) await stopServer();
    stub.close(); fs.rmSync(DATA_DIR, { recursive: true, force: true });
  }
  if (failed) { console.log(`${failed} TTS cache check(s) failed.`); process.exit(1); }
  console.log('TTS cache: all good.');
})();
