# Paradoxical — Order Books for the Long Tail

**Track:** Perps and Prediction Markets

## What is Paradoxical?
Paradoxical is a Solana-native perpetual futures exchange with a fully on-chain, asynchronous order book. Unlike Drift or Hyperliquid, we use zero off-chain matching engines and zero relayer custody. Orders are queued on-chain, matched by a permissionless cranker, and settled using Pyth push oracles on oracle-priced markets — or the last traded price on order-book priced markets for tokens with no Pyth feed.

## The Problem We Solve
Major perp DEXs require centralized listing committees and professional market makers. This leaves 99% of Solana tokens (the long tail) without any way to be shorted. We built the engine to fix this.

## Our Approach: Safety First
We studied the "All Perps" thesis deeply. While we believe long-tail assets need an AMM, we deliberately did not ship an unaudited AMM in 24 hours. Instead, we built a **Pre-Market Sandbox**:
1. **Bounded Leverage:** New tokens are capped at 2x leverage (vs 10x for majors).
2. **Circuit Breakers:** If a price moves more than the market's band in a single step (10% on SOL-PERP; up to 20% within one minute on order-book priced markets), new exposure pauses.
3. **Isolated Margin:** Risk is capped at the trader's posted collateral.
4. **Insurance Fund:** Liquidation penalties flow into a shared insurance vault.

## Without Pyth or an AMM, how is the price maintained?

The price is maintained by the traders themselves. Our order book requires the token creator to place initial limit orders. For example, a creator might place a Sell order at $1.10 and a Buy order at $0.90. The moment a trader crosses that spread, a trade happens, and that becomes the official price. The permissionless cranker matches it on-chain, and the liquidator bot uses that last traded price to keep the protocol safe.

We don't need an AMM because we have something better: actual supply and demand.

For new tokens, we cap leverage at 2x and add a circuit breaker. If the price moves 20% in one minute, the market pauses. This allows the creator to provide liquidity safely without risking the whole protocol. The program enforces all of it on-chain: a zero oracle feed forces the sandbox profile (2x cap, breaker always on), market orders are rejected, every fill stamps `last_price`, and liquidations/closes settle at that last traded price. Verified end-to-end on devnet (`scripts/verify-book-market.ts`): app-created mint listed zero-feed, seeded 0.90/1.10, first cross printed $1.10, a +36% print was breaker-rejected, and a long was liquidated at the $0.57 last trade.

## What We Built During the Hackathon
- The fully on-chain slab order book (bids + asks).
- The async request/consume crank pipeline.
- Pyth push-oracle integration with safety checks (60s staleness, 100bps confidence).
- The permissionless liquidator bot.
- The full trading terminal UI (market/limit orders, positions, PnL, liquidations).
- The Pre-Market Sandbox safety layer.
- Order-book priced (zero Pyth feed) markets for app-created tokens, with limit-only trading, last-trade marks and last-trade liquidation.

## Honest Limitations
- Funding accrual is disabled in this build (the hook exists but is stubbed to prevent collateral corruption).
- SOL-PERP (10x, Pyth-priced) and APP-PERP (2x, order-book priced) are live on devnet under the current program.
- Trading fees are currently 0.
- Not audited. Devnet only.
- The AMM sandbox for long-tail assets is on our roadmap, not yet shipped.

## Links
- GitHub: https://github.com/Abhishekvenky010/perps
- Live demo: run locally — see the *Run the demo* section of README.md
- Video: [your video link]

## Appendix: Live on devnet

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
SOL-PERP is 100 000 / 1 000; APP-PERP is 20 000 / 2 000 with a zero oracle feed (the book is the mark).
