# perpPrime - Fully On-Chain Perps Engine

**Track:** Perps and Prediction Markets

## What is perpPrime?
perpPrime is a Solana-native perpetual futures exchange with a fully on-chain, asynchronous order book. Unlike Drift or Hyperliquid, we use zero off-chain matching engines and zero relayer custody. Orders are queued on-chain, matched by a permissionless cranker, and settled using Pyth push oracles.

## The Problem We Solve
Major perp DEXs require centralized listing committees and professional market makers. This leaves 99% of Solana tokens (the long tail) without any way to be shorted. We built the engine to fix this.

## Our Approach: Safety First
We studied the "All Perps" thesis deeply. While we believe long-tail assets need an AMM, we deliberately did not ship an unaudited AMM in 24 hours. Instead, we built a **Pre-Market Sandbox**:
1. **Bounded Leverage:** New tokens are capped at 2x leverage (vs 10x for majors).
2. **Circuit Breakers:** If a price moves more than 10% in a single crank, the market pauses.
3. **Isolated Margin:** Risk is capped at the trader's posted collateral.
4. **Insurance Fund:** Liquidation penalties flow into a shared insurance vault.

## What We Built During the Hackathon
- The fully on-chain slab order book (bids + asks).
- The async request/consume crank pipeline.
- Pyth push-oracle integration with safety checks (60s staleness, 100bps confidence).
- The permissionless liquidator bot.
- The full trading terminal UI (market/limit orders, positions, PnL, liquidations).
- The Pre-Market Sandbox safety layer.

## Honest Limitations
- Funding accrual is disabled in this build (the hook exists but is stubbed to prevent collateral corruption).
- SOL-PERP (10x) and PYTH-PERP (2x sandbox) are live on devnet.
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
| Program | `9ANPbgLTux8LZrwMSVgxiXMc4wvWH5mmzHdbdxR7E6ik` |
| SOL-PERP market (10x) | `Egyu4Pu5UmyBmAgusqekgEXkUoWfuy5acQw2ji7Pm43D` |
| PYTH-PERP market (2x sandbox) | `65hme8TUZG78MajCQF9WxFc9h6mh7pbqFqH93emJP6kU` |
| Shared USDC vault | `B9RXZqPrjh6mo29kVjQospxUBotr1SJoJ6qQ9oMWmGMf` |
| Insurance fund | `2gvXsisX4fRfMMHr6t5bWN2t4Q1NXx7hE9KhLYrosM14` |
| Pyth SOL/USD push feed | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` |
| Pyth PYTH/USD push feed | `8vjchtMuJNY4oFQdTi8yCe6mhCaNBFaUbktT482TpLPS` |

Every market stores its own `max_leverage_bps` and `circuit_breaker_bps`.
SOL-PERP is 100 000 / 1 000; PYTH-PERP is 20 000 / 1 000.
