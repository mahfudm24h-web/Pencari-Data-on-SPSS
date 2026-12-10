#!/bin/sh
# Starts datascout in the Hostinger Docker Manager project (deploy/docker-compose.hostinger.yml).
# That panel runs `docker compose up` without a build step, so the app container builds the app itself.
# The compose file carries a copy of this script; deploy/start.test.ts checks that the two match.
#
# 1. As root it only installs git and su-exec and hands /srv to the node user; everything else,
#    npm included, runs as that user.
# 2. It keeps serving the version that is already built while it builds a newer commit of REPO_REF
#    in a separate folder. `npm run build` type-checks and runs the tests first (prebuild), so a
#    commit that fails them is never switched in.
# 3. A commit that failed is remembered and not built again on every restart. Set REBUILD=1 to try
#    it again.
# 4. After switching to a new build it waits for /api/health. If the new build does not answer in
#    time, it goes back to the previous build.
set -u

SRV="${SRV:-/srv}"
APP_USER="${APP_USER:-node}"
PORT="${PORT:-3000}"
HEALTH_WAIT="${HEALTH_WAIT:-120}"

log() { echo "datascout: $*"; }

if [ "$(id -u)" = 0 ]; then
  apk add --no-cache git su-exec >/dev/null 2>&1 || log "could not install git and su-exec; using what is there"
  mkdir -p "$SRV"
  find "$SRV" ! -user "$APP_USER" -exec chown "$APP_USER:$APP_USER" {} +
  if command -v su-exec >/dev/null 2>&1; then
    exec su-exec "$APP_USER" sh "$0"
  fi
  exec su -s /bin/sh "$APP_USER" -c "exec sh '$0'"
fi

export npm_config_cache="$SRV/.cache/npm"
export npm_config_update_notifier=false
cd "$SRV" || exit 1

app_pid=""
build_pid=""

start_app() {
  (cd "$1" && NODE_ENV=production exec node dist-server/index.js) &
  app_pid=$!
}

stop_app() {
  if [ -n "$app_pid" ]; then
    kill -TERM "$app_pid" 2>/dev/null
    wait "$app_pid" 2>/dev/null
    app_pid=""
  fi
}

# Waits until the running app answers /api/health, at most HEALTH_WAIT seconds.
app_healthy() {
  waited=0
  while [ "$waited" -lt "$HEALTH_WAIT" ]; do
    kill -0 "$app_pid" 2>/dev/null || return 1
    if node -e 'fetch("http://127.0.0.1:" + process.env.PORT + "/api/health").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' 2>/dev/null; then
      return 0
    fi
    sleep 2
    waited=$((waited + 2))
  done
  return 1
}

built() { [ -f "$1/dist-server/index.js" ]; }

build_next() {
  rm -rf "$SRV/build"
  git clone -q --depth 1 --branch "$REPO_REF" "$REPO_URL" "$SRV/build" || return 1
  cd "$SRV/build" || return 1
  git rev-parse HEAD > "$SRV/.building-commit"
  npm ci --no-audit --no-fund || return 1
  npm run build || return 1
  npm prune --omit=dev --no-audit --no-fund || return 1
  built . || return 1
  git rev-parse HEAD > .built-commit
}

trap '[ -n "$build_pid" ] && kill "$build_pid" 2>/dev/null; stop_app; exit 0' TERM INT

want=""
if command -v git >/dev/null 2>&1; then
  want=$(git ls-remote "$REPO_URL" "$REPO_REF" 2>/dev/null | head -n 1 | cut -f1)
fi
have=$(cat "$SRV/app/.built-commit" 2>/dev/null || true)
failed=$(cat "$SRV/.failed-commit" 2>/dev/null || true)

reason=""
if ! built "$SRV/app"; then
  reason="nothing is built yet"
elif [ "${REBUILD:-}" = "1" ]; then
  reason="REBUILD=1"
elif [ -n "$want" ] && [ "$want" != "$have" ]; then
  if [ "$want" = "$failed" ]; then
    log "commit $want of $REPO_REF failed before; keeping ${have:-the current build} (set REBUILD=1 to try again)"
  else
    reason="$REPO_REF has a newer commit"
  fi
fi

if [ -n "$reason" ]; then
  log "building $REPO_REF (${want:-commit unknown}): $reason"
  if built "$SRV/app"; then
    log "serving ${have:-the current build} while building"
    start_app "$SRV/app"
  fi
  rm -f "$SRV/.building-commit"
  build_next &
  build_pid=$!
  wait "$build_pid"
  status=$?
  build_pid=""
  next=$(cat "$SRV/.building-commit" 2>/dev/null || true)
  next="${next:-$want}"
  rm -f "$SRV/.building-commit"

  if [ "$status" -ne 0 ]; then
    rm -rf "$SRV/build"
    [ -n "$next" ] && echo "$next" > "$SRV/.failed-commit"
    if [ -z "$app_pid" ]; then
      log "build of ${next:-$REPO_REF} failed and there is no earlier build to run"
      exit 1
    fi
    log "build of ${next:-$REPO_REF} failed; still serving ${have:-the current build}"
  else
    stop_app
    rm -rf "$SRV/previous"
    if [ -d "$SRV/app" ]; then mv "$SRV/app" "$SRV/previous"; fi
    mv "$SRV/build" "$SRV/app"
    start_app "$SRV/app"
    if app_healthy; then
      rm -f "$SRV/.failed-commit"
      log "now serving $next"
    elif built "$SRV/previous"; then
      log "new build $next did not answer /api/health; going back to ${have:-the previous build}"
      stop_app
      echo "$next" > "$SRV/.failed-commit"
      rm -rf "$SRV/failed"
      mv "$SRV/app" "$SRV/failed"
      mv "$SRV/previous" "$SRV/app"
      start_app "$SRV/app"
    else
      log "new build $next is not answering /api/health yet and there is no earlier build; leaving it running"
    fi
  fi
fi

if [ -z "$app_pid" ]; then
  start_app "$SRV/app"
fi
wait "$app_pid"
