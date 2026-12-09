#!/usr/bin/env bash
# remote-deploy.sh - build and (re)start przma-web inside the dev container.
#
# Run it ON THE SERVER, as the user "dev", after unpacking the source:
#
#     mkdir -p ~/przma-web && tar -xzf ~/przma-web-src.tar.gz -C ~/przma-web
#     bash ~/przma-web/scripts/remote-deploy.sh            # background (default)
#     bash ~/przma-web/scripts/remote-deploy.sh --foreground   # keeps running in THIS window
#
# What it does, in order:
#   1. checks Node is available
#   2. installs packages only when package-lock.json changed
#   3. stops the old server (it must not run while its files are replaced),
#      keeps the previous build as .next.prev, and builds the new one with the
#      production addresses baked in (NEXT_PUBLIC_* are fixed at build time)
#   4. copies the static files next to the server
#   5. starts the new server and CHECKS it: home page, every script file the page
#      asks for, the login address in the security headers, and the backend
#   6. if the build fails, the old build is put back and restarted
#
# The site is down for the length of the build (about 1-2 minutes).
#
# Addresses can be overridden: BACKEND_URL=... KEYCLOAK_URL=... bash remote-deploy.sh

set -uo pipefail

APP="${APP_DIR:-$HOME/przma-web}"
BACKEND_URL="${WEB_BACKEND_URL:-https://p4000-przma-dev.172-235-9-176.sslip.io}"
KEYCLOAK_URL="${WEB_KEYCLOAK_URL:-https://przma-dev-keycloak.172-235-9-176.sslip.io}"
KEYCLOAK_REALM="${WEB_KEYCLOAK_REALM:-przma}"
# The browser must use a PUBLIC client. `przma-app` is the confidential client the backend uses
# (it needs a secret), so a web page can never finish signing in with it.
KEYCLOAK_CLIENT_ID="${WEB_KEYCLOAK_CLIENT_ID:-przma-web}"
PUBLIC_URL="${WEB_PUBLIC_URL:-https://p3000-przma-dev.172-235-9-176.sslip.io}"
# The website's port. NOT read from $PORT: that variable is usually still set from running the backend in the
# same terminal (it uses 4000), and the website must never take the backend's port.
PORT="${WEB_PORT:-3000}"

# These names are the BACKEND's own settings (it reads KEYCLOAK_URL and so on). A terminal that has run the backend still
# holds them, and they must never reach the website: the website uses its own WEB_* names above, and its secrets file.
unset KEYCLOAK_URL_INTERNAL KEYCLOAK_ISSUERS KEYCLOAK_LOGIN_CLIENT_ID KEYCLOAK_LOGIN_CLIENT_SECRET KEYCLOAK_ADMIN_CLIENT_ID KEYCLOAK_ADMIN_CLIENT_SECRET REGISTER_REQUIRE_EMAIL_CONFIRMATION NEXT_PUBLIC_KEYCLOAK_URL NEXT_PUBLIC_KEYCLOAK_REALM NEXT_PUBLIC_KEYCLOAK_CLIENT_ID NEXT_PUBLIC_API_URL NEXT_PUBLIC_PRZMA_API_URL NEXT_PUBLIC_AUTH_MODE CALENDAR_GRAPHQL_BACKEND_URL
LOG="$HOME/przma-web.log"
# Server-only secrets (never part of the package, chmod 600). For the app's own sign-in forms:
#   KEYCLOAK_ADMIN_CLIENT_ID=...  KEYCLOAK_ADMIN_CLIENT_SECRET=...   (create accounts, send reset emails)
#   REGISTER_REQUIRE_EMAIL_CONFIRMATION=1                              (only when Keycloak can send email)
SECRETS="${SECRETS_FILE:-$HOME/przma-web.env}"
FOREGROUND=0
[ "${1:-}" = "--foreground" ] && FOREGROUND=1

export PATH="$HOME/node/bin:$PATH"

say()  { printf '\n== %s\n' "$*"; }
fail() { printf '\nFAILED: %s\n' "$*" >&2; exit 1; }
[ "$PORT" = 4000 ] && fail "port 4000 is the backend's. The website runs on 3000 (WEB_PORT)."

# Is something accepting connections on our port? (plain bash, no extra tools needed)
port_in_use() { (exec 3<>"/dev/tcp/127.0.0.1/$PORT") >/dev/null 2>&1; }

# Process ids holding a TCP port, read from /proc (Linux). Empty when none, or when /proc is absent.
pids_on_port() {
  local hex inodes i fd
  hex="$(printf '%04X' "$1")"
  inodes="$(awk -v h=":$hex" '$4=="0A" && $2 ~ h"$" {print $10}' /proc/net/tcp /proc/net/tcp6 2>/dev/null)"
  for i in $inodes; do
    for fd in /proc/[0-9]*/fd/*; do
      [ "$(readlink "$fd" 2>/dev/null)" = "socket:[$i]" ] && { fd="${fd#/proc/}"; echo "${fd%%/*}"; }
    done
  done | sort -u
}

# Stops the running frontend. Next.js renames its own process once it is up (it appears as
# "next-server"), so searching for "node server.js" alone misses it; whatever still holds the
# port is stopped as well.
stop_old_server() {
  pkill -f "node server.js" 2>/dev/null
  pkill -f "next-server" 2>/dev/null
  local p
  for p in $(pids_on_port "$PORT"); do
    echo "stopping process $p, which holds port $PORT: $(ps -p "$p" -o args= 2>/dev/null | cut -c1-80)"
    kill "$p" 2>/dev/null
  done
  for _ in $(seq 1 15); do port_in_use || return 0; sleep 1; done
  for p in $(pids_on_port "$PORT"); do kill -9 "$p" 2>/dev/null; done   # last resort
  sleep 1
  ! port_in_use
}

# ---------------------------------------------------------------- 1. node
say "1/6 Node"
command -v node >/dev/null 2>&1 || fail "node not found. Install it in ~/node first (see the earlier instructions)."
echo "node $(node -v), npm $(npm -v)"
[ -f "$APP/package.json" ] || fail "no package.json in $APP - unpack the source there first."
cd "$APP" || fail "cannot enter $APP"

# Unpacking a package adds and replaces files but never removes any, so files deleted from the source
# are removed here. Add a line when a source file is deleted.
for stale in src/components/calendar/CalendarContainer.tsx; do
  if [ -e "$stale" ]; then rm -f "$stale" && echo "removed a file that is no longer part of the app: $stale"; fi
done

# ---------------------------------------------------------------- 2. packages
say "2/6 Packages"
WANT="$(sha256sum package-lock.json | cut -d' ' -f1)"
HAVE="$(cat node_modules/.lock-hash 2>/dev/null || true)"
if [ "$WANT" != "$HAVE" ] || [ ! -d node_modules ]; then
  npm ci --no-audit --no-fund || fail "npm ci failed"
  mkdir -p node_modules && echo "$WANT" > node_modules/.lock-hash
else
  echo "package-lock.json unchanged - keeping node_modules"
fi

# ---------------------------------------------------------------- 3. build
say "3/6 Stop the old server, then build (the old build stays as .next.prev until this succeeds)"
if port_in_use; then echo "something is running on port $PORT - stopping it"; else echo "port $PORT is free"; fi
if ! stop_old_server; then
  echo "Still listening on port $PORT:" >&2
  ps -eo pid,etime,args 2>/dev/null | grep -E "next-server|node" | grep -v grep >&2
  fail "could not free port $PORT, so nothing was changed. Stop that process (kill <pid> from the list above), then run this script again."
fi
echo "port $PORT is free"
export NEXT_PUBLIC_PRZMA_API_URL="$BACKEND_URL"
export NEXT_PUBLIC_API_URL="$BACKEND_URL"
export NEXT_PUBLIC_KEYCLOAK_URL="$KEYCLOAK_URL"
export NEXT_PUBLIC_KEYCLOAK_REALM="$KEYCLOAK_REALM"
export NEXT_PUBLIC_KEYCLOAK_CLIENT_ID="$KEYCLOAK_CLIENT_ID"
export NEXT_PUBLIC_PZDB_SYNC_BACKEND=none
export NEXT_PUBLIC_PZDB_BLOB_BACKEND=graphql
export NEXT_PUBLIC_PZDB_GRAPHQL_BACKEND=real

# Where people sign in. "app" = our own forms, which needs "Direct access grants" on the client.
# A made-up user is tried: Keycloak answers invalid_grant when password sign-in is allowed.
# Nobody is ever locked out: without that setting the Keycloak page is kept.
# Override with AUTH_MODE=app or AUTH_MODE=keycloak.
if [ -z "${AUTH_MODE:-}" ]; then
  DG_REPLY="$(curl -s -m 20 -X POST "$KEYCLOAK_URL/realms/$KEYCLOAK_REALM/protocol/openid-connect/token" \
    --data-urlencode grant_type=password --data-urlencode "client_id=$KEYCLOAK_CLIENT_ID" \
    --data-urlencode username=deploy-check-no-such-user --data-urlencode password=not-a-password || true)"
  case "$DG_REPLY" in
    *invalid_grant*) AUTH_MODE=app ;;
    *) AUTH_MODE=keycloak ;;
  esac
fi
export NEXT_PUBLIC_AUTH_MODE="$AUTH_MODE"
if [ "$AUTH_MODE" = app ]; then
  echo "sign-in: the app's own forms"
  ADMIN_ID="$(grep -s '^KEYCLOAK_ADMIN_CLIENT_ID=' "$SECRETS" | head -1 | cut -d= -f2-)"
  ADMIN_SECRET="$(grep -s '^KEYCLOAK_ADMIN_CLIENT_SECRET=' "$SECRETS" | head -1 | cut -d= -f2-)"
  if [ -z "$ADMIN_ID" ] || [ -z "$ADMIN_SECRET" ]; then
    echo "  note: no registration account in $SECRETS - 'Create account' and 'Forgot password' will say they are not set up yet"
  else
    REG_REPLY="$(curl -s -m 20 -X POST "$KEYCLOAK_URL/realms/$KEYCLOAK_REALM/protocol/openid-connect/token" \
      --data-urlencode grant_type=client_credentials --data-urlencode "client_id=$ADMIN_ID" --data-urlencode "client_secret=$ADMIN_SECRET" || true)"
    case "$REG_REPLY" in
      *access_token*) echo "  registration account '$ADMIN_ID': works (ok)" ;;
      *) echo "  registration account '$ADMIN_ID': Keycloak refused it - check the client, its secret, 'Service accounts roles', and the manage-users role" ;;
    esac
  fi
  [ "$(stat -c %a "$SECRETS" 2>/dev/null)" = 600 ] || echo "  note: run 'chmod 600 $SECRETS' - it holds a secret"
else
  echo "sign-in: Keycloak's page (turn on 'Direct access grants' for $KEYCLOAK_CLIENT_ID to use the app's forms)"
fi

rm -rf .next.prev
[ -d .next ] && mv .next .next.prev

start_server() {
  local dir="$1"
  cd "$dir" || return 1
  export CALENDAR_GRAPHQL_BACKEND_URL="$BACKEND_URL"
  export PORT HOSTNAME=0.0.0.0
  # runtime-only settings for the server process
  if [ -f "$SECRETS" ]; then set -a; . "$SECRETS"; set +a; fi
  if [ "$FOREGROUND" = 1 ]; then
    exec node server.js
  fi
  setsid nohup node server.js >> "$LOG" 2>&1 < /dev/null &
  SERVER_PID=$!
}

if ! npm run build; then
  echo "Build failed - putting the previous build back."
  rm -rf .next
  if [ -d .next.prev ]; then
    mv .next.prev .next
    FOREGROUND=0   # never block here: report the failure after restarting the old version
    (start_server "$APP/.next/standalone") || true
    fail "build failed; the previous version was restarted. Scroll up for the build error."
  fi
  fail "build failed and there was no previous build to restore."
fi
[ -f .next/standalone/server.js ] || fail "build finished but .next/standalone/server.js is missing (output: 'standalone' is expected)."

cp -r public .next/standalone/ 2>/dev/null || true
mkdir -p .next/standalone/.next
rm -rf .next/standalone/.next/static
cp -r .next/static .next/standalone/.next/ || fail "could not copy .next/static into the standalone folder"
echo "build id: $(cat .next/BUILD_ID)"

# ---------------------------------------------------------------- 4. stop old
say "4/6 Static files"
echo "copied next to the server"

# ---------------------------------------------------------------- 5. start
say "5/6 Starting the new server on port $PORT"
: > "$LOG"
if [ "$FOREGROUND" = 1 ]; then
  echo "Running in this window. Press Ctrl+C to stop. (Open a second window to run the checks.)"
  start_server "$APP/.next/standalone"   # exec: never returns
fi
start_server "$APP/.next/standalone" || fail "could not start the server"

for i in $(seq 1 30); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/" || true)"
  [ "$code" = "200" ] && break
  sleep 1
done
[ "${code:-}" = "200" ] || { tail -20 "$LOG"; fail "the server did not answer 200 on port $PORT (got '${code:-none}')."; }
echo "home page: 200"

# Someone answered - but was it OUR new server? If it failed to start (for example the port was
# taken) an older server could be the one answering, and every later check would be misleading.
sleep 1
if ! kill -0 "$SERVER_PID" 2>/dev/null || grep -qE "EADDRINUSE|Failed to start server" "$LOG"; then
  tail -20 "$LOG"
  fail "the new server is not the one running (it exited at start-up), so what answers on port $PORT is something else."
fi
echo "the new server is running (pid $SERVER_PID)"

# ---------------------------------------------------------------- 6. verify
say "6/6 Checks"
ERRORS=0
HTML="$(mktemp)"; HDR="$(mktemp)"
curl -s -D "$HDR" "http://127.0.0.1:$PORT/" -o "$HTML"

# every script the page asks for must really be served (this is what broke last time)
BAD=0; N=0
for p in $(grep -oE '/_next/static/[^"]+\.js' "$HTML" | sort -u); do
  N=$((N+1))
  c="$(curl -s -o /dev/null -w '%{http_code} %{content_type}' "http://127.0.0.1:$PORT$p")"
  case "$c" in 200*javascript*) ;; *) echo "  BAD  $c  $p"; BAD=$((BAD+1));; esac
done
if [ "$BAD" -eq 0 ]; then echo "script files: all $N served correctly"; else echo "script files: $BAD of $N are NOT served"; ERRORS=$((ERRORS+1)); fi

# the login address baked into the security policy must be the new one
if grep -i '^content-security-policy' "$HDR" | grep -q "$KEYCLOAK_URL"; then
  echo "login address in security policy: $KEYCLOAK_URL  (ok)"
else
  echo "login address in security policy: NOT $KEYCLOAK_URL"; ERRORS=$((ERRORS+1))
fi

# sign-in: the browser client must be PUBLIC and must allow this site (CORS). A made-up code is
# sent to Keycloak's token endpoint: a public client answers "invalid_grant"; a confidential
# client answers "unauthorized_client" (it wants a secret), so sign-in could never finish.
KC_REPLY="$(curl -s -m 20 -i -X POST "$KEYCLOAK_URL/realms/$KEYCLOAK_REALM/protocol/openid-connect/token" \
  -H "Origin: $PUBLIC_URL" --data-urlencode grant_type=authorization_code \
  --data-urlencode "client_id=$KEYCLOAK_CLIENT_ID" --data-urlencode code=check --data-urlencode "redirect_uri=$PUBLIC_URL/" \
  --data-urlencode code_verifier=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa || true)"
case "$KC_REPLY" in
  *invalid_grant*)
    if printf '%s' "$KC_REPLY" | grep -qi "access-control-allow-origin: $PUBLIC_URL"; then
      echo "sign-in client '$KEYCLOAK_CLIENT_ID': public, and allows this site (ok)"
    else
      echo "sign-in client '$KEYCLOAK_CLIENT_ID': public, but Keycloak does not list $PUBLIC_URL under Web origins - the browser will block sign-in"; ERRORS=$((ERRORS+1))
    fi;;
  *unauthorized_client*)
    echo "sign-in client '$KEYCLOAK_CLIENT_ID': is a CONFIDENTIAL client (needs a secret), so browser sign-in cannot finish. Use a public client (for example przma-web)."; ERRORS=$((ERRORS+1));;
  *invalid_client*)
    echo "sign-in client '$KEYCLOAK_CLIENT_ID': does not exist on $KEYCLOAK_URL realm $KEYCLOAK_REALM"; ERRORS=$((ERRORS+1));;
  "") echo "sign-in client check: Keycloak did not answer (skipped)";;
  *) echo "sign-in client check: unexpected answer from Keycloak (skipped)";;
esac

# the pages added in this version
for route in /chat /circles /people /notifications /search /settings /calendar; do
  c="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT$route")"
  [ "$c" = "200" ] && echo "page $route: 200" || { echo "page $route: $c"; ERRORS=$((ERRORS+1)); }
done

# developer pages and test APIs must not be reachable on a production site
for route in /pzdb-test /system-check /api/mock-graphql /api/keycloak-ropc; do
  c="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT$route")"
  [ "$c" = "404" ] && echo "closed $route: 404 (ok)" || { echo "OPEN $route: $c - it should answer 404"; ERRORS=$((ERRORS+1)); }
done

# the backend, through this server's own proxy: 401 is the CORRECT answer without a login
c="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/przma-proxy/api/graphql")"
case "$c" in
  401) echo "backend via proxy: 401 unauthorized (correct without a login - the backend is up)";;
  502|000) echo "backend via proxy: $c  - the BACKEND is not answering. The frontend is fine; ask for the backend to be started."; ERRORS=$((ERRORS+1));;
  *) echo "backend via proxy: $c (unexpected)"; ERRORS=$((ERRORS+1));;
esac
rm -f "$HTML" "$HDR"

echo
if [ "$ERRORS" -eq 0 ]; then
  echo "ALL CHECKS PASSED. Open https://p3000-przma-dev.172-235-9-176.sslip.io in a private window."
else
  echo "$ERRORS check(s) failed - see above. Last server log lines:"
  tail -10 "$LOG"
  exit 2
fi
echo "NOTE: this server was started by hand. It stops when its SSH session ends or the container restarts"
echo "      until the sysadmin runs it as a service. Keep this SSH window open while testing."
