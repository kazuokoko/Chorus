#!/usr/bin/env bash
# Runner for the account-management browser (visual) verification.
#
# Bộ chạy xác minh giao diện (trực quan) quản lý tài khoản qua trình duyệt.
#
# Spins up a fully disposable stack — a fresh PGlite Postgres on a private
# port plus a production `next start` server on another private port — then
# executes scripts/verification/account-management-browser-check.mjs (real
# superadmin form login + en/zh × light/dark screenshots + secret-exposure
# assertions) and tears everything down on exit.
#
# Starts a fully disposable stack — a fresh PGlite Postgres on a dedicated
# port and a production `next start` server on another dedicated port — then
# runs scripts/verification/account-management-browser-check.mjs (đăng nhập
# Superadmin thật + chụp ảnh en/zh × sáng/tối + khẳng định không lộ bí mật)
# and tears everything down on exit.
#
# Usage / Cách dùng:
#   ACCOUNT_MGMT_PLAYWRIGHT_MODULE=/path/to/playwright \
#     bash scripts/verification/run-account-management-browser-check.sh
#
# Environment overrides (biến môi trường ghi đè):
#   DB_PORT  PGlite port (default 5447; must not be 5433/5435)
#   APP_PORT production server port (default 3990; must not be 8637)
#   SUPER_ADMIN_EMAIL / SUPER_ADMIN_PASSWORD  test superadmin credentials
#   ACCOUNT_MGMT_PLAYWRIGHT_MODULE  absolute path to an installed playwright
#                                   module (required when the repo has none)
#   ACCOUNT_MGMT_TEST_SCREENSHOT_DIR  screenshot output dir
#                                   (default /tmp/acm-browser-verification)
#   SKIP_BUILD=1  reuse existing .next production build
#
# Exit codes: 0 when all browser checks pass, non-zero otherwise.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"

DB_PORT="${DB_PORT:-5447}"
APP_PORT="${APP_PORT:-3990}"
if [[ "$DB_PORT" == "5433" || "$DB_PORT" == "5435" ]]; then
  echo "DB_PORT $DB_PORT collides with shared dev databases; refusing." >&2; exit 2
fi
if [[ "$APP_PORT" == "8637" ]]; then
  echo "APP_PORT 8637 is the shared dev server port; refusing." >&2; exit 2
fi

export SUPER_ADMIN_EMAIL="${SUPER_ADMIN_EMAIL:-admin@e2e.local}"
export SUPER_ADMIN_PASSWORD="${SUPER_ADMIN_PASSWORD:-e2e-superadmin-password-123}"
export ACCOUNT_MGMT_TEST_SCREENSHOT_DIR="${ACCOUNT_MGMT_TEST_SCREENSHOT_DIR:-/tmp/acm-browser-verification}"

# Disposable database directory under /tmp, removed on exit.
# Thư mục dữ liệu tạm trong /tmp, bị xóa khi thoát.
PGLITE_DIR="$(mktemp -d /tmp/acm-browser-pglite-XXXXXX)"
PIDS=()

cleanup() {
  for pid in "${PIDS[@]:-}"; do
    kill -- "-$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
  done
  rm -rf "$PGLITE_DIR"
  [[ -n "${PGLITE_LOG:-}" ]] && rm -f "$PGLITE_LOG"
}
trap cleanup EXIT

wait_tcp() {
  # Wait up to 30 * 0.5s for localhost:$1 to accept connections.
  # Chờ tối đa 30 * 0,5 giây cho localhost:$1 chấp nhận kết nối.
  for _ in $(seq 1 30); do
    if (echo > "/dev/tcp/localhost/$1") 2>/dev/null; then return 0; fi
    sleep 0.5
  done
  echo "Timed out waiting for localhost:$1" >&2
  return 1
}

echo "[browser] Starting PGlite on port $DB_PORT (db dir: $PGLITE_DIR)"
export CHORUS_USE_PGLITE=1
PGLITE_LOG="$(mktemp /tmp/acm-browser-pglite-server-XXXXXX.log)"
setsid npx pglite-server --db="$PGLITE_DIR" --port="$DB_PORT" --max-connections=10 >"$PGLITE_LOG" 2>&1 &
PIDS+=("$!")
# Wait for BOTH the TCP listener and PGlite's own "initialized" log line —
# the socket server can accept connections before the database finishes
# initializing, which makes Prisma fail with P1017 (connection closed).
# Chờ CẢ listener TCP và dòng log "initialized" của PGlite — socket server
# có thể nhận kết nối trước khi database khởi tạo xong, khiến Prisma lỗi P1017.
for _ in $(seq 1 60); do
  if grep -q "PGlite database initialized" "$PGLITE_LOG" 2>/dev/null && (echo > "/dev/tcp/localhost/$DB_PORT") 2>/dev/null; then
    break
  fi
  sleep 0.5
done
wait_tcp "$DB_PORT"

export DATABASE_URL="postgresql://postgres:postgres@localhost:${DB_PORT}/postgres?sslmode=disable"
echo "[browser] Pushing Prisma schema"
# Retry db push a few times: PGlite may still be warming up even after the
# readiness log line, and the schema push is idempotent.
# Thử lại db push vài lần: PGlite có thể còn đang ấm lên kể cả sau khi log
# báo sẵn sàng, và việc push schema là idempotent.
for attempt in 1 2 3 4 5; do
  if npx prisma db push; then
    break
  fi
  if [[ $attempt == 5 ]]; then exit 1; fi
  echo "[browser] prisma db push attempt $attempt failed; retrying in 3s..." >&2
  sleep 3
done

export NEXTAUTH_SECRET="$(openssl rand -hex 32)"
export NEXTAUTH_URL="http://localhost:${APP_PORT}"
export SUPER_ADMIN_PASSWORD_HASH="$(node -e 'const b=require("bcryptjs"); console.log(b.hashSync(process.argv[1],12))' "$SUPER_ADMIN_PASSWORD")"

if [[ "${SKIP_BUILD:-0}" != "1" || ! -d .next ]]; then
  echo "[browser] Building production bundle"
  pnpm build
fi

echo "[browser] Starting production server on port $APP_PORT"
PORT="$APP_PORT" setsid npx next start --port "$APP_PORT" &
PIDS+=("$!")
wait_tcp "$APP_PORT"

echo "[browser] Running account-management browser verification"
ACCOUNT_MGMT_TEST_ISOLATED=1 \
ACCOUNT_MGMT_TEST_URL="http://localhost:${APP_PORT}" \
ACCOUNT_MGMT_TEST_ADMIN_EMAIL="$SUPER_ADMIN_EMAIL" \
ACCOUNT_MGMT_TEST_ADMIN_PASSWORD="$SUPER_ADMIN_PASSWORD" \
node scripts/verification/account-management-browser-e2e.mjs

echo "[browser] Suite complete"