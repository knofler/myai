#!/usr/bin/env bash
# offsite_backup.sh — encrypted offsite push of the brain store + gateway/CLI
# config to S3-compatible object storage (ADR-038). Durability beyond a single
# machine: a stolen laptop or dead disk must not be able to take the brain
# with it.
#
# Distinct from scripts/myai_backup.sh (single-machine snapshot to a local
# .tar.gz — this script REUSES it to build the snapshot) and from the gateway
# Mongo DR tooling (ADR-037: task/plan data). This is the OFFSITE leg: the
# snapshot is encrypted AND authenticated client-side, pushed to a BYO bucket, and
# pruned remotely by per-host retention count.
#
#   ./scripts/offsite_backup.sh                        # snapshot → encrypt → upload → prune
#   ./scripts/offsite_backup.sh --quiet                 # print only the uploaded object name
#   ./scripts/offsite_backup.sh --fetch latest --out f   # download+decrypt newest → plain myai-backup archive
#   ./scripts/offsite_backup.sh --fetch <object> --out f # download+decrypt a specific object
#
# INERT until configured: with OFFSITE_S3_BUCKET unset (env and
# $MYAI_HOME/offsite-backup.conf both), every mode exits 0 having touched
# nothing — safe to schedule fleet-wide before any bucket exists.
#
# NEVER uploads plaintext: a configured bucket with no passphrase source
# (OFFSITE_BACKUP_PASSPHRASE_FILE / OFFSITE_BACKUP_PASSPHRASE) is a hard
# exit 2, not a silent unencrypted upload.
#
# Object name:  myai-offsite-<host>-<YYYYMMDD-HHMMSS>.tar.gz.enc
# Format:       v1 = "MYAIOFB" + version byte + salt + AES-256-CBC ciphertext +
#               HMAC-SHA256 tag (encrypt-then-MAC, PBKDF2-derived separate keys);
#               a wrong passphrase or any tampering fails before anything is
#               written. Legacy "Salted__" objects still restore. scripts/lib/offsite_crypt.sh
# Recovery:     --fetch latest --out b.tar.gz  →  myai restore b.tar.gz
# Status file:  $MYAI_HOME/offsite-backup.last (mirrors the .last convention)
#
# Config keys + client contract: see scripts/lib/offsite.sh header.
set -euo pipefail

usage() { sed -n '2,34p' "$0" | sed 's/^# \{0,1\}//'; }

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lib/offsite.sh
. "$HERE/lib/offsite.sh" || { echo "✗ scripts/lib/offsite.sh missing — broken checkout" >&2; exit 2; }
# shellcheck source=lib/offsite_crypt.sh
. "$HERE/lib/offsite_crypt.sh" || { echo "✗ scripts/lib/offsite_crypt.sh missing — broken checkout" >&2; exit 2; }

MODE=backup
QUIET=0 FETCH_KEY="" OUT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --fetch) MODE=fetch; shift; FETCH_KEY="${1:?--fetch needs 'latest' or an object name}" ;;
    --out) shift; OUT="${1:?--out needs a path}" ;;
    --quiet|-q) QUIET=1 ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "offsite_backup: unknown flag $1" >&2; usage >&2; exit 2 ;;
    *) echo "offsite_backup: unexpected argument $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

say() { [ "$QUIET" = "1" ] || echo "$@"; }

offsite_load_conf
LAST_RUN_FILE="$MYAI_HOME/offsite-backup.last"

if ! offsite_configured; then
  say "— offsite backup not configured (OFFSITE_S3_BUCKET unset) — inert, nothing to do —"
  say "  Configure a BYO bucket via env or $MYAI_HOME/offsite-backup.conf (see scripts/lib/offsite.sh)"
  exit 0
fi

command -v openssl >/dev/null 2>&1 || { echo "✗ openssl not found — required for client-side encryption" >&2; exit 2; }
command -v "$OFFSITE_CRYPT_PY" >/dev/null 2>&1 || { echo "✗ python3 not found — required for the authenticated (HMAC) backup format" >&2; exit 2; }

if ! offsite_resolve_passphrase; then
  echo "✗ OFFSITE_S3_BUCKET is set but no passphrase source is configured" >&2
  echo "  (set OFFSITE_BACKUP_PASSPHRASE_FILE or OFFSITE_BACKUP_PASSPHRASE)" >&2
  echo "  Refusing to upload the brain unencrypted — offsite objects MUST be ciphertext (ADR-038)." >&2
  exit 2
fi

write_status() {
  # $1=result $2=object $3=detail
  mkdir -p "$(dirname "$LAST_RUN_FILE")"
  {
    echo "timestamp: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "bucket: $OFFSITE_S3_BUCKET"
    echo "object: ${2:-none}"
    echo "result: $1"
    echo "detail: $3"
  } > "$LAST_RUN_FILE"
}

STAGE="$(mktemp -d -t myai-offsite.XXXXXX)"
trap 'rm -rf "$STAGE"' EXIT

# ── fetch mode: download + decrypt back to a plain myai-backup archive ──────
if [ "$MODE" = "fetch" ]; then
  [ -n "$OUT" ] || { echo "✗ --fetch requires --out <file>" >&2; exit 2; }
  KEY="$FETCH_KEY"
  if [ "$KEY" = "latest" ]; then
    KEY="$(offsite_latest_key)"
    [ -n "$KEY" ] || { echo "✗ no offsite objects found under s3://$OFFSITE_S3_BUCKET/$OFFSITE_S3_PREFIX/" >&2; exit 1; }
  fi
  if ! offsite_s3 get "$(offsite_s3_url "$KEY")" "$STAGE/fetched.enc"; then
    echo "✗ download failed: $(offsite_s3_url "$KEY")" >&2
    exit 1
  fi
  # offsite_crypt_decrypt authenticates a v1 object (HMAC) BEFORE decrypting;
  # a legacy object is decrypted and accepted only as a real myai-backup
  # archive (#651). Either way a failed fetch leaves no file behind.
  rc=0; offsite_crypt_decrypt "$STAGE/fetched.enc" "$STAGE/fetched.tar.gz" || rc=$?
  case "$rc" in
    0) ;;
    3) echo "✗ $KEY is not a recognised offsite backup format (unknown header or newer format version)" >&2; exit 1 ;;
    *) echo "✗ decryption failed for $KEY — wrong passphrase, or the object was tampered with / truncated" >&2; exit 1 ;;
  esac
  mkdir -p "$(dirname "$OUT")"
  mv -f "$STAGE/fetched.tar.gz" "$OUT"
  if [ "$QUIET" = "1" ]; then
    printf '%s\n' "$OUT"
  else
    echo "✓ Fetched + decrypted $KEY → $OUT"
    echo "  Restore with: myai restore $OUT"
  fi
  exit 0
fi

# ── backup mode ──────────────────────────────────────────────────────────────
HOST="$(hostname -s 2>/dev/null | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9\n' '-' | sed 's/^-*//;s/-*$//')"
[ -n "$HOST" ] || HOST="host"
TS="$(date +%Y%m%d-%H%M%S)"
OBJECT="myai-offsite-$HOST-$TS.tar.gz.enc"

# 1) snapshot — reuse the single-machine tool so the archive format (and its
#    `myai restore` round-trip) stays a single source of truth
if ! bash "$HERE/myai_backup.sh" --out "$STAGE/plain.tar.gz" --quiet >/dev/null; then
  write_status "FAIL" "" "local snapshot failed (myai_backup.sh)"
  echo "✗ local snapshot failed — nothing uploaded" >&2
  exit 1
fi

# 2) encrypt + authenticate client-side (format v1) — the bucket only ever sees
#    ciphertext, and any change to it is detected on fetch
if ! offsite_crypt_encrypt "$STAGE/plain.tar.gz" "$STAGE/$OBJECT"; then
  write_status "FAIL" "" "encryption failed"
  echo "✗ encryption failed — nothing uploaded" >&2
  exit 1
fi

# 3) upload
if ! offsite_s3 put "$STAGE/$OBJECT" "$(offsite_s3_url "$OBJECT")"; then
  write_status "FAIL" "$OBJECT" "upload failed to s3://$OFFSITE_S3_BUCKET/$OFFSITE_S3_PREFIX/"
  echo "✗ upload failed — backup is NOT offsite for this run" >&2
  exit 1
fi

size="$(du -h "$STAGE/$OBJECT" 2>/dev/null | cut -f1 | tr -d ' ')"

# 4) remote retention — keep the newest $OFFSITE_REMOTE_KEEP objects FOR THIS
#    HOST (other hosts pushing to the same bucket are never pruned from here)
pruned=0
if [ "$OFFSITE_REMOTE_KEEP" -gt 0 ] 2>/dev/null; then
  host_keys="$(offsite_ls_keys | grep -F "myai-offsite-$HOST-" | offsite_sort_by_ts || true)"
  total="$(printf '%s\n' "$host_keys" | grep -c . || true)"
  if [ "$total" -gt "$OFFSITE_REMOTE_KEEP" ]; then
    while IFS= read -r old; do
      [ -n "$old" ] || continue
      if offsite_s3 rm "$(offsite_s3_url "$old")"; then
        pruned=$((pruned + 1))
      else
        say "⚠ failed to prune remote object $old (left in place)"
      fi
    done < <(printf '%s\n' "$host_keys" | head -n "$((total - OFFSITE_REMOTE_KEEP))")
  fi
fi

write_status "PASS" "$OBJECT" "uploaded (${size:-?}), pruned $pruned"

if [ "$QUIET" = "1" ]; then
  printf '%s\n' "$OBJECT"
else
  echo "✓ Offsite backup uploaded: $(offsite_s3_url "$OBJECT") (${size:-?})"
  [ "$pruned" -gt 0 ] && echo "  pruned $pruned older remote object(s) (keep=$OFFSITE_REMOTE_KEEP per host)"
  echo "  Verify restorability with: $HERE/offsite_restore_drill.sh"
  echo "  Recover with: $0 --fetch latest --out backup.tar.gz && myai restore backup.tar.gz"
fi
