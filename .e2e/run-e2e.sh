#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# run-e2e.sh — one-command E2E harness for task 3599f971 (Pixel Workspace).
#
# Start a throwaway PGlite instance + `next dev`, seed the fixture DB, mint a
# legacy user_session JWT from a THROWAWAY secret (never a committed or live
# NEXTAUTH_SECRET), run .e2e/e2e.mjs, then tear everything down.
#
# Secret handling (review blocker B1-live-secret-committed):
#   * A fresh random secret is generated per run via `openssl rand -hex 32`.
#   * It is exported as NEXTAUTH_SECRET for `next dev` AND as E2E_JWT_SECRET
#     for mint-jwt.mjs, so the minted cookie verifies against the running app.
#   * Nothing is committed; .e2e/jwt.txt and logs are gitignored.
#
# Portability (review note N1-e2e-not-portable): all ports are env-overridable.
#   E2E_DB_PORT   (default 5435)  — pglite-server port
#   E2E_WEB_PORT  (default 8638)  — next dev port
#   E2E_BASE_URL  (optional)      — override the app base URL
#
# Usage / Cách dùng:  bash .e2e/run-e2e.sh   (must be run from anywhere; the
# script cd's to the repo root itself)
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

DB_PORT="${E2E_DB_PORT:-5435}"
WEB_PORT="${E2E_WEB_PORT:-8638}"
export E2E_DB_PORT="$DB_PORT"
export E2E_WEB_PORT="$WEB_PORT"

DB_DATA_DIR="$(mktemp -d "${TMPDIR:-/tmp}/chorus-e2e-pglite-XXXXXX")"
# The app connects through @prisma/adapter-pg, which needs an explicit URL;
# without it pg falls back to defaults and fails SASL auth against a stray
# local server. Point it at the throwaway PGlite below.
export DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable"
# Pin the pg pool to max=1 — multiple sockets sharing one PGlite instance race
# in QueryQueueManager (see src/lib/prisma.ts). chorus.mjs does the same in
# PGlite mode.
export CHORUS_USE_PGLITE=1
SECRET="$(openssl rand -hex 32)"
export NEXTAUTH_SECRET="$SECRET"          # throwaway — used by next dev only
export E2E_JWT_SECRET="$SECRET"           # same throwaway secret for minting

PG_PID=""
WEB_PID=""

cleanup() {
  echo "[run-e2e] tearing down (db pid=${PG_PID:-none}, web pid=${WEB_PID:-none})"
  [[ -n "$PG_PID" ]]  && kill "$PG_PID"  2>/dev/null || true
  [[ -n "$WEB_PID" ]] && kill "$WEB_PID" 2>/dev/null || true
  rm -rf "$DB_DATA_DIR" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "[run-e2e] repo root: $REPO_ROOT"
echo "[run-e2e] db port=$DB_PORT web port=$WEB_PORT"

# 1) Start throwaway PGlite -----------------------------------------------
echo "[run-e2e] starting pglite-server on $DB_PORT (data: $DB_DATA_DIR)"
# node_modules/.bin/pglite-server is an sh shim that execs the real server.js;
# invoke it directly (do NOT prefix with `node` — the shim is not JS).
PGLITE_SERVER="node_modules/.bin/pglite-server"
if [ ! -x "$PGLITE_SERVER" ]; then
  PGLITE_SERVER="$(node -e 'process.stdout.write(require.resolve("@electric-sql/pglite-socket/dist/scripts/server.js"))')"
fi
# --max-connections defaults to 1, which drops concurrent pool connections
# ("Connection terminated unexpectedly"); next dev opens several pools.
# scripts/start-local.sh uses 10 for the same reason.
# Logs go OUTSIDE the repo tree on purpose: next dev watches the project
# directory, and a continuously-written log inside it triggers a
# recompile → log write → recompile feedback loop (Fast Refresh churn).
E2E_LOG_DIR="${E2E_LOG_DIR:-/tmp/chorus-e2e-3599f971}"
mkdir -p "$E2E_LOG_DIR"
"$PGLITE_SERVER" -d "$DB_DATA_DIR" -p "$DB_PORT" -m 10 \
  > "$E2E_LOG_DIR/pglite.log" 2>&1 &
PG_PID=$!

# Wait for the DB to accept connections (max ~30s).
for i in $(seq 1 60); do
  if node .e2e/db.mjs "SELECT 1" >/dev/null 2>&1; then break; fi
  sleep 0.5
done
node .e2e/db.mjs "SELECT 1" >/dev/null \
  || { echo "[run-e2e] ERROR: pglite-server did not come up (see $E2E_LOG_DIR/pglite.log)"; exit 2; }

# 2) Apply schema migrations + seed the fixture ------------------------------
# The Prisma CLI engine cannot reach pglite-socket on this host, so the
# migration SQL is applied over node-pg by .e2e/apply-migrations.mjs.
echo "[run-e2e] applying prisma migrations"
node .e2e/apply-migrations.mjs
echo "[run-e2e] seeding fixture DB"
node .e2e/seed.mjs

# 3) Start next dev ----------------------------------------------------------
echo "[run-e2e] starting next dev on $WEB_PORT (throwaway NEXTAUTH_SECRET)"
pnpm exec next dev -p "$WEB_PORT" > "$E2E_LOG_DIR/next-dev.log" 2>&1 &
WEB_PID=$!

# Wait for the dev server to answer HTTP (max ~120s; first compile can be slow).
code="000"
for i in $(seq 1 240); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$WEB_PORT/" || true)"
  [[ "$code" != "000" && -n "$code" ]] && break
  sleep 0.5
done
[[ "$code" != "000" && -n "$code" ]] \
  || { echo "[run-e2e] ERROR: next dev did not come up (see $E2E_LOG_DIR/next-dev.log)"; exit 2; }
echo "[run-e2e] next dev responding (HTTP $code)"

# 4) Mint the throwaway JWT cookie ------------------------------------------
echo "[run-e2e] minting user_session JWT from throwaway secret"
E2E_JWT_SECRET="$SECRET" node .e2e/mint-jwt.mjs > .e2e/jwt.txt

# 5) Run the E2E suite (cwd = repo root; screenshots land in .e2e/) ---------
echo "[run-e2e] running E2E suite"
STATUS=0
node .e2e/e2e.mjs || STATUS=$?

echo "[run-e2e] E2E finished with status $STATUS"
exit "$STATUS"