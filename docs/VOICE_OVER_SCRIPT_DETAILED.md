# Paradoxical — Detailed Voice-Over Script (≈4:10)

Full narration + shot directions for a 4:10 demo video. The current
`docs/paradoxical-dynamic.mp4` is 1:56 and does not contain the create → list →
seed confirmations, so this cut needs a fresh screen recording. Record in one
take per scene and stitch; timecodes below are targets, not hard cuts.

- **Pace:** ~145 wpm (2.4 words/sec). Total narration: ~560 words.
- **Voice:** first person, relaxed, present tense. No "we are excited to announce".
- **Picture:** 1440×900 or 1920×1080, browser at 100%, bookmarks bar hidden,
  Phantom on devnet, cursor visible.
- **Sound:** music bed at 8–12% under the voice; duck to 5% while speaking.

If you only want to voice the existing 1:56 cut, use `docs/VOICE_OVER_SCRIPT.md`.

---

## Pre-roll checklist

1. `pnpm demo` (Pyth keeper, cranker, liquidator, market maker, frontend).
2. Phantom imports `keys/devnet-video-trader.b58`, network = devnet, funded and
   deposited. Warm the page once so the balance snapshot is cached.
3. Stage a fresh token + market if you want to film the full creation live:
   `npx tsx scripts/prepare-video-demo.ts`. Otherwise film Token Studio/Market
   Studio/Maker Desk against PRDX and label the segment "recorded earlier".
4. Close other tabs. Hide the wallet popup till the moment you need it.
5. Do a 5-second test recording and check the cursor is not scaled.

---

## Scene-by-scene script

### 1 · 0:00–0:24 — Cold open: the long tail can't be shorted

**Picture:** landing hero, slow scroll to the live SOL ticker. No cursor motion
for the first 4 seconds.

**Narration:**
> Solana launches thousands of tokens every week. If you think one of them is
> overpriced, you can't short it. Perp DEXs list a handful of majors, chosen by
> committees and propped up by professional market makers. The long tail — the
> tokens people actually argue about — has no perp, no hedge, and, usually, no
> oracle.

**Overlay:** `The long tail has no perp.`

---

### 2 · 0:24–0:35 — The thesis

**Picture:** scroll to "Four instructions. The whole exchange."

**Narration:**
> Paradoxical fixes that. It's a perpetual futures exchange with its entire
> order book on-chain: no matching server, no order database, no relayer holding
> your funds.

**Overlay:** `Everything on-chain. Nothing custodied.`

---

### 3 · 0:35–1:06 — Mechanism: four instructions

**Picture:** the four instruction cards. Hover each card as it is named; let the
cursor rest on `process_request` at "anyone".

**Narration:**
> The whole exchange is four instructions. Place order validates the mark, locks
> isolated margin and appends a request to the on-chain queue. Process request
> lets anyone match it against the program's slab — real bids and asks stored in
> the account. Consume events settles both sides: collateral moves, PnL
> realizes, the fill is written. Close position returns what's left to the
> trader. Any wallet can crank; no wallet gets custody.

**Overlay:** `place_perp_order → process_request → consume_events → close_position`

---

### 4 · 1:06–1:29 — The terminal, majors, Pyth

**Picture:** `/app` (SOL-PERP default). Click "Select Wallet" → Phantom; let the
header switch to `5XuZ..SyP5`. Hover the Pyth badge and the chart.

**Narration:**
> This is the terminal, connected as a trader. SOL-PERP is a major, so the mark
> comes from Pyth. The program re-checks the feed account, the feed id,
> sixty-second freshness and a hundred-basis-point confidence band on every
> instruction. Ten times leverage, isolated margin, and the liquidation price is
> on screen before you click.

**Overlay:** `Pyth · 60s freshness · 100bps confidence`

---

### 5 · 1:29–1:52 — Place a live SOL long

**Picture:** Limit tab. Margin field: type `75`. Drag the leverage slider to
`6x`. Click `Long SOL-PERP`. Do not cut; let the tape update and the position
panel populate. Hover the new fill row.

**Narration:**
> I'll go long seventy-five dollars at six times. Signing locks the collateral
> and queues the order. The cranker matches it against the book in the next slot
> or two; the fill hits the tape, the position opens, and PnL and liquidation
> price update from chain state. Nothing here is a websocket guess.

**Overlay:** `place → queue → match → settle`

---

### 6 · 1:52–2:11 — Token Studio: the token itself

**Picture:** `/create`. Type `Flex Coin`, ticker `FLX`, leave supply at
`1,000,000,000`. Click `Upload` and pick an image; show the thumbnail. Hover the
line about mint authority, then click `Create token` and hold on the success
panel.

**Narration:**
> Now the part that doesn't exist anywhere else. Token Studio creates a
> brand-new SPL token with my wallet: supply, metadata, artwork. I am the mint
> and metadata authority; the app never holds a key. Upload a logo and it's
> baked into the metadata.

**Overlay:** `mint + metadata authority → your wallet`

*If the live create transaction is too slow for the take, cut after the
thumbnail and use the success panel from a second take.*

---

### 7 · 2:11–2:35 — Market Studio: listing with no oracle

**Picture:** `/markets` → "List a market". Toggle `Order book · new token`.
Type pair `FLX-PERP`, paste the mint from Token Studio. Point at the sandbox
notice, the forced `2x`, and the breaker field. Click list and hold on the new
market row.

**Narration:**
> Market Studio lists its perp. There is no Pyth feed, so I switch to order-book
> pricing. The program sees the zero feed id and forces the sandbox on-chain:
> two-times leverage, a breaker that must sit between one and two thousand basis
> points, and limit orders only. Market orders are rejected at the instruction
> level.

**Overlay:** `0x feed → 2x cap · breaker ≤20% · limit-only`

---

### 8 · 2:35–2:52 — Maker Desk: seed both sides

**Picture:** `/liquidity`. Pick the new market. Set launch price `1.00`, bid
`0.90`, ask `1.10`, one level each. Click `Quote 2 orders`; show the signature
prompt (or the success state) and the ladder appearing.

**Narration:**
> The creator provides the first liquidity from the Maker Desk: ninety cents on
> the bid, a dollar ten on the ask, both sides in one signed batch. That's all a
> long-tail market needs to exist.

**Overlay:** `bid 0.90 · ask 1.10`

---

### 9 · 2:52–3:14 — First cross sets the mark

**Picture:** terminal on the new market. Limit `1.10`, click `Long`. Let the
fill land and the mark change to `$1.10`. Hover the `book` badge and the
position. Optional: switch to the Order Book tab and show the remainder resting.

**Narration:**
> I cross the ask with a limit long. The first print sets the official mark —
> one dollar ten — and from then on every fill updates it. No oracle, no AMM:
> just the book. The liquidator settles at that last traded price, so this
> market can be defended like any other.

**Overlay:** `first cross → last_price → mark`

---

### 10 · 3:14–3:39 — The safety rails are program rules

**Picture:** stay on the terminal; cut to a two-up with the program/control room
or just overlay key numbers. Keep the book ladder and position health visible.

**Narration:**
> The safety rails are program rules, not UI hints. The breaker measures the
> worst print across every level a taker would fill, and only within a minute of
> the last trade — so a passive quote can't trip it. Self-matching is blocked,
> so nobody can wash-trade the mark. Asks are margined at the worse of limit and
> mark.

**Overlay:** `worst print · 60s window · no self-match · max(limit, mark)`

---

### 11 · 3:39–4:03 — Proof, then honesty

**Picture:** split screen or quick cut: terminal fill, then
`scripts/verify-book-market.ts` output in a terminal, then the README
limitations table.

**Narration:**
> We tested it end to end on devnet: seeded ninety-ten, crossed at a dollar ten,
> a plus-thirty-six percent print was rejected by the breaker, and a long was
> liquidated at the last trade of fifty-seven cents. It is devnet-only and
> unaudited, funding is stubbed, and fees are zero — the README lists every
> limitation.

**Overlay:** `$1.10 mark · +36% rejected · liquidated at $0.57`

---

### 12 · 4:03–4:11 — Close

**Picture:** landing title. Cursor still.

**Narration:**
> No committee. No market maker required. No oracle required. Paradoxical —
> order books for the long tail.

**Overlay:** `Paradoxical · Order Books for the Long Tail`

---

## Full narration (teleprompter)

Solana launches thousands of tokens every week. If you think one of them is
overpriced, you can't short it. Perp DEXs list a handful of majors, chosen by
committees and propped up by professional market makers. The long tail — the
tokens people actually argue about — has no perp, no hedge, and, usually, no
oracle.

Paradoxical fixes that. It's a perpetual futures exchange with its entire order
book on-chain: no matching server, no order database, no relayer holding your
funds.

The whole exchange is four instructions. Place order validates the mark, locks
isolated margin and appends a request to the on-chain queue. Process request
lets anyone match it against the program's slab — real bids and asks stored in
the account. Consume events settles both sides: collateral moves, PnL realizes,
the fill is written. Close position returns what's left to the trader. Any
wallet can crank; no wallet gets custody.

This is the terminal, connected as a trader. SOL-PERP is a major, so the mark
comes from Pyth. The program re-checks the feed account, the feed id,
sixty-second freshness and a hundred-basis-point confidence band on every
instruction. Ten times leverage, isolated margin, and the liquidation price is
on screen before you click.

I'll go long seventy-five dollars at six times. Signing locks the collateral and
queues the order. The cranker matches it against the book in the next slot or
two; the fill hits the tape, the position opens, and PnL and liquidation price
update from chain state. Nothing here is a websocket guess.

Now the part that doesn't exist anywhere else. Token Studio creates a brand-new
SPL token with my wallet: supply, metadata, artwork. I am the mint and metadata
authority; the app never holds a key. Upload a logo and it's baked into the
metadata.

Market Studio lists its perp. There is no Pyth feed, so I switch to order-book
pricing. The program sees the zero feed id and forces the sandbox on-chain:
two-times leverage, a breaker that must sit between one and two thousand basis
points, and limit orders only. Market orders are rejected at the instruction
level.

The creator provides the first liquidity from the Maker Desk: ninety cents on
the bid, a dollar ten on the ask, both sides in one signed batch. That's all a
long-tail market needs to exist.

I cross the ask with a limit long. The first print sets the official mark — one
dollar ten — and from then on every fill updates it. No oracle, no AMM: just the
book. The liquidator settles at that last traded price, so this market can be
defended like any other.

The safety rails are program rules, not UI hints. The breaker measures the worst
print across every level a taker would fill, and only within a minute of the
last trade — so a passive quote can't trip it. Self-matching is blocked, so
nobody can wash-trade the mark. Asks are margined at the worse of limit and
mark.

We tested it end to end on devnet: seeded ninety-ten, crossed at a dollar ten, a
plus-thirty-six percent print was rejected by the breaker, and a long was
liquidated at the last trade of fifty-seven cents. It is devnet-only and
unaudited, funding is stubbed, and fees are zero — the README lists every
limitation.

No committee. No market maker required. No oracle required. Paradoxical — order
books for the long tail.

---

## Edit notes

- Keep each cut on a UI state change (fill appears, toggle flips, mark moves) so
  the picture matches the sentence.
- Speed-ramp the token-create and list transactions to 2×; narrate over the
  result, not the spinner.
- Never let the wallet popup cover the trade form. If it does, punch in to the
  position panel after signing.
- Captions: use the narration verbatim, two lines max, 42 characters per line.
- Music: the trailer bed works; bring it in at 0:03 and out at 4:05.
- Master to −16 LUFS integrated, −1.5 dBTP; export H.264/AAC 1080p and keep the
  1440×900 version for the site.

## Mix command (voice + trailer bed)

```bash
ffmpeg -y -i docs/paradoxical-trailer.mp4 -vn -c:a pcm_s16le /tmp/music.wav
ffmpeg -y -i /tmp/final-cut.mp4 -i /tmp/voice.wav \
  -stream_loop -1 -i /tmp/music.wav -filter_complex "\
[1:a]highpass=f=80,acompressor=threshold=-18dB:ratio=3,loudnorm=I=-16:TP=-1.5:LRA=11[vo];\
[2:a]volume=0.10,afade=t=in:st=0:d=3,afade=t=out:st=245:d=6[bg];\
[vo][bg]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.95[a]" \
  -map 0:v -map "[a]" -c:v copy -c:a aac -b:a 192k docs/paradoxical-detailed-vo.mp4
```
