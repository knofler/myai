#!/usr/bin/env bash
# ============================================================================
# auth0_provision.sh — one Auth0 Regular Web App per personal app, wired into
# that repo's gitignored local env and its Vercel env (Preview by default).
# ============================================================================
# Operator request via personal (mail-aeb6f0ca, 2026-11-25). DRY-RUN BY DEFAULT:
# nothing is created in Auth0 and nothing is written anywhere without --apply.
#
#   ./scripts/auth0_provision.sh                 # plan every app in config/auth0_apps.txt
#   ./scripts/auth0_provision.sh --only plank    # plan one app
#   ./scripts/auth0_provision.sh --apply [--only plank] [--no-vercel] [--no-local]
#                                [--vercel-env preview|production]  (default preview)
#
# CREDENTIALS. A dedicated M2M app ("myai-provisioner") in the personal tenant,
# kept in a gitignored file OUTSIDE every repo, by default
#   ~/.myai/secrets/auth0-provisioner.env        (override: AUTH0_PROVISIONER_ENV)
# holding exactly three KEY=VALUE lines:
#   AUTH0_DOMAIN=<tenant>.auth0.com
#   AUTH0_M2M_CLIENT_ID=...
#   AUTH0_M2M_CLIENT_SECRET=...
# The file is PARSED, never sourced, and must not be group/world readable.
# Scopes the M2M app needs: read:clients create:clients update:clients.
# (read:client_keys is optional: without it the secret of an app that ALREADY
# exists cannot be read back, so an existing app whose secret is not already in
# the local env file is reported, not guessed.)
#
# SECRET HYGIENE. No secret ever appears on a command line (ps-visible) or in
# output: the token request body is built by jq from the environment, the bearer
# header goes to curl as a header FILE, and Vercel values are fed on stdin from a
# 0600 temp file. Output prints env NAMES, never values.
#
# IDEMPOTENT. Apps are matched, in order, by client_metadata.myai_app == <name>,
# then by the exact Auth0 display name in column 8 of the apps file (ADOPT an app
# that already exists, e.g. "Blue Grey Boxes"), then legacy name "myai-app-<name>".
# An app whose display name matches but has no tag and no column 8 is REFUSED
# (never duplicated). Present -> PATCH only the URL lists, as the UNION of live and
# desired (adds only, never removes; name, grants and auth method are untouched)
# plus the myai_app tag; the dry-run prints the per-list diff against live.
# Absent -> create. The app's DISPLAY name on create is the product's own name
# (a0_display_name) because Universal Login reads "continue to <name>". Env keys
# are upserted (replaced in place, never duplicated). Vercel uses `env add --force`.
#
# Tests: scripts/tests/test_auth0_provision.sh (AUTH0_PROVISION_LIB_ONLY=1).
# ============================================================================
set -euo pipefail

A0_HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
A0_ROOT="$(cd "$A0_HERE/.." && pwd)"
A0_APPS_FILE="${AUTH0_APPS_FILE:-$A0_ROOT/config/auth0_apps.txt}"
A0_CREDS_FILE="${AUTH0_PROVISIONER_ENV:-$HOME/.myai/secrets/auth0-provisioner.env}"
A0_PREFIX="myai-app-"

A0_DOMAIN="" A0_M2M_ID="" A0_M2M_SECRET="" A0_TOKEN=""
A0_TMP=""
# Vercel env target. Default preview: production env is a prod change and
# needs the operator's named go, so it must be asked for explicitly.
A0_VERCEL_ENV="${A0_VERCEL_ENV:-preview}"

a0_log()  { printf '%s\n' "$*"; }
a0_warn() { printf 'WARN  %s\n' "$*" >&2; }
a0_die()  { printf 'ERROR %s\n' "$*" >&2; exit 1; }

a0_tmp() {
  if [ -z "$A0_TMP" ]; then
    A0_TMP="$(mktemp -d -t auth0-provision.XXXXXX)"
    chmod 700 "$A0_TMP"
  fi
  printf '%s' "$A0_TMP"
}
# a0_tmp is mostly called inside $(...), a subshell, so it can only REUSE a dir;
# a dir created there is lost to the parent (the auth header written into it
# is never found, and the dir leaks). a0_init_tmp must run once in the parent
# shell before any a0_tmp call. main does this right after setting the trap.
a0_init_tmp() { a0_tmp >/dev/null; }
a0_cleanup() { [ -n "$A0_TMP" ] && rm -rf "$A0_TMP"; return 0; }

# ---- config ---------------------------------------------------------------

# Emits one normalised record per app:
#   name|repo|vercel_dir|env_file|style|callback|origins|existing
# Column 8 (optional) is the Auth0 display name of an app that ALREADY exists and
# must be adopted, with '_' standing for a space ("Blue_Grey_Boxes"); '-' or
# absent = none. It is emitted decoded, or empty.
a0_read_apps() {
  local file="$1" only="${2:-}" line name repo vdir envf style cb origins existing
  [ -f "$file" ] || a0_die "apps file not found: $file"
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%%#*}"
    # shellcheck disable=SC2086
    set -- $line
    [ $# -eq 0 ] && continue
    [ $# -eq 7 ] || [ $# -eq 8 ] || { a0_warn "skipping malformed line (want 7 or 8 columns, got $#): $line"; continue; }
    name="$1" repo="$2" vdir="$3" envf="$4" style="$5" cb="$6" origins="$7" existing="${8:--}"
    case "$style" in auth0|documenso|authjs) ;; *) a0_warn "$name: unknown style '$style', skipped"; continue ;; esac
    case "$cb" in /*) ;; *) a0_warn "$name: callback must start with /, skipped"; continue ;; esac
    [ -n "$only" ] && [ "$only" != "$name" ] && continue
    repo="${repo/#\~/$HOME}"
    if [ "$existing" = "-" ]; then existing=""; else existing="${existing//_/ }"; fi
    printf '%s|%s|%s|%s|%s|%s|%s|%s\n' "$name" "$repo" "$vdir" "$envf" "$style" "$cb" "$origins" "$existing"
  done < "$file"
}

# Human display name for an app key; Universal Login shows "continue to <this>".
a0_display_name() {
  case "$1" in
    plank) printf 'Plank' ;;
    bluegreyboxes) printf 'Blue Grey Boxes' ;;
    agentflow) printf 'agentFlow' ;;
    connect-hub) printf 'Connect' ;;
    llm) printf 'LLM' ;;
    medialive_NEXT) printf 'MediaLive' ;;
    signdoc) printf 'SignDoc' ;;
    skyscrawl) printf 'SkyCrawl' ;;
    ai-review) printf 'AI Review' ;;
    ai-marketplace) printf 'AI Marketplace' ;;
    propertypath) printf 'PropertyPath' ;;
    *) printf '%s' "$1" ;;
  esac
}

# Auth0 client JSON (create + PATCH body) from name, callback path, origin list.
a0_client_payload() {
  local name="$1" cb="$2" origins="$3"
  jq -cn --arg name "$(a0_display_name "$name")" --arg key "$name" --arg cb "$cb" --arg origins "$origins" '
    ($origins | split(",") | map(select(length > 0) | sub("/+$"; ""))) as $o
    | {
        name: $name,
        app_type: "regular_web",
        callbacks: ($o | map(. + $cb)),
        allowed_logout_urls: $o,
        web_origins: $o,
        oidc_conformant: true,
        grant_types: ["authorization_code", "refresh_token"],
        token_endpoint_auth_method: "client_secret_post",
        jwt_configuration: { alg: "RS256" },
        client_metadata: { managed_by: "myai auth0_provision.sh", myai_app: $key }
      }'
}

# Env key/value pairs for a style, as NAME<TAB>VALUE lines (values used only in-process).
a0_env_pairs() {
  local style="$1" domain="$2" cid="$3" csecret="$4"
  case "$style" in
    auth0)
      printf 'AUTH0_ISSUER\thttps://%s/\n' "$domain"
      printf 'AUTH0_CLIENT_ID\t%s\n' "$cid"
      printf 'AUTH0_CLIENT_SECRET\t%s\n' "$csecret" ;;
    documenso)
      printf 'NEXT_PRIVATE_OIDC_WELL_KNOWN\thttps://%s/.well-known/openid-configuration\n' "$domain"
      printf 'NEXT_PRIVATE_OIDC_CLIENT_ID\t%s\n' "$cid"
      printf 'NEXT_PRIVATE_OIDC_CLIENT_SECRET\t%s\n' "$csecret"
      printf 'NEXT_PRIVATE_OIDC_PROVIDER_LABEL\tbluegreyboxes\n'
      # Auth0 users get an account on first login; email/password self-signup stays off.
      printf 'NEXT_PUBLIC_DISABLE_SIGNUP\tfalse\n'
      printf 'NEXT_PUBLIC_DISABLE_EMAIL_PASSWORD_SIGNUP\ttrue\n' ;;
    authjs)
      printf 'AUTH_AUTH0_ISSUER\thttps://%s/\n' "$domain"
      printf 'AUTH_AUTH0_ID\t%s\n' "$cid"
      printf 'AUTH_AUTH0_SECRET\t%s\n' "$csecret" ;;
  esac
}
a0_secret_key() {
  case "$1" in
    documenso) printf 'NEXT_PRIVATE_OIDC_CLIENT_SECRET' ;;
    authjs) printf 'AUTH_AUTH0_SECRET' ;;
    *) printf 'AUTH0_CLIENT_SECRET' ;;
  esac
}

# ---- credentials ----------------------------------------------------------

# GNU first: on Linux 'stat -f' is filesystem status and succeeds with junk.
a0_file_mode() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"; }

# Parses (never sources) the creds file into A0_DOMAIN / A0_M2M_ID / A0_M2M_SECRET.
a0_load_creds() {
  local file="$1" mode k v line
  [ -f "$file" ] || return 1
  mode="$(a0_file_mode "$file")"
  if [ "${mode: -2}" != "00" ]; then
    a0_die "creds file $file is mode $mode; run: chmod 600 \"$file\""
  fi
  if git -C "$(dirname "$file")" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git -C "$(dirname "$file")" check-ignore -q "$file" \
      || a0_die "creds file $file is inside a git repo and NOT ignored; move it to ~/.myai/secrets/"
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue ;; esac
    k="${line%%=*}" v="${line#*=}"
    v="${v%\"}" v="${v#\"}" v="${v%\'}" v="${v#\'}"
    case "$k" in
      AUTH0_DOMAIN) A0_DOMAIN="${v#https://}"; A0_DOMAIN="${A0_DOMAIN%/}" ;;
      AUTH0_M2M_CLIENT_ID) A0_M2M_ID="$v" ;;
      AUTH0_M2M_CLIENT_SECRET) A0_M2M_SECRET="$v" ;;
    esac
  done < "$file"
  [ -n "$A0_DOMAIN" ] && [ -n "$A0_M2M_ID" ] && [ -n "$A0_M2M_SECRET" ] \
    || a0_die "creds file $file must set AUTH0_DOMAIN, AUTH0_M2M_CLIENT_ID and AUTH0_M2M_CLIENT_SECRET"
}

# ---- HTTP (overridable in tests) ----------------------------------------

# a0_http METHOD URL [BODY_FILE] -> prints body, returns 0 on 2xx. Bearer via header file.
a0_http() {
  local method="$1" url="$2" body="${3:-}" d out code
  d="$(a0_tmp)"
  out="$d/resp.$$.$RANDOM"
  local args=(-sS -X "$method" -o "$out" -w '%{http_code}' -H 'Content-Type: application/json')
  [ -n "$A0_TOKEN" ] && args+=(-H "@$d/auth.hdr")
  [ -n "$body" ] && args+=(--data-binary "@$body")
  code="$(curl "${args[@]}" "$url")" || { rm -f "$out"; return 1; }
  cat "$out"; rm -f "$out"
  case "$code" in 2??) return 0 ;; *) printf '\nHTTP %s\n' "$code" >&2; return 1 ;; esac
}

a0_get_token() {
  local d body resp
  d="$(a0_tmp)"; body="$d/token.json"
  ( umask 077
    A0_ID="$A0_M2M_ID" A0_SECRET="$A0_M2M_SECRET" A0_AUD="https://$A0_DOMAIN/api/v2/" \
      jq -n '{grant_type:"client_credentials", client_id:env.A0_ID, client_secret:env.A0_SECRET, audience:env.A0_AUD}' > "$body" )
  resp="$(a0_http POST "https://$A0_DOMAIN/oauth/token" "$body")" || { rm -f "$body"; a0_die "token request failed (check the M2M app is authorised for the Management API)"; }
  rm -f "$body"
  A0_TOKEN="$(printf '%s' "$resp" | jq -r '.access_token // empty')"
  [ -n "$A0_TOKEN" ] || a0_die "token response had no access_token"
  ( umask 077; printf 'Authorization: Bearer %s\n' "$A0_TOKEN" > "$d/auth.hdr" )
}

# Prints one JSON array of every client in the tenant (client_id, name, metadata).
a0_list_clients() {
  local page=0 resp n all='[]'
  while :; do
    resp="$(a0_http GET "https://$A0_DOMAIN/api/v2/clients?fields=client_id,name,client_metadata&include_fields=true&per_page=100&page=$page")" \
      || a0_die "listing clients failed (HTTP status above; the M2M app needs read:clients)"
    all="$(jq -c --argjson a "$all" '$a + .' <<<"$resp")"
    n="$(jq 'length' <<<"$resp")"
    [ "$n" -lt 100 ] && break
    page=$((page + 1))
  done
  printf '%s' "$all"
}

# a0_match_client CLIENTS_JSON NAME EXISTING -> prints "<status> [client_id]":
#   found <id>        tagged myai_app=<name>, or named EXISTING (adopt), or legacy myai-app-<name>
#   absent            nothing matches: safe to create
#   missing-existing  EXISTING is configured but no app has that name: refuse to create
#   ambiguous         two or more apps carry the tag / the EXISTING name: refuse
#   unadopted         an app already has the display name but is not adopted: refuse
#                     to create a duplicate (set column 8 to adopt it)
a0_match_client() {
  jq -r --arg k "$2" --arg e "$3" --arg l "${A0_PREFIX}$2" --arg d "$(a0_display_name "$2")" '
    def ids(f): map(select(f)) | map(.client_id);
    ids((.client_metadata.myai_app // "") == $k) as $t
    | (if $e == "" then [] else ids(.name == $e) end) as $x
    | if ($t | length) == 1 then "found \($t[0])"
      elif ($t | length) > 1 then "ambiguous"
      elif ($x | length) == 1 then "found \($x[0])"
      elif ($x | length) > 1 then "ambiguous"
      elif $e != "" then "missing-existing"
      elif (ids(.name == $l) | length) >= 1 then "found \(ids(.name == $l)[0])"
      elif (ids(.name == $d) | length) >= 1 then "unadopted"
      else "absent" end' <<<"$1"
}

# Live URL lists + metadata of one client (no secret: fields are restricted).
a0_get_client() {
  a0_http GET "https://$A0_DOMAIN/api/v2/clients/$1?fields=name,callbacks,allowed_logout_urls,web_origins,client_metadata&include_fields=true"
}

# PATCH body for an EXISTING app: the union of live and desired URL lists (live
# order kept, new ones appended; nothing removed) plus the myai tag merged into
# the live metadata. Name, grant types, auth method etc. are left as they are.
a0_update_payload() {
  jq -cn --argjson l "$1" --argjson d "$2" '
    def u(f): ($l[f] // []) + (($d[f] // []) - ($l[f] // []));
    { callbacks: u("callbacks"), allowed_logout_urls: u("allowed_logout_urls"),
      web_origins: u("web_origins"),
      client_metadata: (($l.client_metadata // {}) + $d.client_metadata) }'
}

# Per-field diff of LIVE ({} for a new app) against the body that would be sent.
# "=" already set, "+" added, "-" removed (never expected; printed loudly if so).
a0_print_diff() {
  jq -rn --argjson l "$1" --argjson a "$2" '
    ["callbacks", "allowed_logout_urls", "web_origins"][] as $f
    | ($l[$f] // []) as $old | ($a[$f] // []) as $new
    | "   \($f): \($old | length) live -> \($new | length) after, removes \($old - $new | length)",
      ($new[] | . as $u | "     \(if ($old | any(. == $u)) then "=" else "+" end) \($u)"),
      (($old - $new)[] | "     - \(.)   <-- WOULD REMOVE")'
}

# ---- local env file -------------------------------------------------------

# Value of KEY in an env file (in-process only), or empty.
a0_env_get() {
  local file="$1" key="$2" line
  [ -f "$file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      "$key="*) line="${line#*=}"
        case "$line" in
          \'*\') line="${line#\'}"; line="${line%\'}" ;;
          \"*\") line="${line#\"}"; line="${line%\"}" ;;
        esac
        printf '%s' "$line"; return 0 ;;
    esac
  done < "$file"
}

# Replace-or-append KEY='VALUE'; preserves every other line and the file mode (0600 if new).
# Values are single-quoted: Next.js @next/env (dotenv-expand) and compose env_file
# expand $VAR in bare and double-quoted values, so a secret containing '$' would be
# silently corrupted. A value containing a single quote or newline cannot be
# single-quoted safely, so it is refused.
a0_env_upsert() {
  local file="$1" key="$2" val="$3" tmp line found=0
  case "$val" in
    *"'"*|*$'\n'*) a0_die "refusing to write $key: value contains a single quote or newline (cannot single-quote it safely)" ;;
  esac
  tmp="$(dirname "$file")/.$(basename "$file").a0tmp.$$"
  ( umask 077; : > "$tmp" )
  if [ -f "$file" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in
        "$key="*) [ $found -eq 0 ] && printf "%s='%s'\\n" "$key" "$val" >> "$tmp"; found=1 ;;
        *) printf '%s\n' "$line" >> "$tmp" ;;
      esac
    done < "$file"
    chmod "$(a0_file_mode "$file")" "$tmp"
  fi
  [ $found -eq 1 ] || printf "%s='%s'\\n" "$key" "$val" >> "$tmp"
  mv "$tmp" "$file"
}

# 0 when repo/relpath is git-ignored (refuse to write secrets to a trackable file).
a0_env_is_ignored() {
  local repo="$1" rel="$2"
  git -C "$repo" check-ignore -q "$rel" 2>/dev/null
}

# ---- Vercel ---------------------------------------------------------------

a0_vercel_set() {
  local dir="$1" key="$2" val="$3" sensitive="$4" vf d
  d="$(a0_tmp)"; vf="$d/vval"
  ( umask 077; printf '%s' "$val" > "$vf" )
  local args=(env add "$key" "$A0_VERCEL_ENV" --force --yes --cwd "$dir")
  [ "$sensitive" = 1 ] && args+=(--sensitive)
  if vercel "${args[@]}" < "$vf" >/dev/null 2>&1; then
    rm -f "$vf"; return 0
  fi
  rm -f "$vf"; return 1
}

# ---- main -----------------------------------------------------------------

a0_main() {
  local apply=0 only="" do_vercel=1 do_local=1
  while [ $# -gt 0 ]; do
    case "$1" in
      --apply) apply=1 ;;
      --dry-run) apply=0 ;;
      --only) only="${2:?--only needs a name}"; shift ;;
      --no-vercel) do_vercel=0 ;;
      --vercel-env) A0_VERCEL_ENV="${2:?--vercel-env needs preview|production}"; shift
        case "$A0_VERCEL_ENV" in preview|production) ;; *) a0_die "--vercel-env must be preview or production" ;; esac ;;
      --no-local) do_local=0 ;;
      -h|--help) sed -n '2,36p' "${BASH_SOURCE[0]}"; return 0 ;;
      *) a0_die "unknown argument: $1" ;;
    esac
    shift
  done
  trap a0_cleanup EXIT
  a0_init_tmp

  local records have_creds=0
  records="$(a0_read_apps "$A0_APPS_FILE" "$only")"
  [ -n "$records" ] || a0_die "no apps matched${only:+ --only $only} in $A0_APPS_FILE"

  if a0_load_creds "$A0_CREDS_FILE"; then
    have_creds=1
  elif [ $apply -eq 1 ]; then
    a0_die "creds file missing: $A0_CREDS_FILE (see header for format)"
  fi

  a0_log "auth0_provision: $([ $apply -eq 1 ] && echo APPLY || echo DRY-RUN) · apps file $A0_APPS_FILE"
  if [ $have_creds -eq 1 ]; then
    a0_get_token; a0_log "tenant: $A0_DOMAIN (token ok)"
  else
    a0_log "tenant: (creds file missing at $A0_CREDS_FILE — Auth0 lookups skipped)"
  fi

  local clients='[]'
  [ $have_creds -eq 1 ] && clients="$(a0_list_clients)"

  local name repo vdir envf style cb origins existing payload cid action resp csecret envpath row_vercel match live fails=0
  while IFS='|' read -r name repo vdir envf style cb origins existing; do
    a0_log ""
    if [ -n "$existing" ]; then
      a0_log "== $name ($style) — adopts existing Auth0 app \"$existing\" (myai_app=$name)"
    else
      a0_log "== $name ($style) — Auth0 app \"$(a0_display_name "$name")\" (myai_app=$name)"
    fi
    payload="$(a0_client_payload "$name" "$cb" "$origins")"
    a0_log "   env names: $(a0_env_pairs "$style" x x x | cut -f1 | tr '\n' ' ')"
    envpath="$repo/$envf"
    [ -d "$repo" ] || { a0_warn "$name: repo dir missing: $repo"; fails=$((fails+1)); continue; }
    # vercel_dir '-' = no Vercel project yet: local-only row, Vercel skipped (not a failure).
    row_vercel=$do_vercel; [ "$vdir" = "-" ] && row_vercel=0
    if [ $row_vercel -eq 1 ] && [ ! -f "$repo/$vdir/.vercel/project.json" ]; then
      a0_warn "$name: $vdir/.vercel/project.json missing — run 'vercel link' there first (or pass --no-vercel)"
      fails=$((fails+1)); continue
    fi
    if [ $do_local -eq 1 ] && ! a0_env_is_ignored "$repo" "$envf"; then
      a0_warn "$name: $envf is NOT git-ignored in $repo — refusing to write secrets there"
      fails=$((fails+1)); continue
    fi

    cid="" action=create live='{}'
    if [ $have_creds -eq 1 ]; then
      match="$(a0_match_client "$clients" "$name" "$existing")"
      case "$match" in
        found\ *)
          cid="${match#found }" action=update
          live="$(a0_get_client "$cid")" || { a0_warn "$name: reading live app $cid failed"; fails=$((fails+1)); continue; }
          payload="$(a0_update_payload "$live" "$payload")"
          a0_log "   Auth0: exists \"$(jq -r '.name // ""' <<<"$live")\" ($cid): would update callbacks (adds only, removes nothing)" ;;
        absent) a0_log "   Auth0: would create" ;;
        missing-existing)
          a0_warn "$name: column 8 says adopt \"$existing\" but no app has that name — refusing to create a new one"
          fails=$((fails+1)); continue ;;
        ambiguous)
          a0_warn "$name: more than one Auth0 app matches (tag or \"$existing\") — fix by hand, nothing done"
          fails=$((fails+1)); continue ;;
        unadopted)
          a0_warn "$name: an app named \"$(a0_display_name "$name")\" already exists but is not adopted — set column 8 in $A0_APPS_FILE; refusing to create a duplicate"
          fails=$((fails+1)); continue ;;
        *) a0_warn "$name: client lookup failed"; fails=$((fails+1)); continue ;;
      esac
    else
      a0_log "   Auth0: create-or-update (lookup skipped; diff below is against nothing)"
    fi
    a0_print_diff "$live" "$payload"
    if [ -n "$(jq -r --argjson l "$live" --argjson a "$payload" -n \
         '["callbacks","allowed_logout_urls","web_origins"][] as $f | (($l[$f] // []) - ($a[$f] // []))[]')" ]; then
      a0_warn "$name: the change would REMOVE a live URL — refusing"; fails=$((fails+1)); continue
    fi
    a0_log "   local env: $([ $do_local -eq 1 ] && echo "$envpath" || echo skipped)"
    a0_log "   vercel $A0_VERCEL_ENV: $([ $row_vercel -eq 1 ] && echo "$repo/$vdir" || echo skipped)"
    [ $apply -eq 1 ] || continue

    local pf; pf="$(a0_tmp)/payload.json"; printf '%s' "$payload" > "$pf"
    csecret=""
    if [ "$action" = create ]; then
      resp="$(a0_http POST "https://$A0_DOMAIN/api/v2/clients" "$pf")" || { a0_warn "$name: create failed"; fails=$((fails+1)); continue; }
      cid="$(printf '%s' "$resp" | jq -r '.client_id')"
      csecret="$(printf '%s' "$resp" | jq -r '.client_secret // empty')"
      a0_log "   Auth0: created $cid"
    else
      resp="$(a0_http PATCH "https://$A0_DOMAIN/api/v2/clients/$cid" "$pf")" || { a0_warn "$name: update failed"; fails=$((fails+1)); continue; }
      csecret="$(printf '%s' "$resp" | jq -r '.client_secret // empty')"
      [ -n "$csecret" ] || csecret="$(a0_env_get "$envpath" "$(a0_secret_key "$style")")"
      a0_log "   Auth0: updated URLs on $cid"
    fi
    if [ -z "$csecret" ]; then
      a0_warn "$name: client secret not readable (existing app, M2M lacks read:client_keys, not in $envf) — env not written"
      fails=$((fails+1)); continue
    fi

    local k v sens n_local=0 n_vercel=0 vfail=0
    while IFS=$'\t' read -r k v; do
      sens=0; [ "$k" = "$(a0_secret_key "$style")" ] && sens=1
      if [ $do_local -eq 1 ]; then a0_env_upsert "$envpath" "$k" "$v"; n_local=$((n_local+1)); fi
      if [ $row_vercel -eq 1 ]; then
        if a0_vercel_set "$repo/$vdir" "$k" "$v" "$sens"; then n_vercel=$((n_vercel+1)); else vfail=1; a0_warn "$name: vercel env add $k failed"; fi
      fi
    done < <(a0_env_pairs "$style" "$A0_DOMAIN" "$cid" "$csecret")
    a0_log "   wrote $n_local local key(s), $n_vercel Vercel $A0_VERCEL_ENV key(s)"
    [ $vfail -eq 0 ] || fails=$((fails+1))
  done <<< "$records"

  a0_log ""
  if [ $apply -eq 0 ]; then a0_log "DRY-RUN only. Re-run with --apply to create/update."; fi
  [ $fails -eq 0 ] || { a0_warn "$fails app(s) need attention"; return 1; }
}

if [ "${AUTH0_PROVISION_LIB_ONLY:-0}" != 1 ]; then
  a0_main "$@"
fi
