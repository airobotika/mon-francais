'use strict';
// Disk cache for synthesized speech (MONFR-14).
//
// The same text + voice + speed always gives the same audio, so each clip is made once by the TTS service
// and then served from DATA_DIR/tts-cache/ (on the data volume, so it survives redeploys). Playback of a
// cached clip never calls the TTS service again.
//
//   DATA_DIR/tts-cache/<sha256>.<mp3|wav|ogg|bin>
//
// Size: capped at TTS_CACHE_MAX_MB (default 512, 0 = no cap, an invalid value keeps 512 and logs a warning). When a new clip pushes the cache over the cap,
// the least recently played clips are deleted until it is at or below 90% of the cap. "Last played" is the
// file's mtime, touched on every hit, so the order survives restarts.
// If a clip can't be written (disk full, permissions), it is still played, just not kept.
// The cache is disposable: deleting the folder only means clips are made again on their next play.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const EXT = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/ogg': 'ogg' };
const TYPE = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', bin: 'application/octet-stream' };
const NAME = /^([0-9a-f]{64})\.(mp3|wav|ogg|bin)$/;

function createCache(dir, { maxBytes = 512 * 1024 * 1024, log = m => console.error(m) } = {}) {
  const index = new Map(); // hash -> { file, size, used }
  let total = 0, ready = null;
  const inflight = new Map(); // clip hash + caller fingerprint -> Promise<{ body, type }>

  function init() {
    if (!ready) ready = (async () => {
      await fsp.mkdir(dir, { recursive: true });
      for (const name of await fsp.readdir(dir)) {
        const m = NAME.exec(name);
        if (!m) { if (name.endsWith('.tmp')) await fsp.rm(path.join(dir, name), { force: true }); continue; } // half-written leftovers
        const st = await fsp.stat(path.join(dir, name)).catch(() => null);
        if (!st || !st.isFile()) continue;
        index.set(m[1], { file: name, size: st.size, used: st.mtimeMs });
        total += st.size;
      }
    })();
    return ready;
  }

  const keyOf = (voice, rate, text) => crypto.createHash('sha256').update(JSON.stringify([String(voice), String(rate), String(text)])).digest('hex');

  async function read(hash) {
    const e = index.get(hash);
    if (!e) return null;
    try {
      const body = await fsp.readFile(path.join(dir, e.file));
      e.used = Date.now();
      const now = new Date(e.used);
      fsp.utimes(path.join(dir, e.file), now, now).catch(() => {});
      return { body, type: TYPE[e.file.split('.').pop()] };
    } catch { // removed from under us (e.g. someone cleared the folder): forget it and make it again
      forget(hash, e); // evict() may already have dropped it: count its size only once
      return null;
    }
  }

  async function write(hash, body, contentType) {
    const ext = EXT[String(contentType || '').split(';')[0].trim().toLowerCase()] || 'bin';
    const file = `${hash}.${ext}`, tmp = path.join(dir, `${hash}.${process.pid}.${Date.now()}.tmp`);
    try {
      await fsp.writeFile(tmp, body);
      await fsp.rename(tmp, path.join(dir, file)); // atomic: a reader never sees half a clip
    } catch (e) { // disk full, permissions…: the clip was made, so play it anyway, just don't keep it
      log(`TTS cache: could not store a clip (${e.code || e.message}); serving it uncached`);
      await fsp.rm(tmp, { force: true }).catch(() => {});
      return { body, type: TYPE[ext] };
    }
    const old = index.get(hash);
    if (old) total -= old.size;
    index.set(hash, { file, size: body.length, used: Date.now() });
    total += body.length;
    await evict();
    return { body, type: TYPE[ext] };
  }

  // Drop an index entry and its size exactly once; false if it was already gone or replaced.
  function forget(hash, e) {
    if (index.get(hash) !== e) return false;
    index.delete(hash); total -= e.size;
    return true;
  }

  async function evict() {
    if (!maxBytes || total <= maxBytes) return;
    const target = maxBytes * 0.9;
    for (const [hash, e] of [...index].sort((a, b) => a[1].used - b[1].used)) {
      if (total <= target) break;
      if (!forget(hash, e)) continue; // a concurrent read()/evict() already removed it
      await fsp.rm(path.join(dir, e.file), { force: true }).catch(() => {});
    }
  }

  // Returns { body, type, hit }. make() is called only on a miss, at most once per key and caller
  // login at a time; it must resolve to { body: Buffer, type: string } and throws on failure
  // (nothing is cached then). `who` fingerprints the caller's TTS login: the synthesis runs under
  // that login's token, so two different logins must never share one in-flight request (MONFR-27).
  // The stored clip itself stays shared - it is the same audio whoever asks.
  async function get(voice, rate, text, make, who) {
    await init();
    const hash = keyOf(voice, rate, text);
    const cached = await read(hash);
    if (cached) return { ...cached, hit: true };
    const ikey = who == null ? hash : hash + '\u0000' + who;
    if (!inflight.has(ikey)) {
      const p = (async () => { const r = await make(); return write(hash, r.body, r.type); })();
      inflight.set(ikey, p);
      p.then(() => inflight.delete(ikey), () => inflight.delete(ikey));
    }
    return { ...(await inflight.get(ikey)), hit: false };
  }

  const stats = async () => { await init(); return { dir, files: index.size, bytes: total, maxBytes }; };
  return { get, stats, init, keyOf };
}

// TTS_CACHE_MAX_MB -> cap in MB. Unset or empty: 512. "0": no cap (explicit opt-out).
// Anything else that isn't a non-negative number (a typo like "512MB" or "-1") keeps the 512 MB default
// and returns a warning, so a mistake never silently removes the cap.
const DEFAULT_MAX_MB = 512;
function parseMaxMb(raw) {
  if (raw === undefined || String(raw).trim() === '') return { mb: DEFAULT_MAX_MB, warning: null };
  const s = String(raw).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return { mb: +s, warning: null };
  return { mb: DEFAULT_MAX_MB, warning: `TTS_CACHE_MAX_MB="${s}" is not a number of megabytes; using the default ${DEFAULT_MAX_MB} MB (set 0 for no cap)` };
}

module.exports = { createCache, parseMaxMb, DEFAULT_MAX_MB };
