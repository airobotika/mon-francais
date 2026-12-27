#!/usr/bin/env node
// Numbers module test: spelling (public/numbers.js), answer checking (between /*NUMCHECK*/ and /*END NUMCHECK*/ in
// public/index.html) and that every pregenerated voice has a clip for every number.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { NUM_GROUPS, NUMBERS, VOICE_HELLO, numFr } = require('../public/numbers.js');
const PUB = path.join(__dirname, '..', 'public');
const ok = m => console.log('ok  ' + m);

const SPELL = {
  0: 'zéro', 16: 'seize', 17: 'dix-sept', 21: 'vingt et un', 22: 'vingt-deux', 61: 'soixante et un', 70: 'soixante-dix', 71: 'soixante et onze',
  72: 'soixante-douze', 80: 'quatre-vingts', 81: 'quatre-vingt-un', 91: 'quatre-vingt-onze', 99: 'quatre-vingt-dix-neuf', 100: 'cent', 101: 'cent un',
  180: 'cent quatre-vingts', 200: 'deux cents', 201: 'deux cent un', 1000: 'mille', 1999: 'mille neuf cent quatre-vingt-dix-neuf', 2000: 'deux mille',
  80000: 'quatre-vingt mille', 200000: 'deux cent mille', 1000000: 'un million',
};
for (const [n, fr] of Object.entries(SPELL)) assert.strictEqual(numFr(+n), fr);
for (const f of ['key', 'digits', 'fr']) assert.strictEqual(new Set(NUMBERS.map(x => x[f])).size, NUMBERS.length, `${f} is unique`);
for (const x of NUMBERS) assert.ok(NUM_GROUPS.some(([g]) => g === x.group) && /^\w+$/.test(x.key), x.key);
for (let n = 0; n <= 100; n++) assert.ok(NUMBERS.some(x => x.key === String(n)), `${n} is in the list`);
ok(`${NUMBERS.length} numbers, spelled as expected`);

const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
const cut = (a, b) => { const i = html.indexOf(a), j = html.indexOf(b); assert.ok(i >= 0 && j > i, `${a} … ${b} found`); return html.slice(i, j); };
const ctx = { document: { querySelector: () => null, querySelectorAll: () => [] }, S: { settings: { article: true } }, NUMS: NUMBERS, numFr };
vm.createContext(ctx);
vm.runInContext(cut("'use strict';", '/*END ENGINE*/') + '\n' + cut('/*NUMCHECK*/', '/*END NUMCHECK*/') + '\nthis.API={checkDigits,checkNumber,numOpts};', ctx);
const { checkDigits, checkNumber, numOpts } = ctx.API;

for (const [val, digits, res] of [
  ['72', '72', 'ok'], [' 72 ', '72', 'ok'], ['62', '72', 'bad'], ['', '0', 'bad'], ['0', '0', 'ok'], ['soixante', '60', 'bad'],
  ['10000', '10\u00a0000', 'ok'], ['10 000', '10\u00a0000', 'ok'], ['10.000', '10\u00a0000', 'ok'], ['1000', '10\u00a0000', 'bad'],
  ['3', '3e', 'ok'], ['3e', '3e', 'ok'], ['3ème', '3e', 'ok'], ['3.', '3e', 'ok'], ['4e', '3e', 'bad'], ['3e', '3', 'bad'],
  ['1', '1er', 'ok'], ['1er', '1er', 'ok'], ['1ère', '1re', 'ok'], ['1re', '1re', 'ok'],
]) assert.strictEqual(checkDigits(val, digits).res, res, `digits "${val}" for ${digits}`);
for (const [val, fr, res, reason] of [
  ['soixante-douze', 'soixante-douze', 'ok'], ['Soixante-Douze', 'soixante-douze', 'ok'], ['vingt et un', 'vingt et un', 'ok'], ['vingt-et-un', 'vingt et un', 'ok'],
  ['deux-cent-un', 'deux cent un', 'ok'], ['soixante douze', 'soixante-douze', 'near', 'hyphen'], ['vingt-et un', 'vingt et un', 'near', 'hyphen'],
  ['zero', 'zéro', 'near', 'accent'], ['quatre-vingt', 'quatre-vingts', 'near', 'typo'], ['soixante-six', 'soixante-dix', 'bad'], ['deux', 'dix', 'bad'],
  ['troisieme', 'troisième', 'near', 'accent'], ['premier', 'première', 'bad'],
]) { const r = checkNumber(val, fr); assert.strictEqual(r.res, res, `"${val}" for ${fr}`); if (reason) assert.strictEqual(r.reason, reason, `"${val}" for ${fr}`); }
for (const x of NUMBERS) {
  assert.strictEqual(checkNumber(x.fr, x.fr).res, 'ok', x.fr);
  assert.strictEqual(checkDigits(x.digits, x.digits).res, 'ok', x.digits);
  const o = numOpts(x.key);
  assert.ok(o.length >= 3 && !o.some(y => y.key === x.key) && new Set(o).size === o.length, `options for ${x.key}`);
}
ok('typed answers: digits, both spellings, hyphens, look-alike numbers; quiz options are distinct');

const audio = path.join(PUB, 'audio', 'numbers');
const manifest = require(path.join(audio, 'manifest.js'));
const voices = Object.entries(manifest.voices);
assert.ok(voices.length > 0 && /^[0-9a-f]{10}$/.test(manifest.v));
for (const [id, folder] of voices) for (const { key } of [...NUMBERS, VOICE_HELLO]) {
  const f = path.join(audio, folder, `${key}.mp3`);
  assert.ok(fs.existsSync(f) && fs.statSync(f).size > 500, `${id} has a clip for ${key} (run: make numbers-audio)`);
}
assert.ok(html.includes(VOICE_HELLO.fr), 'the voice preview text is the pregenerated one');
ok(`${voices.length} voices have all ${NUMBERS.length + 1} clips`);
console.log('Numbers: all good.');
