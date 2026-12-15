# perpPrime / Paradoxical — Production-Readiness Audit

**Date:** 2026-12-10
**Scope:** Anchor program (`programs/perp-prime`), frontend (`app/prime-frontend`), keepers, scripts, tests, docs, CI.
**Status:** devnet-only, unaudited.
**Verdict:** the engine is real (zero-copy slab, request/event queues, async settlement, working UI), but it is **not safe to hold real money and not yet a business**. Three things block product-market fit: the protocol can be drained, it has no risk/admin controls, and it earns zero revenue.

**Status after hardening (commit `8844bdc`, same day):** findings 3 (admin
surface), 4 (pro-rata withdrawals), 6 (funding) and 10 (open-interest tracking)
were fixed. Findings 1 and 2 are bounded by per-market open-interest and
per-trader notional caps, the insurance backstop, ADL and pro-rata claims, but
not eliminated. Findings 5 (sync close vs async fill) and 7 (zero trading fees)
remain open. The live limitation list is maintained in README → *Scope and
honest limitations*.

---

## Severity summary

| # | Blocker | Severity | Why it stops us |
|---|---|---|---|
| 1 | Shared-vault / mark-price drain on book markets | Critical | Attacker mints profit, vault pays |
| 2 | Permissionless listing at 50x + socialized bad debt | Critical | One listing can bankrupt the vault |
| 3 | No admin surface (pause, fees, close, upgrade) | Critical | Cannot respond to an incident |
| 4 | Withdrawals ignore vault solvency | Critical | Bank run; last users get nothing |
| 5 | Sync close/liquidate vs async fills race | Critical | Exposure reopens after "close" |
| 6 | Funding hard-coded to zero | High | Not a perp; free leverage |
| 7 | Zero trading fees, zero keeper bounty | High | No revenue, no liquidators |
| 8 | Queue/slab capacity + crank dependency | High | Protocol wedges under load |
| 9 | Oracle-staleness liveness | High | Can't close or liquidate in volatility |
| 10 | OI never tracked | High | No risk caps possible |
| 11 | Faucet/API abuse, ephemeral uploads | High | Spends server SOL, breaks metadata |
| 12 | Secrets in env / public RPC URL | High | Key leakage, quota theft |
| 13 | Frontend hardcoding, no indexer/monitoring | Medium | Blocks scaling and diligence |
| 14 | Tests/CI are cosmetic | Medium | Regressions ship unnoticed |
| 15 | Docs/license/upgrade authority | Low | Diligence friction |

---

## Critical

### 1. Shared quote vault + book-derived mark = drainable
`programs/perp-prime/src/handlers/process_request.rs`, `handlers/consume_event.rs`

- Book-priced markets have no oracle: `market.last_price` is the mark and every fill re-anchors it (last-trade pricing).
- Self-match is blocked **per wallet only** in `process_request.rs`, so two colluding wallets are enough.
- Profit is credited in full, but a loser's loss is clamped at their collateral:
  `consume_event.rs` → `credit_user_account(...).max(0)`.
- The circuit breaker allows **20% per print**, and re-anchors after 60s idle.

**Attack:** wallet A buys, moving the mark +20%. Wallet B takes the other side with dust collateral.
A's position is now marked +20%, so A withdraws "profit"; B's loss is capped at dust; the **shared vault pays the difference**.
Repeat. ROI is effectively unbounded because the cost side (B's margin) is attacker-chosen.

This is the single most important issue; README's "honest limitations" understates it.

### 2. Permissionless listing, no stake, up to 50x
`handlers/initialize_market.rs`, `scripts/launch-market.ts`

- Anyone lists any Pyth feed with their own initial/maintenance/leverage/breaker params (oracle markets up to **50x**).
- No listing fee, stake, allowlist, or admin approval.
- At 50x on a volatile/thin feed, a normal wick produces **winner profit > loser margin** → guaranteed socialized bad debt against the same shared vault.
- Only full liquidation exists (`handlers/liquidate_position.rs`) — no partials — so shortfalls are larger and more frequent.

### 3. No admin surface at all
`programs/perp-prime/src/lib.rs`, `state/global_config.rs`

- `GlobalConfig.admin`, `pause`, `max_leverage` **exist but are never read**.
- There is **no instruction** for pause/unpause, fee update, market close/delist, risk-param update, emergency settle, or authority transfer.
- Upgrade authority is a single local keypair (`keys/perp-prime-v2-keypair.json`), no multisig/Squads plan.

If #1 or #2 fires in production there is **no lever to stop it**.

### 4. Withdrawals don't check the vault
`handlers/withdraw_collateral.rs`

- Only validates `available_collateral` on the user account — never the actual token balance of the vault.
- No withdrawal queue, rate limit, or cooldown.
- Once socialized losses exist, claims exceed the vault → **first-come-first-served run**; last depositors get nothing. No ADL, haircut, or loss-allocation mechanism.

### 5. Synchronous close vs. asynchronous fills
`handlers/close_position.rs`, `handlers/liquidate_position.rs`, `handlers/consume_event.rs`

- `close_position` settles immediately at mark, but orders already in the request/event queue settle **later** and can **reopen exposure** after the user believes they are flat.
- The same race affects liquidation: a position can be "liquidated" and then reopened by a late fill, leaving the vault short again.

---

## High

### 6. Funding is stubbed off
`handlers/process_request.rs` sets `funding_rate = 0` and `current_funding_velocity = 0`.
A perp with no funding never converges to spot and is really a free perpetual leverage token.
Also, `settle_funding` debits only `position.collateral`, **not** `user_account.total_collateral` → once enabled, accounting double-counts. Fix the debit path before enabling funding.

### 7. No revenue, no liquidation incentive
- Trading fees are **0**; only a liquidation fee exists.
- `keeper_fee` is **0 when the insurance fund is empty** (`handlers/liquidate_position.rs`) — in exactly the scenario where liquidators are needed most, they aren't paid.
- No revenue model = no runway, no PMF.

### 8. Capacity and crank fragility
- `initialize_market.rs`: request queue **128**, event queue **64**, slab **64/side**; `place_perp_order.rs`: **64 orders per account**.
- `QueueIsFull` can block **cancels**; a full event queue wedges `process_request`.
- `consume_events` aborts the **entire batch** if one remaining account is missing.
- Fills, liquidation, and funding all depend on external crankers (`keeper/cranker.ts`) with no fallback, no priority-fee strategy, no on-chain incentive.

### 9. Oracle outage = frozen market
`close_position` / `liquidate_position` require a Pyth price **≤60s old**.
During a stale feed users **cannot close** and bad debt **cannot be liquidated**.
Needs a fallback (last-good price + reduce-only, EMA/TWAP mark, or admin pause).

### 10. Open interest is a dead field
`state/market.rs` has `open_interest`, never updated after init; the UI reconstructs it by scanning position accounts.
Without OI no position/OI caps can be enforced — the natural guardrail for #1 and #2.

### 11. API abuse + ephemeral uploads
- `app/prime-frontend/app/api/faucet/route.ts`: unauthenticated, spends **server SOL** (`WALLET_SECRET_KEY`); rate limit is in-memory and trusts `x-forwarded-for` → bypassed on serverless.
- Same in-memory limiter on price/coingecko/upload routes.
- Upload writes to `/tmp` on Vercel → **on-chain metadata image URLs 404 after cold start**.

### 12. Secrets
- Local `.env` / `.env.local` contain **live Helius/Pyth/CoinGecko keys** (gitignored — rotate anyway).
- `NEXT_PUBLIC_RPC_URL` inlines the Helius key **client-side** → public quota theft. Move to a server proxy or a domain-restricted key.

---

## Medium

13. **Frontend is SOL-PERP-shaped in places.** Multi-market terminal/studio/liquidity exist via `lib/markets.ts`, but `lib/control.ts` and `lib/crank.ts` hardcode SOL-PERP. Legacy 401-byte market accounts are filtered out and stranded.
14. **No persistence or observability.** History is `localStorage` only; no indexer/DB, metrics, alerting, or analytics. No `error.tsx` / `loading.tsx`.
15. **Tests/CI are cosmetic.** `tests/perp-prime.ts` has an empty `PERP_PRIME_PROGRAM_ID`; `Anchor.toml` `test` globs devnet scripts that call `process.exit`; CI runs only frontend lint/build + `cargo test --lib` — no `anchor build`, e2e, clippy, or audit.
16. **Docs/licensing.** Two lockfiles (root + app) trigger Next workspace warnings; no `LICENSE` despite `ISC` in package.json.
17. **Upgrade authority.** Single keypair, no multisig, no timelock, no migration runbook beyond `scripts/migrate-safety.ts`.

## Low / polish

18. 39 compiler warnings; unused `pair` arg in `process_request`; leftover `TODO` at ~402.
19. No RPC backoff on the frontend; `init_if_needed` order accounts undocumented.
20. Devnet-only, unaudited.

---

## Recommended fix order

### Sprint 1 — make it non-drainable
1. Track `open_interest` on-chain (done) and enforce per-market OI + per-account position caps.
2. Replace last-trade mark with an oracle/EMA mark, or enforce a book-mark deviation band and stop crediting unrealized book PnL.
3. Bound listing params on-chain; add a listing stake/fee or admin allowlist.
4. Vault-solvency check + withdrawal queue/cooldown in `withdraw_collateral`.
5. Fix the close/liquidate vs pending-fill race.

### Sprint 2 — make it operable
6. Admin instruction set: `pause`, `set_fees`, `set_risk_params`, `close_market`, `set_admin`; wire `GlobalConfig.pause` into every handler. Move upgrade authority to a multisig.
7. Funding: fix `settle_funding` to debit `total_collateral`, then enable with clamps and a velocity cap.
8. Fees: taker/maker split + a **minimum liquidation bounty** funded from the fee stream.
9. Oracle fallback (last-good price + reduce-only) and pause-on-stale.

### Sprint 3 — make it scale
10. Grow queue/slab capacity or shard per market; make the cancel path never blocked; batch consumers that skip missing accounts.
11. Persistent indexer + DB, trade history, OI/funding/liquidation dashboards, alerting.
12. Harden APIs: Redis-backed rate limits, auth/captcha on faucet, object storage for uploads.
13. Multi-market control room + crank; remove hardcoded SOL-PERP.
14. CI: `anchor build`, e2e on a local validator, clippy `-D warnings`, `cargo audit` / `pnpm audit`, coverage gate. Single lockfile, add `LICENSE`.

### Sprint 4 — make it a product
15. Risk dashboard, liquidation health, PnL/funding UI, onboarding, mobile.
16. Third-party audit before mainnet; bug bounty; incident runbook.

---

## What's genuinely good (don't regress it)
- Zero-copy slab + request/event queue matching engine with real unit tests.
- Async settlement architecture, circuit breaker, per-wallet self-match prevention (not sufficient — see #1).
- Frontend builds and lints clean (Next 16 / Turbopack), multi-market terminal/studio already scaffolded.
- Honest README/DEPLOY docs and a working devnet demo script.

---

## Remediation log

- **2026-12-10 — #10 (partial):** `Market.open_interest` is now maintained in
  `consume_event` (per-side long delta; reductions and flips net out; 4 unit tests).
  No cap is enforced yet.
- **2026-12-10 — #1 (fills):** settlement now caps a winner's realised payout at the
  losing side's `total_collateral` when that side is insolvent. The uncovered remainder
  is treated as bad debt and is **not** credited, so a fill can no longer mint collateral
  from the shared vault. Fully collateralised fills are unchanged (4 unit tests).
- **2026-12-10 — #1 (synchronous close):** a book-priced market can no longer realise a
  positive PnL through `close_position`. Losses still settle at the book mark, but profit
  must come from a fill, where `profit_caps` makes the counterparty's collateral pay
  (3 unit tests). Oracle-priced closes are unchanged.
- **2026-12-10 — #4 (partial):** `withdraw_collateral` now checks the real vault token
  balance before mutating accounting (`InsufficientVaultLiquidity`). This gives a clear
  failure instead of a token-CPI error, but it is **not** full bank-run protection:
  claims are still not globally tracked and losses are not socialised. That needs a
  withdrawal queue + pro-rata/ADL design (Sprint 2).
- **2026-12-10 — #3 (partial):** `GlobalConfig.admin` and `pause` are now live.
  Added `set_pause`, `transfer_admin` (both admins must sign) and
  `set_liquidation_fee`. Pause blocks `place_perp_order`, OPEN matching in
  `process_request`, and new market listings; cancels, liquidations, settlements,
  closes, deposits and withdrawals stay open so users can de-risk. Ops helper:
  `scripts/admin.ts`. Remaining: no market close/delist, no fee switch beyond the
  liquidation fee, and upgrade authority is still a single keypair (needs multisig).
- **2026-12-10 — #10 (closed):** `Market` now carries `max_open_interest` and
  `max_position_notional` (quote units, 6 decimals) plus `MarketStatus`.
  `place_perp_order` enforces both against the worst-case post-fill position and
  rejects orders that would breach either cap; reducing orders always pass.
  `open_interest` is also decremented on `close_position`/`liquidate_position`
  and clamped at zero so legacy markets with untracked positions cannot brick
  exits. Per-market hard ceilings (`MAX_OPEN_INTEREST_NOTIONAL` etc.) stop a
  permissionless listing from opting out of the guardrail (#2). Migration:
  `migrate_market` grows pre-cap accounts (417 → 434 bytes) and installs
  conservative default caps; `scripts/migrate-risk-caps.ts` batches it.
- **2026-12-10 — #3 (close/delist):** `set_market_status(CloseOnly)` stops new
  orders while letting resting orders drain and closes/liquidations settle.
  The global pause remains the hard stop for matching. `scripts/admin.ts` can
  migrate a market, set caps and flip status.
- Frontend OI reads now show USD notional consistently with the market studio;
  the Studio's capacity bar prefers the on-chain OI cap and shows a close-only
  badge. Account-size constants in the UI and all keepers were bumped to 434.
- **2026-12-10 — #6 (closed):** funding is live on oracle markets.
  `process_request` reprices the rate from the premium
  `(mark − last_trade) / mark`, clamped to the market clamp with a 2.5%
  protocol hard ceiling (`MAX_FUNDING_RATE_SCALED`), and accrues the index
  per second at `rate × mark / interval` (`risk::funding_velocity`) — no
  more price-unit mixing. `UserPosition::settle_funding` now returns the
  exact collateral delta and every settlement path (fills in
  `consume_event`, plus `close_position`/`liquidate_position` which
  previously let traders dodge accrued funding by closing directly) mirrors
  it into `user_account.total_collateral`. Payments are capped at position
  collateral (excess forgiven as bad debt, cursor still advances).
  Book-priced markets stay at zero (no reference). New `set_funding_config`
  admin instruction + `admin.ts funding` command; legacy clamps (1e9, old
  units) are hard-clamped until reconfigured, and `migrate-risk-caps.ts`
  sets 1%/1h. All listing call sites now pass a 1% clamp. 5 new unit tests.
- **2026-12-10 — #3 (multisig prep):** preflight confirms the concentration
  risk on devnet: one hot keypair (`HTxNBH1…`, also the local deployer wallet)
  is both program upgrade authority and `GlobalConfig.admin`.
  `scripts/multisig-preflight.ts` (read-only report, `STRICT=1` gate) and
  `scripts/set-upgrade-authority.ts` (dry-run-first loader transfer;
  discriminant/accounts cross-checked against
  `solana program set-upgrade-authority --sign-only` CLI output and verified
  by on-chain simulation) are in place, with the full handoff + devnet drill
  in `docs/multisig-runbook.md`. **Not yet executed:** creating the vault and
  transferring both authorities is an ops step gated on member selection —
  it must complete before any mainnet launch with real funds.
- **2026-12-10 — #2/#4 (insurance increment):** `liquidate_position` now
  backstops underwater shortfalls from the insurance fund: after the senior
  keeper fee, `risk::insurance_cover` moves `min(shortfall, remaining
  insurance balance)` into the vault and logs the uncovered remainder.
  Previously the fund only paid keeper bounties and the shortfall was
  silently socialized. `scripts/solvency.ts` (read-only) measures live
  coverage — Σ `total_collateral` vs vault + insurance — for ADL design:
  devnet currently 100.01% backed ($77,245.75 claims vs $77,249.99 assets,
  insurance balance $0.01). Remaining: global claim accounting on-chain,
  ADL haircuts of winning positions when coverage < 100%, and a withdrawal
  queue/pro-rata design for bank runs.
- **2026-12-10 — #2/#4 (bad-debt counter):** `GlobalConfig` gains
  `uncovered_bad_debt: u64` (account 144 → 152 bytes). `liquidate_position`
  increments it by the shortfall remainder the insurance fund could not
  absorb (saturating, never bricks liquidation); it is the verifiable bound
  future ADL may draw down. New `migrate_config` (raw-account growth with
  PDA + discriminator + stored-admin validation at offset 106 — verified
  against the live account; counter zero-fills) and admin-only
  `set_uncovered_bad_debt` for seeding/corrections (`admin.ts baddebt`).
  `migrate-risk-caps.ts` grows the config first (step 0) since every typed
  handler needs it decodable. Exposed in the control-room snapshot. Devnet
  seed value at migration: 0 (measured uncovered = 0 above).
- **2026-12-10 — #2/#4 (ADL):** permissionless `apply_adl` is live. The
  crank caller supplies winner `UserPosition`+`UserAccount` pairs as
  remaining accounts; the handler authenticates each canonical position PDA
  in the given market, values profit at the stored mark
  (`last_oracle_price`/`last_price`), and haircuts collateral +
  `total_collateral` by `min(profit, collateral, remaining counter)`
  (`risk::adl_haircut`), decrementing `uncovered_bad_debt` in lockstep.
  Principal is never touched, non-winners/duplicates/non-market accounts
  are skipped, and total haircuts cannot exceed recorded bad debt — the
  counter makes permissionless cranking safe. `keeper/adl.ts` discovers
  winners across markets (largest absorbable profit first, single-market
  batches, `ADL_DRY=1` plan mode; dry-run verified on devnet: counter 0 →
  clean no-op). Remaining: withdrawal queue/pro-rata for bank runs when
  coverage < 100% despite backstop + ADL.
- **2026-12-10 — #4 (claims counter, W1):** `GlobalConfig.total_claims`
  (Σ `total_collateral`, account now 160 bytes — the intermediate 152-byte
  layout was never deployed, so on-chain migration is 144 → 160 directly)
  is maintained at every mutation site: deposit/withdraw (exact amounts),
  `consume_event` fills+funding via the actual post-clamp delta in
  `credit_user_account` (config account added to `ConsumeEvents`; all six
  crank call sites updated), close/liquidate (before/after actual delta,
  funding settlement included), and ADL haircuts. `risk::apply_claims_delta`
  saturates so maintenance can never brick a handler. Seeding:
  `migrate-risk-caps.ts` step 0 sets it from the off-chain sum right after
  `migrate_config` (point-in-time — pause if trading live); admin override
  `set_total_claims` (`admin.ts claims`). `solvency.ts` now reports drift
  vs the off-chain sum (`STRICT_DRIFT=1` gate) — verified live: pre-seed
  drift correctly shows −$77,245.75 (the full legacy claims sum).
- **2026-12-10 — #4 (pro-rata withdrawals, W2):** `withdraw_collateral` no
  longer hard-fails on `vault < requested`. `risk::prorata_payout` pays in
  full when `total_claims <= vault`, otherwise the coverage fraction
  `vault / total_claims` (floored, capped at vault; fraction is
  split-invariant). The claim is debited by the full requested amount and
  the forgiven remainder decrements `uncovered_bad_debt` bounded by the
  counter — ADL and withdrawal haircuts draw down the same recognized bad
  debt, never double-spending it. Zero-rounding payouts fail with
  `InsufficientVaultLiquidity` and preserve the claim; zero-amount
  withdrawals now fail with `InvalidOrderQuantity` instead of silently
  succeeding. Frontend `withdraw()` parses the
  `withdraw: requested … payout …` log and the terminal reports partial
  payouts honestly (fallback = full for pre-upgrade programs). 2 new unit
  tests. Remaining for #4: nothing structural — bank-run fairness is now
  pro-rata by construction; live coverage stays the operator's alarm
  (`scripts/solvency.ts`).
- **2026-12-10 — DEPLOYED (devnet):** the full stacked build upgraded in place
  (slot 531596825, tx `4AY14Ykj…`). ProgramData extended +300KB first; the
  ELF must be built `--arch v3` (e_flags=3) — devnet loader-v4 rejects the
  v0/v1 ELFs that plain `anchor build` produces (three failed deploy
  simulations before this was diagnosed from the sbpf loader source).
  `migrate-risk-caps.ts` then migrated config (144 → 160, `total_claims`
  seeded $77,245.75) and all 12 markets (417 → 434, caps set; the one oracle
  market also got the 1%/1h funding clamp). Two latent script bugs were
  caught live by the idempotent rerun: plain-JS-number u64 args crash
  Anchor's coder (`toArrayLike`) — `admin.ts` and the migration script now
  wrap all u64/i64 args in `BN`. Helius `getProgramAccounts` intermittently
  drops one user account ($1,000 demo account `5nQdt…`), which initially
  mis-seeded `total_claims` by exactly that amount; direct fetch confirmed
  the account and the counter was re-seeded (post-deploy drift 0, coverage
  100.01%). Cranker + ADL keeper smoke-tested clean against the new
  program. Pre-upgrade ELF was dumped before deploying (rollback path).
  Still single-key authority (multisig transfer pending member selection).
- **2026-12-10 — #3 (multisig vault created):** 2-of-2 Squads v4 vault created
  on devnet for members `CUCo5…`/`6FbDD…` (multisig
  `BVew3LqPp4uJzLHRohNDLAuJAunoTkfvncZjqA6GD41x`, vault
  `HpXAp5szDbBDry9MpmtNBrgpYLtLhB4TeXr64pwV9tEN`, threshold 2,
  `configAuthority` null so the creator hot key has no residual power,
  funded 0.1 SOL) via new `scripts/multisig-create.ts` (`@sqds/multisig` SDK;
  non-member creator accepted by simulation + execution, readback verified).
  Upgrade-authority transfer to the vault PDA simulates cleanly. NOT yet
  executed: members must first prove signing with a test vault proposal
  (devnet Squads UI), then Step 1/2 of `docs/multisig-runbook.md` move both
  authorities. Until then the hot key remains upgrade authority + admin.
