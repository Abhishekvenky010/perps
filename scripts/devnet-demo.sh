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

  # Every feed in the Studio catalog stays fresh, so a market listed from the
  # UI is tradeable immediately instead of going stale after one bootstrap post.
  for pair in \
    "BTC:e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43" \
    "ETH:ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace" \
    "WBTC:c9d8b075a5c69303365ae23633d4e085199bf5c520a3b90fed1322a0342ffc33"; do
    sym=${pair%%:*}
    feed=${pair#*:}
    echo "→ pyth keeper (${sym}/USD)"
    FEED_ID=$feed npx tsx keeper/pyth-keeper.ts >"$LOG_DIR/pyth-keeper-$(echo $sym | tr A-Z a-z).log" 2>&1 &
    pids+=($!)
  done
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

# Next.js only exposes NEXT_PUBLIC_* vars to the browser bundle; mirror the
# bots' RPC_URL (e.g. Helius devnet from .env) so the UI talks to the same RPC.
export NEXT_PUBLIC_RPC_URL="${NEXT_PUBLIC_RPC_URL:-$RPC_URL}"

pnpm --filter prime-frontend dev
