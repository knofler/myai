#!/usr/bin/env bash
# offsite_crypt.sh — AUTHENTICATED encryption for offsite backup objects
# (ADR-038 amendment, 2026-10-27). Sourced by offsite_backup.sh and
# offsite_restore_drill.sh; the passphrase is read from $OFFSITE_PP (env only).
#
# WHY. The original format was `openssl enc -aes-256-cbc -pbkdf2`: confidential
# but NOT authenticated. A wrong passphrase "decrypts" with exit 0 whenever the
# garbage ends in valid PKCS#7 padding (~1 in 256), and a flipped ciphertext
# byte goes unnoticed until the archive check. #651 papered over that with an
# archive check after decryption; this format makes tampering and a wrong key
# fail BEFORE anything is decrypted or written.
#
# FORMAT v1 (encrypt-then-MAC), all of it covered by the tag except the tag:
#
#   "MYAIOFB" (7 bytes) | version 0x01 (1) | salt (16) | ciphertext | tag (32)
#
#   keys       prk = PBKDF2-HMAC-SHA256(passphrase, salt, 600000 iters, 32 bytes)
#              — ONE PBKDF2 block, so a defender pays exactly what an attacker
#              pays per guess — then HKDF-Expand-SHA256 (RFC 5869; extract is
#              skipped, prk is already a uniform PRF output):
#                enc key = HMAC(prk, "myai-offsite/v1/enc" | 0x01)
#                mac key = HMAC(prk, "myai-offsite/v1/mac" | 0x01)
#   cipher     AES-256-CBC (openssl enc), keyed from the enc key alone
#   tag        HMAC-SHA256(mac key, magic | version | salt | ciphertext)
#
# Decrypt reads the object ONCE: one pass streams the ciphertext into a private
# stage dir while feeding the MAC, then compares the tag (constant time). Only
# when it matches is that same staged copy decrypted (no re-read of the source,
# so no time-of-check/time-of-use gap); the plaintext is moved to the
# destination on success. Derived keys travel between processes in the
# environment, never on argv — visible to the SAME user via `ps eww`, the same
# trust boundary as OFFSITE_PP itself. A version byte other than
# 0x01 is refused as unsupported (forward compatibility), not guessed at.
#
# LEGACY: objects written before v1 start with openssl's "Salted__" header.
# They still decrypt (AES-256-CBC, -md sha256 -pbkdf2 -iter 200000) and are
# accepted only when the result is a real myai-backup archive (gzip tar
# carrying manifest.json) — the #651 validation. New objects are always v1.
#
#   offsite_crypt_format <file>          → v1 | legacy | unsupported | unknown
#   offsite_crypt_encrypt <in> <out>     → rc 0, writes a v1 object
#   offsite_crypt_decrypt <in> <out>     → rc 0 decrypted to <out>
#                                          rc 1 wrong passphrase / tampered /
#                                               truncated (nothing written)
#                                          rc 3 unsupported or unknown format
#
# Needs openssl and python3 (stdlib only). bash 3.2-safe; sourced, not executed.

OFFSITE_CRYPT_MAGIC="MYAIOFB"
OFFSITE_CRYPT_ITER=600000         # PBKDF2 for format v1
OFFSITE_CRYPT_LEGACY_ITER=200000  # pre-v1 "Salted__" objects
OFFSITE_CRYPT_PY="${PYTHON_BIN:-python3}"

offsite_crypt_format() {
  local f="$1" head
  [ -f "$f" ] || { echo unknown; return 0; }
  head="$(head -c 8 "$f" 2>/dev/null | od -An -tx1 | tr -d ' \n')"
  case "$head" in
    4d5941494f464201) echo v1 ;;            # "MYAIOFB" + 0x01
    4d5941494f4642*)  echo unsupported ;;   # our magic, a version we don't know
    53616c7465645f5f) echo legacy ;;        # "Salted__"
    *)                echo unknown ;;
  esac
}

offsite_crypt_encrypt() {
  local in="$1" out="$2" keys ek mk stage tmpct rc=0
  [ -n "${OFFSITE_PP:-}" ] || { echo "offsite_crypt: OFFSITE_PP is empty" >&2; return 2; }
  stage="$(mktemp -d -t offsite-crypt.XXXXXX)" || return 2
  tmpct="$stage/ct"
  # salt + keys from one python call; keys reach openssl via the environment.
  keys="$(OFFSITE_PP="$OFFSITE_PP" "$OFFSITE_CRYPT_PY" -c '
import hashlib, hmac, os, sys
salt = os.urandom(16)
prk = hashlib.pbkdf2_hmac("sha256", os.environ["OFFSITE_PP"].encode(), salt, int(sys.argv[1]), 32)
ek = hmac.new(prk, b"myai-offsite/v1/enc\x01", hashlib.sha256).digest()
mk = hmac.new(prk, b"myai-offsite/v1/mac\x01", hashlib.sha256).digest()
print(salt.hex(), ek.hex(), mk.hex())' "$OFFSITE_CRYPT_ITER")" || { rm -rf "$stage"; return 2; }
  # Split without a here-string (bash 3.2 backs those with a temp file — key
  # material must not touch disk). The three fields are hex, so no globbing.
  # shellcheck disable=SC2086
  set -- $keys
  local salt="$1"; ek="$2"; mk="$3"
  OFB_EK="$ek" openssl enc -aes-256-cbc -md sha256 -pbkdf2 -iter 1 -nosalt \
    -pass env:OFB_EK -in "$in" -out "$tmpct" 2>/dev/null || rc=2
  if [ "$rc" = 0 ]; then
    OFB_MK="$mk" "$OFFSITE_CRYPT_PY" - "$OFFSITE_CRYPT_MAGIC" "$salt" "$tmpct" "$stage/obj" <<'PY' || rc=2
import hashlib, hmac, os, sys
magic, salt_hex, ct_path, out_path = sys.argv[1:5]
header = magic.encode() + b"\x01" + bytes.fromhex(salt_hex)
mac = hmac.new(bytes.fromhex(os.environ["OFB_MK"]), digestmod=hashlib.sha256)
with open(ct_path, "rb") as src, open(out_path, "wb") as dst:
    dst.write(header); mac.update(header)
    for chunk in iter(lambda: src.read(1 << 20), b""):
        dst.write(chunk); mac.update(chunk)
    dst.write(mac.digest())
PY
  fi
  [ "$rc" = 0 ] && { mv -f "$stage/obj" "$out" || rc=2; }
  rm -rf "$stage"
  return "$rc"
}

# _offsite_crypt_valid_archive <file> → rc 0 when it is a gzip tar carrying
# manifest.json (the #651 check that keeps a legacy wrong-key decrypt out).
_offsite_crypt_valid_archive() {
  local list NL=$'\n'
  list="$(tar -tzf "$1" 2>/dev/null)" || return 1
  # Match in-shell, no pipe: `printf | grep -q` on a big listing let grep exit
  # on the first hit, printf took SIGPIPE, and under the caller's pipefail a
  # valid legacy archive was rejected as "decryption failed".
  case "$NL$list$NL" in
    *"${NL}manifest.json${NL}"*|*"${NL}./manifest.json${NL}"*) return 0 ;;
  esac
  return 1
}

offsite_crypt_decrypt() {
  local in="$1" out="$2" fmt stage tmpct tmpout ek rc=0
  [ -n "${OFFSITE_PP:-}" ] || { echo "offsite_crypt: OFFSITE_PP is empty" >&2; return 2; }
  fmt="$(offsite_crypt_format "$in")"
  case "$fmt" in v1|legacy) ;; *) return 3 ;; esac
  stage="$(mktemp -d -t offsite-crypt.XXXXXX)" || return 2
  tmpct="$stage/ct"; tmpout="$stage/plain"
  case "$fmt" in
    v1)
      # ONE read of the object: stream the ciphertext into the private stage
      # while feeding the MAC; on a tag mismatch delete it and stop. Only the
      # authenticated staged copy is decrypted. The enc key comes back on
      # stdout (never argv).
      ek="$(OFFSITE_PP="$OFFSITE_PP" "$OFFSITE_CRYPT_PY" - "$in" "$tmpct" "$OFFSITE_CRYPT_ITER" <<'PY'
import hashlib, hmac, os, sys
path, ct_path, iters = sys.argv[1], sys.argv[2], int(sys.argv[3])
HDR, TAG = 7 + 1 + 16, 32
with open(path, "rb") as f:
    size = os.fstat(f.fileno()).st_size
    if size < HDR + 16 + TAG:          # header + at least one AES block + tag
        sys.exit(1)
    header = f.read(HDR)
    prk = hashlib.pbkdf2_hmac("sha256", os.environ["OFFSITE_PP"].encode(), header[8:24], iters, 32)
    ek = hmac.new(prk, b"myai-offsite/v1/enc\x01", hashlib.sha256).digest()
    mk = hmac.new(prk, b"myai-offsite/v1/mac\x01", hashlib.sha256).digest()
    mac = hmac.new(mk, header, hashlib.sha256)
    remaining = size - HDR - TAG
    with open(ct_path, "wb") as out:
        while remaining > 0:
            chunk = f.read(min(1 << 20, remaining))
            if not chunk:
                break
            remaining -= len(chunk); mac.update(chunk); out.write(chunk)
    tag = f.read(TAG)
if remaining != 0 or len(tag) != TAG or not hmac.compare_digest(mac.digest(), tag):
    os.remove(ct_path)
    sys.exit(1)
print(ek.hex())
PY
)" || rc=1
      if [ "$rc" = 0 ]; then
        OFB_EK="$ek" openssl enc -d -aes-256-cbc -md sha256 -pbkdf2 -iter 1 -nosalt \
          -pass env:OFB_EK -in "$tmpct" -out "$tmpout" 2>/dev/null || rc=1
      fi
      ;;
    legacy)
      openssl enc -d -aes-256-cbc -md sha256 -pbkdf2 -iter "$OFFSITE_CRYPT_LEGACY_ITER" \
        -in "$in" -out "$tmpout" -pass env:OFFSITE_PP 2>/dev/null || rc=1
      [ "$rc" = 0 ] && { _offsite_crypt_valid_archive "$tmpout" || rc=1; }
      ;;
  esac
  [ "$rc" = 0 ] && { mv -f "$tmpout" "$out" || rc=2; }
  rm -rf "$stage"
  return "$rc"
}
