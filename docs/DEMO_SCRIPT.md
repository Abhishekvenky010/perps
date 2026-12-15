# Demo recording script — the winning frame

Everything below runs against devnet with real transactions. Nothing is mocked;
if a step fails on camera, the app is at fault, not the script.

**What the judge should remember afterwards, in one breath:**

> "Any wallet can list a perp for any token — no oracle, no committee, no
> market maker. The order book becomes the mark, and the contract caps leverage
> at 2x with a circuit breaker. I watched a token that was four minutes old get
> shorted on-chain."

Runtime: **~2:15** with the full narration (≈250 words: 80–100 s of speech plus
clicks, wallet signatures and page loads). A true **90-second cut** is below for
forms with a hard cap. The old file said "90 seconds" but its voiceover alone
was longer than that.

---

## 0. Pre-flight (do this before you hit record)

The video must show a **book-priced market**, not SOL-PERP. SOL-PERP depends on
a Pyth feed that may be stale, and the terminal will (correctly) show a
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

## 1. The shot list

Speak at a normal pace. Timings assume you have rehearsed once.

| # | Time | On screen | Voiceover |
|---|------|-----------|-----------|
| 1 | 0:00–0:11 | Landing page, no scrolling | "Every token on Solana should be shortable. Today, listing a perp takes a committee, a professional market maker, and an oracle. A token minted an hour ago has none of the three." |
| 2 | 0:11–0:22 | **Token Studio** → name `Abhishek Coin`, symbol `ABC`, supply `1000000` → create, sign | "So: a token, created from my wallet in the Token Studio. I'm the mint authority and the metadata authority." |
| 3 | 0:22–0:42 | **Market Studio** → *List a market* → paste mint, label `ABC-PERP` (auto-filled from the token's symbol) → toggle **Pyth oracle** → **Order book · new token** → submit, sign | "Now I list its perp. There's no Pyth feed for a token that's a minute old — so order-book mode. The contract enforces the profile: 2x leverage, a circuit breaker, a two-hundred-fifty-thousand-dollar open-interest cap, isolated collateral. On-chain, not in a policy document." |
| 4 | 0:42–0:58 | **Maker Desk** for `ABC-PERP` → deposit `250` → reference `1.00`, margin `25`/level, `3` levels, spread `50` bps, leverage `2` → **Quote ladder**, sign | "Liquidity is the hard part, so I seed it myself. One click deposits collateral and quotes three levels each side — a bid at ninety cents, an ask at a dollar ten." |
| 5 | 0:58–1:13 | **Terminal** at `/app?market=<new market>` → side **Short**, margin `50`, leverage `1.5`, limit price `0.90` → Short, sign | "Now short it. This token is four minutes old, and I just sold it at ninety cents." |
| 6 | 1:13–1:26 | Fill lands → point at fill tape, book, position | "That fill is the mark. The slab, the request queue and the fill log are program accounts. No matching server, no custodian — any wallet can crank this book." |
| 7 | 1:26–1:40 | *(Pre-recorded clip)* control room, position marked liquidatable, keeper closes it | "One print can't run the mark: the breaker rejects anything outside the band. When a position can't hold margin, any wallet liquidates it — the keeper takes half the fee, the insurance fund takes the rest, and ADL covers any shortfall." |
| 8 | 1:40–1:52 | Back to landing page, or the explorer on the program account | "Permissionless perp listing for every token on Solana. No committee. No oracle. Short any token, in about a minute. That's Paradoxical." |

**Why this ordering wins:** the gap comes first, the idea is stated in the same
sentence as the proof (scene 3), the demo pays it off (scene 5), and the safety
beat (scene 7) answers the question every perps judge is already asking:
*"what stops someone walking the mark?"* Every claim is a number the contract
enforces, not an adjective.

---

## 2. The 90-second cut (for forms with a hard cap)

Drop scene 2 (say "this token was created in the Token Studio a minute ago, by
this wallet" over the studio page) and drop scene 7. Keep scenes 1, 3, 4, 5, 6,
8. Narration drops to ~125 words:

1. **Hook:** "Every token on Solana should be shortable. Today, listing a perp takes a committee, a market maker and an oracle. A new token has none of them."
2. **List:** "So list it with no oracle. The order book becomes the mark, and the contract caps leverage at 2x with a circuit breaker."
3. **Seed:** "I seed it myself: one click, three levels a side — ninety-cent bid, dollar-ten ask."
4. **Short:** "The token is four minutes old and I just shorted it at ninety cents. That fill is the mark."
5. **Close:** "The slab, the queue and the fill log are all program accounts. No matching server, no custodian. Short any token, in about a minute."

That fits 90 s with room for clicks and signatures.

---

## 3. Scene 7 — the liquidation clip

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

## 4. Things not to say

- Don't call it an "on-chain CLOB with pro market makers" — there are none. It is
  an on-chain order book plus permissionless keepers.
- Don't claim SOL-PERP is currently tradable unless the Pyth entitlement landed
  and `keeper/pyth-keeper.ts` shows a feed age under 60 s.
- Don't claim deep liquidity. You are the liquidity, and the video shows why
  that's fine for a long-tail token.
- Don't quote a TVL, volume or user number. There aren't any.
- Don't say "audited". Say "audit pass done, external audit is next".

---

## 5. After recording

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

## 6. Reset between takes

A used market keeps its old quotes and mark, which is exactly what gave a
$60.30 fill in an earlier test against a $55.15 oracle. For a clean take, create
a **new** token and market — it costs a little devnet SOL and takes 20 seconds,
and every take starts from an empty book.
