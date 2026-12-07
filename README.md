# perpPrime

**A Solana-native perpetual futures exchange with an on-chain order book, Pyth
oracle pricing, isolated margin and a permissionless crank.**

Built for the *Perps and Prediction Markets* hackathon.

- **Live program (devnet):** [`9ANPbgLTux8LZrwMSVgxiXMc4wvWH5mmzHdbdxR7E6ik`](https://explorer.solana.com/address/9ANPbgLTux8LZrwMSVgxiXMc4wvWH5mmzHdbdxR7E6ik?cluster=devnet)
- **Market:** `SOL-PERP`, priced by the Pyth SOL/USD push feed
- **Frontend:** a marketing page that reads live chain state, plus a trading
  terminal with a Pyth chart, on-chain order-book ladder, market/limit orders,
  cancel, fill tape, positions, collateral management and a devnet faucet
- **Bots:** Pyth price keeper, permissionless cranker, demo market maker

There is no off-chain matching engine and no relayer custody. Orders, matches,
fills, margin and PnL all live in program accounts. The bots only do work that
anyone can do permissionlessly.

![perpPrime landing page](docs/landing.png)

![perpPrime trading terminal](docs/terminal.png)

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
- **10x max leverage** (1000 bps initial margin), **5% maintenance margin**.
- Liquidation is permissionless: `keeper/liquidator.ts` scans positions and
  calls `liquidate_position`; the caller receives 50% of the 0.5% notional fee,
  the rest goes to the insurance fund.
- Positions are marked at the live Pyth price for entry, liquidation and close.
- Funding accrual is intentionally disabled in this build (the hook is in
  `process_request.rs`; see *Scope* below).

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
| Base mint (SOL, 6 dp) | `61RgQz9cS25kcS8fhXT6sMg2e8X15r3HyxUP9DPV17sj` |
| SOL-PERP market | `CJno6zgCcbEwvjViRrEvjis6kVRi8Qh7UzsHEoT9rup1` |
| Request queue | `BxQsqs9RgVgnHy2Cjb9V8PZSYJHYTTDjDWrfoUz8x1Gy` |
| Event queue | `3Yc9h3awDEPWSUoJTKs5w7J1eUkSaNLBVZXoeSpkDsEH` |
| Bids slab | `DMbnkEYZ1kLBjRCPGDZ5LW3FxPJH1go4G2duxLoAWHGe` |
| Asks slab | `FLryy75hRhQDj9n66mrAuffyP8bGTekhELYJ7Bago1xf` |
| Pyth SOL/USD push feed | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` |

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
  components/landing/       marketing sections, ticker, footer
  components/terminal.tsx   terminal shell + wallet wiring
  components/order-book.tsx on-chain slab ladder with depth bars
  components/orders-activity.tsx  open orders + fill tape from tx logs
  components/trade-form.tsx market/limit ticket, margin, leverage, liq estimate
  components/account-panel.tsx collateral, position, health, close
  lib/perp.ts               Anchor client + account decoding
  app/api/faucet/           devnet USDC mint + SOL airdrop
keeper/pyth-keeper.ts       Hermes → Pyth push-oracle PDA
keeper/cranker.ts           process requests + consume fill/cancel events
keeper/market-maker.ts      multi-level demo liquidity around the Pyth mark
keeper/liquidator.ts        permissionless liquidation keeper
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
# a) Pyth push-oracle updates (Hermes → devnet)
PYTH_API_KEY=... npx tsx keeper/pyth-keeper.ts

# b) permissionless crank: matches requests, settles fills
npx tsx keeper/cranker.ts

# c) demo liquidity: three levels per side, 15–60 bps deep
npx tsx keeper/market-maker.ts

# d) permissionless liquidator (idles until a position is under maintenance)
npx tsx keeper/liquidator.ts

# e) frontend
pnpm --filter prime-frontend dev
#    landing   http://localhost:3000
#    terminal  http://localhost:3000/app
```

Or start the bots and frontend together:

```bash
pnpm demo
```

### 3. Trade in the UI

Open `http://localhost:3000/app`.

1. Connect a wallet (Phantom/Solflare on devnet).
2. Click **Devnet faucet** — mints 10,000 USDC and tries 1 SOL.
3. Deposit collateral.
4. Pick **Long** or **Short**, margin and leverage (1–10x).
5. Choose **market** to cross the book, or **limit** to rest at your price (the
   order appears under *Open orders* and can be cancelled).
6. Submit. The cranker fills marketable orders in a few seconds; the position,
   entry, PnL and liquidation price update in the terminal.
7. **Close position at market** settles at the live Pyth price.

### 4. Prove the pipeline from the CLI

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
- **One market** (SOL-PERP) and one shared quote vault. The program supports
  multiple markets by mint pair, but only SOL-PERP is initialized.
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
- [x] Program unit tests (`cargo test --lib`) cover notional, PnL and liquidation
- [x] CI workflow runs the frontend build and program tests
