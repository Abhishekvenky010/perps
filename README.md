# Paradoxical — Order Books for the Long Tail

**Paradoxical is a Solana-native perpetual futures exchange with an on-chain
order book: Pyth oracle pricing for majors, order-book pricing for the long
tail, isolated margin and a permissionless crank. (Repo/program identifiers
still use the original codename `perpPrime`.)**

Built for the *Perps and Prediction Markets* hackathon.

- **Live program (devnet):** [`9wBnuWTYWciY6CMoabA4n5NzNEhDhVCBvXcnxj9ugR1T`](https://explorer.solana.com/address/9wBnuWTYWciY6CMoabA4n5NzNEhDhVCBvXcnxj9ugR1T?cluster=devnet)
- **Markets:** `SOL-PERP` (10x, Pyth-priced) and `APP-PERP` (2x Pre-Market
  Sandbox, priced by its own order book — a token created in Token Studio with
  no Pyth feed)
- **Frontend:** a marketing page that reads live chain state, a trading terminal
  with a Pyth chart, on-chain order-book ladder, market/limit orders, cancel,
  fill tape, positions, collateral management and a devnet faucet, plus a
  **Market Studio** and an on-chain **Control Room**
- **Bots:** Pyth price keepers, permissionless cranker, liquidation keeper,
  demo market maker

There is no off-chain matching engine and no relayer custody. Orders, matches,
fills, margin and PnL all live in program accounts. The bots only do work that
anyone can do permissionlessly.

![perpPrime landing page](docs/landing.png)

![perpPrime trading terminal](docs/terminal.png)

![perpPrime market studio](docs/markets.png)

![perpPrime maker desk](docs/liquidity.png)

![perpPrime control room](docs/control.png)

---

## How it works

```
                    browser
          Next.js terminal + wallet adapter
                 │                 │
     place_perp_order         read accounts
                 ▼                 ▼
┌───────────────────── Solana devnet ─────────────────────┐
│  perpPrime program                                      │
│                                                         │
│  request queue ──► matching engine ──► event queue       │
│       ▲                │                    │           │
│       │             slab book          fill / cancel      │
│       │          (bids + asks)             │           │
│       │                                    ▼           │
│  shared USDC vault ◄──────────── position settlement    │
└───────▲────────────────────┬────────────────▲───────────┘
        │                    │                │
   place order         process_request    consume_events
        │                    │                │
     trader          permissionless cranker ──┘
                             ▲
                     Pyth push-oracle PDA
                             ▲
                    keeper ← Hermes
```

The engine is **asynchronous**, the same pattern used by mature on-chain order
books:

1. `place_perp_order` validates the oracle, locks margin and enqueues a request.
2. A cranker calls `process_request`, which matches the request against the
   on-chain slab and emits a fill event.
3. The cranker calls `consume_events` with the counterparties' accounts, which
   opens/updates both positions, moves margin and records the fill.

This keeps the user's transaction small and predictable, while allowing anyone
to run the matching crank. The demo ships with one, but it is not privileged.

### Oracle

The program accepts a Pyth `PriceUpdateV2` account owned by either the Pyth
receiver or the push-oracle program. It enforces:

- the account's feed id matches the market's configured feed;
- `publish_time` is no more than **60 seconds** old;
- confidence is within **100 bps** of price.

`keeper/pyth-keeper.ts` pulls signed updates from Hermes and writes them into the
stable push-oracle PDA `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE`, so every
instruction can point at one permanent account. There are no Helius-hosted
prices anywhere in the stack.

### Risk model

- Isolated margin: each position's risk is capped at its posted collateral.
- **Per-market leverage caps** are stored in the `Market` account
  (`max_leverage_bps`) and enforced inside `place_perp_order`. SOL-PERP allows
  10x; order-book priced sandbox markets are forced to at most 2x at listing.
  The terminal reads the same field and caps its leverage slider.
- **Circuit breaker** (`circuit_breaker_bps`): if the next Pyth mark moves more
  than 10% from the last accepted mark, `process_request` rejects new OPEN
  exposure. Cancels and liquidations still execute, which is how a paused market
  re-anchors. A rejected OPEN is auto-cancelled and its margin refunded instead
  of being left at the head of the FIFO queue. `0` disables the breaker.
- **5% maintenance margin** on both markets.
- Liquidation is permissionless: `keeper/liquidator.ts` discovers every market,
  marks positions and calls `liquidate_position`; the caller receives 50% of the
  0.5% notional fee, the rest goes to the insurance fund.
- Positions are marked at the live Pyth price for entry, liquidation and close
  on oracle markets. On book-priced markets (zero feed) the mark is the last
  traded price for entry, liquidation and close.
- Funding accrual is intentionally disabled in this build (the hook is in
  `process_request.rs`; see *Scope* below).

### Pre-Market Sandbox

Long-tail listings are where an unaudited perp venue is most dangerous, so the
program ships a bounded-risk mode instead of an AMM:

| Guard | Where it lives | Effect |
| --- | --- | --- |
| `max_leverage_bps` | `Market` account, checked in `place_perp_order` | caps notional / margin (20 000 = 2x) |
| `circuit_breaker_bps` | `Market` account, checked in `process_request` | rejects new exposure on a >band single-step move (10% majors, ≤20% book-priced) / print |
| isolated collateral | `UserPosition.collateral` | losses cannot cross markets |
| insurance fund | shared vault | absorbs bad debt after liquidation |

`scripts/launch-market.ts` lists a new market from any Pyth feed with no admin
key, defaulting to the sandbox profile (2x cap, 10% breaker).

### Order-book priced markets (tokens with no Pyth feed)

A token created in Token Studio usually has no Pyth feed, so it cannot be
oracle-priced. Listing it with a **zero feed id** puts it in order-book mode —
the program forces it into the sandbox profile on-chain (`max_leverage_bps`
≤ 20 000 and a circuit breaker of 1–2 000 bps, enforced in
`initialize_market`), rejects market orders, and uses the last traded price
as the mark:

> "The price is maintained by the traders themselves. Our order book requires
> the token creator to place initial limit orders. For example, a creator
> might place a Sell order at $1.10 and a Buy order at $0.90. The moment a
> trader crosses that spread, a trade happens, and that becomes the official
> price. The permissionless cranker matches it on-chain, and the liquidator
> bot uses that last traded price to keep the protocol safe. We don't need an
> AMM because we have something better: actual supply and demand."

For these markets we cap leverage at 2x and add a circuit breaker: if a print
would move the price more than 20% from the last trade within one minute, new
exposure is rejected (the order is auto-cancelled and its margin refunded;
cancels and liquidations still execute). This lets the creator provide
liquidity safely without risking the whole protocol. All of this is the
program's own logic — `process_request` stamps `market.last_price` on every
fill, `liquidate_position`/`close_position` settle book-priced markets at
that price, and the price-update account is ignored in this mode.

Verified end-to-end on devnet (via Helius RPC) by
`scripts/verify-book-market.ts`: a fresh app-style mint
(`6NJK4EzCvuJBVJSLxQHaXpi4uhfMa3HGkU6Cn73MUpUw`) was listed zero-feed as
`APP-PERP`, quoted 0.90 bid / 1.10 ask, the first cross printed $1.10 and set
the mark, a +36% print at $1.50 was breaker-rejected, the mark was walked to
$0.57 with real fills, and the long was liquidated at the $0.57 last trade
(keeper bounty and insurance share paid, no oracle read).

### Listing a mint created in the Token Studio

The `/markets` form can list any existing SPL mint by pasting its address. The
CLI equivalent is below; `/create` does not persist the mint keypair, so pass
the **public key**:

```bash
# Pyth-priced (needs a real feed for the asset; the id is verified on-chain):
PAIR=MYCOIN-PERP \
BASE_MINT=<mint from /create> \
FEED_ID=<Pyth feed id for that asset> \
MAX_LEV_BPS=20000 BREAKER_BPS=1000 \
npx tsx scripts/launch-market.ts

# Order-book priced (no feed exists — the creator seeds both sides):
PAIR=MYCOIN-PERP BOOK_PRICED=1 \
BASE_MINT=<mint from /create> \
MAX_LEV_BPS=20000 BREAKER_BPS=2000 \
npx tsx scripts/launch-market.ts
```

The mint is only the market's identity; perps are cash-settled in USDC and need
no base-token supply or keypair. For a Pyth-priced market the program checks
the posted price's feed id against `Market.oracle_price_feed`. A fresh token
with no feed is listed **order-book priced** instead (zero feed id, 2x cap and
breaker forced on-chain); its price is discovered from filled limit orders and
liquidations settle at the last traded price. See
`scripts/verify-book-market.ts`.

### Providing liquidity

perpPrime is a central limit order book, not an AMM: liquidity = resting maker
orders collateralised in USDC. The `/liquidity` maker desk does exactly this in
the browser; the CLI equivalents are below.

```bash
# one-shot: two-sided ladder + a taker fill (uses keys/devnet-mm2.json)
MARKET_FILE=keys/market-pyth-perp.json npx tsx scripts/seed-market.ts

# continuous: refund/cancel/requote around the live Pyth mark
MARKET_FILE=keys/market-pyth-perp.json SIZE=1 SPREAD_BPS=25 \
  npx tsx keeper/market-maker.ts
```

`MARKET_FILE` is the address book written by `launch-market.ts` (omit it for
SOL-PERP). The maker deposits test USDC, creates its open-orders account, quotes
three levels per side, then cancels drifted quotes through the request queue.
Keep `keeper/cranker.ts` running so queued maker orders are matched and filled.

### Units

| Quantity | Scale |
| --- | --- |
| Base size (SOL) | `1e6` |
| Price (USD) | `1e9` |
| Collateral / quote | `1e6` |
| Margin / funding rates | bps or `1e9` |

---

## Deployed devnet addresses

| Account | Address |
| --- | --- |
| Program | `9wBnuWTYWciY6CMoabA4n5NzNEhDhVCBvXcnxj9ugR1T` |
| Global config | `9sGQTTdibMs5mN1baR67abTxi3hQBehzp1AQ4g2u7Dpn` |
| Shared vault | `9ungAdg7EeKNqsUSjV7pjN63xkkhmH6EkUV5KYGCwFTD` |
| Insurance fund | `92Lourwbb3AqsT2JYahdU57QYDVKZky8kQTfVaayWANq` |
| Quote mint (USDC, 6 dp) | `DT6we1vGczpzKVeogJqn9aPQydgLmxnAeCRiB2a73cMu` |
| SOL base mint (6 dp) | `9VKhVT9gLwbivmnmvjX4qyEon3DX7bvQuonqHfBFCnH9` |
| SOL-PERP market | `6zhStXcYkmSt3mxQPaahNvCNwtLrHtRdeqVMBWguUEmN` |
| SOL-PERP request queue | `8HmYHw8hTxNdf5HxsziBEk4QiZNT5uZxBkNDoMYW6juV` |
| SOL-PERP event queue | `6zEXB6RukbWhDHHRqowPjPXJkPo38JzXLasCWAV7mK6c` |
| SOL-PERP bids / asks | `EFgsbHMJUHqUwqjUJBfJut25SycW43aXLUwKC6Ka8Kvq` / `Mr9C82HRBFES7YeKu3G5uoVeGtzN1cq5ksYerDtTQaA` |
| Pyth SOL/USD push feed | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` |
| APP base mint (created in Token Studio style, 6 dp) | `6NJK4EzCvuJBVJSLxQHaXpi4uhfMa3HGkU6Cn73MUpUw` |
| APP-PERP market (2x, order-book priced, zero feed) | `7o4Qw9aVWptCFsFNrN2AXVHK9osGLAS3tL13E8mURHMM` |
| APP-PERP request / event queue | `DazZrhAYN4J7ajCkQYD2MRQ3NoVy8g3DbsLWxEmLqFjp` / `DQvNtYQACikwvs5qjw7HpxRkD96pQCSm98EyB5bjN5vc` |
| APP-PERP bids / asks | `5kxY14jCXG4WEHTdaP5JBcJMTJLSoBdh9quKJMWHvhSD` / `4mFoAPg3xPs8pUW6PDtFHU4RQk3p3BAATZrzp5skcLKe` |

`app/prime-frontend/lib/devnet.json` is the single source of truth used by the
UI, bots and scripts.

---

## Repository layout

```
programs/perp-prime/        Anchor program
  src/handlers/             one file per instruction
  src/oracle.rs             multi-owner Pyth reader + safety checks
  src/risk.rs               notional / PnL / margin math
  src/state/                market, book, queues, user accounts
app/prime-frontend/         Next.js 16 app
  app/page.tsx              landing page (live Pyth + vault reads)
  app/app/page.tsx          trading terminal route
  app/markets/page.tsx      Market Studio: list a market + feed catalog
  app/create/page.tsx       Token Studio: wallet-signed SPL mint + metadata
  app/liquidity/page.tsx    maker desk: deposit + two-sided quote ladder
  app/control/page.tsx      Control Room: stress lab, oracle attestation, cranks
  components/landing/       marketing sections, safety pillars, ticker, footer
  components/terminal.tsx   terminal shell + market selector + wallet wiring
  components/order-book.tsx on-chain slab ladder with depth bars
  components/orders-activity.tsx  open orders + fill tape from tx logs
  components/trade-form.tsx market/limit ticket; leverage capped by the market
  components/account-panel.tsx collateral, position, health, close
  lib/perp.ts               Anchor client + account decoding
  lib/markets.ts            on-chain market discovery, Pyth feed catalog
  lib/launch.ts             browser-side initialize_market + mint builder
  components/list-market-form.tsx  wallet-signed listing form
  components/liquidity-panel.tsx   batched maker quotes + deposits
  app/api/faucet/           devnet USDC mint + SOL airdrop
  app/api/price/            one-shot Pyth bootstrap for a freshly listed feed
keeper/pyth-keeper.ts       Hermes → Pyth push-oracle PDA (one feed per process)
keeper/cranker.ts           discovers all markets; requests + fill events
keeper/market-maker.ts      multi-level demo liquidity around the Pyth mark
keeper/liquidator.ts        discovers all markets; permissionless liquidations
scripts/launch-market.ts    permissionless listing (Pyth or BOOK_PRICED=1)
scripts/verify-book-market.ts zero-feed lifecycle proof: seed/cross/breaker/liquidate
scripts/fund-seed.ts        deposit demo collateral for seed wallets
scripts/seed-market.ts      two-sided book + taker fill for a market
scripts/migrate-safety.ts   post-upgrade market migration + address book
scripts/devnet-setup.ts     create market, write devnet.json
scripts/devnet-demo.sh      start the whole devnet demo locally
tests/devnet-ui-trade.ts    end-to-end UI-path trade proof
.github/workflows/ci.yml    lint/build + program unit tests
```

---

## Run the demo

### 1. Requirements

- Node 20+ and `pnpm`
- A funded devnet key at `~/.config/solana/id.json`
- For the existing deployment: the project's payer/mint-authority key (it is
  the quote mint authority). Keys are gitignored.
- Optional for rebuilding the program: Rust + Solana CLI + Anchor 0.32

```bash
pnpm install
cp .env.example .env        # add PYTH_API_KEY, choose RPC_URL
```

The frontend defaults to the public devnet RPC. Point `NEXT_PUBLIC_RPC_URL`
at a dedicated endpoint (the `.env` used by the bots is Helius devnet;
`scripts/devnet-demo.sh` mirrors `RPC_URL` into `NEXT_PUBLIC_RPC_URL` for the
frontend) for smoother polling:

```bash
# app/prime-frontend/.env.local
NEXT_PUBLIC_RPC_URL=https://devnet.helius-rpc.com/?api-key=...
```

### 2. Start everything

```bash
# a) Pyth push-oracle updates (Hermes → devnet), one process per feed
#    pnpm demo starts SOL, PYTH, BTC, ETH and WBTC so any catalog market is live
PYTH_API_KEY=... npx tsx keeper/pyth-keeper.ts
PYTH_API_KEY=... FEED_ID=0bbf28e9a841a1cc788f6a361b17ca072d0ea3098a1e5df1c3922d06719579ff \
  npx tsx keeper/pyth-keeper.ts

# b) permissionless crank: matches requests, settles fills
npx tsx keeper/cranker.ts

# c) demo liquidity: three levels per side, 15–60 bps deep
npx tsx keeper/market-maker.ts

# d) permissionless liquidator (discovers all markets)
npx tsx keeper/liquidator.ts

# e) frontend
pnpm --filter prime-frontend dev
#    landing        http://localhost:3000
#    terminal       http://localhost:3000/app
#    market studio  http://localhost:3000/markets
#    token studio   http://localhost:3000/create
#    maker desk     http://localhost:3000/liquidity
#    control room   http://localhost:3000/control
```

Or start the bots and frontend together:

```bash
pnpm demo
```

### 3. List a market from the UI

Open `http://localhost:3000/markets`, connect a wallet and use **List a
market**:

1. Pick a Pyth feed (the catalog is limited to feeds this deployment can
   verify) and a pair label — or switch to **Order book · new token** for a
   mint with no feed (zero feed id, 2x cap forced on-chain).
2. Choose the base mint: a fresh 6-decimal synthetic mint, or paste a mint made
   in `/create`.
3. Set the leverage cap (2x/5x/10x) and the circuit-breaker band.
4. Sign once. The market, request queue, event queue and both books are PDAs;
   the form then calls `/api/price` to post the first Pyth update.

The market appears in the Studio, terminal and maker desk within one block.
For a fresh token with no Pyth feed, choose **Order book · new token** in the
listing form instead of a Pyth feed: the program stores a zero feed id, forces
the 2x cap and an always-on breaker, and afterwards the maker desk seeds the
first two-sided quote around your launch price.

### 4. Quote liquidity from the UI

Open `http://localhost:3000/liquidity` and pick a market:

1. Use the faucet, then deposit USDC collateral.
2. Set collateral per level, half-spread and levels per side. Leverage is
   clamped to the market's `max_leverage_bps`.
3. **Quote** signs all bids and asks in one batch. Bids are longs, asks are
   shorts; each locks isolated margin.
4. Resting quotes show in the table and can be cancelled in one batch.

### 5. Trade in the UI

Open `http://localhost:3000/app`.

1. Connect a wallet (Phantom/Solflare on devnet).
2. Click **Devnet faucet** — mints 10,000 USDC and tries 1 SOL.
3. Deposit collateral.
4. Pick a market in the header. Pick **Long** or **Short**, margin and
   leverage (the slider is capped by the market's on-chain
   `max_leverage_bps`).
5. Choose **market** to cross the book, or **limit** to rest at your price (the
   order appears under *Open orders* and can be cancelled).
6. Submit. The cranker fills marketable orders in a few seconds; the position,
   entry, PnL and liquidation price update in the terminal.
7. **Close position at market** settles at the live Pyth price (oracle
   markets) or the last traded price (book-priced markets, limit orders only).

### 6. Prove the pipeline from the CLI

`tests/devnet-ui-trade.ts` performs the exact UI path — deposit, place a market
order, wait for the external cranker, then read the settled position — without
processing the request itself:

```bash
npx tsx tests/devnet-ui-trade.ts
```

Expected output:

```
▸ oracle $61.56 (9s old)
▸ market long 0.4864 SOL with $20 margin (UI path)
  order queued
✔ filled by crank  qty 0.4864 SOL @ $61.57  margin $20.00
  account: total $500.00 available $460.00 locked $20.00
```

---

## Submission notes

[SUBMISSION.md](SUBMISSION.md) has the pitch, the 90-second demo script, the
addresses to show on Explorer, and the honest limitations list.

## Hosting

The terminal is a static-friendly Next.js app that talks to devnet directly. See
[DEPLOY.md](DEPLOY.md) for Vercel settings, the environment variables that make
the hosted faucet work, and an ephemeral-tunnel option for a live demo.

## Rebuild and redeploy

```bash
# Devnet's Agave 4.x rejects SBPF v0–v2, so build v3 explicitly.
cd programs/perp-prime
cargo build-sbf --arch v3 --sbf-out-dir ../../target/deploy
cd ../..

anchor idl build -p perp-prime -o target/idl/perp_prime.json
node scripts/prune-idl.mjs
cp target/idl/perp_prime.json app/prime-frontend/lib/perp_idl.json

solana program deploy target/deploy/perp_prime.so \
  --program-id keys/perp-prime-v2-keypair.json \
  --url "$RPC_URL"   # e.g. your Helius devnet endpoint from .env
```

First-time setup on a fresh cluster/program:

```bash
npx tsx tests/devnet-init.ts     # config, vault, insurance fund, quote mint
npx tsx scripts/devnet-setup.ts  # SOL-PERP market, queues, books
```

---

## Scope and honest limitations

This is a hackathon build focused on a credible end-to-end perp lifecycle, not a
production exchange.

- **Funding is stubbed.** The original premium-based accrual mixed price units
  with the 1e9 scale, so it is disabled rather than left in a state that could
  corrupt collateral. The hook is isolated in `process_request.rs`.
- **Live markets** (SOL-PERP at 10x Pyth-priced, APP-PERP at 2x order-book
  priced) share one quote vault. The program keys markets by base/quote mint,
  so more markets can be listed permissionlessly with
  `scripts/launch-market.ts` — Pyth-priced from a feed id, or order-book
  priced (`BOOK_PRICED=1`) for tokens with no feed.
- **No AMM.** Long-tail listings use the order-book sandbox (creator-seeded
  two-sided quotes, 2x cap, ≤20%/minute breaker, last-trade marks); an AMM is
  roadmap, not shipped.
- **Trading fees are 0.** Liquidation fees are charged and split with the
  keeper/insurance fund.
- **Demo market maker** is the only liquidity source. It is a normal user of the
  program, not a privileged market maker.
- **Last-trade marks can be walked.** Self-matching is prevented on-chain,
  but coordinated wallets can still step a book-priced mark by at most the
  breaker band per print (and re-anchor after a 60s idle window). That is
  inherent to last-trade marking and why book markets are capped at 2x.
- **Gap losses are socialized.** Isolated margin caps a trader's loss at
  their collateral, but a winner is credited in full; if a loser gaps past
  their margin, the shortfall hits the shared vault. The insurance fund
  (built from liquidation fees) pays keeper bounties on underwater
  liquidations but does not currently backstop winner PnL.
- **Legacy layouts are stranded.** Pre-sandbox 401-byte `Market` accounts are
  not discovered or cranked by the current bots/UI (the live markets use the
  417-byte layout).
- **Async close race.** `close_position`/`liquidate_position` settle
  synchronously while fills settle through the event queue; a fill consumed
  after a close can reopen exposure. The demo cranker drains within seconds.
- **Not audited.** Do not use with real funds.
- `market.open_interest` is not maintained on-chain; the terminal computes open
  interest from the position accounts instead.

---

## Verification checklist

- [x] `anchor build` / SBPF v3 build passes
- [x] Program live on devnet with a real Pyth SOL/USD feed
- [x] Keeper updates the push-oracle PDA every 15s
- [x] Market maker rests a three-level book on each side
- [x] Cranker matches orders and settles fills
- [x] UI-path trade fills externally (no manual crank in the trader script)
- [x] Deposit, withdraw, faucet and close-position flows exercised on devnet
- [x] Landing page renders live oracle + vault state without a wallet
- [x] Terminal shows real slab depth, fill tape and position health
- [x] Frontend production build + lint pass
- [x] Program unit tests (`cargo test --lib`) cover notional, PnL, liquidation
      and the circuit-breaker deviation math
- [x] Sandbox leverage cap enforced on-chain and mirrored by the UI slider
- [x] Full-codebase audit fixes: quantity i64-range cap, ask worst-price
      margining, self-match prevention, event-queue/slab-full/duplicate-cancel
      queue-wedge fixes, stale-oracle cancel clearing, multi-level book
      breaker, consume_events missing-account errors, flip margin allocation,
      underwater liquidation bounty from insurance, liquidator keeper
      double-scaling fix, terminal snapshot load/poll + stale guards,
      worst-case order sizing, per-price book aggregation, chunked batched
      sending, faucet/price rate limits, Pyth keeper feed discovery
- [x] Order-book priced (zero-feed) market lifecycle on devnet via Helius:
      list app mint -> seed 0.90/1.10 -> first cross sets mark -> 20% breaker
      rejects +36% print -> liquidate at last trade (`scripts/verify-book-market.ts`)
- [x] Permissionless listing (`launch-market.ts`) creates a live PYTH-PERP market
- [x] CI workflow runs the frontend build and program tests
