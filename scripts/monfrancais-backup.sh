#!/usr/bin/env bash
# MONFR-7: nightly off-site backup of the mon-francais data volume.
# Volume kfy12vc4abtwfhxa4r4f5otv_mon-francais-data (Coolify app mon-francais,
# uuid kfy12vc4abtwfhxa4r4f5otv) lives on neuro; this copies it over ssh to
# niko:/mnt/backup/monfrancais with 14-day retention.
# Pattern: goorg-backup.sh (read-only tar over ssh, integrity check, retention)
# plus the sheepmobot-style freshness guard and a Discord alert, so a failed
# or missed run is never silent. The volume holds scrypt-hashed passwords,
# live session tokens and user data: keep the destination private (700).
set -euo pipefail

VOL="kfy12vc4abtwfhxa4r4f5otv_mon-francais-data"
DEST="/mnt/backup/monfrancais"
KEEP_DAYS=14
STAMP=$(date -u +%Y%m%d-%H%M%S)
HERMES=${HERMES_BIN:-/home/csiszi/.hermes/hermes-agent/venv/bin/hermes}

alert() {
  [ -x "$HERMES" ] && "$HERMES" send --to discord:#general "monfrancais backup: $1" >/dev/null 2>&1 || echo "hermes send failed"
}
fail() { alert "$1"; exit 1; }

mkdir -p "$DEST"
chmod 700 "$DEST"

# Freshness guard: an archive older than 36h means the previous night's run
# failed or niko was down. Alert, but still make tonight's archive.
newest=$(ls -1t "$DEST"/monfrancais-*.tar 2>/dev/null | head -1 || true)
if [ -n "$newest" ]; then
  age_h=$(( ( $(date +%s) - $(stat -c %Y "$newest") ) / 3600 ))
  if [ "$age_h" -ge 36 ]; then alert "newest archive is ${age_h}h old - the previous run failed or was missed"; fi
fi

# 1. Copy the volume out as a tar over ssh (read-only mount; the app keeps running).
#    The disposable TTS audio cache (/data/tts-cache, MONFR-14) is excluded: it
#    is regenerable, it would bloat the archive, and clips written during the
#    copy would otherwise break the file-count check below.
ssh -o BatchMode=yes neuro \
  "docker run --rm -v '$VOL':/v:ro alpine tar cf - --exclude=./tts-cache -C /v ." \
  > "$DEST/monfrancais-$STAMP.tar.part" || fail "tar copy from neuro failed"

# 2. Integrity: the archive must list cleanly and hold at least as many files
#    as the volume (counted right after the copy, cache excluded on both sides).
#    The app may add files while the tar runs - that is fine; losing files is not.
tar tf "$DEST/monfrancais-$STAMP.tar.part" >/dev/null 2>&1 || fail "integrity check failed (tar listing)"
src_n=$(ssh -o BatchMode=yes neuro "docker run --rm -v '$VOL':/v:ro alpine find /v -type f -not -path '/v/tts-cache/*'" 2>/dev/null | wc -l)
tar_n=$(tar tf "$DEST/monfrancais-$STAMP.tar.part" | grep -cv '/$' || true)
[ "$src_n" -gt 0 ] || fail "volume appears empty ($src_n files)"
[ "$tar_n" -ge "$src_n" ] || fail "file count mismatch: volume=$src_n archive=$tar_n"

mv "$DEST/monfrancais-$STAMP.tar.part" "$DEST/monfrancais-$STAMP.tar"
echo "$(date -u +%FT%TZ) OK monfrancais-$STAMP.tar files=$tar_n bytes=$(stat -c %s "$DEST/monfrancais-$STAMP.tar")"

# 3. Retention: keep 14 days of archives.
find "$DEST" -name 'monfrancais-*.tar' -mtime +"$KEEP_DAYS" -delete
find "$DEST" -name 'monfrancais-*.tar.part' -mtime +"$KEEP_DAYS" -delete