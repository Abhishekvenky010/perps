#!/usr/bin/env bash
#
# Starts the full devnet demo: Pyth keepers, cranker, market maker, liquidator
# and the Next.js frontend. Ctrl-C stops everything.
#
#   pnpm demo
#
set -euo pipefail

cd "$(dirname "$0")/.."

# Load PYTH_API_KEY / RPC_URL from .env when present.
if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

export RPC_URL="${RPC_URL:-https://api.devnet.solana.com}"
LOG_DIR="${TMPDIR:-/tmp}/perpPrime"
mkdir -p "$LOG_DIR"

pids=()
cleanup() {
  trap - EXIT INT TERM
  for pid in "${pids[@]:-}"; do
    kill "$pid" 2>/dev/null || true
  done
}
trap cleanup EXIT INT TERM

if [[ -n "${PYTH_API_KEY:-}" ]]; then
  echo "→ pyth keeper (SOL/USD)"
  npx tsx keeper/pyth-keeper.ts >"$LOG_DIR/pyth-keeper.log" 2>&1 &
  pids+=($!)

  echo "→ pyth keeper (PYTH/USD)"
  FEED_ID=0bbf28e9a841a1cc788f6a361b17ca072d0ea3098a1e5df1c3922d06719579ff \
    npx tsx keeper/pyth-keeper.ts >"$LOG_DIR/pyth-keeper-pyth.log" 2>&1 &
  pids+=($!)
else
  echo "! PYTH_API_KEY is not set — skipping the price keeper."
  echo "  The program rejects prices older than 60s, so trading will fail"
  echo "  unless another keeper is updating the feed."
fi

echo "→ cranker"
npx tsx keeper/cranker.ts >"$LOG_DIR/cranker.log" 2>&1 &
pids+=($!)

echo "→ market maker"
npx tsx keeper/market-maker.ts >"$LOG_DIR/market-maker.log" 2>&1 &
pids+=($!)

echo "→ liquidator"
npx tsx keeper/liquidator.ts >"$LOG_DIR/liquidator.log" 2>&1 &
pids+=($!)

sleep 2
echo
echo "  logs: $LOG_DIR"
echo "  rpc : $RPC_URL"
echo "  site: http://localhost:3000            (landing)"
echo "  app : http://localhost:3000/app        (terminal)"
echo "  mkt : http://localhost:3000/markets    (market studio)"
echo "  ctrl: http://localhost:3000/control    (control room)"
echo

pnpm --filter prime-frontend dev
