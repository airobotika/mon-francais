'use strict';
// MONFR-22: release-pr.js against a fake GitHub API: opens a PR when none is open, updates the open one
// otherwise, fails loudly on API errors and bad input.
const assert = require('assert');
const { upsertReleasePr } = require('./release-pr');

let n = 0;
const ok = msg => { n++; console.log('ok  ' + msg); };

function fakeFetch(openPrs, { failOn } = {}) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ method, url, body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers });
    if (failOn === method) return { ok: false, status: 403, json: async () => ({ message: 'nope' }) };
    if (method === 'GET') return { ok: true, status: 200, json: async () => openPrs };
    if (method === 'POST') return { ok: true, status: 201, json: async () => ({ number: 77 }) };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  return { impl, calls };
}

const base = { token: 't0k', repo: 'airobotika/mon-francais', version: 'v1.1.17', level: 'patch', sha: 'abcdef1234567' };

(async () => {
  {
    const f = fakeFetch([]);
    const r = await upsertReleasePr({ ...base, fetchImpl: f.impl });
    assert.deepStrictEqual(r, { action: 'opened', number: 77, title: 'Release v1.1.17 [skip bump]' });
    assert.strictEqual(f.calls.length, 2);
    assert.match(f.calls[0].url, /\/repos\/airobotika\/mon-francais\/pulls\?state=open&base=main&head=airobotika%3Arelease%2Fnext$/);
    assert.strictEqual(f.calls[1].method, 'POST');
    assert.deepStrictEqual(
      { head: f.calls[1].body.head, base: f.calls[1].body.base, title: f.calls[1].body.title },
      { head: 'release/next', base: 'main', title: 'Release v1.1.17 [skip bump]' });
    assert.match(f.calls[1].body.body, /after abcdef1\. Merging this PR tags main as v1\.1\.17\./);
    assert.strictEqual(f.calls[1].headers.authorization, 'Bearer t0k');
    ok('no open release PR: opens one from release/next to main, title carries [skip bump]');
  }
  {
    const f = fakeFetch([{ number: 12 }]);
    const r = await upsertReleasePr({ ...base, version: 'v1.2.0', level: 'minor', fetchImpl: f.impl });
    assert.deepStrictEqual(r, { action: 'updated', number: 12, title: 'Release v1.2.0 [skip bump]' });
    assert.strictEqual(f.calls[1].method, 'PATCH');
    assert.match(f.calls[1].url, /\/pulls\/12$/);
    assert.strictEqual(f.calls.filter(c => c.method === 'POST').length, 0);
    ok('open release PR: updated in place, no second PR');
  }
  {
    const f = fakeFetch([], { failOn: 'POST' });
    await assert.rejects(upsertReleasePr({ ...base, fetchImpl: f.impl }), /POST \/pulls: 403/);
    ok('API refusal (e.g. Actions not allowed to create PRs) fails the step');
  }
  for (const bad of [{ version: '1.1.17' }, { version: '' }, { token: '' }, { repo: '' }]) {
    const f = fakeFetch([]);
    await assert.rejects(upsertReleasePr({ ...base, ...bad, fetchImpl: f.impl }), /missing or bad input/);
    assert.strictEqual(f.calls.length, 0);
  }
  ok('bad input fails before any API call');
  console.log(`release-pr: ${n} passed`);
})().catch(err => { console.error('FAIL', err); process.exit(1); });
