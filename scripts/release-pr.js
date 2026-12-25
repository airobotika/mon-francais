'use strict';
// MONFR-22: opens or updates the single "Release vX.Y.Z [skip bump]" PR from release/next to main.
// Called by .github/workflows/version-bump.yml (staged in ci/pending-workflows/). Uses Node's fetch,
// so the CI VM needs no gh CLI. Env: GH_TOKEN, REPO (owner/name), VERSION (vX.Y.Z), LEVEL, GITHUB_SHA.

async function upsertReleasePr({ token, repo, version, level, sha, fetchImpl = fetch }) {
  if (!token || !repo || !/^v\d+\.\d+\.\d+$/.test(version || '')) {
    throw new Error(`missing or bad input: repo=${repo} version=${version} token=${token ? 'set' : 'unset'}`);
  }
  const owner = repo.split('/')[0];
  const api = async (path, init = {}) => {
    const r = await fetchImpl(`https://api.github.com/repos/${repo}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'content-type': 'application/json',
      },
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${init.method || 'GET'} ${path}: ${r.status} ${JSON.stringify(body)}`);
    return body;
  };
  const title = `Release ${version} [skip bump]`;
  const body = `Automated ${level || 'patch'} bump to ${version} after ${String(sha || '').slice(0, 7)}. ` +
    `Merging this PR tags main as ${version}.`;
  const open = await api(`/pulls?state=open&base=main&head=${encodeURIComponent(owner + ':release/next')}`);
  if (open.length) {
    await api(`/pulls/${open[0].number}`, { method: 'PATCH', body: JSON.stringify({ title, body }) });
    return { action: 'updated', number: open[0].number, title };
  }
  const pr = await api('/pulls', { method: 'POST', body: JSON.stringify({ title, body, head: 'release/next', base: 'main' }) });
  return { action: 'opened', number: pr.number, title };
}

module.exports = { upsertReleasePr };

if (require.main === module) {
  const e = process.env;
  upsertReleasePr({ token: e.GH_TOKEN, repo: e.REPO, version: e.VERSION, level: e.LEVEL, sha: e.GITHUB_SHA })
    .then(r => console.log(`${r.action} PR #${r.number}: ${r.title}`))
    .catch(err => { console.error(err.message); process.exit(1); });
}
