#!/usr/bin/env node
// MONFR-28: the "Mai ismétlés" page (#mai) against the real dictionary.
// scripts/srs-test.js checks the schedule with made-up keys. This test runs the whole page script from
// public/index.html in a minimal fake browser, loads the real dictionary/base.csv through the page's own loader
// (loadBaseCached -> parseCSV -> mapRows -> makeWord), seeds due review keys built from those verbs, and checks
// the real lookup (srsResolver) and the rendered rows (rToday):
//   - every key the drill can create for a dictionary verb resolves to a row with verb, meaning and tense
//   - keys for removed verbs (in no list any more, even if they still conjugate), unknown tenses or damaged keys
//     are left out and take no daily slot
//   - no rendered row has a blank cell; an own-list verb saved without a meaning shows "—"
// No dependencies; time zone pinned so the day boundary is the same everywhere.
'use strict';
process.env.TZ = 'UTC';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const csv = fs.readFileSync(path.join(root, 'dictionary', 'base.csv'), 'utf8');

/* ---------- minimal fake browser ---------- */
// Anything the page touches that this test does not care about: every property is another stub, calls return stubs.
function stub() {
  const own = {};
  return new Proxy(function () {}, {
    get(_, p) {
      if (p in own) return own[p];
      if (p === Symbol.toPrimitive) return () => '';
      if (p === Symbol.iterator) return function* () {};
      if (p === 'then') return undefined; // not a promise
      return stub();
    },
    set(_, p, v) { own[p] = v; return true; },
    apply: () => stub(),
    construct: () => stub(),
  });
}
const app = { innerHTML: '' };                       // #app: the test reads what the page renders into it
const store = new Map();
const localStorage = {
  getItem: k => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: k => store.delete(k),
};
const document = {
  querySelector: s => (s === '#app' ? app : s.startsWith('meta') ? null : stub()),
  querySelectorAll: () => [],
  addEventListener() {},
  contains: () => false,
  documentElement: stub(),
  body: stub(),
  visibilityState: 'visible',
};
const ctx = {
  console, document, localStorage,
  location: { hash: '', origin: 'http://test.local', pathname: '/', href: 'http://test.local/' },
  navigator: {},
  fetch: () => new Promise(() => {}),               // no network: the page keeps its cached dictionary
  setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
  addEventListener() {}, scrollTo() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  Audio: function () { return stub(); },
};

// The dictionary as the browser has it cached from /api/dictionary (server.js sends dictionary/base.csv as is).
const BKEY = 'monfrancais.base';
assert.ok(html.includes(`const BKEY='${BKEY}';`), 'dictionary cache key changed in index.html');
// The user's saved state: settings as for a new user, with the review schedule (prog) seeded below.
const KEY = 'monfrancais.v1:'; // no <meta name="mf-user"> in the fake page
assert.ok(html.includes("const KEY='monfrancais.v1:'+USER;"), 'state key changed in index.html');

const NOW = Date.now();
const DAY = 864e5, H = 3600e3;
// Each scenario gets its own context: the page script declares top-level const/let and can only run once per context.
function page(prog, srsStats, verbLists = []) {
  const c = { ...ctx };
  c.window = c;
  vm.createContext(c);
  store.clear();
  localStorage.setItem(BKEY, csv);
  localStorage.setItem(KEY, JSON.stringify({ v: 1, prog, verbLists, stats: { days: {}, ...(srsStats ? { srs: srsStats } : {}) }, updatedAt: 1 }));
  for (const f of ['twisters.js', 'numbers.js', path.join('audio', 'numbers', 'manifest.js')]) {
    const p = path.join(root, 'public', f);
    if (fs.existsSync(p)) vm.runInContext(fs.readFileSync(p, 'utf8'), c, { filename: f });
  }
  const s = html.indexOf('<script>\n'), e = html.indexOf('</script>', s);
  assert.ok(s > 0 && e > s, 'inline page script not found');
  vm.runInContext(html.slice(s + '<script>\n'.length, e), c, { filename: 'index.html' });
  const run = code => vm.runInContext(code, c);
  return {
    run,
    render() { app.innerHTML = ''; run('rToday()'); return app.innerHTML; },
  };
}

// Rendered rows of the #mai table: [verb, meaning, tense, when].
function rows(out) {
  const table = (out.match(/<table class="words">([\s\S]*?)<\/table>/) || [])[1] || '';
  return [...table.matchAll(/<tr><td><b>(.*?)<\/b><div class="small muted">(.*?)<\/div><\/td><td>(.*?)<\/td><td[^>]*>(.*?)<\/td><\/tr>/g)]
    .map(m => m.slice(1, 5));
}
const statWaiting = out => Number((out.match(/<b>(\d+)<\/b><span>vár ma<\/span>/) || [])[1]);
const statDone = out => (out.match(/<b>(\d+ \/ \d+)<\/b><span>napi keretből kész<\/span>/) || [])[1];

let n = 0;
const ok = msg => { n++; console.log('ok  ' + msg); };

/* ---------- the real dictionary, read by the page itself ---------- */
const P0 = page({});
const verbs = JSON.parse(P0.run('JSON.stringify(listVerbs())'));      // verbs of the base dictionary, as the drill sees them
const tenses = JSON.parse(P0.run('JSON.stringify(TENSES.map(t=>t[0]))'));
const baseWords = P0.run('BASE.reduce((a,l)=>a+l.words.length,0)');
assert.ok(baseWords > 400, `base dictionary loaded too few words: ${baseWords}`);
assert.ok(verbs.length >= 20, `base dictionary gave too few verbs: ${verbs.length}`);
const csvHu = new Map(csv.split('\n').slice(1).map(l => l.split(';')).filter(r => r[1]).map(r => [r[0].trim(), r[1].trim()]));
for (const v of verbs) assert.ok(csvHu.get(v.src) === v.hu, `verb ${v.src}: meaning ${JSON.stringify(v.hu)} is not the one in base.csv`);
ok(`page loaded dictionary/base.csv: ${baseWords} words, ${verbs.length} verbs, each with its base.csv meaning`);

// Every key the Ragozás drill can create for a dictionary verb (same formula as ACT.startc: 'c|'+v.fr+'|'+tense,
// only tenses the verb has forms in).
const realKeys = JSON.parse(P0.run(`JSON.stringify(listVerbs().flatMap(v=>{const c=conjugate(v.src);
  return TENSES.map(t=>t[0]).filter(t=>hasForms(c,t)).map(t=>'c|'+v.fr+'|'+t)}))`));
assert.ok(realKeys.length > verbs.length * 5, `too few drill keys: ${realKeys.length}`);

/* ---------- every real key resolves to a full row ---------- */
{
  const prog = {};
  realKeys.forEach((k, i) => { prog[k] = { ef: 2.5, iv: 1, n: 1, due: NOW - DAY - i * 60e3 }; });
  const P = page(prog);
  const res = JSON.parse(P.run(`JSON.stringify(Object.keys(S.prog).map(k=>{const it=srsResolver()(k);
    return it&&{k:it.k,fr:it.v.fr,hu:it.v.hu,tense:it.tense,label:TN[it.tense][1]}}))`));
  const byFr = new Map(verbs.map(v => [v.fr, v]));
  const bad = res.filter((r, i) => !r || r.k !== realKeys[i] || !r.fr.trim() || !r.hu.trim() || !r.label.trim() ||
    r.hu !== byFr.get(r.fr).hu);
  assert.deepStrictEqual(bad, [], 'some dictionary keys do not resolve to verb + base.csv meaning + tense');
  ok(`all ${realKeys.length} drill keys of the ${verbs.length} dictionary verbs resolve to verb + base.csv meaning + tense name`);

  // The page shows the first 20 of them (daily cap), every cell filled, in schedule order.
  const out = P.render();
  const r = rows(out);
  assert.strictEqual(r.length, 20);
  assert.strictEqual(statWaiting(out), 20);
  assert.strictEqual(statDone(out), '0 / 20');
  for (const row of r) assert.ok(row.every(cell => cell.trim()), `blank cell in row ${JSON.stringify(row)}`);
  // most overdue first: the last seeded keys are the oldest
  const want = realKeys.slice(-20).reverse().map(k => {
    const [, fr, t] = k.split('|');
    return [fr, byFr.get(fr).hu, P.run(`TN[${JSON.stringify(t)}][1]`)];
  });
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  assert.deepStrictEqual(r.map(x => x.slice(0, 3)), want.map(w => w.map(esc)));
  assert.match(out, new RegExp(`További ${realKeys.length - 20} esedékes a napi kereten felül`));
  ok('#mai shows 20 rows (daily cap), most overdue first, no blank cell; the rest is reported as waiting');
}

/* ---------- broken keys are left out and take no daily slot ---------- */
// Removed verb (not a verb at all any more), unknown tense, and damaged keys. Made more overdue than the real ones,
// so without the filter they would come first and use up the day.
const broken = [
  'c|maison|pres', 'c|bonjour|pc', 'c|xqzw|imp',               // verb text that cannot be conjugated
  'c|parler|zz', 'c|être|', 'c|aller|PRES', 'c|finir|subj_old', // unknown tense
  'c|', 'c||pres', 'c|pres',                                     // damaged keys
  'c|gommer|pres', 'c|gommer|pc',                                // a real verb in no list any more (deleted from the
];                                                               // dictionary or an own verb list): it still conjugates
const REMOVED = 'gommer';
{
  const P = page({});
  for (const k of broken.slice(0, 3)) {
    const fr = k.split('|')[1];
    assert.strictEqual(P.run(`!!conjugate(${JSON.stringify(fr)})`), false, `${fr} unexpectedly conjugates; pick another removed verb`);
  }
  for (const k of broken.slice(3, 7)) {
    const t = k.slice(k.lastIndexOf('|') + 1);
    assert.strictEqual(P.run(`!!TN[${JSON.stringify(t)}]`), false, `tense ${t} unexpectedly exists`);
  }
  // The removed verb must still conjugate (so only list membership can leave it out) and be in no list.
  assert.strictEqual(P.run(`!!conjugate(${JSON.stringify(REMOVED)})`), true, `${REMOVED} no longer conjugates`);
  assert.strictEqual(P.run(`[...listVerbs(),...BUILTIN].some(v=>v.fr===${JSON.stringify(REMOVED)})`), false,
    `${REMOVED} is in the dictionary now; pick another removed verb`);
}
const stale = {};
for (let i = 0; i < 30; i++) stale[broken[i % broken.length] + (i < broken.length ? '' : `#${i}`)] = { ef: 1.3, iv: 1, n: 0, due: NOW - 30 * DAY - i * H };
const real5 = [realKeys[0], realKeys[1], realKeys[realKeys.length - 1], realKeys[7], realKeys[42]];
{
  const prog = { ...stale };
  real5.forEach((k, i) => { prog[k] = { ef: 2.5, iv: 1, n: 1, due: NOW - DAY + i * 60e3 }; });
  const P = page(prog);
  const resolved = JSON.parse(P.run(`JSON.stringify(Object.keys(S.prog).filter(k=>!srsResolver()(k)))`));
  assert.deepStrictEqual(resolved.sort(), Object.keys(stale).sort());
  ok(`${Object.keys(stale).length} broken keys (removed verb, unknown tense, damaged) do not resolve`);

  const out = P.render();
  const r = rows(out);
  assert.deepStrictEqual(r.map(x => x[0]), real5.map(k => k.split('|')[1]));
  assert.strictEqual(statWaiting(out), 5);
  assert.strictEqual(statDone(out), '0 / 20');
  assert.ok(!/További \d+ esedékes/.test(out), 'broken keys are counted as waiting over the cap');
  for (const row of r) assert.ok(row.every(cell => cell.trim()), `blank cell in row ${JSON.stringify(row)}`);
  ok('#mai lists exactly the 5 real keys though 30 broken keys are more overdue; no blank row, none reported waiting');

  // Starting the review serves the same 5 items and nothing from the broken keys.
  const served = JSON.parse(P.run('ACT.starttoday();JSON.stringify(SES&&SES.queue.map(x=>x.k))'));
  assert.deepStrictEqual([...served].sort(), [...real5].sort());
  ok('"Ismétlés indítása" serves the 5 real keys only');

  // Grading all 5 uses 5 slots; the broken keys keep their schedule untouched and use none.
  P.run(`for(const k of ${JSON.stringify(real5)})grade(k,'ok',false)`);
  const after = JSON.parse(P.run('JSON.stringify({srs:S.stats.srs,stale:Object.fromEntries(Object.entries(S.prog).filter(([k])=>!srsResolver()(k)))})'));
  assert.strictEqual(after.srs.n, 5);
  assert.deepStrictEqual(after.stale, stale);
  const out2 = P.render();
  assert.strictEqual(statDone(out2), '5 / 20');
  assert.strictEqual(rows(out2).length, 0);
  assert.match(out2, /Mára nincs esedékes ragozás/);
  ok('after the 5 reviews the counter is 5 / 20, the list is empty, broken keys keep their schedule');
}

// With 17 of 20 slots used today, the 3 remaining slots go to real keys, not to the broken ones.
{
  const prog = { ...stale };
  real5.forEach((k, i) => { prog[k] = { ef: 2.5, iv: 1, n: 1, due: NOW - DAY + i * 60e3 }; });
  const day = new Date(NOW).toISOString().slice(0, 10);
  const P = page(prog, { day, n: 17 });
  const out = P.render();
  assert.deepStrictEqual(rows(out).map(x => x[0]), real5.slice(0, 3).map(k => k.split('|')[1]));
  assert.strictEqual(statDone(out), '17 / 20');
  assert.match(out, /További 2 esedékes a napi kereten felül/);
  ok('with 17/20 used, the last 3 slots go to real keys; "2 more waiting" counts real keys only');
}

/* ---------- only broken keys due: nothing to do, no slot taken ---------- */
{
  const P = page({ ...stale });
  const out = P.render();
  assert.strictEqual(rows(out).length, 0);
  assert.strictEqual(statWaiting(out), 0);
  assert.match(out, /Mára nincs esedékes ragozás/);
  assert.strictEqual(P.run('conjDue()'), 0);
  ok('only broken keys due: "nothing due today", menu badge 0');
}

/* ---------- own verb list: a verb saved without a meaning still shows, with "—" ---------- */
{
  const lists = [{ id: 'v1', name: 'Igelista 1', verbs: [{ fr: REMOVED, hu: '' }] }];
  const P = page({ [`c|${REMOVED}|pres`]: { ef: 2.5, iv: 1, n: 1, due: NOW - DAY } }, null, lists);
  const r = rows(P.render());
  assert.deepStrictEqual(r.map(x => x.slice(0, 3)), [[REMOVED, '—', 'Présent']]);
  ok('a verb in an own list with no meaning is still reviewed; its meaning cell shows "—", not blank');
}

console.log(`\n${n} Mai ismétlés checks passed`);
