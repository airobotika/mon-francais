#!/usr/bin/env node
// MONFR-18: spaced repetition for conjugation (Ragozás). Runs the code between /*SRS*/ and /*END SRS*/ in
// public/index.html with a fixed clock and checks the SM-2 schedule, the migration of old box records,
// the daily cap and the order of the "Mai ismétlés" list. Deterministic: no Date.now(), time zone pinned.
'use strict';
process.env.TZ = 'UTC'; // the day boundary is local time in the browser; pin it so the test is the same everywhere
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const start = html.indexOf('/*SRS*/'), end = html.indexOf('/*END SRS*/');
if (start < 0 || end < 0) throw new Error('SRS markers not found in index.html');
const code = 'const DAY=864e5;const INT=[0,1,2,4,8,16,32];\n' + html.slice(start, end) +
  '\nthis.API={sm2,srsInit,srsReview,srsIsDue,srsDueKeys,srsDone,srsDayEnd,SRS_CAP,SRS_Q,EF_MIN};';
// the page must define the constants the block relies on with the same values
assert.ok(html.includes('const DAY=864e5;'), 'DAY changed in index.html');
assert.ok(html.includes('const INT=[0,1,2,4,8,16,32];'), 'INT changed in index.html');
const ctx = {};
vm.createContext(ctx);
vm.runInContext(code, ctx);
const { sm2, srsReview, srsDueKeys, srsDone, srsDayEnd, SRS_CAP, SRS_Q, EF_MIN } = ctx.API;

let n = 0;
const ok = msg => { n++; console.log('ok  ' + msg); };
const DAY = 864e5, H = 3600e3;
const T0 = Date.UTC(2026, 11, 26, 9, 0, 0); // Sat 2026-12-26 09:00 UTC
const iso = t => new Date(t).toISOString().slice(0, 16);

/* ---------- SM-2 schedule from a fixed date ---------- */
// Five correct reviews in a row, each on the day it falls due (q=4: ease stays 2.5).
let p, t = T0;
const seen = [];
for (let i = 0; i < 5; i++) {
  p = sm2(p, SRS_Q.ok, t);
  seen.push([p.n, p.iv, p.ef, iso(p.due)]);
  t = p.due;
}
assert.deepStrictEqual(JSON.parse(JSON.stringify(seen)), [
  [1, 1, 2.5, '2026-12-27T05:00'],
  [2, 6, 2.5, '2027-01-02T01:00'],
  [3, 15, 2.5, '2027-01-16T21:00'],
  [4, 38, 2.5, '2027-02-23T17:00'],
  [5, 95, 2.5, '2027-05-29T13:00'],
]);
ok('all-correct reviews from 2026-12-26 09:00 give intervals 1, 6, 15, 38, 95 days, ease stays 2.5');

// Accent-only mistakes (q=3) lower the ease by 0.14 each time, never below 1.3.
p = undefined;
for (let i = 0; i < 12; i++) p = sm2(p, SRS_Q.near, T0);
assert.strictEqual(p.ef, EF_MIN);
p = sm2(undefined, SRS_Q.near, T0);
assert.strictEqual(p.ef, 2.36);
assert.strictEqual(p.iv, 1);
ok('a "near" answer (accents) counts as a pass but lowers ease 2.5 -> 2.36; ease floors at 1.3');

// A wrong answer restarts the item tomorrow and keeps the ease (original SM-2).
p = { ef: 2.2, iv: 15, n: 3, b: 3, ok: 3, bad: 0, due: T0 };
p = sm2(p, SRS_Q.bad, T0);
assert.deepStrictEqual([p.n, p.iv, p.ef, p.b, p.ok, p.bad], [0, 1, 2.2, 0, 3, 1]);
assert.strictEqual(iso(p.due), '2026-12-27T05:00');
p = sm2(p, SRS_Q.ok, p.due);
assert.deepStrictEqual([p.n, p.iv], [1, 1]);
ok('a wrong answer resets to a 1-day interval with ease kept; the next correct answer starts over at 1 day');

// sm2 never mutates its input (the caller stores the returned record).
const stored = { ef: 2.5, iv: 6, n: 2, b: 2, ok: 2, bad: 0, due: T0 };
const before = JSON.stringify(stored);
assert.notStrictEqual(sm2(stored, SRS_Q.ok, T0), stored);
sm2(stored, SRS_Q.bad, T0);
assert.strictEqual(JSON.stringify(stored), before);
ok('sm2 returns a new record and leaves the stored one untouched');

// Reviewed just after midnight, a 1-day item is still due tomorrow, not again later the same day.
p = sm2(undefined, SRS_Q.ok, Date.UTC(2026, 11, 26, 1, 0, 0));
assert.strictEqual(iso(p.due), '2026-12-27T00:00');
ok('an item reviewed at 01:00 is due from the next midnight, not at 21:00 the same day');

/* ---------- only a due review moves the schedule (PR #33 review) ---------- */
// The normal Ragozás drill can serve an item before it is due. Five correct answers on one day must not grow the gap.
let rv = srsReview(undefined, SRS_Q.ok, T0);
assert.strictEqual(rv.counted, false);                     // a new item starts its schedule but is not a review
const first = rv.p;
for (let i = 1; i <= 5; i++) rv = srsReview(rv.p, SRS_Q.ok, T0 + i * H);
assert.deepStrictEqual([rv.p.n, rv.p.iv, rv.p.ef, rv.p.due], [first.n, first.iv, first.ef, first.due]);
assert.strictEqual(rv.counted, false);
assert.strictEqual(rv.p.ok, 6);                            // the answers are still counted as right
ok('extra correct practice before the due date leaves interval, ease and due date unchanged and uses no daily slot');

// A not-yet-due item answered wrong is a real lapse: back to 1 day, still no daily slot used.
const longItem = { ef: 2.5, iv: 38, n: 4, b: 4, ok: 4, bad: 0, due: T0 + 20 * DAY };
rv = srsReview(longItem, SRS_Q.bad, T0);
assert.deepStrictEqual([rv.counted, rv.p.n, rv.p.iv, iso(rv.p.due)], [false, 0, 1, '2026-12-27T05:00']);
// An accent slip on a not-yet-due item changes nothing in the schedule.
rv = srsReview(longItem, SRS_Q.near, T0);
assert.deepStrictEqual([rv.counted, rv.p.iv, rv.p.ef, rv.p.due, rv.p.bad], [false, 38, 2.5, longItem.due, 1]);
assert.strictEqual(longItem.bad, 0);
ok('early wrong answer resets to 1 day; early accent slip keeps the schedule; input never mutated');

// A due item (incl. due later today, and old box records) moves the schedule and counts against the cap.
rv = srsReview({ ef: 2.5, iv: 6, n: 2, due: srsDayEnd(T0) - H }, SRS_Q.ok, T0);
assert.deepStrictEqual([rv.counted, rv.p.iv], [true, 15]);
rv = srsReview({ b: 3, due: T0 - DAY, ok: 1, bad: 0 }, SRS_Q.ok, T0);
assert.deepStrictEqual([rv.counted, rv.p.iv], [true, 10]);
rv = srsReview({ ef: 2.5, iv: 6, n: 2, due: srsDayEnd(T0) }, SRS_Q.ok, T0); // due at midnight = tomorrow
assert.deepStrictEqual([rv.counted, rv.p.iv], [false, 6]);
ok('a due review (today, overdue, or old box record) advances the schedule and uses one daily slot');

/* ---------- old box records (before MONFR-18) migrate on their next review ---------- */
p = sm2({ b: 3, due: T0, ok: 5, bad: 2, last: T0 - 4 * DAY }, SRS_Q.ok, T0); // box 3 = 4-day interval
assert.deepStrictEqual([p.n, p.iv, p.ef, p.ok, p.bad], [4, 10, 2.5, 6, 2]);
p = sm2({ b: 0, due: T0, ok: 0, bad: 1 }, SRS_Q.ok, T0);
assert.deepStrictEqual([p.n, p.iv, p.ef], [1, 1, 2.5]);
ok('an old box-3 record continues at 4 x 2.5 = 10 days with its ok/bad counters kept; box 0 starts at 1 day');

/* ---------- "Mai ismétlés": what is due today, in which order, capped per day ---------- */
const prog = {
  'w|abc|rec': { due: T0 - DAY },                       // a word, not conjugation: never listed
  'c|finir|pres': { due: T0 - 3 * DAY, ef: 2.5 },        // 3 days overdue
  'c|aller|pc': { due: T0 - DAY, ef: 1.8 },              // 1 day overdue, harder
  'c|être|pres': { due: T0 - DAY, ef: 2.5 },             // 1 day overdue, easier
  'c|venir|imp': { due: srsDayEnd(T0) - H },             // due later today (23:00): listed
  'c|faire|fs': { due: srsDayEnd(T0) },                  // due at midnight = tomorrow: not listed
  'c|old|pres': { b: 2, due: T0 - 2 * DAY },             // old box record without ease: listed, treated as ease 2.5
  'c|broken|pres': { b: 1 },                             // damaged record (no due): ignored
};
let r = srsDueKeys(prog, T0, 0, SRS_CAP);
assert.deepStrictEqual(Array.from(r.keys), ['c|finir|pres', 'c|old|pres', 'c|aller|pc', 'c|être|pres', 'c|venir|imp']);
assert.strictEqual(r.all, 5);
ok('due list = conjugation items due before midnight, most overdue first, harder (lower ease) first on the same day');

r = srsDueKeys(prog, T0, 18, SRS_CAP);
assert.deepStrictEqual([r.all, r.keys.length], [5, 2]);
r = srsDueKeys(prog, T0, 20, SRS_CAP);
assert.deepStrictEqual([r.all, r.keys.length], [5, 0]);
r = srsDueKeys(prog, T0, 25, SRS_CAP);
assert.strictEqual(r.keys.length, 0);
assert.strictEqual(SRS_CAP, 20);
ok('daily cap is 20: after 18 reviews 2 are offered, after 20 none; the rest stays due for tomorrow');

const many = {};
for (let i = 0; i < 30; i++) many[`c|v${String(i).padStart(2, '0')}|pres`] = { due: T0 - i * H, ef: 2.5 };
r = srsDueKeys(many, T0, 0, SRS_CAP);
assert.deepStrictEqual([r.all, r.keys.length, r.keys[0], r.keys[19]], [30, 20, 'c|v29|pres', 'c|v10|pres']);
ok('30 due items: the 20 most overdue are offered, 10 wait');

// Keys that can no longer be conjugated (verb removed, unknown tense) must not take daily slots.
const blocked = {};
for (let i = 0; i < 25; i++) blocked[`c|gone${String(i).padStart(2, '0')}|pres`] = { due: T0 - 10 * DAY - i * H, ef: 2.5 };
for (let i = 0; i < 5; i++) blocked[`c|v${i}|pres`] = { due: T0 - DAY, ef: 2.5 };
r = srsDueKeys(blocked, T0, 0, SRS_CAP);
assert.strictEqual(r.keys.filter(k => k.startsWith('c|v')).length, 0); // without the filter they would be crowded out
r = srsDueKeys(blocked, T0, 0, SRS_CAP, k => !k.startsWith('c|gone'));
assert.deepStrictEqual([r.all, r.keys.length], [5, 5]);
assert.ok(r.keys.every(k => k.startsWith('c|v')));
ok('unusable keys are filtered before the cap: 25 stale overdue keys do not hide the 5 real ones');

/* ---------- daily counter resets on a new calendar day ---------- */
assert.strictEqual(srsDone({ day: '2026-12-26', n: 7 }, '2026-12-26'), 7);
assert.strictEqual(srsDone({ day: '2026-12-25', n: 20 }, '2026-12-26'), 0);
assert.strictEqual(srsDone(undefined, '2026-12-26'), 0);
assert.strictEqual(iso(srsDayEnd(T0)), '2026-12-27T00:00');
ok('the review counter belongs to one day and restarts at 0 the next day');

console.log(`\n${n} SRS checks passed`);
