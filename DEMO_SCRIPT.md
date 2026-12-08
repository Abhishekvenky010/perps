# 90-Second Demo Video Script

**[0:00 - 0:15] The Problem**
(Screen: Show a new memecoin chart)
Voiceover: "Solana launches thousands of tokens every day. But if you think a token is a scam, you can't short it. Why? Because major perp DEXs require professional market makers and centralized listing committees. They ignore the long tail."

**[0:15 - 0:30] The Solution**
(Screen: Show perpPrime landing page)
Voiceover: "This is Paradoxical, order books for the long tail. A fully on-chain, asynchronous order book. No off-chain servers. No relayer custody. Every order, match, and liquidation happens on-chain, powered by Pyth oracles and an open-source cranker bot."

**[0:30 - 0:55] The Core Demo**
(Screen: Record UI actions)
Voiceover: "I connect my wallet, hit the devnet faucet, and deposit margin. I'm going to long SOL with 10x leverage. The order is queued on-chain. Within seconds, the permissionless cranker matches it against our on-chain slab and settles the trade. My position is now live with entry price, PnL, and liquidation price."

**[0:55 - 1:20] The Safety Vision — app-created tokens, no Pyth, no AMM**
(Screen: Token Studio mint -> Market Studio "Order book" listing -> maker desk seeding 0.90/1.10)
Voiceover: "Without Pyth or an AMM, how is the price maintained? By the traders themselves. The creator seeds limit orders — Sell $1.10, Buy $0.90. The moment a trader crosses that spread, that trade becomes the official price. The permissionless cranker matches it on-chain, and the liquidator uses that last traded price. We don't need an AMM — we have actual supply and demand."
(Screen: APP-PERP terminal — trade prints move the mark; then a +36% attempt is rejected)
Voiceover: "For new tokens we cap leverage at 2x with a 20%-per-minute circuit breaker — and when a position breaches maintenance at the last traded price, anyone can liquidate it, no oracle involved."

**[1:20 - 1:30] The Close**
(Screen: Back to terminal)
Voiceover: "perpPrime is the secure infrastructure to make the long tail tradable. Making every Solana token shortable, safely."
