# perpPrime

**A Solana-native perpetual futures exchange with an on-chain order book, Pyth
oracle pricing, isolated margin and a permissionless crank.**

Built for the *Perps and Prediction Markets* hackathon.

- **Live program (devnet):** [`9ANPbgLTux8LZrwMSVgxiXMc4wvWH5mmzHdbdxR7E6ik`](https://explorer.solana.com/address/9ANPbgLTux8LZrwMSVgxiXMc4wvWH5mmzHdbdxR7E6ik?cluster=devnet)
- **Markets:** `SOL-PERP` (10x) and `PYTH-PERP` (2x Pre-Market Sandbox),
  both priced by Pyth push feeds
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
  10x; the PYTH-PERP sandbox allows 2x. The terminal reads the same field and
  caps its leverage slider.
- **Circuit breaker** (`circuit_breaker_bps`): if the next Pyth mark moves more
  than 10% from the last accepted mark, `process_request` rejects new OPEN
  exposure. Cancels and liquidations still execute, which is how a paused market
  re-anchors. A rejected OPEN is auto-cancelled and its margin refunded instead
  of being left at the head of the FIFO queue. `0` disables the breaker.
- **5% maintenance margin** on both markets.
- Liquidation is permissionless: `keeper/liquidator.ts` discovers every market,
  marks positions and calls `liquidate_position`; the caller receives 50% of the
  0.5% notional fee, the rest goes to the insurance fund.
- Positions are marked at the live Pyth price for entry, liquidation and close.
- Funding accrual is intentionally disabled in this build (the hook is in
  `process_request.rs`; see *Scope* below).

### Pre-Market Sandbox

Long-tail listings are where an unaudited perp venue is most dangerous, so the
program ships a bounded-risk mode instead of an AMM:

| Guard | Where it lives | Effect |
| --- | --- | --- |
| `max_leverage_bps` | `Market` account, checked in `place_perp_order` | caps notional / margin (20 000 = 2x) |
| `circuit_breaker_bps` | `Market` account, checked in `process_request` | rejects new exposure on a >10% single-step move |
| isolated collateral | `UserPosition.collateral` | losses cannot cross markets |
| insurance fund | shared vault | absorbs bad debt after liquidation |

`scripts/launch-market.ts` lists a new market from any Pyth feed with no admin
key, defaulting to the sandbox profile (2x cap, 10% breaker).

### Listing a mint created in the Token Studio

The `/markets` form can list any existing SPL mint by pasting its address. The
CLI equivalent is below; `/create` does not persist the mint keypair, so pass
the **public key**:

```bash
PAIR=MYCOIN-PERP \
BASE_MINT=<mint from /create> \
FEED_ID=<Pyth feed id for that asset> \
MAX_LEV_BPS=20000 BREAKER_BPS=1000 \
npx tsx scripts/launch-market.ts
```

The mint is only the market's identity; perps are cash-settled in USDC and need
no base-token supply or keypair. The hard requirement is the feed: the program
checks the posted Pyth price's feed id against `Market.oracle_price_feed`, so an
asset without a Pyth feed (most fresh memecoins) cannot be listed honestly.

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
| Program | `9ANPbgLTux8LZrwMSVgxiXMc4wvWH5mmzHdbdxR7E6ik` |
| Global config | `HrUqZXkMLNpzUjv5Pghsx3bHaSnaVKJST9vvaegGMN3P` |
| Shared vault | `B9RXZqPrjh6mo29kVjQospxUBotr1SJoJ6qQ9oMWmGMf` |
| Insurance fund | `2gvXsisX4fRfMMHr6t5bWN2t4Q1NXx7hE9KhLYrosM14` |
| Quote mint (USDC, 6 dp) | `DT6we1vGczpzKVeogJqn9aPQydgLmxnAeCRiB2a73cMu` |
| SOL base mint (6 dp) | `9VKhVT9gLwbivmnmvjX4qyEon3DX7bvQuonqHfBFCnH9` |
| SOL-PERP market | `Egyu4Pu5UmyBmAgusqekgEXkUoWfuy5acQw2ji7Pm43D` |
| SOL-PERP request queue | `5tAiEwqnFXRVyCsD7Z5Q2yikn8uc1Kar2nZuozek7F6q` |
| SOL-PERP event queue | `9gXLErgk71U56tcC6E44K4T1AJvMPkMMgwFXZSBxpudW` |
| SOL-PERP bids / asks | `6a1ioaWcRbTecPgwFRGGkEt3dCC6vQbqFoPXTER5uRbG` / `Ayv7VQ3vztN34fjL16Dh4vMY6ra3MHd2fjwneAk78LVD` |
| Pyth SOL/USD push feed | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` |
| PYTH base mint (6 dp) | `J6NrCx1bH8ZjBVbzXvMwthhfhaPSeXXQyEggpSCFA2Lx` |
| PYTH-PERP market (2x) | `65hme8TUZG78MajCQF9WxFc9h6mh7pbqFqH93emJP6kU` |
| PYTH-PERP request / event queue | `23hFDkrRCKszZDc8Mst8BZJDequqHBn2HsHMhUCdZ98C` / `58ukAzKjvX8Vg8hX9sUrYCQf9k9PjgXxPwrWjVmYRzcQ` |
| PYTH-PERP bids / asks | `Mr9odXS3zbuDrJAP9RBrkGw6H6zPrgQJhLT9NuVSxZk` / `EjZnCiNFoA1myGyqc5YkeN1rzaPbaRJYHcKgkCLNK7e2` |
| Pyth PYTH/USD push feed | `8vjchtMuJNY4oFQdTi8yCe6mhCaNBFaUbktT482TpLPS` |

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
scripts/launch-market.ts    permissionless listing (sandbox defaults)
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
at a dedicated endpoint (Helius/QuickNode) for smoother polling:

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
   verify) and a pair label.
2. Choose the base mint: a fresh 6-decimal synthetic mint, or paste a mint made
   in `/create`.
3. Set the leverage cap (2x/5x/10x) and the circuit-breaker band.
4. Sign once. The market, request queue, event queue and both books are PDAs;
   the form then calls `/api/price` to post the first Pyth update.

The market appears in the Studio, terminal and maker desk within one block.
A fresh token with no Pyth feed cannot be listed honestly — the program checks
the feed id on every posted price.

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
7. **Close position at market** settles at the live Pyth price.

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
  --program-id target/deploy/perp_prime-keypair.json \
  --url https://api.devnet.solana.com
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
- **Two markets** (SOL-PERP at 10x, PYTH-PERP at 2x) share one quote vault.
  The program keys markets by base/quote mint, so more Pyth feeds can be listed
  permissionlessly with `scripts/launch-market.ts`.
- **No AMM.** Long-tail listings use the order-book sandbox (leverage cap +
  circuit breaker); an AMM is roadmap, not shipped.
- **Trading fees are 0.** Liquidation fees are charged and split with the
  keeper/insurance fund.
- **Demo market maker** is the only liquidity source. It is a normal user of the
  program, not a privileged market maker.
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
- [x] Permissionless listing (`launch-market.ts`) creates a live PYTH-PERP market
- [x] CI workflow runs the frontend build and program tests
