# MONFR-23: return-visit counter and baseline

## What is counted

- **Visit**: a UTC calendar day on which a user made at least one logged-in request.
- **Return visit**: any visit day after the user's first one.
- The counter lives on the data volume at `/data/users/<username>/visits.json` (`{ username, days: [...], updatedAt }`).
  It is written atomically, survives restarts and redeploys, and is included in the volume backup (MONFR-7).
- It is recorded in `currentUser()` in `server.js`, so every logged-in request counts. The app page always calls
  `GET /api/state` on load (`cache: 'no-store'`, never cached by `sw.js`), so a page opened from the service
  worker cache (`mf-pages`) is still counted whenever the phone is online. Fully offline use is not counted.
- Logins alone don't count; the next logged-in request does. A counter error is logged and never breaks the request.
- A damaged `visits.json` is never silently overwritten: it is moved to `visits.json.corrupt-<time>` and kept on
  the volume, and the counter restarts with the next visit (MONFR-24 QA fix).
- A logged-in tab left open across UTC midnight adds a visit day on its next background sync, even with no user
  action, so the count can run slightly high.

## Report

```
make visits CONTAINER=<app container>                       # live counter (from deploy onwards)
make visits CONTAINER=<c> SOURCE=backups SINCE=2026-11-19 UNTIL=2026-12-18   # history from dated saves
make visits ... EXCLUDE=csiszi JSON=1
```

Metrics, for the days in the window:

| Metric | Definition |
|---|---|
| return-user rate | users with 2+ visit days / users with 1+ visit day |
| 7-day return rate | visit days followed by another visit by the same user within 7 days / visit days that have a full observed week after them (day <= UNTIL - 7) |
| return visits | visit days minus users |

## Baseline (recorded 2026-12-21, pre-slice data)

Source: `users/<u>/backups/state-YYYY-MM-DD.json`. `store.writeState` writes one dated file per user per UTC
day with a save and keeps it forever, so this is a per-user activity history back to the first account
(2026-11-19). A save day is a visit day, but a visit without a save leaves no file, so this is a **lower bound**.
There is no other usable log: the app writes no access log, and the Traefik access log on neuro rotates by size
and held only about 90 minutes (2026-12-21 13:06-14:33 UTC), mostly `/health` checks.

Window: **2026-11-19 .. 2026-12-18**. MONFR-14 (Felolvaso slice) auto-deployed 2026-12-19 ~21:00 UTC, so the
window ends on the last full day before it. Every number below predates the slice.

| | All 4 users | Excluding csiszi (founder/admin) |
|---|---|---|
| Users active | 4 | 3 |
| Returning users (2+ days) | 2 | 1 |
| **Return-user rate** | **50%** | **33.3%** |
| Visit days | 22 | 9 |
| **7-day return rate** | **17/21 = 81%** | **5/9 = 55.6%** |

Per user (visit days, first, last, 7-day returned/eligible):
csiszi 13, 11-19, 12-15, 12/12 · fanni 7, 11-19, 12-03, 5/7 · kesz.emci 1, 12-05, 12-05, 0/1 · mami 1, 11-28, 11-28, 0/1.

Caveats:
- 4 users and one month: one person changes the rate by 25 points. Treat the bar as a guide, not a statistic.
- Two of four users have not been back since early December (fanni last 12-03, kesz.emci 12-05).
- The counter sees more visits than the backups (it counts opens without saves). Compare like with like:
  `SOURCE=backups` before vs after the slice, and use the counter as the primary number from deploy onwards.
- The test window is 14 days, so do not compare it with the 30-day table above. The like-for-like pre-slice
  window (5-18 Dec, 14 days) had 1 returning user (csiszi, 5 visit days): 1 of the 2 accounts active in that
  window (50%), or 1 of the 4 family accounts (25%). State which denominator the success bar uses.

## How Elena verifies

1. Tests: `make test` (includes `scripts/visits-test.sh`: one visit per day, logged-out requests not counted,
   survives restart, return day added after restart, damaged file kept aside (visits.json.corrupt-<time>) and the counter restarted, metric definitions on fixed data).
2. Baseline reproduces from the live volume after deploy:
   `ssh neuro`, then `make visits CONTAINER=<app container> SOURCE=backups SINCE=2026-11-19 UNTIL=2026-12-18`
   (or `docker exec <c> node cli.js visits --source backups --since 2026-11-19 --until 2026-12-18`).
   Raw check: `docker exec <c> sh -c 'ls /data/users/*/backups'`.
3. Counter live: open the app logged in, then `docker exec <c> cat /data/users/<you>/visits.json` shows today.
   Restart the app in Coolify and check that the file and the day are still there.
4. Cache case: install or open the app, go offline, open from the cache (not counted), go online, reload (counted once).
