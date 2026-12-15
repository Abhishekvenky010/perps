# Paradoxical — Order books for the long tail

**Short any Solana token in 60 seconds. No listing committee. No professional
market maker. No oracle.**

Paradoxical is a Solana-native perpetual futures exchange with a fully on-chain
order book. No off-chain matching engine, no relayer custody: orders are queued
on-chain, matched by a permissionless cranker, and settled in a shared USDC
vault. One engine ships two pricing modes: Pyth-priced majors (SOL-PERP,
BTC-PERP, ETH-PERP, PYTH-PERP and WBTC-PERP, 10x) and order-book-priced markets
for tokens created inside the app (2x Pre-Market Sandbox — no Pyth feed, no
AMM).

- **Live demo:** https://paradoxical-tau.vercel.app
- **Book-priced market (no oracle needed):** https://paradoxical-tau.vercel.app/app?market=7o4Qw9aVWptCFsFNrN2AXVHK9osGLAS3tL13E8mURHMM
- **Video walkthrough:** https://www.loom.com/share/a896c7bde9544900b53957d741d4033b
- **Code:** https://github.com/Abhishekvenky010/perps
- **Live program (devnet):** `9wBnuWTYWciY6CMoabA4n5NzNEhDhVCBvXcnxj9ugR1T`

## The problem

Perp DEXs list assets through committees and professional market makers, so
almost every Solana token has no way to be shorted or hedged. The long tail is
where demand is, yet launching a perp there normally needs an oracle and a
market maker that do not exist yet. Paradoxical lets anyone create a token, list
a market for it, and seed both sides of the book from the frontend with their
own wallet — then the market prices itself from real supply and demand.

## How it works

Every order follows a two-phase pipeline:

1. `place_perp_order` validates margin, writes a request into an on-chain ring
   queue and locks collateral.
2. Anyone may call `process_request`, which runs the matching engine against
   the market's slab book (price-level linked lists of bids and asks), produces
   fills and emits events.
3. `consume_events` finalizes fills, realizes PnL and releases or seizes
   collateral.

No privileged operator exists anywhere in that path.

**Oracle markets** check orders against a Pyth push-oracle PDA: 60-second
staleness and 100 bps confidence bounds, with the mark read from the oracle.

**Book-priced markets** receive a zero feed id in `initialize_market`, which
forces a sandbox profile on-chain: leverage ≤ 2x, a circuit breaker constrained
to 1–2000 bps, and limit orders only — market orders are rejected with
`OracleRequired`. The first cross sets the mark; every fill stamps `last_price`,
and liquidations and closes settle at that last traded price, so the market is
liquidatable with no oracle at all.

## Why this is different

Drift and Hyperliquid match off-chain and settle periodically; the operator sees
every order before it prints. Paradoxical puts the book, the queue and the event
log in program accounts, so matching is verifiable, censorship-resistant and
composable — anyone can crank, anyone can liquidate, and any wallet can list a
market. Solana makes that practical: a fill costs a fraction of a cent, push
oracles land every few seconds, and the account model lets a price-level slab
book live on-chain. The trade-off is latency (one crank round-trip per match),
which is acceptable for the long-tail markets this design targets.

Safety is enforced by the program, not the UI. The breaker measures the worst
print across every level a taker would fill (a passive quote cannot trip it),
and only within 60 seconds of the last trade. Self-matching is prevented on-chain
by pulling the maker's quote instead of printing, so nobody can wash-trade the
mark. Asks are margined at max(limit, mark), quantities are bounded, duplicate
client order ids are rejected, and a full event queue propagates an error instead
of wedging the crank.

## What was built

- **Anchor program** (`programs/perp-prime`, 23 instructions, ~6.3k lines of
  Rust): request queue, slab book, event queue, shared USDC vault, insurance
  fund, isolated positions, funding, liquidation and ADL.
- **Pyth integration:** push-oracle PDA validation with 60 s staleness and
  100 bps confidence bounds; keepers refresh the feed from Hermes.
- **Permissionless bots:** cranker, liquidator, ADL keeper and market-making
  demo bot — all normal users of the program.
- **Next.js app** (`app/prime-frontend`): a landing page reading live chain
  state; a terminal with Pyth chart, on-chain order-book ladder, market/limit
  orders, cancel, fill tape, positions, PnL, liquidation price and collateral
  management; Token Studio (create an SPL token with metadata and uploaded
  logo); Market Studio (list a market from a Pyth feed or in order-book mode);
  Maker Desk and an on-chain Control Room.
- **CoinGecko reference layer:** server-side routes
  (`/api/coingecko`, `/api/coingecko/global`, `/api/coingecko/trending`) proxy
  `/coins/markets`, `/global` and `/search/trending`. They supply logos, spot
  reference price, 24h/7d/30d change, market cap, 24h volume, rank and 7-day
  sparklines for known majors in the terminal and Market Studio, a
  Pyth-vs-spot basis under the terminal title, a global market context bar on
  the landing page/terminal/Market Studio, and a Trending-on-CoinGecko strip in
  Market Studio. Display-only; never used for settlement.
- **Wallets sign everything client-side.** Helius is used only as RPC.

## Verification

Verified end-to-end on devnet (`scripts/verify-book-market.ts`): an app-created
mint was listed zero-feed, seeded 0.90/1.10, the first cross printed $1.10, a
+36% print was rejected by the breaker, and a long was liquidated at the $0.57
last trade. `cargo test --lib` passes 37 unit tests; `tests/e2e.ts` covers open →
match → settle → liquidate → close → withdraw on a clean Surfpool validator; the
frontend production build passes.

## The demo

Connect a devnet wallet, claim test USDC from the faucet, and trade SOL-PERP
(live Pyth chart, ladder, positions, PnL). Then open Token Studio, upload a
logo, create a token, list it in Market Studio as an order-book market, seed
both sides in the Maker Desk, and cross it from the terminal — the first fill
becomes the mark, and the liquidator will defend it from there. The recorded
walkthrough shows exactly that sequence on devnet.

## Honest limitations

Funding is live on Pyth markets (premium-based, clamped per interval) and zero by
design on book-priced markets; trading fees are zero, close-vs-async-fill has a
known race, and last-trade marks can be walked within the breaker band; gap
losses are socialized. Not audited — devnet only.
