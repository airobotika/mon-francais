#!/bin/sh
# End-to-end check: invites, registration, login, per-user isolation, CLI.
set -eu
cd "$(dirname "$0")/.."
export DATA_DIR="$(mktemp -d)" PORT="${PORT:-3997}"
B="http://127.0.0.1:$PORT"; J='Content-Type: application/json'
# Stub TTS service: accepts the tokens "shared1" and "own1", returns a fake WAV.
# Matches on the URL path only: the server may add query strings (e.g. /voices?lang=fr).
TTS_PORT=$((PORT + 1))
node -e '
require("http").createServer((q, s) => {
  const ok = /^Bearer (shared1|own1)$/.test(q.headers.authorization || "");
  if (!ok) { s.writeHead(401); return s.end("{}"); }
  if (q.url.split("?")[0] === "/voices") { s.writeHead(200, {"Content-Type": "application/json"}); return s.end(JSON.stringify({voices: ["fr_FR-siwis-medium.onnx"], details: [{id: "fr_FR-siwis-medium", lang: "fr_FR", gender: "f", label: "Siwis"}, {id: "hu_HU-anna-medium", lang: "hu_HU", gender: "f", label: "Anna"}]})); }
  if (q.url.split("?")[0] === "/synthesize" && q.method === "POST") { s.writeHead(200, {"Content-Type": "audio/wav"}); return s.end("RIFFfakewav"); }
  s.writeHead(404); s.end();
}).listen(+process.argv[1]);' "$TTS_PORT" & TPID=$!
TTS_URL="http://127.0.0.1:$TTS_PORT" TTS_TOKEN=shared1 node server.js >/dev/null & PID=$!
trap 'kill $PID $TPID 2>/dev/null; rm -rf "$DATA_DIR"' EXIT
sleep 1
fail() { echo "FAIL: $*"; exit 1; }
check() { [ "$1" = "$2" ] || fail "$3 (got $1, want $2)"; echo "ok  $3"; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

check "$(code "$B/")" 302 "unauthenticated / redirects to login"
check "$(code "$B/api/state")" 401 "unauthenticated state is rejected"
check "$(code -X POST -H "$J" -d '{"invite":"NOPE1234","username":"x1","password":"secret1"}' "$B/api/register")" 400 "register without valid invite fails"

I1=$(node cli.js invite "anna" | awk '/^Invite code/{print $3}')
I2=$(node cli.js invite "bela" | awk '/^Invite code/{print $3}')
check "$(code -c "$DATA_DIR/ca" -X POST -H "$J" -d "{\"invite\":\"$I1\",\"username\":\"Anna\",\"password\":\"secret1\"}" "$B/api/register")" 200 "register anna with invite"
check "$(code -X POST -H "$J" -d "{\"invite\":\"$I1\",\"username\":\"eve\",\"password\":\"secret1\"}" "$B/api/register")" 400 "invite cannot be reused"
check "$(code -X POST -H "$J" -d "{\"invite\":\"$I2\",\"username\":\"anna\",\"password\":\"secret1\"}" "$B/api/register")" 409 "duplicate username rejected"
check "$(code -c "$DATA_DIR/cb" -X POST -H "$J" -d "{\"invite\":\"$I2\",\"username\":\"bela\",\"password\":\"secret2\"}" "$B/api/register")" 200 "register bela"

check "$(code -b "$DATA_DIR/ca" -X PUT -H "$J" -d '{"json":"{\"lists\":[],\"who\":\"anna\"}","updatedAt":10}' "$B/api/state")" 200 "anna saves"
check "$(code -b "$DATA_DIR/cb" "$B/api/state")" 204 "bela does not see anna's data"
check "$(code -b "$DATA_DIR/ca" -X PUT -H "$J" -d '{"json":"{}","updatedAt":5}' "$B/api/state")" 409 "older save cannot overwrite newer"
check "$(code -b "$DATA_DIR/ca" -X PUT -d '{"json":"{}","updatedAt":50}' "$B/api/state")" 415 "non-JSON content type rejected (CSRF guard)"
curl -s -b "$DATA_DIR/ca" "$B/api/state" | grep -q '"who\\":\\"anna' || fail "anna reads her data"; echo "ok  anna reads her own data"
curl -s -b "$DATA_DIR/ca" "$B/" | grep -q 'name="mf-user" content="anna"' || fail "page knows user"; echo "ok  page is served with username"

check "$(code "$B/api/dictionary")" 401 "base dictionary requires login"
curl -s -b "$DATA_DIR/cb" "$B/api/dictionary" | head -1 | grep -q '^francia;magyar;tipus;megjegyzes;lecke' || fail "base dictionary served"; echo "ok  base dictionary is served to users"

check "$(code -X POST -H "$J" -d '{}' "$B/api/invites")" 401 "user invites require login"
for n in 1 2 3; do check "$(code -b "$DATA_DIR/cb" -X POST -H "$J" -d "{\"note\":\"friend $n\"}" "$B/api/invites")" 200 "bela creates invite $n"; done
check "$(code -b "$DATA_DIR/cb" -X POST -H "$J" -d '{"note":"friend 4"}' "$B/api/invites")" 403 "4th user invite is refused"
UI=$(curl -s -b "$DATA_DIR/cb" "$B/api/invites" | node -pe 'JSON.parse(require("fs").readFileSync(0)).invites[0].code')
check "$(code -b "$DATA_DIR/ca" -X POST -H "$J" -d "{\"code\":\"$UI\"}" "$B/api/invites/revoke")" 400 "anna cannot revoke bela's invite"
check "$(code -c "$DATA_DIR/cc" -X POST -H "$J" -d "{\"invite\":\"$UI\",\"username\":\"cili\",\"password\":\"secret3\"}" "$B/api/register")" 200 "register cili with bela's invite"
check "$(code -b "$DATA_DIR/cb" -X POST -H "$J" -d "{\"code\":\"$UI\"}" "$B/api/invites/revoke")" 400 "used invite cannot be revoked"
UI2=$(curl -s -b "$DATA_DIR/cb" "$B/api/invites" | node -pe 'JSON.parse(require("fs").readFileSync(0)).invites[1].code')
check "$(code -b "$DATA_DIR/cb" -X POST -H "$J" -d "{\"code\":\"$UI2\"}" "$B/api/invites/revoke")" 200 "bela revokes an open invite"
check "$(code -b "$DATA_DIR/cb" -X POST -H "$J" -d '{"note":"friend 5"}' "$B/api/invites")" 200 "revoking frees a slot"
check "$(code -b "$DATA_DIR/cb" -X POST -H "$J" -d '{"note":"friend 6"}' "$B/api/invites")" 403 "limit holds (1 used + 2 open)"
check "$(code -b "$DATA_DIR/cc" -X POST -H "$J" -d '{}' "$B/api/invites")" 200 "invited users can invite too"

check "$(code "$B/api/tts/status")" 401 "tts status requires login"
curl -s -b "$DATA_DIR/ca" "$B/api/tts/status" | grep -q '"available":false' || fail "tts off by default"; echo "ok  server tts is off by default"
check "$(code -b "$DATA_DIR/ca" "$B/api/tts?text=bonjour")" 403 "tts refused without access"
TTS_TOKEN=shared1 node cli.js tts bela on >/dev/null
curl -s -b "$DATA_DIR/cb" "$B/api/tts/status" | grep -q '"available":true.*"id":"fr_FR-siwis-medium","lang":"fr-FR","gender":"f"' || fail "tts status for enabled user"; echo "ok  admin can enable shared tts (French voices only)"
curl -s -b "$DATA_DIR/cb" "$B/api/tts/status" | grep -q 'hu_HU' && fail "non-French voices hidden"
check "$(curl -s -b "$DATA_DIR/cb" -o /dev/null -w '%{content_type}' "$B/api/tts?text=bonjour&voice=fr_FR-siwis-medium")" "audio/wav" "tts audio is proxied"
check "$(code -b "$DATA_DIR/ca" -X POST -H "$J" -d '{"token":"wrong"}' "$B/api/tts/token")" 400 "invalid own tts token rejected"
check "$(code -b "$DATA_DIR/ca" -X POST -H "$J" -d '{"token":"own1"}' "$B/api/tts/token")" 200 "user saves own tts token"
curl -s -b "$DATA_DIR/ca" "$B/api/tts/status" | grep -q '"available":true,"own":true' || fail "own token works"; echo "ok  own tts token works"
curl -s -b "$DATA_DIR/ca" "$B/api/state" | grep -q 'own1' && fail "token leaked into state"; echo "ok  tts token is not in the user's state"
node cli.js users | grep -q '^anna .*own token' || fail "cli shows tts"; echo "ok  cli users shows tts access"
check "$(code -b "$DATA_DIR/ca" -X POST -H "$J" -d '{"token":""}' "$B/api/tts/token")" 200 "user removes own tts token"
check "$(code -b "$DATA_DIR/ca" "$B/api/tts?text=bonjour")" 403 "tts refused after removing token"

check "$(code -X POST -H "$J" -d '{"username":"anna","password":"wrong"}' "$B/api/login")" 401 "wrong password rejected"
check "$(code -c "$DATA_DIR/ca2" -X POST -H "$J" -d '{"username":"ANNA","password":"secret1"}' "$B/api/login")" 200 "login (case-insensitive username)"
node cli.js passwd anna newpass1 >/dev/null
check "$(code -b "$DATA_DIR/ca" "$B/api/state")" 401 "password reset logs out sessions"
check "$(code -b "$DATA_DIR/cb" -X POST -H "$J" -d '{}' "$B/api/logout")" 200 "logout"
check "$(code -b "$DATA_DIR/cb" "$B/api/me")" 401 "session gone after logout"
node cli.js users | grep -q '^anna' || fail "cli users"; echo "ok  cli lists users"
check "$(code --path-as-is "$B/../store.js")" 404 "no path traversal"
V=$(node -p 'require("./package.json").version')
curl -s "$B/login" | grep -q "v$V" || fail "login page shows version"; echo "ok  login page shows v$V"
curl -s -b "$DATA_DIR/cc" "$B/" | grep -q "v$V" || fail "app shows version"; echo "ok  app page shows v$V"
curl -s "$B/health" | grep -q "\"version\":\"$V\"" || fail "health reports version"; echo "ok  /health reports version"

# MONFR-6: security headers on every response; Secure session cookie in production.
H=$(curl -sI "$B/login")
for h in 'Strict-Transport-Security: max-age=31536000' "Content-Security-Policy: default-src 'self'" "script-src 'self' 'unsafe-inline'" "frame-ancestors 'self'" 'Permissions-Policy: camera=()' 'X-Frame-Options: SAMEORIGIN' 'X-Content-Type-Options: nosniff' 'Referrer-Policy: same-origin'; do
  printf '%s' "$H" | grep -qiF "$h" || fail "/login header: $h"
done; echo "ok  /login sends HSTS, CSP, Permissions-Policy, X-Frame-Options"
for u in /api/me /health /favicon.svg /nope; do
  curl -sI "$B$u" | grep -qi '^Strict-Transport-Security: max-age=' || fail "HSTS on $u"
  curl -sI "$B$u" | grep -qi '^Content-Security-Policy:' || fail "CSP on $u"
done; echo "ok  HSTS and CSP also on API, health, static and 404 responses"
LOGIN='{"username":"cili","password":"secret3"}'
setcookie() { curl -s -D - -o /dev/null -X POST -H "$J" -d "$LOGIN" "$1/api/login" | grep -i '^Set-Cookie:'; }
setcookie "$B" | grep -qi 'Secure' && fail "dev run (no NODE_ENV) must keep a non-Secure cookie"
echo "ok  plain-http dev run keeps a non-Secure cookie"
P2=$((PORT + 10))
for envv in NODE_ENV=production COOKIE_SECURE=1; do
  P2=$((P2 + 1))
  env "$envv" PORT=$P2 node server.js >/dev/null & PID2=$!
  sleep 1
  kill -0 $PID2 2>/dev/null || fail "$envv server did not start on port $P2"
  C=$(setcookie "http://127.0.0.1:$P2" || true); kill $PID2 2>/dev/null; wait $PID2 2>/dev/null || true
  printf '%s' "$C" | grep -qi '; Secure' || fail "$envv login cookie is Secure"
  echo "ok  $envv: login cookie is Secure without X-Forwarded-Proto"
done
echo "All good."
