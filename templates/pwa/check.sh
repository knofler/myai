#!/usr/bin/env bash
# templates/pwa/check.sh <base-url>: curl table proving the PWA install files are
# public (200, no login redirect) and served with the right content type.
# Exit 1 if any row fails. bash 3.2 safe.
set -u
BASE="${1:?usage: check.sh https://app.example.com}"
BASE="${BASE%/}"
fail=0
row() { # path expected-type-regex
  local out code ctype
  out=$(curl -s -o /dev/null -w '%{http_code} %{content_type}' --max-time 20 "$BASE$1")
  code=${out%% *}; ctype=${out#* }
  if [ "$code" = "200" ] && printf '%s' "$ctype" | grep -Eqi "$2"; then
    printf '🟩 %-34s %s %s\n' "$1" "$code" "$ctype"
  else
    printf '🟥 %-34s %s %s (want 200 + %s)\n' "$1" "$code" "$ctype" "$2"; fail=1
  fi
}
row /manifest.webmanifest   'application/(manifest\+)?json'
row /sw.js                  'javascript'
row "${OFFLINE_PATH:-/offline.html}" 'text/html'  # OFFLINE_PATH=/offline on cleanUrls sites
row /pwa/pwa.js             'javascript'
row /apple-touch-icon.png   'image/png'
row /icon-32.png            'image/png'
row /icon-192.png           'image/png'
row /icon-512.png           'image/png'
row /icon-maskable-512.png  'image/png'
row /favicon.svg            'image/svg\+xml'
row /pwa/splash-1179x2556.png 'image/png'
# The manifest must also be valid JSON with the fields installability needs.
if command -v python3 >/dev/null 2>&1; then
  curl -s --max-time 20 "$BASE/manifest.webmanifest" | python3 -c '
import json,sys
try:
    m=json.load(sys.stdin)
except ValueError:
    print("🟥 manifest fields  not JSON (login page or 404?)"); sys.exit(1)
need=["name","short_name","start_url","display","icons"]
miss=[k for k in need if k not in m]
sizes={i.get("sizes") for i in m.get("icons",[])}
ok=not miss and m.get("display")=="standalone" and "512x512" in sizes and "192x192" in sizes
print(("🟩" if ok else "🟥")+" manifest fields", "missing "+",".join(miss) if miss else "display="+str(m.get("display"))+" sizes="+",".join(sorted(s for s in sizes if s)))
sys.exit(0 if ok else 1)' || fail=1
fi
exit $fail
