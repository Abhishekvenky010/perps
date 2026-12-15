# Paradoxical

**Short any Solana token in 60 seconds. No listing committee. No professional market maker. No oracle.**

An on-chain perp venue where any wallet can list a market, seed it, and trade it — and where the contract, not a policy, enforces the risk bounds on tokens nobody has priced before.

- **Live demo:** https://paradoxical-tau.vercel.app
- **Book-priced market (works with no oracle):** https://paradoxical-tau.vercel.app/app?market=7o4Qw9aVWptCFsFNrN2AXVHK9osGLAS3tL13E8mURHMM
- **Video (~2 min):** https://github.com/Abhishekvenky010/perps/blob/master/docs/paradoxical-dynamic.mp4
- **Code:** https://github.com/Abhishekvenky010/perps

> **To trade the hosted demo:** use the faucet in the app, then connect. Orders are matched by a permissionless cranker (`pnpm cranker`); a self-hosted `pnpm demo` always runs one. The book-priced link above needs no Pyth feed.

---

## The one idea

**You don't need an oracle to list a perp. You need a price that is hard to fake.**

So the market's own limit-order book becomes the mark. The first cross sets it; every fill updates it. The contract makes it expensive to walk with bounds that are enforced in Rust:

| Bound | Value | Where it is enforced |
| --- | --- | --- |
| Max leverage, book-priced | **2x** | `initialize_market` (forced, cannot be raised) |
| Circuit breaker | **≤ 20%** per print, must be non-zero | `process_request`, measured on the worst fillable level |
| Open interest cap | **$250k** OI / **$25k** per position | `place_perp_order` |
| Collateral | **isolated per market** | `UserPosition.collateral` |
| Liquidation fee | **0.5%**, split 50/50 keeper / insurance | `liquidate_position` |

Oracle-priced markets are validated against Pyth on every order (60-second
staleness, 100 bps confidence) and may list up to 50x; SOL-PERP, BTC-PERP, ETH-PERP, PYTH-PERP and WBTC-PERP are listed at 10x
with a 10% breaker.

No AMM for a token nobody has priced yet. Actual supply and demand, with hard bounds.

## What a judge can do in one sitting

1. **Token Studio** — create a token from your own wallet. You are mint authority and metadata authority.
2. **Market Studio** — list its perp. With no Pyth feed, the program forces order-book mode on-chain, and the pair label is read from the token's own metadata.
3. **Maker Desk** — one click deposits collateral and quotes three levels each side: 0.90 bid, 1.10 ask.
4. **Terminal** — hit the bid. The token is now shorted, and that fill is the official mark.
5. **Liquidator** — a permissionless keeper defends the mark at 2x with the breaker on.

Reproducible locally with `pnpm demo`.

---

## What is actually on-chain

This is not a wrapper around an off-chain engine. Orders, the book, the match queue and the fill log are program accounts.

**The async pipeline**

1. `place_perp_order` — validates the oracle (or book mode), checks margin, leverage, caps and the breaker state, locks margin, enqueues a request.
2. `process_request` — a permissionless cranker matches the request against the slab, emits a fill event.
3. `consume_events` — opens or updates both positions, moves margin, charges funding, records the fill.

The user's transaction stays small and predictable. The cranker is not privileged: the program cannot tell who cranked it, and any wallet can.

**The numbers**

| | |
| --- | --- |
| Program instructions | **23** |
| Rust | **~6.3k lines** (`programs/perp-prime`) |
| TypeScript (app, keepers, scripts, tests) | **~17k lines** |
| Program unit tests | **37 passing** |
| Slab capacity | **64 orders per side** |
| Request queue | **128** |
| Event queue | **64** |
| Market account | **434 bytes** |

**The parts that are easy to get wrong, and what we did**

- **Self-matching** — a taker hitting their own quote pulls the order instead of printing, so nobody can wash-trade the mark.
- **Circuit breaker** — measures the worst price a taker would actually fill across every level, not just the top of book, and only within 60 s of the last trade. A passive quote cannot trip it.
- **Funding** — premium-based, clamped at 2.5% per interval, settled on fills, closes and liquidations; zero by design on book-priced markets.
- **Bad debt** — liquidation pays the keeper, routes the rest to the insurance fund, and ADL (`apply_adl`) haircuts winners to cover uncovered shortfall.
- **Book-priced liquidation** — settles at the last traded price with no oracle account read at all.
- **Two market modes, one engine** — a zero oracle feed is the switch; the program derives the sandbox profile from it at init.
- **Frozen feed** — the terminal detects a stale Pyth update (60 s, matching `MAX_PRICE_AGE`) and shows the market paused with order entry disabled, instead of letting a transaction revert with `PriceTooOld`.

---

## Proof

| What | Result |
| --- | --- |
| `cargo test --lib` | **37 passed** |
| `scripts/verify-book-market.ts` | fresh mint listed zero-feed; 0.90/1.10 seeded; first cross **$1.10** set the mark; **+36% print rejected** by breaker; mark walked to **$0.57**; long **liquidated at last trade** with keeper bounty + insurance |
| `tests/devnet-ui-trade.ts` | funded → deposited → placed order → external crank → **settled position** on the deployed program |
| `tests/e2e.ts` on a clean Surfpool validator | open → match → settle → healthy liquidation rejected → liquidate → close → withdraw, vault and insurance accounting correct |
| Hosted faucet | delivers SOL + 10,000 USDC |
| Frontend production build | passes |
| Program on devnet | executable; IDL in sync (23/23 instructions) |
| Order-book lifecycle, live devnet | APP-PERP seeded, a $20 long filled at **$0.57285**, OI now non-zero, mark `$0.5729` |

Anyone can re-run every one of these. The tests are in the repo.

---

## What we built during the hackathon

- The fully on-chain slab order book (bids + asks) with 64 orders per side.
- The async request/consume crank pipeline, plus the permissionless cranker.
- Pyth push-oracle validation: 60 s staleness, 100 bps confidence.
- Premium-based funding, clamped per interval, settled on fills, closes and liquidations.
- Liquidation with keeper bounty, insurance fund, and ADL.
- The Pre-Market Sandbox: forced leverage cap, circuit breaker, OI and position caps, isolated collateral, pro-rata withdrawals.
- Order-book priced markets for app-created tokens: limit-only, last-trade mark, last-trade liquidation, no oracle account.
- The full terminal UI: on-chain order-book ladder, fill tape, chart, positions, PnL, liquidation price, Maker Desk, Token Studio, Market Studio, Control room.
- CoinGecko API integration across three server-side routes and every product surface (see below).
- An audit pass, 37 unit tests, CI, and a production build.

---

## CoinGecko API integration (display-only reference layer)

CoinGecko is woven through every surface of the product as the reference market-data layer, without ever touching settlement. Three server-side Next.js routes proxy CoinGecko with `COINGECKO_API_KEY` kept server-side only — Demo→Pro host fallback, per-IP rate limiting, in-memory TTL cache and silent UI fallback:

| Route | CoinGecko endpoint | Used for |
| --- | --- | --- |
| `/api/coingecko` | `/coins/markets` (`sparkline=true`, `24h,7d,30d`) | Allowlisted catalog logos, spot reference price, 24h/7d/30d change, market cap, 24h volume, rank and 7-day sparkline |
| `/api/coingecko/global` | `/global` | Global market context bar (total market cap, 24h volume, market-cap change, BTC/ETH dominance) on the landing page, terminal and Market Studio |
| `/api/coingecko/trending` | `/search/trending` | “Trending on CoinGecko” strip in Market Studio as listing inspiration for long-tail tokens |

**Where a judge sees it**

- **Landing page** — CoinGecko reference quote, 24h change, rank and 7-day sparkline beside the Pyth SOL mark, plus the global market context bar.
- **Terminal** — CoinGecko logos in the switcher and chart header, plus a reference strip with price, 24h/7d change, rank, market cap, volume, 7-day sparkline and **Pyth-vs-spot basis** (shows the on-chain oracle mark against the global spot reference).
- **Market Studio** — logos and reference quotes with sparklines on listing cards, feed-catalog logos, the global context bar and the trending-coins strip.

**Guardrails:** display-only and never used for settlement (majors settle on Pyth, book-priced markets on the last trade); allowlisted catalog symbols only, with unknown app-created tokens gracefully falling back to gradient badges; `Data by CoinGecko ↗` attribution in the UI; the API key never reaches the browser.

---

## Honest limitations

These are listed before a judge has to find them.

- **Not audited. Devnet only.** Do not use with real funds.
- **Last-trade marks can be walked** by coordinated wallets, bounded per print by the breaker and by 2x leverage. That is inherent to last-trade marking; it is why the sandbox exists and why it is forced.
- **No AMM yet.** The book-priced sandbox is the safe primitive; an AMM for long-tail listings is the next layer, not shipped.
- **Trading fees are 0.** Liquidation fees are charged and split with keeper and insurance fund.
- **Pyth trial key lacks a crypto feed entitlement** — local keepers cannot refresh PYTH/WBTC, so those two oracle markets show paused until a fresh push lands; SOL-PERP, BTC-PERP and ETH-PERP feeds are currently fresh on devnet. The terminal detects staleness and disables entry rather than letting transactions fail. `APP-PERP` (book-priced, no oracle) is fully live.

## What's next

1. **Oracle-listed majors at higher leverage** once the Pyth entitlement lands — SOL-PERP is already built and tested against it.
2. **Always-on cranker and liquidator** for the hosted demo, so the live link fills without anything running locally.
3. **External audit, then mainnet**, sandbox caps unchanged.
4. **An AMM layer for long-tail markets** on the same bounded-risk primitives, so liquidity does not need a human market maker.
5. **Fee switch** to pay the insurance fund and keepers.

---

## Appendix: live on devnet

| Piece | Address |
| --- | --- |
| Program | `9wBnuWTYWciY6CMoabA4n5NzNEhDhVCBvXcnxj9ugR1T` |
| Global config | `9sGQTTdibMs5mN1baR67abTxi3hQBehzp1AQ4g2u7Dpn` |
| SOL-PERP (10x, Pyth) | `6zhStXcYkmSt3mxQPaahNvCNwtLrHtRdeqVMBWguUEmN` |
| BTC-PERP (10x, Pyth) | `3T1662fVN16u7khgQ6TWr98btxrpr1keUvNYRVeyw8jr` |
| ETH-PERP (10x, Pyth) | `4oixQck5Xss5tZBWyFhWFpoxFAf6sFbXL49i7dATZoim` |
| PYTH-PERP (10x, Pyth) | `Byq4UmaLVqBKoNKGrUtauTDm1xrqCzp5TSvWK8cz1iM4` |
| WBTC-PERP (10x, Pyth) | `3WHC6ev3dbyeEGrc4Vys529a39VbUvREkRU4YQmL2FbQ` |
| APP-PERP (2x, book-priced) | `7o4Qw9aVWptCFsFNrN2AXVHK9osGLAS3tL13E8mURHMM` |
| APP base mint (app-created) | `6NJK4EzCvuJBVJSLxQHaXpi4uhfMa3HGkU6Cn73MUpUw` |
| Shared USDC vault | `9ungAdg7EeKNqsUSjV7pjN63xkkhmH6EkUV5KYGCwFTD` |
| Insurance fund | `92Lourwbb3AqsT2JYahdU57QYDVKZky8kQTfVaayWANq` |
| Pyth SOL/USD push feed | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` |

Every market stores its own `max_leverage_bps` and `circuit_breaker_bps`. SOL-PERP is 100 000 / 1 000; APP-PERP is 20 000 / 2 000 with a zero oracle feed — the book is the mark.
