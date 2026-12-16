# Mon Français — project overview (MONFR-1)

Written 2026-12-16 by Orion (Full-Stack Orchestrator), from a full read of
`airobotika/mon-francais` at `main` = `c483dc1`, plus live checks of the
production site and CI history. Every statement below was verified this day
unless marked otherwise.

## What it is

monfrancais.hu is a multi-user, invite-only French practice web app for
Hungarian speakers: lesson-based vocabulary, conjugation drills and
read-aloud text-to-speech, with per-user progress storage. The UI is in
Hungarian. It is free software (AGPL-3.0-or-later), copyright A.I. Robotika
Kft., currently at version 1.1.16.

What the app does, per user:

- **Vocabulary lessons** built from a shared base dictionary
  (`dictionary/base.csv`, French–Hungarian, read fresh on every request) plus
  the user's own imported CSV lists. Lessons can be switched on/off; progress
  is tracked per word.
- **Conjugation drills** ("Ragozó szótár"): any verb in 12 tenses grouped by
  mood (indicative, conditional, subjunctive, imperative), with tap-to-hear
  rows and a "play all" mode. The conjugation engine lives between
  `/*ENGINE*/` markers in `public/index.html` and is also unit-tested in Node.
- **Felolvasó** (read-aloud): paste up to 5000 characters of French text, it
  is spoken sentence by sentence in the chosen voice, with slow mode.
- **Voices**: browser voices by default (filter by accent and gender), plus
  optional server voices proxied from `tts.airobotika.com` (Piper fast voices,
  OmniVoice expressive voices). Tokens live only in the server-side account
  file, never reach the browser.
- **Külső anyagok**: curated external French-learning sites for children and
  14+, with a suggested routine.
- **Memory hooks**: editable Hungarian mnemonics per tense and irregular verb.

Access is invite-only: accounts are created with a single-use invite code
(14-day expiry, default limit 3 invites per user via `USER_INVITE_LIMIT`;
admins make unlimited invites with `make invite`). Invited users can invite
others too.

## Stack and structure

Deliberately tiny: **zero npm dependencies**. The server uses Node built-ins
only (`http`, `fs`, `crypto` scrypt, `fetch`). ~2,560 lines of code total.

| File | Role |
|---|---|
| `server.js` (296 ln) | HTTP server: static files, auth, invites, state API, TTS proxy, rate limits |
| `store.js` (222 ln) | File-based storage for accounts, invites, sessions, per-user state |
| `cli.js` (132 ln) | Admin CLI, driven through the `Makefile` |
| `public/index.html` (1221 ln) | The whole app UI + conjugation engine (between `/*ENGINE*/` markers) |
| `public/login.html` | Login / registration page |
| `dictionary/base.csv` | Shared base dictionary (columns: `francia;magyar;tipus;megjegyzes;lecke`) |
| `scripts/conj-test.js` | Node unit test of the conjugation engine (169 checks) |
| `scripts/smoke-test.sh` | End-to-end test against a throwaway server (49 checks) |
| `Makefile` | `run`, `dev`, `test`, `up/down/logs` + all admin commands |
| `Dockerfile`, `docker-compose.yml` | `node:22-alpine`, app on port 3000, named volume `mon-francais-data` at `/data` |
| `.github/workflows/version-bump.yml` | The only CI workflow (see below; currently failing) |

Server API: `/api/register`, `/api/login`, `/api/logout`, `/api/me`,
`/api/state` (GET/PUT with `updatedAt` conflict guard), `/api/dictionary`,
`/api/invites`, `/api/invites/revoke`, `/api/tts`, `/api/tts/status`,
`/api/tts/token`, `/health`.

Security properties worth knowing (all present in code): scrypt-hashed
passwords; `HttpOnly` + `SameSite=Lax` session cookie (Secure on HTTPS);
CSRF guard by requiring `application/json` content type (415 otherwise);
brute-force limit of 10 failed login/register attempts per IP per 15 min;
TTS proxy limit of 600 requests per user per 10 min; path-traversal rejected;
`X-Content-Type-Options: nosniff`.

Data layout (volume `mon-francais-data`, survives redeploys):
`/data/accounts/<user>.json`, `/data/invites/`, `/data/sessions/`,
`/data/users/<user>/state.json`, plus one state snapshot per day per user
kept forever. Users can download their own backup from Settings.

## How to run it locally

Requirements: Node >= 18 (the Docker image uses Node 22), `make`, `curl`.

```
make run     # http://localhost:3000, data in ./data
make dev     # same, restarts on file changes (node --watch)
make test    # conj-test.js + smoke-test.sh on a throwaway data dir
make up      # docker compose up -d --build (same as production image)
```

First account: `make invite NOTE="me"` prints a single-use invite code/link,
or `make create-user NAME=me` to skip the invite. Other admin commands:
`make users`, `make invites`, `make passwd NAME=…`, `make tts NAME=… ON=1`,
`make delete-user NAME=…`, `make import-legacy NAME=…`. Use `COMPOSE=1` or
`CONTAINER=<name>` to run them against a running container instead of locally.
Usernames are passed as `NAME=`, not `USER=`.

Relevant env vars: `PORT` (3000), `DATA_DIR` (`./data` locally, `/data` in
Docker), `PUBLIC_URL` (full invite links), `USER_INVITE_LIMIT` (default 3),
`COOKIE_SECURE=*** `TTS_URL` / `TTS_TOKEN` (shared server voices),
`CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` (service-token headers for
the TTS service). No secrets are needed to run or test locally — the smoke
test stubs the TTS service.

## Deployment and live state (verified 2026-12-16)

- Production: https://monfrancais.hu, Cloudflare-proxied (apex A + www CNAME)
  to neuro (Hetzner), served by Coolify app **mon-francais**
  (uuid `kfy12vc4abtwfhxa4r4f5otv`), Docker Compose build pack, branch `main`.
- Live check today: `/health` returns `{"ok":true,"version":"1.1.16"}` —
  matching repo `main` (`c483dc1`); `/` answers 302 to login in 0.11 s.
  Production runs current code.
- **Auto-deploy is inert.** The Coolify flag is ON, but the repo has zero
  webhooks and the org has no Coolify GitHub App; every recent deployment has
  `is_webhook=false`. Merges to `main` deploy nothing. Deploy manually:
  `POST /api/v1/deploy?uuid=kfy12vc4abtwfhxa4r4f5otv&force=true` on the niko
  hub. Full map: `docs/MONFR-2-hosting.md` (company memory).
- neuro accepts 80/443 only from Cloudflare IP ranges (WEB-12, since
  2026-12-16): the site must stay Cloudflare-proxied or it is unreachable.
- Secrets: the MONFR-3 audit (2026-12-16) verified no secret was ever
  committed (all branches, tags, PR heads); runtime secrets (`TTS_TOKEN`,
  CF Access client id/secret) live only in Coolify env on neuro.

## Tests

`make test` = `scripts/conj-test.js` (169 checks of the conjugation engine,
runs in plain Node) + `scripts/smoke-test.sh` (49 end-to-end checks:
registration with invites, invite reuse/revocation/limits, login, per-user
data isolation, stale-save rejection, CSRF content-type guard, dictionary
serving, TTS enable/disable/own-token/rate paths, password reset logging out
sessions, path traversal, version in footer and `/health`).

**Current state: the smoke test fails on `main` — test-side drift, app
healthy.** Two failures, both re-verified today:

1. The stub TTS service in `smoke-test.sh` answers only `q.url === "/voices"`,
   but `server.js:94` calls `${TTS_URL}/voices?lang=fr`, so the stub 404s and
   the check "tts status for enabled user" fails. Broken since `fa8d3b9`
   (2026-12-04). One-line fix: match the URL with `startsWith("/voices")`.
2. The footer checks grep for `v$V</footer>`, but commit `c483dc1` (2026-12-08)
   added a source link and logo inside the footer after the version. One-line
   fix: grep for `"v$V"` instead.

Verified (previous session, 2026-12-16): with those two one-line test fixes
the full suite passes — exit 0, 49 smoke + 169 conj checks. No application
code change is needed; the app itself passes every behavioral check.

Recommendation: small follow-up ticket to land the two test fixes and add a
CI job that runs `make test` (see CI below for why this matters).

## CI

One workflow exists: `.github/workflows/version-bump.yml`. On every push to
`main` it bumps the patch version (`#minor`/`#major` in the PR title escalate,
`[skip bump]` skips), commits `Release vX.Y.Z`, tags it and pushes.

**It has been failing on every push since 2026-12-08** (runs 48050868376,
48034808651, 48014041091; last success 2026-12-07 produced v1.1.16, the
current last tag). Cause: the org ruleset "main/master protection" now
requires pull requests for `main` with bypass limited to OrganizationAdmin;
`github-actions[bot]` pushes are rejected. Fix options, all needing a human:

1. Add the GitHub Actions app/bot to the ruleset bypass list (org admin).
2. Rework the workflow to open a release PR instead of pushing (workflow
   changes must be merged by a human per the standing TERRA-14 rule).
3. Bump versions manually and tag by hand.

**No CI runs the tests.** Nothing executes `make test` on push or PR — that
is why the smoke test sat broken for 12 days unnoticed. A tests workflow
should be added (through a human at merge time, per the standing rule).

Stale metadata tracked in MONFR-11: `package.json` engines says `node >=18`
while Docker and the workflow use Node 22; the workflow pins
`actions/checkout@v4` / `actions/setup-node@v4`.

## Issues, PRs, branches (verified 2026-12-16)

- Open issues: **0** (the repo has never had an issue). Open PRs: **0**.
- All **19 PRs are merged** (#1–#19, newest #19 "Favicons and app icons",
  2026-12-04).
- Remote branches: 15 besides `main`. 13 are merged/squashed into `main`;
  two are stale leftovers safe to delete: `header-voice-switcher` and
  `make-tts-usage` (both 2026-11-28; their features landed via other merged
  PRs).

## Broken or unfinished list

1. **Smoke test red on `main`** since 12-04 (two one-line test-side fixes;
   app healthy). No ticket yet — recommend filing one.
2. **Version-bump CI red** on every push since 12-08 (org ruleset blocks the
   Actions bot). Needs an org-admin decision among the three options above.
3. **No test CI at all** — regressions in `make test` go unnoticed.
4. **Auto-deploy inert** — merges deploy nothing; manual deploy required
   (documented workaround above). Worth fixing properly (webhook or Coolify
   GitHub App) or turning the flag off to avoid a false sense of safety.
5. **Project record mismatch**: the Company OS project points at
   `airobotika/monfrancais`, which does not exist (GitHub 404); the real repo
   is `airobotika/mon-francais`. MONFR-11 covers the rename. Note: this
   mismatch also swallowed MONFR-1's first documentation commit attempt
   earlier today — the ticket's repo binding must point at the real repo.
6. Minor: `engines`/action-pin staleness (MONFR-11); two stale remote
   branches; `initial-dictionary-data/` (the hand-built source of
   `base.csv`) is intentionally not committed; Canadian French exists only as
   a browser voice; the first OmniVoice sentence after idle can take ~20 s
   while the model loads (documented in README).

Nothing else is visibly broken: the server, auth, storage, admin CLI, Docker
build and production deploy all check out, and the feature set matches the
README end to end.
