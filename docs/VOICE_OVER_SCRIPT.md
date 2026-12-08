# Paradoxical — Voice-Over Script

Narration for `docs/paradoxical-dynamic.mp4` (1:56, 1440×900). Timecodes match the
current cut exactly, so you can record the voice in one pass and drop it on top.

**Pace:** ~2.4 words/second (≈145 wpm). Read slightly slower than feels natural —
the music bed sits underneath, so leave a little air at each timecode boundary.

---

## Timed script

| Time | On screen | Narration |
| --- | --- | --- |
| 0:00–0:08 | Landing hero | Every perp DEX lists the same handful of assets. The rest of Solana still can't be shorted. |
| 0:08–0:16 | "Four instructions" / "Scope, honestly" | Paradoxical changes that: a perp exchange whose entire order book lives on-chain. No matching engine, no relayer custody. |
| 0:16–0:26 | Terminal loads, wallet picker | This is the terminal. Connect a wallet, and every number — balance, chart, book, positions — comes from program accounts. |
| 0:26–0:38 | SOL-PERP, margin typed to 75, leverage 6x | SOL-PERP is a major: Pyth-priced, ten times leverage, checked on-chain for staleness and confidence. I'll post seventy-five dollars at six times. |
| 0:38–0:50 | Placing the long | Placing the order locks collateral and writes a request into the on-chain queue. Anyone can crank — the cranker matches it against the book and emits a fill. |
| 0:50–0:58 | Fill tape, position panel | The fill hits the tape, the position opens, and liquidation price and PnL update from chain state. |
| 0:58–1:07 | Switching to PRDX-PERP | Now the part that doesn't exist elsewhere. PRDX is a token created inside this app, with no Pyth feed at all. |
| 1:07–1:18 | PRDX book, limit 1.10 crossed | So the book is the oracle. The creator seeded ninety cents on the bid, one-ten on the ask. Crossing it prints the first trade — and that print becomes the mark. |
| 1:18–1:30 | Market Studio, order-book toggle | Anyone can list. Market Studio picks the pricing mode: Pyth for majors, order book for the long tail. The program enforces different rules for each. |
| 1:30–1:42 | Token Studio, typing name and ticker | Token Studio creates the token itself — supply, metadata, an uploaded logo. Your wallet signs every transaction; there is no server key anywhere. |
| 1:42–1:50 | Maker Desk, quote ladder | The Maker Desk seeds both sides of the book, so a brand-new market is liquid from day one. |
| 1:50–1:56 | Terminal, close | Unaudited, devnet only — but real. Paradoxical: order books for the long tail. |

**Total:** ~255 words / 1:56.

---

## Read-through (no stage directions)

Every perp DEX lists the same handful of assets. The rest of Solana still can't be
shorted.

Paradoxical changes that: a perp exchange whose entire order book lives on-chain.
No matching engine, no relayer custody.

This is the terminal. Connect a wallet, and every number — balance, chart, book,
positions — comes from program accounts.

SOL-PERP is a major: Pyth-priced, ten times leverage, checked on-chain for
staleness and confidence. I'll post seventy-five dollars at six times.

Placing the order locks collateral and writes a request into the on-chain queue.
Anyone can crank — the cranker matches it against the book and emits a fill.

The fill hits the tape, the position opens, and liquidation price and PnL update
from chain state.

Now the part that doesn't exist elsewhere. PRDX is a token created inside this
app, with no Pyth feed at all.

So the book is the oracle. The creator seeded ninety cents on the bid, one-ten on
the ask. Crossing it prints the first trade — and that print becomes the mark.

Anyone can list. Market Studio picks the pricing mode: Pyth for majors, order
book for the long tail. The program enforces different rules for each.

Token Studio creates the token itself — supply, metadata, an uploaded logo. Your
wallet signs every transaction; there is no server key anywhere.

The Maker Desk seeds both sides of the book, so a brand-new market is liquid from
day one.

Unaudited, devnet only — but real. Paradoxical: order books for the long tail.

---

## If you have spare seconds (optional beats)

Drop these only if you re-time the cut; they don't fit the current edit:

- **On the book (after 0:50):** "Every order sits in a price-level slab — bids and asks — not in a database only the operator can see."
- **On PRDX (after 1:18):** "Leverage is capped at two times, market orders are rejected, and a breaker pauses the book if a print moves it twenty percent inside a minute."
- **On Maker Desk (after 1:50):** "The liquidator bot is permissionless too: it settles positions at the last traded price, so this market is safe without an oracle."

---

## Recording

1. Record one WAV, 44.1 kHz, mono, `voice.wav`. Phone voice memos are fine if the
   room is quiet — avoid a laptop mic next to the fans.
2. Start exactly at 0:00 with the video. If you mis-time a line, re-record that
   line separately; don't rush the rest.
3. Read the bold-free lines only; the table is a cue sheet, not a teleprompter.
4. Keep 0.2–0.3s of silence before the first word and after the last.

## Mux it onto the video

```bash
# full ffmpeg (system install, or: npm i ffmpeg-static)
FF=ffmpeg

# 1) pull the music bed out of the trailer
$FF -y -i docs/paradoxical-trailer.mp4 -vn -c:a pcm_s16le /tmp/music.wav

# 2) mix voice + ducked music under the existing picture
$FF -y \
  -i docs/paradoxical-dynamic.mp4 \
  -i /tmp/voice.wav \
  -stream_loop -1 -i /tmp/music.wav \
  -filter_complex "\
[1:a]highpass=f=80,acompressor=threshold=-18dB:ratio=3:attack=5:release=120,loudnorm=I=-16:TP=-1.5:LRA=11[vo];\
[2:a]volume=0.10,afade=t=in:st=0:d=1.5,afade=t=out:st=112:d=4[bg];\
[vo][bg]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.95[a]" \
  -map 0:v -map "[a]" -c:v copy -c:a aac -b:a 192k \
  docs/paradoxical-dynamic-vo.mp4
```

If the voice is too quiet under the music, raise `[vo]` with `volume=1.3` and drop
the bed to `volume=0.07`. If a line lands late, nudge the whole voice track with
`adelay=400|400` inside `[1:a]` before the compressor.
