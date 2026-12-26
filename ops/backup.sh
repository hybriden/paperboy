#!/usr/bin/env bash
set -euo pipefail
# Why: A backup holds password hashes, tokens and delivery keys, so only the owner may read it.
umask 077
SCRIPT_DIR=$(dirname "$(readlink -f "$0")")
PAPERBOY_DIR=${PAPERBOY_DIR:-$(dirname "$SCRIPT_DIR")}  # the checkout this script ships in
DIR=${PAPERBOY_BACKUP_DIR:-$HOME/paperboy-backups}
TOPIC_FILE=${PAPERBOY_NTFY_TOPIC_FILE:-${XDG_CONFIG_HOME:-$HOME/.config}/paperboy/ntfy-topic}
STAMP=$(date +%Y%m%d-%H%M%S)
mkdir -p "$DIR"
chmod 700 "$DIR"

notify() { # title, priority, tags, body
  curl -fsS -m 10 -H "Title: $1" -H "Priority: $2" -H "Tags: $3" -d "$4" "https://ntfy.sh/$TOPIC" >/dev/null 2>&1 || true
}
fail() {
  # Why: ntfy may be the very thing that is unreachable, so failures go to stderr as well.
  echo "Paperboy backup FAILED: $1 (at $STAMP)" >&2
  notify "Paperboy backup FAILED" high rotating_light "$1 (at $STAMP)"
  exit 1
}
# Why: This must come after fail is defined, or a missing topic file kills the script without a report.
TOPIC=$(cat "$TOPIC_FILE") || fail "cannot read $TOPIC_FILE"

docker exec paperboy-db pg_dump -U paperboy -Fc paperboy > "$DIR/paperboy-$STAMP.dump" || fail "pg_dump failed"
chmod 600 "$DIR/paperboy-$STAMP.dump"
[ -s "$DIR/paperboy-$STAMP.dump" ] || fail "pg_dump produced an empty file"

VOLUME=${PAPERBOY_UPLOADS_VOLUME:-}
if [ -z "$VOLUME" ]; then
  # Why: The api service lists the volume without its project prefix; only the top-level volumes block has the real name.
  VOLUME=$(cd "$PAPERBOY_DIR" 2>/dev/null && docker compose config --format json 2>/dev/null \
    | python3 -c 'import json,sys
try:
    cfg = json.load(sys.stdin)
except Exception:
    sys.exit(0)
src = ""
for v in cfg.get("services", {}).get("api", {}).get("volumes", []) or []:
    if v.get("target") == "/app/uploads" and v.get("type") == "volume":
        src = v.get("source", ""); break
if src:
    print((cfg.get("volumes", {}).get(src) or {}).get("name") or src)' 2>/dev/null) || VOLUME=""
fi
[ -n "$VOLUME" ] || fail "could not determine the uploads volume name from $PAPERBOY_DIR (set PAPERBOY_DIR or PAPERBOY_UPLOADS_VOLUME)"
# Why: Docker creates a missing volume, so a wrong name would back up an empty directory every night and report OK.
docker volume inspect "$VOLUME" >/dev/null 2>&1 || fail "uploads volume '$VOLUME' does not exist (wrong Compose project name?)"

# Why: The container writes the archive as root, so the host user cannot chmod it and the umask must be set inside.
docker run --rm -v "$VOLUME":/data:ro -v "$DIR":/backup alpine \
  sh -c "umask 077; tar czf /backup/uploads-$STAMP.tar.gz -C /data ." || fail "uploads tar failed"

[ -s "$DIR/uploads-$STAMP.tar.gz" ] || fail "uploads tarball is empty"
# Why: The archive is root-owned with mode 600, so listing it as the cron user would always fail.
COUNTS=$(docker run --rm -v "$VOLUME":/data:ro -v "$DIR":/backup alpine \
  sh -c "echo \"\$(tar tzf /backup/uploads-$STAMP.tar.gz | grep -vc '/$') \$(find /data -type f | wc -l)\"") \
  || fail "uploads tarball is unreadable"
ENTRIES=${COUNTS%% *}
LIVE=${COUNTS##* }
if [ "$ENTRIES" -lt 1 ] || { [ "$LIVE" -gt 10 ] && [ "$ENTRIES" -lt $((LIVE / 2)) ]; }; then
  fail "uploads archive has $ENTRIES entries but the volume holds $LIVE files"
fi

docker exec -i paperboy-db pg_restore --list < "$DIR/paperboy-$STAMP.dump" > /dev/null || fail "dump unreadable by pg_restore"

ls -1t "$DIR"/paperboy-*.dump 2>/dev/null | tail -n +15 | xargs -r rm -f
ls -1t "$DIR"/uploads-*.tar.gz 2>/dev/null | tail -n +15 | xargs -r rm -f

SIZE=$(du -sh "$DIR" | cut -f1)
notify "Paperboy backup OK" default white_check_mark "pg + uploads ($ENTRIES files) @ $STAMP — backup dir now $SIZE"
