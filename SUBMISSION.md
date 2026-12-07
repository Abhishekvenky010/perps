# perpPrime — submission notes

## The problem

Perpetual futures on Solana are usually wrapped in an off-chain matching engine:
the order book, the risk checks and the settlement state live in a database, and
the chain only sees the result. That is a trust and liveness assumption the
product rarely surfaces.

perpPrime is a perp exchange where those things are program state instead:

- orders sit in an on-chain request queue,
- matching walks the program's own slab order book,
- fills are settled by a permissionless crank,
- margin, PnL and liquidation are computed inside the program against a Pyth
  push-oracle account.

There is no backend, no relayer custody and no off-chain matching. The bots in
`keeper/` do exactly the work any wallet could do.

## What is live on devnet

| Piece | Address |
| --- | --- |
| Program | `9ANPbgLTux8LZrwMSVgxiXMc4wvWH5mmzHdbdxR7E6ik` |
| SOL-PERP market | `CJno6zgCcbEwvjViRrEvjis6kVRi8Qh7UzsHEoT9rup1` |
| Shared USDC vault | `B9RXZqPrjh6mo29kVjQospxUBotr1SJoJ6qQ9oMWmGMf` |
| Pyth SOL/USD push feed | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` |
| Request queue | `BxQsqs9RgVgnHy2Cjb9V8PZSYJHYTTDjDWrfoUz8x1Gy` |
| Event queue | `3Yc9h3awDEPWSUoJTKs5w7J1eUkSaNLBVZXoeSpkDsEH` |

All of it is verifiable on [Explorer](https://explorer.solana.com/address/9ANPbgLTux8LZrwMSVgxiXMc4wvWH5mmzHdbdxR7E6ik?cluster=devnet).

## The 90-second demo

1. **Landing page (10s).** The hero price, confidence and vault TVL are read from
   devnet, not hard-coded. Point out the instruction list: `place_perp_order`,
   `process_request`, `consume_events`, `close_position`.
2. **Connect + faucet (10s).** Open the terminal, connect Phantom, click *Devnet
   faucet*, deposit USDC. The faucet mints test collateral and tops up SOL.
3. **Market order (15s).** Long 10 USDC at 2x. The toast says the request is
   queued; a couple of seconds later the fill tape shows the Pyth price and size,
   and the position appears with entry, margin, liquidation price and health.
4. **Limit order (15s).** Switch to *Limit*, choose −25 bps, submit. The order
   appears in the book ladder as your bid and under *Open orders*; cancel it and
   watch the ladder update.
5. **Proof (20s).** Open the activity row on Explorer. Show the same signature
   flow: place → match → settle. No backend.
6. **Risk (10s).** Show the liquidator bot logs (`keeper/liquidator.ts` scans
   positions and would call `liquidate_position` if equity < maintenance).
7. **Close (10s).** Close at market; PnL settles to collateral in the vault.

## Why it is credible

- **Pyth, not a private price API.** `oracle.rs` checks the account owner (Pyth
  receiver or push-oracle program), the feed id configured on the market, a 60s
  staleness bound, and a 100 bps confidence band. The keeper writes signed
  Hermes updates into the push-oracle PDA.
- **Same unit system everywhere.** Quantity 6 dp, price 1e9, quote 6 dp; all
  risk math is `i128` with checked arithmetic and unit tests
  (`cargo test --lib`).
- **Async order book.** Requests, matching and settlement are separate
  instructions, so a trader's transaction is small and the crank is
  permissionless.
- **Isolated margin.** A position's loss is capped at its own collateral; the
  shared vault only moves collateral that users deposited.
- **Every UI number is decoded from accounts.** The ladder comes from the slab
  bytes, the tape from transaction logs, open interest from position accounts.

## Honest limitations

- Funding accrual is disabled in this build; the hook is isolated in
  `process_request.rs`.
- One market (SOL-PERP) is initialized. `initialize_market` is permissionless and
  parameterised, so more markets do not need a program change.
- Trading fees are 0; liquidation fees are charged and split with the keeper and
  insurance fund.
- The demo market maker is the only liquidity source. It is an ordinary user of
  the program.
- Not audited, devnet only, test collateral has no value.

## Reproduce it

```bash
pnpm install
cp .env.example .env          # PYTH_API_KEY, RPC_URL
pnpm demo                     # keeper + cranker + maker + liquidator + frontend
```

Then open `http://localhost:3000` for the landing page and
`http://localhost:3000/app` for the terminal.

The end-to-end proof that bypasses the UI:

```bash
npx tsx tests/devnet-ui-trade.ts
# ▸ market long … order queued
# ✔ filled by crank  qty … @ $…  margin $20.00
```

## If we had another week

1. Turn funding back on with a clean premium/index implementation and tests.
2. Add ETH-PERP and a market selector (no program change needed).
3. Charge a taker fee and route it to the insurance fund.
4. Property tests for the slab and the margin engine, then an external review.
