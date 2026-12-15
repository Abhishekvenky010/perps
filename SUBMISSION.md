# Paradoxical — Short Any Token, in 60 Seconds

**Track:** Perps and Prediction Markets

**Live demo:** https://paradoxical-tau.vercel.app
**Live demo (book-priced market, no oracle needed):** https://paradoxical-tau.vercel.app/app?market=7o4Qw9aVWptCFsFNrN2AXVHK9osGLAS3tL13E8mURHMM
**Video (90s):** https://github.com/Abhishekvenky010/perps/blob/master/docs/paradoxical-dynamic.mp4
**Code:** https://github.com/Abhishekvenky010/perps

> **To trade the hosted demo**, use the faucet in the app, then connect. Orders are
> matched by a permissionless cranker — `pnpm cranker` — so a self-hosted run
> (`pnpm demo`) always has one running. The book-priced link above works without
> a Pyth price feed.

> Create a token → list its perp → short it. No listing committee, no professional
> market maker, no off-chain matching. Every order, match, fill and liquidation
> is a Solana instruction.

---

## Why this wins

- **Permissionless listing.** Any wallet can create a token and list a perp for
  it in a single signing session. No committee, no allowlist, no admin key.
- **No off-chain trust.** Orders, the slab book, the match queue and the event
  log are all program accounts. There is no separate matching service and no
  relayer custody — anyone can crank, anyone can liquidate.
- **Live proof, not a deck.** SOL-PERP (10x, Pyth-priced) and APP-PERP (2x,
  order-book priced, no oracle) are running on devnet today, with a verified
  create → list → cross → breaker → liquidate lifecycle.

---

## The problem

Solana launches thousands of tokens a day. If you think one of them is a scam,
you cannot short it. Major perp DEXs list assets through committees and
professional market makers, and long-tail tokens usually have no oracle at all.
That leaves almost every Solana token with no way to be shorted or hedged — even
though that is exactly where the demand is.

## The 60-second demo

1. **Token Studio** — create a token with your own wallet. You are the mint
   authority.
2. **Market Studio** — list its perp in **order-book mode**. No Pyth feed exists,
   so the program forces the sandbox profile on-chain.
3. **Maker Desk** — seed both sides from your wallet: 0.90 bid / 1.10 ask.
4. **Terminal** — cross the ask. The first fill becomes the official mark.
5. **Liquidator** — a permissionless bot defends that mark at 2x with a circuit
   breaker.

The whole sequence is on devnet and reproducible with `pnpm demo`.

---

## How it works

The engine is asynchronous, the same pattern mature on-chain order books use:

1. `place_perp_order` validates the oracle, locks margin and enqueues a request.
2. A permissionless cranker calls `process_request`, which matches the request
   against the on-chain slab (bids + asks) and emits a fill event.
3. The cranker calls `consume_events` with the counterparties' accounts, which
   opens/updates both positions, moves margin and records the fill.

This keeps the user's transaction small and predictable while allowing anyone to
run the matching crank. The demo ships with one, but it is not privileged.

---

## How is it different

| Capability | Typical perp DEX | Paradoxical |
| --- | --- | --- |
| List a brand-new token | committee, market maker or oracle required | any wallet, one signing session |
| Price discovery with no oracle | not supported | on-chain book, first cross sets the mark |
| Matching | off-chain engine or keeper service | on-chain slab + permissionless crank |
| Risk for new listings | uniform leverage | forced 2x sandbox + circuit breaker |

The trade-off is latency: one crank round-trip per match. That is acceptable for
the long-tail markets this design targets, where there is no incumbent market
maker to beat on speed.

---

## Safety: the Pre-Market Sandbox

Long-tail listings are where an unaudited perp venue is most dangerous, so the
program ships a bounded-risk mode instead of an unaudited AMM:

| Guard | Where it lives | Effect |
| --- | --- | --- |
| `max_leverage_bps` | `Market` account, checked in `place_perp_order` | caps notional / margin (20 000 = 2x) |
| `circuit_breaker_bps` | `Market` account, checked in `process_request` | rejects new exposure on a >band move (10% majors, ≤20% book-priced) |
| isolated collateral | `UserPosition.collateral` | losses cannot cross markets |
| insurance fund | shared vault | absorbs bad debt after liquidation |
| ADL | `apply_adl` | haircuts winners to cover uncovered bad debt |

The breaker measures the worst print across every level a taker would fill (a
passive quote cannot trip it) and only within 60 seconds of the last trade.
Self-matching is prevented on-chain by pulling the maker's quote instead of
printing, so nobody can wash-trade the mark.

---

## Order-book priced markets (tokens with no Pyth feed)

A token created in Token Studio usually has no Pyth feed, so it cannot be
oracle-priced. Listing it with a **zero feed id** puts it in order-book mode: the
program forces the sandbox profile on-chain (`max_leverage_bps` ≤ 20 000 and a
breaker of 1–2 000 bps, enforced in `initialize_market`), rejects market orders,
and uses the last traded price as the mark.

> The price is maintained by the traders themselves. The token creator places
> initial limit orders — say a Sell at $1.10 and a Buy at $0.90. The moment a
> trader crosses that spread, a trade happens, and that becomes the official
> price. The permissionless cranker matches it on-chain, and the liquidator bot
> uses that last traded price to keep the protocol safe. We don't need an AMM
> because we have something better: actual supply and demand.

All of this is the program's own logic: `process_request` stamps
`market.last_price` on every fill, and `liquidate_position` / `close_position`
settle book-priced markets at that price. The price-update account is ignored in
this mode.

---

## What we built during the hackathon

- The fully on-chain slab order book (bids + asks).
- The async request/consume crank pipeline.
- Pyth push-oracle integration with safety checks (60s staleness, 100 bps
  confidence).
- Premium-based funding on oracle markets, clamped per interval and settled on
  fills, closes and liquidations (zero by design on book-priced markets).
- The permissionless liquidator bot and ADL keeper.
- The full trading terminal UI (market/limit orders, positions, PnL,
  liquidations).
- The Pre-Market Sandbox safety layer (caps, breaker, insurance, pro-rata
  withdrawals).
- Order-book priced (zero Pyth feed) markets for app-created tokens, with
  limit-only trading, last-trade marks and last-trade liquidation.
- 23 program instructions, ~6.2k lines of Rust and ~11k lines of TypeScript,
  with an audit pass, unit tests and CI.

---

## Verified on devnet

`scripts/verify-book-market.ts` walks the full lifecycle end-to-end:

- A fresh app-style mint (`6NJK4EzCvuJBVJSLxQHaXpi4uhfMa3HGkU6Cn73MUpUw`) was
  listed zero-feed as `APP-PERP`.
- The creator quoted 0.90 bid / 1.10 ask.
- The first cross printed **$1.10** and set the mark.
- A **+36% print at $1.50 was breaker-rejected**.
- The mark was walked to **$0.57** with real fills.
- A long was **liquidated at the $0.57 last trade** — keeper bounty and
  insurance share paid, no oracle read.

`tests/devnet-ui-trade.ts` proves the same pipeline through the exact UI path
(deposit → place → external crank → settled position).

---

## Honest limitations

- **Not audited. Devnet only.** Do not use with real funds.
- **Last-trade marks can be walked** by coordinated wallets, but only within the
  breaker band per print (2x cap on book markets). This is inherent to
  last-trade marking and is why the sandbox exists.
- **No AMM yet.** The book-priced sandbox is the safe primitive; an AMM for
  long-tail listings is the next layer, not shipped.
- Trading fees are currently 0 (liquidation fees are charged and split with the
  keeper/insurance fund).

---

## Appendix: live on devnet

| Piece | Address |
| --- | --- |
| Program | `9wBnuWTYWciY6CMoabA4n5NzNEhDhVCBvXcnxj9ugR1T` |
| Global config | `9sGQTTdibMs5mN1baR67abTxi3hQBehzp1AQ4g2u7Dpn` |
| SOL-PERP market (10x, Pyth) | `6zhStXcYkmSt3mxQPaahNvCNwtLrHtRdeqVMBWguUEmN` |
| APP-PERP market (2x, order-book priced) | `7o4Qw9aVWptCFsFNrN2AXVHK9osGLAS3tL13E8mURHMM` |
| APP base mint (app-created) | `6NJK4EzCvuJBVJSLxQHaXpi4uhfMa3HGkU6Cn73MUpUw` |
| Shared USDC vault | `9ungAdg7EeKNqsUSjV7pjN63xkkhmH6EkUV5KYGCwFTD` |
| Insurance fund | `92Lourwbb3AqsT2JYahdU57QYDVKZky8kQTfVaayWANq` |
| Pyth SOL/USD push feed | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` |

Every market stores its own `max_leverage_bps` and `circuit_breaker_bps`.
SOL-PERP is 100 000 / 1 000; APP-PERP is 20 000 / 2 000 with a zero oracle feed
(the book is the mark).
