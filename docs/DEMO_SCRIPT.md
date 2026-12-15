# Demo recording script — 90 seconds

Everything below runs against devnet with real transactions. Nothing is mocked;
if a step fails on camera, the app is at fault, not the script.

---

## 0. Pre-flight (do this before you hit record)

The video must show a **book-priced market**, not SOL-PERP. SOL-PERP depends on a
Pyth feed that may be stale, and the terminal will (correctly) show a
"Price feed stale — market paused" banner. Do not put that on screen.

### Start the stack — three terminals

```bash
cd perpPrime

# Terminal 1 — matching. Required: without it, orders queue and never fill.
npx tsx keeper/cranker.ts

# Terminal 2 (optional) — liquidations, only if you record scene 7.
npx tsx keeper/liquidator.ts

# Terminal 3 — the UI, pointed at the same RPC the keepers use.
NEXT_PUBLIC_RPC_URL="$(grep -E '^RPC_URL=' .env | cut -d= -f2-)" \
  pnpm --filter prime-frontend dev
```

Open <http://localhost:3000> in a clean browser window.

### Browser hygiene

- Window at 1440×900 minimum (1920×1080 for a crisp upload), zoom **100%**.
- Hide bookmarks bar, close other tabs, silence notifications.
- Connect the wallet **before** recording and fund it from the faucet
  (`/app` → faucet). A wallet popup on camera is fine; a slow RPC is not.
- Do a full dry run once. The second take is always cleaner.

### Timing gotcha

The cranker re-discovers markets every 20 s. A market you create mid-take may
wait up to 20 s for its first fill. Either restart `keeper/cranker.ts` right
after the market is listed (off camera, second monitor), or trim the pause in
editing. Do not stand there waiting on camera.

---

## 1. The 90-second script

Speak at a normal pace. The timings assume you have rehearsed once.

| # | Time | On screen | Voiceover |
|---|------|-----------|-----------|
| 1 | 0:00–0:09 | Landing page, no scrolling | "Solana mints thousands of tokens a day. If you think one of them is a scam, you can't short it. Perp DEXs list assets through committees and professional market makers, and a token minted an hour ago has no oracle at all." |
| 2 | 0:09–0:20 | `/` → **Token Studio**. Type name `Abhishek Coin`, symbol `ABC`, supply `1000000`. Click create, sign. | "Paradoxical fixes that. First, a token — created from my own wallet. I'm the mint authority. No permission, no allowlist." |
| 3 | 0:20–0:36 | **Market Studio** → *List a market*. Paste the mint, pair `ABC-PERP`. Toggle the price source from **Pyth oracle** to **Order book · new token**. Submit, sign. | "Now I list a perp for it. There is no Pyth feed for a token that's a minute old, so I pick order-book pricing. The program recognises that and turns the sandbox caps on-chain: 2x leverage, a circuit breaker, an open-interest cap. Those are enforced by the contract, not by me." |
| 4 | 0:36–0:52 | **Maker Desk** for `ABC-PERP`. Deposit `250` USDC. Reference `1.00`, margin `25` per level, `3` levels, spread `50` bps, leverage `2`. Click **Quote ladder**, sign. | "Liquidity is the hard part, so I provide it myself. One click deposits collateral and places three levels each side — a bid at ninety cents, an ask at a dollar ten. That's the entire bootstrap. No market-maker contract, no off-chain agreement, no loan." |
| 5 | 0:52–1:08 | **Terminal** at `/app?market=<new market>`. Side **Short**, margin `50`, leverage `1.5`, limit price `0.90`, click Short. Sign. | "And here's the whole point. This is a token that did not exist four minutes ago, and I can already short it. I hit the bid at ninety cents." || 6 | 1:08–1:20 | Fill lands. Point at the fill tape, the book, the position. | "The first fill becomes the official mark — ninety cents, set by the market itself. Every order, match and fill you just saw is a Solana instruction. The book, the match queue and the fill log are program accounts. There is no matching server and no custodian." |
| 7 | 1:20–1:32 | *(Pre-recorded clip)* control room, position marked liquidatable, keeper closes it. | "At 2x, a circuit breaker stops a single print from running the mark, and any wallet can liquidate a position that can't hold its margin. The keeper earns a bounty; the rest goes to the insurance fund." |
| 8 | 1:32–1:40 | Back to landing page, or the explorer on the program account | "Short any token, in about sixty seconds. Permissionless listing, on-chain matching, no oracle required. That's Paradoxical." |

**Total: ~1:40. Trim scene 6 if you need to land at 90 s.**

### 45-second cut (if the form has a tight limit)

Scenes 1, 3, 4, 5, 8 only. Drop the token creation (say "this token was created
in the Token Studio two minutes ago, by this wallet" over the studio page) and
drop the liquidation beat. Keep scene 5 — the short is the pitch.

---

## 2. Scene 7 — the liquidation clip

Do not try to stage this live. Record it separately:

1. On the new `ABC-PERP` market, open a **long** at `1.10` with margin that the
   2x cap allows.
2. Walk the mark down: hit the bids at `0.90`, then lower levels, one click each.
   Each fill moves the official mark.
3. Keep `keeper/liquidator.ts` running. It picks the position up within 20 s and
   prints the liquidation in the terminal and the activity feed.
4. Screen-record that window, then cut it into scene 7.

If it misbehaves, cut scene 7 entirely. The pitch survives without it; a botched
liquidation on camera does not.

---

## 3. Things not to say

- Don't call it an "on-chain CLOB with pro market makers" — there are none. It is
  an on-chain order book plus permissionless keepers.
- Don't claim SOL-PERP is currently tradable unless the Pyth entitlement landed
  and `keeper/pyth-keeper.ts` shows a feed age under 60 s.
- Don't claim deep liquidity. You are the liquidity, and the video shows why
  that's fine for a long-tail token.
- Don't quote a TVL, volume or user number. There aren't any.

---

## 4. After recording

1. Upload to YouTube as **Unlisted** (or Loom). Name it
   `Paradoxical — short any token in 60 seconds`.
2. Replace the video link in `SUBMISSION.md` and `README.md`
   (`docs/paradoxical-dynamic.mp4` is a repo link; a video host is more reliable
   for judges).
3. Copy the new market's deep link from the Market Studio and add it to
   `SUBMISSION.md` next to the existing APP-PERP link, so judges land on the
   market you just demoed.
4. Submit.

---

## 5. Reset between takes

A used market keeps its old quotes and mark, which is exactly what gave a
$60.30 fill in an earlier test against a $55.15 oracle. For a clean take, create
a **new** token and market — it costs a little devnet SOL and takes 20 seconds,
and every take then starts from an empty book.
