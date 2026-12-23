#!/bin/sh
# MONFR-23: the return-visit counter records one visit per user per UTC day, server-side, and survives restarts.
set -eu
cd "$(dirname "$0")/.."
export DATA_DIR="$(mktemp -d)" PORT="${PORT:-3987}"
B="http://127.0.0.1:$PORT"; J='Content-Type: application/json'
PID=
start() { node server.js >/dev/null 2>&1 & PID=$!; i=0; until curl -s "$B/health" >/dev/null 2>&1; do i=$((i+1)); [ $i -lt 50 ] || { echo "FAIL: server did not start"; exit 1; }; sleep 0.1; done; }
stop() { [ -n "$PID" ] || return 0; kill "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true; PID=; }
trap 'stop; rm -rf "$DATA_DIR"' EXIT
fail() { echo "FAIL: $*"; exit 1; }
check() { [ "$1" = "$2" ] || fail "$3 (got $1, want $2)"; echo "ok  $3"; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
days() { node -e 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).days.join(",")) } catch { console.log("none") }' "$DATA_DIR/users/$1/visits.json"; }
TODAY=$(node -p 'new Date().toISOString().slice(0, 10)')
YDAY=$(node -p 'new Date(Date.now() - 86400e3).toISOString().slice(0, 10)')

node cli.js create-user anna secret1 >/dev/null
node cli.js create-user bela secret2 >/dev/null
start
check "$(code -c "$DATA_DIR/ca" -X POST -H "$J" -d '{"username":"anna","password":"secret1"}' "$B/api/login")" 200 "anna logs in"
check "$(days anna)" none "a login alone is not a visit yet (no logged-in request)"
for n in 1 2 3; do code -b "$DATA_DIR/ca" "$B/api/state" >/dev/null; done
code -b "$DATA_DIR/ca" "$B/" >/dev/null
check "$(days anna)" "$TODAY" "several requests on one day = one visit day"
check "$(code "$B/api/state")" 401 "logged-out request is rejected"
check "$(days bela)" none "nobody else gets a visit from a logged-out request"

stop; start
code -b "$DATA_DIR/ca" "$B/api/state" >/dev/null
check "$(days anna)" "$TODAY" "after a restart the day is still there, not counted twice"

# Pretend anna's only earlier visit was yesterday, then let her come back today through the server.
stop
printf '{"username":"anna","days":["%s"],"updatedAt":1}' "$YDAY" > "$DATA_DIR/users/anna/visits.json"
start
code -b "$DATA_DIR/ca" "$B/api/state" >/dev/null
check "$(days anna)" "$YDAY,$TODAY" "a visit on a new day after a restart is added (return visit)"
OUT=$(node cli.js visits --json)
check "$(echo "$OUT" | node -pe 'const m = JSON.parse(require("fs").readFileSync(0)); [m.users, m.returningUsers, m.returnVisits, m.returnUserRate].join("/")')" "1/1/1/100" "CLI counter report: 1 user, 1 returning, 1 return visit, 100%"

# A damaged counter file must not break the app and must not wipe history: the unreadable file is
# moved aside (visits.json.corrupt-<time>) before the rewrite (MONFR-24 QA fix).
stop
printf '{"username":"anna","days":["%s","%s"],"updatedAt":1}\n{bad' "$YDAY" "$TODAY" > "$DATA_DIR/users/anna/visits.json"
start
check "$(code -b "$DATA_DIR/ca" "$B/api/state")" 204 "request still works with a corrupt counter file"
check "$(days anna)" "$TODAY" "the rewritten counter file holds today's visit"
KEPT=$(ls "$DATA_DIR/users/anna/" | grep -c '^visits\.json\.corrupt-' || true)
check "$KEPT" 1 "the damaged file is kept aside, not overwritten"
check "$(tail -1 "$DATA_DIR/users/anna/"visits.json.corrupt-*)" "{bad" "the kept-aside file still holds the damaged content"
stop

# Metrics on fixed data: the definitions used for the baseline.
node -e '
const assert = require("assert");
const { metrics } = require("./visits");
const data = {
  a: ["2026-11-01", "2026-11-03", "2026-11-20"],   // returns within 7 days once (11-01 -> 11-03)
  b: ["2026-11-02"],                               // never returns
  c: ["2026-11-25", "2026-11-26"],                 // after the 7-day cutoff for until=2026-11-30
};
const m = metrics(data, { since: "2026-11-01", until: "2026-11-30" });
assert.deepStrictEqual([m.users, m.returningUsers, m.returnUserRate, m.visitDays, m.returnVisits], [3, 2, 66.7, 6, 3]);
// eligible days: d <= 11-23 -> a: 11-01, 11-03, 11-20; b: 11-02  = 4; returned within 7: a 11-01 only = 1
assert.deepStrictEqual(m.return7d, { eligibleDays: 4, returnedWithin7: 1, rate: 25 });
const w = metrics(data, { since: "2026-11-02", until: "2026-11-30" });
assert.strictEqual(w.rows.find(r => r.username === "a").days, 2, "since cuts earlier days");
assert.strictEqual(metrics({}, {}).returnUserRate, null, "no users = no rate, not 0%");
console.log("ok  metric definitions (return-user rate, 7-day return rate, window cut)");
'

# Backups source reads the dated save files.
mkdir -p "$DATA_DIR/users/cili/backups"
for d in 2026-11-01 2026-11-04 2026-11-30; do echo '{}' > "$DATA_DIR/users/cili/backups/state-$d.json"; done
echo '{}' > "$DATA_DIR/users/cili/backups/legacy-state-2026-10-01.json"
OUT=$(node cli.js visits --source backups --until 2026-11-30 --exclude anna,bela --json)
check "$(echo "$OUT" | node -pe 'const m = JSON.parse(require("fs").readFileSync(0)); [m.users, m.visitDays, m.return7d.returnedWithin7, m.return7d.eligibleDays].join("/")')" "1/3/1/2" "backups source: dated saves are visit days, legacy files ignored"
echo "visits test: all passed"
