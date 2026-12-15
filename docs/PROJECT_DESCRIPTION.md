PARADOXICAL — ORDER BOOKS FOR THE LONG TAIL

Paradoxical is a Solana-native perpetual futures exchange with a fully on-chain order book. No off-chain matching engine, no relayer custody: orders are queued on-chain, matched by a permissionless cranker, and settled in a shared USDC vault. One engine ships two pricing modes: Pyth-priced majors (SOL-PERP, 10x) and order-book-priced markets for tokens created inside the app (2x Pre-Market Sandbox — no Pyth feed, no AMM).

THE PROBLEM. Perp DEXs list assets through committees and professional market makers, so almost every Solana token has no way to be shorted or hedged. The long tail is where demand is, yet launching a perp there normally needs an oracle and a market maker that do not exist yet. Paradoxical lets anyone create a token, list a market for it, and seed both sides of the book from the frontend with their own wallet — then the market prices itself from real supply and demand.

HOW IT WORKS. Every order follows a two-phase pipeline. place_perp_order validates margin, writes a request into an on-chain ring queue and locks collateral. Anyone may then call process_request, which runs the matching engine against the market's slab book (price-level linked lists of bids and asks), produces fills, updates positions with isolated margin and emits events; consume_events finalizes fills, realizes PnL and releases or seizes collateral. No privileged operator exists anywhere in that path.

Oracle markets check orders against a Pyth push-oracle PDA: 60-second staleness and 100bps confidence bounds, with the mark read from the oracle. For book-priced markets, initialize_market receives a zero feed id and forces a sandbox profile on-chain: leverage ≤2x, a circuit breaker constrained to 1–2000bps, and limit orders only — market orders are rejected with OracleRequired. The first cross sets the mark; every fill stamps last_price, and liquidations and closes settle at that last traded price, so the market is liquidatable with no oracle at all.

WHY THIS IS DIFFERENT. Drift and Hyperliquid match off-chain and settle periodically; the operator sees every order before it prints. Paradoxical puts the book, the queue and the event log in program accounts, so matching is verifiable, censorship-resistant and composable — anyone can crank, anyone can liquidate, and any wallet can list a market. Solana makes that practical: a fill costs a fraction of a cent, push oracles land every few seconds, and the account model lets a price-level slab book live on-chain. The trade-off is latency (one crank round-trip per match), which is acceptable for the long-tail markets this design targets.

Safety is enforced by the program, not the UI. The breaker measures the worst print across every level a taker would fill (a passive quote cannot trip it), and only within 60 seconds of the last trade. Self-matching is prevented on-chain by pulling the maker's quote instead of printing, so nobody can wash-trade the mark. Asks are margined at max(limit, mark), quantities are bounded, duplicate client order ids are rejected, and a full event queue propagates an error instead of wedging the crank.

WHAT WAS BUILT. The Anchor program (request queue, slab book, event queue, vault, insurance fund, positions, liquidation), Pyth integration, permissionless cranker, liquidator and market-maker bots, and a Next.js app: a marketing page reading live chain state, a terminal with Pyth chart, on-chain ladder, market/limit orders, cancel, fill tape, positions and collateral management, plus Token Studio (create a token with an uploaded logo), Market Studio (list it, choose oracle or order-book pricing) and a Control Room. Wallets sign everything client-side; Helius is used only as RPC. CoinGecko supplies logos for known majors and is never used for settlement.

Verified end-to-end on devnet (scripts/verify-book-market.ts): an app-created mint was listed zero-feed, seeded 0.90/1.10, the first cross printed $1.10, a +36% print was rejected by the breaker, and a long was liquidated at the $0.57 last trade.

THE DEMO. Connect a devnet wallet, claim test USDC from the faucet, and trade SOL-PERP (live Pyth chart, ladder, positions, PnL). Then open Token Studio, upload a logo, create a token, list it in Market Studio as an order-book market, seed both sides in the Maker Desk, and cross it from the terminal — the first fill becomes the mark, and the liquidator will defend it from there. The recorded walkthrough shows exactly that sequence on devnet.

HONEST LIMITATIONS. Funding is live on Pyth markets (premium-based, clamped per interval) and zero by design on book-priced markets; fees are zero, close-vs-async-fill has a known race, and last-trade marks can be walked within the breaker band; gap losses are socialized. Not audited — devnet only.

Program: 9wBnuWTYWciY6CMoabA4n5NzNEhDhVCBvXcnxj9ugR1T
Live: https://paradoxical-tau.vercel.app
Code: https://github.com/Abhishekvenky010/perps
Video: docs/paradoxical-trailer.mp4 · docs/paradoxical-dynamic.mp4
