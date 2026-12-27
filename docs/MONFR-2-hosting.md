# MONFR-2: How monfrancais.hu is served, and whether a merge to main deploys

Verified: 2026-12-16 (all checks re-run and dated below; evidence from curl,
Cloudflare DNS API, Coolify API, GitHub API, and `docker ps` on the origin).
Servers are referenced by name only — no origin IPs or SSH usernames here, per
the standing documentation rule.

## 1. Live status (verified 2026-12-16 15:55 UTC)

| Check | Result |
|---|---|
| `https://monfrancais.hu` | HTTP 302 → `/login` (Cloudflare-proxied, `cf-cache-status: DYNAMIC`) |
| `https://monfrancais.hu/login` | HTTP 200, serves the Mon Français login page |
| `https://www.monfrancais.hu` | HTTP 301 → `https://monfrancais.hu/` |
| Live build | container image tag `c483dc1` = current `main` HEAD → live site is current |

## 2. Serving map

```
visitor → Cloudflare (DNS + edge TLS, proxied) → neuro (Hetzner)
        → Traefik (origin TLS) → Coolify app "mon-francais" → container
```

- **Domain:** monfrancais.hu (apex) and www.monfrancais.hu.
- **DNS/proxy:** Cloudflare zone, active. Apex is an A record, www a CNAME;
  both are proxied (orange cloud), so the origin is not exposed in DNS.
- **Origin server:** neuro (Hetzner), by name only.
- **App:** Coolify application `mon-francais`, uuid `kfy12vc4abtwfhxa4r4f5otv`,
  docker-compose build pack, built from branch `main` of
  `airobotika/mon-francais`, domain `https://monfrancais.hu`.
  Status: running, healthy.
- **Container:** `app-kfy12vc4abtwfhxa4r4f5otv-20261208T113322`, up 8 days,
  healthy, image tag `c483dc1` (= main HEAD at verification time).
- **TLS:** edge certificate from Cloudflare; origin certificate is Let's Encrypt
  (issuer YR2) issued via Traefik ACME, valid to 2027-03-08.

### Repository name note

The project resource lists the repo as `airobotika/monfrancais`, but that path
returns 404 on GitHub. The real repository — the one Coolify builds from and the
one MONFR-3 audited — is **`airobotika/mon-francais`** (with hyphen). This
document lives there.

## 3. Does a merge to main deploy? No.

The Coolify auto-deploy flag is **ON** (`is_auto_deploy_enabled = true`), but it
is **inert**. Evidence, verified 2026-12-16:

1. **Zero webhooks** on `airobotika/mon-francais` (GitHub API `GET /repos/.../hooks`
   returns an empty list) — re-confirmed at 15:55 UTC this session.
2. **No Coolify GitHub App** installed on the `airobotika` org (only the
   "render" app is present), so Coolify cannot receive push events either way.
3. **All 10 most recent deployment records** for the app show
   `is_webhook = false` — every deployment so far was manual.
4. **No cron** on the origin or hub that triggers deployments of this app.

This is the same inert-flag pattern already documented for goorg-blue,
goorg-green and orgos (company memory, 2026-12-15): the flag says "auto-deploy"
but with no webhook and no app, nothing fires.

**Conclusion:** merging to `main` deploys nothing. The live site keeps running
the old build until someone deploys manually.

## 4. How to deploy (manual route)

From the Coolify hub (niko), with a hub API token:

1. Trigger a deployment:
   `POST /api/v1/deploy?uuid=kfy12vc4abtwfhxa4r4f5otv&force=true`
2. Poll the deployments endpoint for the app uuid until the new record's
   `status` is `finished`.
3. Verify: container image tag equals the new main HEAD, and
   `https://monfrancais.hu/login` returns 200.

Alternatively, deploy from the Coolify UI: Applications → mon-francais → Deploy.

## 5. Recommendation

- Turn the inert auto-deploy flag **off** for this app (consistent with the
  ORG-116 recommendation for the goorg apps), so the flag state matches reality.
- If automatic deploys are ever wanted, the real fix is a repo webhook plus a
  Coolify GitHub App on the org — a deliberate decision, not the current state.
- Correct the project resource to point at `airobotika/mon-francais`.