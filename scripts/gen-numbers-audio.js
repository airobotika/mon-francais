#!/usr/bin/env node
// Makes the audio of the numbers module (public/numbers.js) with every French voice of the TTS service:
//   public/audio/numbers/<voice>/<key>.mp3 and public/audio/numbers/manifest.js
// Existing clips are kept, so after a new voice or number only the missing ones are made.
//
//   node scripts/gen-numbers-audio.js                            make what is missing
//   node scripts/gen-numbers-audio.js --retake=<folder>/<key>:2  make one clip again. The TTS service caches by
//        text, so a retake changes the punctuation or the speed; the number picks the variant (1-8, see VARIANTS)
//        and is remembered in scripts/numbers-retakes.json, so making the clip again gives the same recording
//   node scripts/gen-numbers-audio.js --manifest                 only rewrite the manifest
//
// Needs ffmpeg (quiet recordings are made louder before they are stored as mp3).
// Env: TTS_URL (default https://tts.airobotika.com; on niko use the service's LAN address, which needs no token), TTS_TOKEN,
// CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET: the same as for the server, see docker-compose.yml.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { NUMBERS, VOICE_HELLO } = require('../public/numbers.js');

const TTS_URL = (process.env.TTS_URL || 'https://tts.airobotika.com').replace(/\/+$/, '');
const { TTS_TOKEN, CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET } = process.env;
const headers = {
  ...(TTS_TOKEN && { Authorization: `Bearer ${TTS_TOKEN}` }),
  ...(CF_ACCESS_CLIENT_ID && CF_ACCESS_CLIENT_SECRET && { 'CF-Access-Client-Id': CF_ACCESS_CLIENT_ID, 'CF-Access-Client-Secret': CF_ACCESS_CLIENT_SECRET }),
};
const OUT = path.join(__dirname, '..', 'public', 'audio', 'numbers');
const RETAKES_FILE = path.join(__dirname, 'numbers-retakes.json');
const RETAKES = fs.existsSync(RETAKES_FILE) ? JSON.parse(fs.readFileSync(RETAKES_FILE, 'utf8')) : {};
const CLIPS = [...NUMBERS, VOICE_HELLO];
const cap = s => s[0].toUpperCase() + s.slice(1);
// 0 = the normal recording, the others are for retakes: some Piper voices rush or swallow a word that stands alone.
const VARIANTS = [
  t => ({ text: t, rate: 1 }), t => ({ text: `${t}.`, rate: 1 }), t => ({ text: `${cap(t)}.`, rate: 0.85 }), t => ({ text: `${cap(t)} !`, rate: 0.85 }),
  t => ({ text: `${t},`, rate: 0.85 }), t => ({ text: t, rate: 0.7 }), t => ({ text: `${cap(t)}.`, rate: 0.7 }), t => ({ text: `${cap(t)} !`, rate: 0.7 }), t => ({ text: `${cap(t)}.`, rate: 0.6 }),
];
const folderOf = id => id.replace(/[^\w-]/g, '_');

async function frenchVoices() {
  const r = await fetch(`${TTS_URL}/voices?lang=fr`, { headers, redirect: 'manual', signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`voices: HTTP ${r.status}`);
  return (await r.json()).details.filter(v => /^fr([_-]|$)/i.test(v.lang)).map(v => ({ id: v.id, omni: v.engine === 'omnivoice' }));
}

// OmniVoice makes the lines of one request in batches on the GPU and caches each line on its own: asking for them
// together first (the joined audio is thrown away) is much faster than one request per clip.
async function warmUp(voice, clips) {
  const texts = ['']; // at most 500 characters per request
  for (const { fr } of clips) { if (texts.at(-1).length + fr.length > 450) texts.push(''); texts[texts.length - 1] += `${fr}\n`; }
  for (const text of texts) {
    const r = await fetch(`${TTS_URL}/synthesize`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(290000), headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ text, voice, rate: 1 }),
    });
    await r.arrayBuffer();
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  }
}

// OmniVoice's volume changes a lot from word to word: bring the loudest point of each clip to the same level.
function toMp3(wav) {
  const at = wav.indexOf('data', 12, 'latin1') + 8;
  let peak = 0;
  for (let i = at; i + 1 < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
  if (at < 20 || peak < 300) throw new Error('silent recording');
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-af', `volume=${(0.8 * 32767 / peak).toFixed(3)}`, '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '64k', '-f', 'mp3', 'pipe:1'], { input: wav });
  if (r.error || r.status) throw new Error(`ffmpeg: ${r.error ? r.error.message : r.stderr}`);
  return r.stdout;
}

async function make(voice, clip, variant = RETAKES[`${folderOf(voice)}/${clip.key}`] || 0) {
  const r = await fetch(`${TTS_URL}/synthesize`, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(290000), // an OmniVoice voice may first have to wait for a GPU
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ ...VARIANTS[variant](clip.fr), voice, format: 'wav' }),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  const body = toMp3(Buffer.from(await r.arrayBuffer()));
  if (body.length < 500) throw new Error(`only ${body.length} bytes`);
  const file = path.join(OUT, folderOf(voice), `${clip.key}.mp3`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, body);
  fs.renameSync(`${file}.tmp`, file);
}

// Only voices with a complete set are listed; the hash of all clips versions their URLs (they are cached for a year).
function writeManifest(voices) {
  const hash = crypto.createHash('sha256'), done = {};
  for (const { id } of voices) {
    const files = CLIPS.map(c => path.join(OUT, folderOf(id), `${c.key}.mp3`));
    const missing = files.filter(f => !fs.existsSync(f));
    if (missing.length) { console.warn(`${id}: ${missing.length} clips missing, not listed`); continue; }
    for (const f of files) hash.update(fs.readFileSync(f));
    done[id] = folderOf(id);
  }
  fs.writeFileSync(path.join(OUT, 'manifest.js'), `/* made by scripts/gen-numbers-audio.js */
const NUMAUDIO=${JSON.stringify({ v: hash.digest('hex').slice(0, 10), voices: done })};
if(typeof module!=='undefined')module.exports=NUMAUDIO;
`);
  console.log(`manifest: ${Object.keys(done).length} voices, ${CLIPS.length} clips each`);
}

(async () => {
  const voices = await frenchVoices();
  if (!voices.length) throw new Error('the TTS service has no French voices');
  let failed = 0;
  const retakes = process.argv.filter(a => a.startsWith('--retake=')).map(a => a.slice(9));
  if (retakes.length) {
    for (const x of retakes) {
      const m = x.match(/^([\w-]+)\/(\w+):([1-8])$/), voice = m && voices.find(v => folderOf(v.id) === m[1]), clip = m && CLIPS.find(c => c.key === m[2]);
      if (!voice || !clip) throw new Error(`bad --retake=${x} (want <folder>/<key>:<1-8>)`);
      try { await make(voice.id, clip, +m[3]); RETAKES[`${m[1]}/${m[2]}`] = +m[3]; console.log(`${x} retaken`); } catch (e) { failed++; console.error(`${x}: ${e.message}`); }
    }
    fs.writeFileSync(RETAKES_FILE, JSON.stringify(Object.fromEntries(Object.entries(RETAKES).sort()), null, 1) + '\n');
  } else if (!process.argv.includes('--manifest')) {
    for (const v of voices) {
      const todo = CLIPS.filter(c => !fs.existsSync(path.join(OUT, folderOf(v.id), `${c.key}.mp3`)));
      const t0 = Date.now(), n = todo.length;
      if (v.omni && n > 1) await warmUp(v.id, todo.filter(c => c !== VOICE_HELLO)).catch(e => console.warn(`${v.id}: ${e.message}, going on one by one`));
      await Promise.all(Array.from({ length: 3 }, async () => {
        for (let c; (c = todo.shift());) try { await make(v.id, c); } catch (e) { failed++; console.error(`${v.id}/${c.key}: ${e.message}`); }
      }));
      console.log(`${v.id}: ${n} made in ${Math.round((Date.now() - t0) / 1000)} s`);
    }
  }
  writeManifest(voices);
  if (failed) { console.error(`${failed} clips failed; run it again`); process.exit(1); }
})().catch(e => { console.error(e.message); process.exit(1); });
