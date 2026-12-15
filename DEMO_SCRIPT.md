# 90-Second Demo Video Script

## Before you record (2 minutes)

State is pre-staged on devnet by `scripts/prepare-video-demo.ts`:

- SOL-PERP: seeded book + trader wallet holds a live SOL long
- PRDX-PERP: fresh token `AjK8VRyEyoRuqeH5Lkd3reasKmnw9Svox684XcHW8sbA`,
  market `ALkmyfYiAALCx6WAg6d1ALx3wKpfXbMVFLZrZcUB4sX8`, seeded 0.90/1.10,
  trader long 50 PRDX @ $1.10 (first cross already set the mark)

```bash
pnpm demo   # Pyth keepers + cranker + liquidator + market maker + frontend
```

1. Phantom → Add wallet → Import: paste the contents of
   `keys/devnet-video-trader.b58` (trader `5XuZ4M8osojCcFAQnkGzkNikkM856KvfaAM6ia6YSyP5`,
   pre-funded + deposited). Switch Phantom to **devnet**.
2. Open http://localhost:3000 — connect that wallet once.
3. Deep links for recording: SOL is the default terminal market;
   PRDX-PERP: http://localhost:3000/app?market=ALkmyfYiAALCx6WAg6d1ALx3wKpfXbMVFLZrZcUB4sX8

To re-stage fresh state any time:

```bash
INTERVAL_MS=0 npx tsx keeper/pyth-keeper.ts   # one fresh Pyth post
npx tsx scripts/prepare-video-demo.ts          # token + listing + seed + both longs
```

---

**[0:00 - 0:12] The Problem**
(Screen: Show a new memecoin chart)
Voiceover: "Solana launches thousands of tokens every day. But if you think a token is a scam, you can't short it. Why? Because major perp DEXs require professional market makers and centralized listing committees. They ignore the long tail."

**[0:12 - 0:22] The Solution**
(Screen: Paradoxical landing page)
Voiceover: "This is Paradoxical, order books for the long tail. A fully on-chain, asynchronous order book. No off-chain servers. No relayer custody. Every order, match, and liquidation happens on-chain, matched by an open-source cranker."

**[0:22 - 0:45] Live demo — majors (SOL-PERP)**
(Screen: Terminal, SOL-PERP. Wallet already connected.)
Voiceover: "I'm connected as a trader. This is my live SOL position, opened through the same pipeline you see at the top: place, match, settle — every step is a program instruction. I'll place another small market long now — margin locks, the order queues on-chain, and the permissionless crank matches it against the slab in seconds. Position live, entry, PnL and liquidation price in the terminal. Next to the Pyth mark, CoinGecko supplies the spot reference, 24h and 7d moves, market cap, rank and a 7-day sparkline, plus the Pyth-vs-spot basis — reference data only, never used for settlement."
(On camera: Market tab → Long → margin 50 → leverage 3x → Long SOL-PERP. Wait ~5s for fill. Point at Position panel.)

**[0:45 - 1:08] Live demo — a brand-new token, no Pyth, no AMM**
(Screen: Token Studio → create `PRDX2`… jump-cut → Market Studio → Maker Desk → Terminal PRDX-PERP)
Voiceover: "Now the part no other perp DEX can do. I create a brand-new token with my own wallet — I am the mint authority. I list its perp in the Market Studio in order-book mode: no Pyth feed exists, so the creator seeds both sides. On the Maker Desk I quote ninety cents bid, a dollar ten ask. Then I cross the ask with a long — and that first trade becomes the official price of this market."
(On camera: /create → name/symbol/supply → Create → "List perp market" → Order book toggle → List → /liquidity PRDX-PERP launch price 1.00 → Quote → /app PRDX-PERP → limit 1.10 → Long. Position appears; mark shows $1.10.)

**[1:08 - 1:24] The Safety Vision**
(Screen: PRDX-PERP terminal — `book` badge, 2x cap, position health)
Voiceover: "Without Pyth or an AMM, how is the price maintained? By the traders themselves. The moment a trader crosses that spread, a trade happens, and that becomes the official price. The permissionless cranker matches it on-chain, and the liquidator bot uses that last traded price to keep the protocol safe. We don't need an AMM — we have actual supply and demand. New tokens are capped at 2x with a circuit breaker: move more than 20% in a minute and new exposure pauses."

**[1:24 - 1:30] The Close**
(Screen: Back to terminal, positions visible)
Voiceover: "Paradoxical is the secure infrastructure to make the long tail tradable. Making every Solana token shortable, safely."
